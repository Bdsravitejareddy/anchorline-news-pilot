// Data + bookkeeping for the Strategy page (/strategy): what the AI recommends, why, and the manual-intervention log.
import { q, one } from "./db";
import { getRules, RULE_BOUNDS, type RuleParams, type Rules } from "./config";
import { effectiveParams, clamp, dateStr } from "./engine/util";
import { nyMidnight } from "./email/digest";
import { nyDate } from "./config";

export const TRADING_RUN_KINDS = ["morning", "midday", "afternoon", "manual"];

export type SourceView = {
  key: string; name: string; kind: string; learned: number; weight: number; effective: number;
  trades: number; wins: number; cum_alpha: number;
};
export type CitedNews = { id: number; url: string; headline: string; source_key: string; published_at: string | null };
export type DecisionView = {
  id: number; symbol: string; action: string; skip_reason: string | null; score: number | null; conviction: number | null;
  source_trust: number | null; source_key: string | null; learned: number | null; weight: number | null;
  reason: string | null; news: CitedNews[]; verdict: "bought" | "would_buy" | "rejected"; bucket: string | null;
};
export type RunView = {
  id: number; kind: string; started_at: string; finished_at: string | null; status: string; dry_run: boolean;
  newsCount: number | null; macroNote: string | null; noTradeReason: string | null; error: string | null;
  batches: { status: string; candidates: number; noTradeReason: string | null }[] | null;
};
export type NewsToday = { fetched: number; unread: number; bySource: [string, number][] };
export type PositionView = {
  id: number; symbol: string; status: string; qty: number; entry_price: number | null; deadline_date: string | null;
  stop_price: number | null; take_profit_price: number | null; catalyst: string; source_key: string | null; exit_reason: string | null;
};
export type InterventionView = { id: number; action: string; detail: Record<string, unknown>; actor: string; created_at: string };

export type StrategyData = {
  rules: Rules; params: RuleParams; sources: SourceView[]; run: RunView | null; decisions: DecisionView[];
  earlier: { run: RunView; decisions: DecisionView[] } | null;
  positions: PositionView[]; interventions: InterventionView[]; newsToday: NewsToday;
  recent: { runs: number; considered: number; accepted: number; buckets: [string, number][]; topSource: { key: string; n: number; of: number } | null };
  errors: string[];
};

const n = (x: unknown): number | null => (x === null || x === undefined || x === "" || !Number.isFinite(Number(x)) ? null : Number(x));

/** Group a rejection reason into a plain-language constraint. */
export function skipBucket(why: string | null): string | null {
  if (!why || why === "dry_run") return null;
  const w = why.toLowerCase();
  if (w.includes("minscore")) return "score threshold";
  if (w.includes("maxnewtradesperrun")) return "per-run trade limit";
  if (w.includes("maxopenpositions")) return "open-position limit";
  if (w.includes("free cash")) return "cash floor";
  if (w.includes("investment-head")) return "standing instructions";
  if (w.includes("already held")) return "already held";
  if (w.includes("blocked")) return "blocked symbol/sector";
  if (w.includes("cited") || w.includes("no news")) return "citation check";
  if (w.includes("market_window")) return "market hours";
  if (w.includes("order_error")) return "order error";
  if (w.includes("price") || w.includes("asset") || w.includes("exchange") || w.includes("symbol format")) return "tradability / price";
  if (w.includes("expected move") || w.includes("thesis")) return "weak thesis";
  return why.split(/[:(]/)[0].trim().slice(0, 40);
}

export async function loadSources(): Promise<SourceView[]> {
  const rows = await q("SELECT key, name, kind, trust, COALESCE(manual_weight, 1) AS manual_weight, trades, wins, cum_alpha FROM sources ORDER BY key");
  return rows.map(r => {
    const learned = Number(r.trust), weight = Number(r.manual_weight);
    return { key: r.key, name: r.name, kind: r.kind, learned, weight, effective: clamp(learned * weight, 0, 1),
      trades: Number(r.trades), wins: Number(r.wins), cum_alpha: Number(r.cum_alpha) };
  });
}

/** Which cited source drove a decision's score (rows written before decisions.source_key existed). */
function deriveSource(cited: CitedNews[], sources: Map<string, SourceView>): string | null {
  let best: string | null = null, bestT = -1;
  for (const c of cited) {
    const t = sources.get(c.source_key)?.effective ?? 0.5;
    if (t > bestT) { bestT = t; best = c.source_key; }
  }
  return best;
}

export async function getStrategyData(): Promise<StrategyData> {
  const errors: string[] = [];
  const safe = async <T>(label: string, p: Promise<T>, fallback: T): Promise<T> => {
    try { return await p; } catch (e) { errors.push(`${label}: ${(e as Error).message}`); return fallback; }
  };

  const rules = await getRules();
  const params = effectiveParams(rules);
  const [sources, runRow, positions, interventions, recentDecisions] = await Promise.all([
    safe("sources", loadSources(), [] as SourceView[]),
    safe("runs", one(
      `SELECT id, kind, started_at, finished_at, status, dry_run, log, error FROM runs
       WHERE kind = ANY($1::text[]) AND (log::text LIKE '%analysis:%' OR status = 'running') ORDER BY id DESC LIMIT 1`, [TRADING_RUN_KINDS]), null),
    safe("positions", q<PositionView>(
      `SELECT id, symbol, status, qty, entry_price, deadline_date, stop_price, take_profit_price, catalyst, source_key, exit_reason
       FROM trades WHERE status IN ('open','pending') ORDER BY deadline_date NULLS LAST, id`), [] as PositionView[]),
    safe("interventions", q<InterventionView>("SELECT id, action, detail, actor, created_at FROM interventions ORDER BY created_at DESC, id DESC LIMIT 20"), [] as InterventionView[]),
    safe("recent decisions", q(
      `SELECT d.run_id, d.action, d.skip_reason, d.source_key, d.news_ids FROM decisions d JOIN runs r ON r.id = d.run_id
       WHERE r.id IN (SELECT id FROM runs WHERE kind = ANY($1::text[]) ORDER BY id DESC LIMIT 6)`, [TRADING_RUN_KINDS]), [] as Record<string, any>[]),
  ]);
  const srcMap = new Map(sources.map(s => [s.key, s]));

  const toRun = (row: Record<string, any>): RunView => {
    const log = (Array.isArray(row.log) ? row.log : []) as { msg: string; data?: any }[];
    const an = log.find(l => typeof l.msg === "string" && l.msg.startsWith("analysis:"));
    const noTrade = log.find(l => typeof l.msg === "string" && /^(Trading paused|Market closed)/.test(l.msg));
    const m = an?.msg.match(/analysis: (\d+) news items/);
    return {
      id: row.id, kind: row.kind, started_at: String(row.started_at), finished_at: row.finished_at ? String(row.finished_at) : null,
      status: row.status, dry_run: !!row.dry_run, newsCount: m ? Number(m[1]) : null,
      macroNote: an?.data?.macroNote ?? null, noTradeReason: an?.data?.noTradeReason ?? noTrade?.msg ?? null, error: row.error ?? null,
      batches: Array.isArray(an?.data?.batches) ? an!.data.batches : null,
    };
  };
  const loadDecisions = async (runId: number): Promise<DecisionView[]> => {
    const rows = await safe("decisions", q(
      `SELECT id, symbol, action, skip_reason, score, conviction, source_trust, source_key, learned_trust, manual_weight, reason, news_ids
       FROM decisions WHERE run_id = $1 ORDER BY id`, [runId]), [] as Record<string, any>[]);
    // An accepted buy is written once when it passes the risk checks and again when its order is placed: show it once.
    const boughtSeen = new Set<string>();
    const unique = rows.filter(r => {
      if (r.action !== "buy") return true;
      if (boughtSeen.has(r.symbol)) return false;
      boughtSeen.add(r.symbol);
      return true;
    });
    const ids = [...new Set(unique.flatMap(r => (r.news_ids || []) as number[]))];
    const news = ids.length
      ? await safe("news", q<CitedNews>("SELECT id, url, headline, source_key, published_at FROM news_items WHERE id = ANY($1::int[])", [ids]), [] as CitedNews[])
      : [];
    const newsMap = new Map(news.map(x => [x.id, x]));
    const out = unique.map(r => {
      const cited = ((r.news_ids || []) as number[]).map(id => newsMap.get(id)).filter((x): x is CitedNews => !!x);
      const key: string | null = r.source_key ?? deriveSource(cited, srcMap);
      const src = key ? srcMap.get(key) : undefined;
      const verdict: DecisionView["verdict"] = r.action === "buy" ? "bought" : r.skip_reason === "dry_run" ? "would_buy" : "rejected";
      return {
        id: r.id, symbol: r.symbol, action: r.action, skip_reason: r.skip_reason, score: n(r.score), conviction: n(r.conviction),
        source_trust: n(r.source_trust), source_key: key,
        learned: n(r.learned_trust) ?? src?.learned ?? null, weight: n(r.manual_weight) ?? src?.weight ?? null,
        reason: r.reason, news: cited, verdict, bucket: skipBucket(r.skip_reason),
      } as DecisionView;
    });
    const rank = { bought: 0, would_buy: 1, rejected: 2 } as const;
    return out.sort((a, b) => rank[a.verdict] - rank[b.verdict] || (b.score ?? -1) - (a.score ?? -1));
  };

  const newsToday = await safe("news today", (async (): Promise<NewsToday> => {
    const since = nyMidnight(nyDate());
    const rows = await q<{ source_key: string; fetched: number; unread: number }>(
      `SELECT source_key, count(*)::int AS fetched, count(*) FILTER (WHERE NOT analyzed)::int AS unread
         FROM news_items WHERE fetched_at >= $1 GROUP BY source_key ORDER BY 2 DESC`, [since]);
    return {
      fetched: rows.reduce((s, r) => s + Number(r.fetched), 0),
      unread: rows.reduce((s, r) => s + Number(r.unread), 0),
      bySource: rows.map(r => [r.source_key, Number(r.fetched)] as [string, number]),
    };
  })(), { fetched: 0, unread: 0, bySource: [] });

  const run = runRow ? toRun(runRow) : null;
  const decisions = run ? await loadDecisions(run.id) : [];
  // If the latest run proposed nothing, also show the most recent run that did (clearly labelled as earlier).
  let earlier: StrategyData["earlier"] = null;
  if (run && !decisions.length) {
    const prevRow = await safe("earlier run", one(
      `SELECT id, kind, started_at, finished_at, status, dry_run, log, error FROM runs
       WHERE id < $1 AND kind = ANY($2::text[]) AND EXISTS (SELECT 1 FROM decisions WHERE run_id = runs.id) ORDER BY id DESC LIMIT 1`,
      [run.id, TRADING_RUN_KINDS]), null);
    if (prevRow) earlier = { run: toRun(prevRow), decisions: await loadDecisions(prevRow.id) };
  }

  // Recent pattern across the last few trading runs (for the insights).
  const buckets = new Map<string, number>();
  let accepted = 0;
  const srcCount = new Map<string, number>();
  const recentNewsIds = [...new Set(recentDecisions.filter(d => !d.source_key).flatMap(d => (d.news_ids || []) as number[]))];
  const recentNews = recentNewsIds.length
    ? await safe("news", q<CitedNews>("SELECT id, url, headline, source_key, published_at FROM news_items WHERE id = ANY($1::int[])", [recentNewsIds]), [] as CitedNews[])
    : [];
  const rnMap = new Map(recentNews.map(x => [x.id, x]));
  for (const d of recentDecisions) {
    const b = skipBucket(d.skip_reason);
    if (b) buckets.set(b, (buckets.get(b) ?? 0) + 1);
    if (d.action === "buy" || d.skip_reason === "dry_run") accepted++;
    const key = d.source_key ?? deriveSource(((d.news_ids || []) as number[]).map(id => rnMap.get(id)).filter((x): x is CitedNews => !!x), srcMap);
    if (key) srcCount.set(key, (srcCount.get(key) ?? 0) + 1);
  }
  const top = [...srcCount.entries()].sort((a, b) => b[1] - a[1])[0];
  const runsN = new Set(recentDecisions.map(d => d.run_id)).size;

  return {
    newsToday,
    rules, params, sources, run, decisions, earlier,
    positions: positions.map(p => ({ ...p, qty: Number(p.qty), entry_price: n(p.entry_price), stop_price: n(p.stop_price),
      take_profit_price: n(p.take_profit_price), deadline_date: dateStr(p.deadline_date) })),
    interventions,
    recent: {
      runs: runsN, considered: recentDecisions.length, accepted,
      buckets: [...buckets.entries()].sort((a, b) => b[1] - a[1]),
      topSource: top ? { key: top[0], n: top[1], of: recentDecisions.length } : null,
    },
    errors,
  };
}

/* ---------------- intervention bookkeeping ---------------- */

export type ChangeLog = {
  applied?: string[]; added_instructions?: string[]; removed_instructions?: string[]; close_symbols?: string[]; notes?: string[];
};

/**
 * Record a manual intervention in BOTH the `interventions` table (public log on /strategy) and `rule_changes`
 * (so the evening email's "Rule changes applied" section reports it). `after` follows the report's expected shape.
 */
export async function logIntervention(a: {
  action: string; summary: string; detail?: Record<string, unknown>; before: Rules; after?: Rules; changes: ChangeLog;
}): Promise<void> {
  const after = a.after ?? (await getRules());
  const detail = { summary: a.summary, ...(a.detail || {}), ...a.changes };
  await q("INSERT INTO interventions (action, detail, actor) VALUES ($1, $2, 'dashboard')", [a.action, JSON.stringify(detail)]);
  await q("INSERT INTO rule_changes (email_id, summary, before, after) VALUES (NULL, $1, $2, $3)", [
    `Manual intervention: ${a.summary}`,
    JSON.stringify({ params: a.before.params, extra_instructions: a.before.extra_instructions }),
    JSON.stringify({
      params: after.params, extra_instructions: after.extra_instructions,
      applied: a.changes.applied ?? [], added_instructions: a.changes.added_instructions ?? [],
      removed_instructions: a.changes.removed_instructions ?? [], close_symbols: a.changes.close_symbols ?? [],
      notes: a.changes.notes ?? [], source: "dashboard",
    }),
  ]);
}

/* ---------------- parameter validation ---------------- */

export const EDITABLE_PARAMS = [
  "minScore", "trustWeight", "targetPositionPct", "maxPositionPct", "maxNewTradesPerRun", "maxOpenPositions",
  "stopLossPct", "takeProfitPct", "minCashPct", "maxHoldTradingDays", "baseStakeUsd",
] as const;
export type EditableParam = (typeof EDITABLE_PARAMS)[number];

/** Committee limits the dashboard can never loosen past (tighter than RULE_BOUNDS where they differ). */
const COMMITTEE: Partial<Record<EditableParam, [number, number]>> = { maxPositionPct: [1, 10], maxHoldTradingDays: [1, 3], minCashPct: [0, 90] };
const INTEGER: Set<EditableParam> = new Set(["maxNewTradesPerRun", "maxOpenPositions", "maxHoldTradingDays"]);

export function paramBounds(k: EditableParam): [number, number] {
  const [lo, hi] = RULE_BOUNDS[k] ?? [0, 100];
  const c = COMMITTEE[k];
  return c ? [Math.max(lo, c[0]), Math.min(hi, c[1])] : [lo, hi];
}
export const paramStep = (k: EditableParam) => (k === "minScore" || k === "trustWeight" ? 0.01 : k === "baseStakeUsd" ? 10 : INTEGER.has(k) ? 1 : 0.5);

/** Validate + clamp a raw form value; returns the value and a note if it had to be adjusted. */
export function cleanParam(k: EditableParam, raw: unknown): { value: number | null; note?: string } {
  if (raw === null || raw === undefined || String(raw).trim() === "") return { value: null };
  const x = Number(raw);
  if (!Number.isFinite(x)) return { value: null, note: `${k}: "${String(raw)}" is not a number — ignored.` };
  const [lo, hi] = paramBounds(k);
  let v = INTEGER.has(k) ? Math.round(x) : Math.round(x * 100) / 100;
  const c = clamp(v, lo, hi);
  if (c !== v) { const note = `${k}: ${v} is outside the allowed range ${lo}–${hi}; clamped to ${c}.`; v = c; return { value: v, note }; }
  return { value: v };
}

export const PARAM_LABEL: Record<EditableParam, string> = {
  minScore: "Buy bar (blended score: trust weight × trust + the rest × conviction)", trustWeight: "Weight of source trust in the score (0–1)", targetPositionPct: "Target position size (% of equity, not used: size follows trust)",
  maxPositionPct: "Max position size (% of equity)", maxNewTradesPerRun: "Max new trades per run",
  maxOpenPositions: "Max open positions", stopLossPct: "Stop-loss (%)", takeProfitPct: "Take-profit (%)",
  minCashPct: "Cash floor (% of equity)", maxHoldTradingDays: "Max holding period (trading days)",
  baseStakeUsd: "Stake at source trust 1.0 ($; ×10 per +0.5 trust)",
};
