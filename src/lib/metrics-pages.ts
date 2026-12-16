// Read models for the detail pages: /trades, /trades/[id], /sources, /activity, /costs.
// Read-only queries. Every function may throw; pages wrap calls in `safe()` from ./metrics.
import { q } from "./db";
import { getRules } from "./config";
import { cached } from "./cache";
import { getTrades, getDecisions, type Trade, type Decision } from "./metrics";

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const iso = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const intArr = (v: unknown): number[] => (Array.isArray(v) ? v.map(Number).filter(Number.isFinite) : []);

export async function getMinScore(): Promise<number | null> {
  try { return num((await getRules()).params.minScore); } catch { return null; }
}

// ---------------------------------------------------------------- evidence
export type Evidence = {
  id: number; headline: string; url: string; source_key: string; source_name: string; source_trust: number | null;
  published_at: string | null; fetched_at: string | null; summary: string | null;
};

export async function evidenceByIds(ids: number[]): Promise<Evidence[]> {
  const uniq = [...new Set(ids)];
  if (!uniq.length) return [];
  const rows = await q(
    `SELECT n.id, n.headline, n.url, n.source_key, n.published_at, n.fetched_at, n.summary, s.name AS source_name, s.trust
       FROM news_items n LEFT JOIN sources s ON s.key = n.source_key WHERE n.id = ANY($1::int[])`, [uniq]);
  const byId = new Map(rows.map(r => [Number(r.id), r]));
  return uniq.map(id => byId.get(id)).filter(Boolean).map(r => ({
    id: Number(r!.id), headline: String(r!.headline), url: String(r!.url), source_key: String(r!.source_key),
    source_name: String(r!.source_name ?? r!.source_key), source_trust: num(r!.trust),
    published_at: iso(r!.published_at), fetched_at: iso(r!.fetched_at), summary: str(r!.summary),
  }));
}

export type RunInfo = { id: number; kind: string; started_at: string | null; finished_at: string | null; dry_run: boolean; status: string };
async function runInfo(id: number | null): Promise<RunInfo | null> {
  if (!id) return null;
  const r = (await q("SELECT id, kind, started_at, finished_at, dry_run, status FROM runs WHERE id = $1", [id]))[0];
  return r ? { id: Number(r.id), kind: String(r.kind), started_at: iso(r.started_at), finished_at: iso(r.finished_at), dry_run: Boolean(r.dry_run), status: String(r.status) } : null;
}

// ---------------------------------------------------------------- trades list
export type TradesPage = { trades: Trade[]; ideas: Decision[] };
export async function getTradesPage(): Promise<TradesPage> {
  return cached("pages:trades", 30_000, async () => {
    const [trades, rawIdeas] = await Promise.all([getTrades(500), getDecisions(500).catch(() => [] as Decision[])]);
    // Keep one row per (run_id, symbol, action); preserve separate decisions across different runs.
    const seen = new Set<string>();
    const ideas = rawIdeas.filter(d => {
      const k = `${d.run_id ?? "none"}:${d.symbol}:${d.action}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    return { trades, ideas };
  });
}

/** Detect partial failures inside a run's JSON log (e.g. "1 of 4 analysis batches failed"). */
export function runWarningNote(log: unknown): string | null {
  if (!Array.isArray(log)) return null;
  for (const entry of log as { msg?: unknown; data?: any }[]) {
    const batches = entry?.data?.batches;
    if (Array.isArray(batches) && batches.length) {
      const failed = batches.filter((b: any) => b?.status === "error" || b?.status === "timeout").length;
      const deferred = batches.filter((b: any) => b?.status === "deferred").length;
      if (failed > 0) return `${failed} of ${batches.length} analysis batch${batches.length === 1 ? "" : "es"} failed`;
      if (deferred > 0) return `${deferred} of ${batches.length} analysis batch${batches.length === 1 ? "" : "es"} deferred (time budget)`;
    }
  }
  for (const entry of log as { msg?: unknown; data?: unknown }[]) {
    const text = `${entry?.msg ?? ""} ${typeof entry?.data === "string" ? entry.data : ""}`;
    const m = text.match(/analysis \((\d+) of (\d+) batches\)/i);
    if (m) return `${m[1]} of ${m[2]} analysis batches failed`;
    if (/FAILED:|timed out|time budget used up/i.test(text)) {
      return String(entry?.msg ?? "A step logged a warning").slice(0, 120);
    }
  }
  return null;
}

/** Pull stop / target / deadline / entry out of a decision's written reason (dry-run ideas have no trade row). */
export function parseIdeaLevels(reason: string | null) {
  const s = reason ?? "";
  const m = (re: RegExp) => { const x = s.match(re); return x ? Number(x[1].replace(/,/g, "")) : null; };
  const d = s.match(/sold by (\d{4}-\d{2}-\d{2})/i);
  return {
    entry: m(/at ~?\$([\d,.]+)/i), stop: m(/stop \$([\d,.]+)/i), target: m(/take-profit \$([\d,.]+)/i),
    qty: m(/(?:bought|buy) (\d+) /i), deadline: d ? d[1] : null,
  };
}

/** The catalyst sentence from a decision's written reason ("…because of a specific news event: X. Thesis: …"). */
export function ideaCatalyst(reason: string | null): string | null {
  const m = (reason ?? "").match(/specific news event:\s*(.+?)\.\s+(?:Thesis|Evidence|Score|Expected|Risks)\b/is);
  return m ? m[1].trim() : null;
}

/** Plain-language label for a decision outcome. */
export function ideaOutcome(d: Pick<Decision, "action" | "skip_reason">): { label: string; tone: "pos" | "info" | "muted" | "warn" } {
  if (d.action === "buy") return { label: "Bought", tone: "pos" };
  if (d.skip_reason === "dry_run") return { label: "Would have bought (dry run)", tone: "info" };
  return { label: "Skipped", tone: "muted" };
}

// ---------------------------------------------------------------- trade detail
export type TradeDetail = { trade: Trade; evidence: Evidence[]; run: RunInfo | null; minScore: number | null; sourceName: string | null };
export async function getTradeDetail(id: number): Promise<TradeDetail | null> {
  if (!Number.isInteger(id) || id < 1 || id > 2_000_000_000) return null;
  const rows = await q("SELECT news_ids FROM trades WHERE id = $1", [id]);
  if (!rows[0]) return null;
  const trade = (await getTrades(5000)).find(t => t.id === id);
  if (!trade) return null;
  const [evidence, run, minScore, src] = await Promise.all([
    evidenceByIds(intArr(rows[0].news_ids)).catch(() => []),
    runInfo(trade.run_id).catch(() => null),
    getMinScore(),
    trade.source_key ? q("SELECT name FROM sources WHERE key = $1", [trade.source_key]).catch(() => []) : Promise.resolve([]),
  ]);
  return { trade, evidence, run, minScore, sourceName: src[0] ? String(src[0].name) : null };
}

export type IdeaDetail = { idea: Decision; evidence: Evidence[]; run: RunInfo | null; minScore: number | null; levels: ReturnType<typeof parseIdeaLevels> };
export async function getIdeaDetail(id: number): Promise<IdeaDetail | null> {
  if (!Number.isInteger(id) || id < 1 || id > 2_000_000_000) return null;
  const r = (await q(
    "SELECT id, run_id, symbol, conviction, source_trust, score, action, reason, skip_reason, news_ids, created_at FROM decisions WHERE id = $1", [id]))[0];
  if (!r) return null;
  const idea: Decision = {
    id: Number(r.id), run_id: num(r.run_id), symbol: String(r.symbol), conviction: num(r.conviction), source_trust: num(r.source_trust),
    score: num(r.score), action: String(r.action), reason: str(r.reason), skip_reason: str(r.skip_reason), news: [], created_at: iso(r.created_at),
  };
  const [evidence, run, minScore] = await Promise.all([
    evidenceByIds(intArr(r.news_ids)).catch(() => []), runInfo(idea.run_id).catch(() => null), getMinScore(),
  ]);
  return { idea, evidence, run, minScore, levels: parseIdeaLevels(idea.reason) };
}

// ---------------------------------------------------------------- sources
export type SourceRow = {
  key: string; name: string; kind: string; trust: number; manualWeight: number; effectiveTrust: number;
  trades: number; wins: number; winRate: number | null; cumAlpha: number;
  news24h: number; newsTotal: number; lastItemAt: string | null; updatedAt: string | null;
};
export type TrustPoint = { source_key: string; t: number; old: number | null; trust: number; alpha: number | null; trade_id: number | null };
export type SourcesPage = { sources: SourceRow[]; history: TrustPoint[]; hasManualWeight: boolean };

export async function getSourcesPage(): Promise<SourcesPage> {
  const rows = await q(
    `SELECT s.key, s.name, s.kind, s.trust, s.trades, s.wins, s.cum_alpha, s.updated_at,
            to_jsonb(s)->>'manual_weight' AS manual_weight, (to_jsonb(s) ? 'manual_weight') AS has_mw,
            COALESCE(n.total, 0)::int AS news_total, COALESCE(n.day, 0)::int AS news_24h, n.last_at
       FROM sources s
       LEFT JOIN (SELECT source_key, count(*) AS total,
                         count(*) FILTER (WHERE fetched_at > now() - interval '24 hours') AS day,
                         max(COALESCE(published_at, fetched_at)) AS last_at
                    FROM news_items GROUP BY source_key) n ON n.source_key = s.key
      ORDER BY s.trust DESC, s.key`);
  const sources: SourceRow[] = rows.map(r => {
    const trust = num(r.trust) ?? 0, w = num(r.manual_weight) ?? 1, trades = num(r.trades) ?? 0, wins = num(r.wins) ?? 0;
    return {
      key: String(r.key), name: String(r.name), kind: String(r.kind), trust, manualWeight: w,
      effectiveTrust: Math.max(0, Math.min(1, trust * w)),
      trades, wins, winRate: trades ? wins / trades : null, cumAlpha: num(r.cum_alpha) ?? 0,
      news24h: num(r.news_24h) ?? 0, newsTotal: num(r.news_total) ?? 0, lastItemAt: iso(r.last_at), updatedAt: iso(r.updated_at),
    };
  });
  const h = await q("SELECT source_key, trade_id, old_trust, new_trust, alpha, created_at FROM trust_history ORDER BY created_at ASC, id ASC LIMIT 2000").catch(() => []);
  const history: TrustPoint[] = h
    .map(r => ({ source_key: String(r.source_key), t: new Date(iso(r.created_at) ?? 0).getTime(), old: num(r.old_trust), trust: num(r.new_trust) ?? NaN, alpha: num(r.alpha), trade_id: num(r.trade_id) }))
    .filter(p => p.t > 0 && Number.isFinite(p.trust));
  return { sources, history, hasManualWeight: rows.some(r => r.has_mw === true || r.has_mw === "true") };
}

// ---------------------------------------------------------------- activity: runs
type LogEntry = { t?: string; msg?: string; data?: unknown };
export type RunDetail = {
  id: number; kind: string; started_at: string | null; finished_at: string | null; status: string; dry_run: boolean;
  error: string | null; durationSec: number | null; outcomes: { text: string; tone: "pos" | "neg" | "warn" | "info" | "" }[]; log: LogEntry[];
};

/** Turn a run's log into a few plain-language outcome chips. */
function summarise(log: LogEntry[], error: string | null): RunDetail["outcomes"] {
  const out: RunDetail["outcomes"] = [];
  for (const e of log) {
    const m = String(e.msg ?? "");
    let x: RegExpMatchArray | null;
    if ((x = m.match(/^news: ingested (\d+) new items/))) out.push({ text: `Ingested ${x[1]} news items`, tone: "" });
    else if ((x = m.match(/^news: (?:source )?(\S+?)(?: feed)? failed/))) out.push({ text: `Source ${x[1]} failed`, tone: "warn" });
    else if ((x = m.match(/^analysis: (\d+) news items → (\d+) candidates/))) {
      out.push({ text: `Analysed ${x[1]} → ${x[2]} candidate${x[2] === "1" ? "" : "s"}`, tone: "" });
      const d = e.data as { noTradeReason?: string | null } | undefined;
      if (d?.noTradeReason) out.push({ text: `No trade: ${d.noTradeReason}`, tone: "info" });
    } else if ((x = m.match(/^risk: (\d+) accepted, (\d+) rejected/))) out.push({ text: `Risk check: ${x[1]} passed, ${x[2]} rejected`, tone: "" });
    else if ((x = m.match(/^execute\[dry\]: would buy (\d+) (\S+)/))) out.push({ text: `Would have bought ${x[1]} ${x[2]}`, tone: "info" });
    else if ((x = m.match(/^execute: bracket buy (\d+) (\S+)/))) out.push({ text: `Bought ${x[1]} ${x[2]}`, tone: "pos" });
    else if ((x = m.match(/^execute: order for (\S+) failed/))) out.push({ text: `Order for ${x[1]} failed`, tone: "neg" });
    else if ((x = m.match(/^exits(?:\[dry\])?: (?:would sell|market sell) ([\d.]+) (\S+) \(([^)]+)\)/))) out.push({ text: `Sell ${x[1]} ${x[2]} (${x[3].replace(/_/g, " ")})`, tone: "" });
    else if ((x = m.match(/^reconcile: closed (\S+) \((\w+)\) ret ([-\d.]+)% alpha ([-\d.]+)%/))) out.push({ text: `Closed ${x[1]} ${x[3]}% (alpha ${x[4]}%)`, tone: Number(x[4]) >= 0 ? "pos" : "neg" });
    else if ((x = m.match(/^reconcile: (\S+) entry filled/))) out.push({ text: `${x[1]} entry filled`, tone: "" });
    else if ((x = m.match(/^learn: (\S+) trust ([\d.]+) → ([\d.]+)/))) out.push({ text: `${x[1]} trust ${x[2]} → ${x[3]}`, tone: "" });
    else if ((x = m.match(/^inbox: processed (\d+), rule changes (\d+)/))) out.push({ text: `Processed ${x[1]} email${x[1] === "1" ? "" : "s"}, ${x[2]} rule change${x[2] === "1" ? "" : "s"}`, tone: Number(x[2]) ? "pos" : "" });
    else if (/^inbox: no recent unseen mail/.test(m)) out.push({ text: "No new mail", tone: "" });
    else if (/^inbox: rules updated/.test(m)) out.push({ text: "Rules updated from email", tone: "pos" });
    else if (/^report: sent/.test(m)) out.push({ text: "Report emailed", tone: "pos" });
    else if (/^exits: market closed/.test(m)) out.push({ text: "Market closed — nothing to do", tone: "" });
    else if (/failed|error/i.test(m) && !/^inbox: unauthorized/.test(m)) out.push({ text: m.length > 90 ? m.slice(0, 88) + "…" : m, tone: "warn" });
  }
  if (error) out.push({ text: `Error: ${error.split("\n")[0].slice(0, 120)}`, tone: "neg" });
  return out;
}

export async function getRunsDetailed(limit = 60): Promise<RunDetail[]> {
  const rows = await q("SELECT id, kind, started_at, finished_at, status, dry_run, error, log FROM runs ORDER BY started_at DESC, id DESC LIMIT $1", [limit]);
  return rows.map(r => {
    const log: LogEntry[] = Array.isArray(r.log) ? (r.log as LogEntry[]) : [];
    const s = iso(r.started_at), f = iso(r.finished_at);
    return {
      id: Number(r.id), kind: String(r.kind), started_at: s, finished_at: f, status: String(r.status), dry_run: Boolean(r.dry_run),
      error: str(r.error), durationSec: s && f ? Math.max(0, (Date.parse(f) - Date.parse(s)) / 1000) : null,
      outcomes: summarise(log, str(r.error)), log,
    };
  });
}

// ---------------------------------------------------------------- activity: changes
export type ChangeRow = {
  key: string; kind: "rule_change" | "intervention"; at: string | null; title: string; actor: string | null;
  diff: { field: string; before: unknown; after: unknown }[]; detail: unknown; emailId: number | null;
};

function diffObjects(before: unknown, after: unknown): ChangeRow["diff"] {
  const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  const flat = (v: unknown): Record<string, unknown> => {
    if (!isObj(v)) return {};
    // rules rows look like { params: {...}, extra_instructions: [...] } — flatten params one level.
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) {
      if (k === "params" && isObj(val)) Object.assign(out, val);
      else out[k] = val;
    }
    return out;
  };
  const b = flat(before), a = flat(after);
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])];
  return keys.filter(k => JSON.stringify(b[k]) !== JSON.stringify(a[k])).map(k => ({ field: k, before: b[k], after: a[k] }));
}

/** Bookkeeping keys stored alongside rules in rule_changes.after — shown as notes, not as a before→after diff. */
const META_KEYS = new Set(["applied", "added_instructions", "removed_instructions", "close_symbols", "notes", "source"]);

export async function getChanges(limit = 100): Promise<{ rows: ChangeRow[]; hasInterventions: boolean }> {
  const rc = await q("SELECT id, email_id, summary, before, after, created_at FROM rule_changes ORDER BY created_at DESC, id DESC LIMIT $1", [limit]);
  const rows: ChangeRow[] = rc.map(r => {
    const summary = String(r.summary);
    const manual = /^Manual intervention:/i.test(summary);
    const after = (r.after && typeof r.after === "object" ? r.after : {}) as Record<string, unknown>;
    const meta = Object.fromEntries(Object.entries(after).filter(([k, v]) => META_KEYS.has(k) && k !== "source" && !(Array.isArray(v) && !v.length)));
    return {
      key: `rc-${r.id}`, kind: manual ? "intervention" : "rule_change", at: iso(r.created_at),
      title: manual ? summary.replace(/^Manual intervention:\s*/i, "") : summary,
      actor: r.email_id ? "Email from investment head" : manual ? "Dashboard (Strategy page)" : null,
      diff: diffObjects(r.before, r.after).filter(d => !META_KEYS.has(d.field)), detail: Object.keys(meta).length ? meta : null, emailId: num(r.email_id),
    };
  });
  const reg = await q("SELECT to_regclass('public.interventions') IS NOT NULL AS ok").catch(() => [{ ok: false }]);
  const hasInterventions = reg[0]?.ok === true || reg[0]?.ok === "true";
  if (hasInterventions) {
    const iv = await q("SELECT to_jsonb(i) AS j FROM interventions i ORDER BY i.created_at DESC LIMIT $1", [limit]).catch(() => []);
    for (const { j } of iv as { j: Record<string, unknown> }[]) {
      const d = (j.detail && typeof j.detail === "object" ? j.detail : {}) as Record<string, unknown>;
      const at = iso(j.created_at);
      const summary = typeof d.summary === "string" ? d.summary : null;
      // The Strategy page logs each intervention in both tables; merge into the rule_changes row when they match.
      const twin = rows.find(r => r.kind === "intervention" && r.key.startsWith("rc-") && summary !== null && r.title === summary
        && Math.abs(Date.parse(r.at ?? "") - Date.parse(at ?? "")) < 120_000);
      const { summary: _s, ...rest } = d;
      const detail = Object.keys(rest).length ? rest : null;
      if (twin) { twin.detail = detail ?? twin.detail; continue; }
      const diff = "before" in d || "after" in d ? diffObjects(d.before, d.after) : [];
      rows.push({
        key: `iv-${j.id}`, kind: "intervention", at, title: summary ?? String(j.action ?? "intervention").replace(/_/g, " "),
        actor: str(j.actor), diff, detail: diff.length ? null : detail, emailId: null,
      });
    }
  }
  rows.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  return { rows, hasInterventions };
}

// ---------------------------------------------------------------- costs
export type CostRow = { date: string; purpose: string; calls: number; input_tokens: number; output_tokens: number; cost_usd: number };
export type CostsPage = {
  rows: CostRow[]; days: { date: string; cost: number; calls: number; tokens: number }[];
  purposes: { purpose: string; cost: number; calls: number; tokens: number }[];
  total: number; tokens: number; calls: number; today: number; models: string[]; completedTrades: number; tradingDays: number;
};

export async function getCostsPage(): Promise<CostsPage> {
  const rows = (await q(
    `SELECT to_char((created_at AT TIME ZONE 'America/New_York')::date, 'YYYY-MM-DD') AS date, purpose,
            count(*)::int AS calls, COALESCE(sum(input_tokens),0)::float8 AS input_tokens,
            COALESCE(sum(output_tokens),0)::float8 AS output_tokens, COALESCE(sum(cost_usd),0)::float8 AS cost_usd
       FROM ai_usage GROUP BY 1, 2 ORDER BY 1 DESC, 6 DESC`)).map(r => ({
    date: String(r.date), purpose: String(r.purpose), calls: num(r.calls) ?? 0, input_tokens: num(r.input_tokens) ?? 0,
    output_tokens: num(r.output_tokens) ?? 0, cost_usd: num(r.cost_usd) ?? 0,
  }));
  const models = (await q("SELECT DISTINCT model FROM ai_usage ORDER BY 1").catch(() => [])).map(r => String(r.model));
  const closed = await q("SELECT count(*)::int AS n FROM trades WHERE status = 'closed'").catch(() => [{ n: 0 }]);
  const todayNY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
  const dayMap = new Map<string, { date: string; cost: number; calls: number; tokens: number }>();
  const purMap = new Map<string, { purpose: string; cost: number; calls: number; tokens: number }>();
  for (const r of rows) {
    const d = dayMap.get(r.date) ?? { date: r.date, cost: 0, calls: 0, tokens: 0 };
    d.cost += r.cost_usd; d.calls += r.calls; d.tokens += r.input_tokens + r.output_tokens; dayMap.set(r.date, d);
    const p = purMap.get(r.purpose) ?? { purpose: r.purpose, cost: 0, calls: 0, tokens: 0 };
    p.cost += r.cost_usd; p.calls += r.calls; p.tokens += r.input_tokens + r.output_tokens; purMap.set(r.purpose, p);
  }
  const days = [...dayMap.values()].sort((a, b) => a.date.localeCompare(b.date));
  const weekday = (s: string) => { const g = new Date(`${s}T12:00:00Z`).getUTCDay(); return g !== 0 && g !== 6; };
  return {
    rows, days, purposes: [...purMap.values()].sort((a, b) => b.cost - a.cost),
    total: days.reduce((s, d) => s + d.cost, 0), tokens: days.reduce((s, d) => s + d.tokens, 0), calls: days.reduce((s, d) => s + d.calls, 0),
    today: dayMap.get(todayNY)?.cost ?? 0, models, completedTrades: num(closed[0]?.n) ?? 0,
    tradingDays: days.filter(d => weekday(d.date)).length,
  };
}
