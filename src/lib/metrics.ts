// Server-side read models for the dashboard pages. Every function may throw; pages wrap calls in `safe()`.
import { q, one } from "./db";
import { alpaca } from "./alpaca";
import { getRules, env, nyDate, tradingLive, type Rules } from "./config";

export const STARTING_CAPITAL = 100_000;
export const TARGET_TRADES = 20;

/** Run a data loader; never throws. Returns data or a short error message. */
export async function safe<T>(fn: () => Promise<T>): Promise<{ data: T | null; error: string | null }> {
  try {
    return { data: await fn(), error: null };
  } catch (e) {
    return { data: null, error: e instanceof Error ? e.message : String(e) };
  }
}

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

// ---------------------------------------------------------------- news
export type NewsLink = { id: number; headline: string; url: string; source_key: string; published_at: string | null };

async function newsByIds(ids: number[]): Promise<Map<number, NewsLink>> {
  const map = new Map<number, NewsLink>();
  const uniq = [...new Set(ids)];
  if (!uniq.length) return map;
  const rows = await q("SELECT id, headline, url, source_key, published_at FROM news_items WHERE id = ANY($1::int[])", [uniq]);
  for (const r of rows) {
    map.set(Number(r.id), { id: Number(r.id), headline: String(r.headline), url: String(r.url), source_key: String(r.source_key), published_at: iso(r.published_at) });
  }
  return map;
}

// ---------------------------------------------------------------- trades
export type Trade = {
  id: number; symbol: string; status: string; qty: number;
  entry_price: number | null; exit_price: number | null; entry_at: string | null; exit_at: string | null;
  deadline_date: string | null; stop_price: number | null; take_profit_price: number | null;
  catalyst: string; reason: string; news: NewsLink[]; source_key: string | null;
  conviction: number | null; source_trust: number | null; exit_reason: string | null;
  /** return_pct / spy_return_pct / alpha_pct are in percent units (2.5 = 2.5%). */
  pnl: number | null; return_pct: number | null; spy_return_pct: number | null; alpha_pct: number | null;
  lesson: string | null; run_id: number | null; created_at: string | null;
};

export async function getTrades(limit = 500): Promise<Trade[]> {
  const rows = await q(
    `SELECT id, symbol, status, qty, entry_price, exit_price, entry_at, exit_at, deadline_date::text AS deadline_date,
            stop_price, take_profit_price, catalyst, reason, news_ids, source_key, conviction, source_trust, exit_reason,
            pnl, return_pct, spy_return_pct, alpha_pct, lesson, run_id, created_at
       FROM trades ORDER BY COALESCE(entry_at, created_at) DESC, id DESC LIMIT $1`, [limit]);
  const news = await newsByIds(rows.flatMap(r => intArr(r.news_ids))).catch(() => new Map<number, NewsLink>());
  return rows.map(r => ({
    id: Number(r.id), symbol: String(r.symbol), status: String(r.status), qty: num(r.qty) ?? 0,
    entry_price: num(r.entry_price), exit_price: num(r.exit_price), entry_at: iso(r.entry_at), exit_at: iso(r.exit_at),
    deadline_date: str(r.deadline_date), stop_price: num(r.stop_price), take_profit_price: num(r.take_profit_price),
    catalyst: String(r.catalyst ?? ""), reason: String(r.reason ?? ""),
    news: intArr(r.news_ids).map(id => news.get(id)).filter((n): n is NewsLink => !!n),
    source_key: str(r.source_key), conviction: num(r.conviction), source_trust: num(r.source_trust), exit_reason: str(r.exit_reason),
    pnl: num(r.pnl), return_pct: num(r.return_pct), spy_return_pct: num(r.spy_return_pct), alpha_pct: num(r.alpha_pct),
    lesson: str(r.lesson), run_id: num(r.run_id), created_at: iso(r.created_at),
  }));
}

export type TradeStats = {
  total: number; open: number; pending: number; closed: number; cancelled: number;
  wins: number; winRate: number | null; realizedPnl: number; avgAlpha: number | null;
  best: Trade | null; worst: Trade | null;
};

export function tradeStats(trades: Trade[]): TradeStats {
  const closed = trades.filter(t => t.status === "closed");
  const withPnl = closed.filter(t => t.pnl !== null);
  const wins = withPnl.filter(t => (t.pnl ?? 0) > 0).length;
  const alphas = closed.map(t => t.alpha_pct).filter((a): a is number => a !== null);
  const sorted = [...withPnl].sort((a, b) => (b.pnl ?? 0) - (a.pnl ?? 0));
  return {
    total: trades.length,
    open: trades.filter(t => t.status === "open").length,
    pending: trades.filter(t => t.status === "pending").length,
    closed: closed.length,
    cancelled: trades.filter(t => t.status === "cancelled").length,
    wins, winRate: withPnl.length ? wins / withPnl.length : null,
    realizedPnl: withPnl.reduce((s, t) => s + (t.pnl ?? 0), 0),
    avgAlpha: alphas.length ? alphas.reduce((s, a) => s + a, 0) / alphas.length : null,
    best: sorted[0] ?? null, worst: sorted.length > 1 ? sorted[sorted.length - 1] : null,
  };
}

// ---------------------------------------------------------------- decisions
export type Decision = {
  id: number; run_id: number | null; symbol: string; conviction: number | null; source_trust: number | null; score: number | null;
  action: string; reason: string | null; skip_reason: string | null; news: NewsLink[]; created_at: string | null;
};

export async function getDecisions(limit = 300): Promise<Decision[]> {
  const rows = await q(
    `SELECT id, run_id, symbol, conviction, source_trust, score, action, reason, skip_reason, news_ids, created_at
       FROM decisions ORDER BY created_at DESC, id DESC LIMIT $1`, [limit]);
  const news = await newsByIds(rows.flatMap(r => intArr(r.news_ids))).catch(() => new Map<number, NewsLink>());
  return rows.map(r => ({
    id: Number(r.id), run_id: num(r.run_id), symbol: String(r.symbol), conviction: num(r.conviction), source_trust: num(r.source_trust),
    score: num(r.score), action: String(r.action), reason: str(r.reason), skip_reason: str(r.skip_reason),
    news: intArr(r.news_ids).map(id => news.get(id)).filter((n): n is NewsLink => !!n), created_at: iso(r.created_at),
  }));
}

// ---------------------------------------------------------------- equity
export type EquityPoint = { t: number; equity: number; spy: number | null };
export type EquitySeries = { points: EquityPoint[]; source: "snapshots" | "alpaca" | "none"; note: string | null };

export async function getEquitySeries(): Promise<EquitySeries> {
  const notes: string[] = [];
  try {
    const rows = await q("SELECT taken_at, equity, spy_price FROM equity_snapshots ORDER BY taken_at ASC LIMIT 5000");
    const points = rows
      .map(r => ({ t: new Date(iso(r.taken_at) ?? 0).getTime(), equity: num(r.equity) ?? NaN, spy: num(r.spy_price) }))
      .filter(p => p.t > 0 && Number.isFinite(p.equity));
    if (points.length) return { points, source: "snapshots", note: null };
    notes.push("no equity snapshots yet");
  } catch (e) {
    notes.push(`snapshots unavailable (${(e as Error).message})`);
  }
  try {
    const h = await alpaca.portfolioHistory("1M", "1D");
    const points: EquityPoint[] = [];
    (h.timestamp ?? []).forEach((ts, i) => {
      const eq = num(h.equity?.[i]);
      if (eq !== null && eq > 0) points.push({ t: ts * 1000, equity: eq, spy: null });
    });
    if (points.length) return { points, source: "alpaca", note: "From Alpaca portfolio history (daily)." };
    notes.push("Alpaca history empty");
  } catch (e) {
    notes.push(`Alpaca history unavailable (${(e as Error).message})`);
  }
  return { points: [], source: "none", note: notes.join("; ") };
}

// ---------------------------------------------------------------- overview
export type DailyRealizedBar = { date: string; pnl: number; trades: number; wins: number };

export function computeDailyRealized(trades: Trade[]): DailyRealizedBar[] {
  const byDay = new Map<string, { pnl: number; trades: number; wins: number }>();
  for (const t of trades) {
    if (t.status !== "closed" || t.pnl === null) continue;
    const ts = t.exit_at ?? t.entry_at ?? t.created_at;
    const day = ts ? nyDate(new Date(ts)) : null;
    if (!day) continue;
    const cur = byDay.get(day) ?? { pnl: 0, trades: 0, wins: 0 };
    cur.pnl += t.pnl;
    cur.trades += 1;
    if (t.pnl > 0) cur.wins += 1;
    byDay.set(day, cur);
  }
  return [...byDay.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, v]) => ({ date, pnl: Math.round(v.pnl * 100) / 100, trades: v.trades, wins: v.wins }));
}

export type Overview = {
  equity: number | null; cash: number | null; positionsValue: number | null; cashPct: number | null;
  equitySource: "alpaca" | "snapshot" | null;
  totalReturnPct: number | null; pnl: number | null;
  /** Today's equity gain/loss (Alpaca equity - last_equity) and today's realised P&L. */
  dailyPnl: number | null;
  dailyReturnPct: number | null;
  todayRealizedPnl: number;
  todayClosedCount: number;
  /** Capital deployed into trades (held cost basis + closed cost basis) and return on that invested amount. */
  investedCapital: number | null;
  activeInvested: number | null;
  unrealizedPnl: number | null;
  returnOnInvestedPct: number | null;
  activeReturnPct: number | null;
  /** The comparison window starts at the first trade (money first went in). Null = not invested yet. */
  investedFrom: string | null;
  /** Portfolio return over that window (not the whole pilot), and SPY over the same window. */
  comparePct: number | null;
  spyReturnPct: number | null; alphaPct: number | null;
  openPositions: number | null;
  stats: TradeStats | null;
  rules: Rules | null;
  lastRun: RunRow | null;
  pilot: { start: string; end: string; today: string; live: boolean; phase: "before" | "during" | "after" };
  warnings: string[];
};

export async function getOverview(trades?: Trade[] | null): Promise<Overview> {
  const warnings: string[] = [];
  let equity: number | null = null, cash: number | null = null, positionsValue: number | null = null, lastEquity: number | null = null;
  let equitySource: Overview["equitySource"] = null, openPositions: number | null = null;
  let alpacaPos: Awaited<ReturnType<typeof alpaca.positions>> | null = null;

  try {
    const a = await alpaca.account();
    equity = num(a.equity); cash = num(a.cash); lastEquity = num(a.last_equity);
    if (equity !== null && cash !== null) positionsValue = equity - cash;
    equitySource = "alpaca";
    try {
      alpacaPos = await alpaca.positions();
      openPositions = alpacaPos.length;
    } catch { /* fall back to DB below */ }
  } catch (e) {
    warnings.push(`Live broker data unavailable: ${(e as Error).message}`);
    try {
      const s = await q("SELECT equity, cash, positions_value FROM equity_snapshots ORDER BY taken_at DESC LIMIT 1");
      if (s[0]) { equity = num(s[0].equity); cash = num(s[0].cash); positionsValue = num(s[0].positions_value); equitySource = "snapshot"; }
    } catch { /* no DB either */ }
  }

  let stats: TradeStats | null = null;
  let tradeList: Trade[] = [];
  try {
    tradeList = trades ?? (await getTrades());
    stats = tradeStats(tradeList);
    if (openPositions === null) openPositions = stats.open;
  } catch (e) {
    warnings.push(`Trade log unavailable: ${(e as Error).message}`);
  }

  // Return on invested capital (excludes idle cash sitting in the $100k account).
  let openCost = 0;
  let unrealizedPnl: number | null = null;
  if (alpacaPos !== null) {
    let u = 0;
    for (const p of alpacaPos) {
      openCost += Math.abs((num(p.avg_entry_price) ?? 0) * (num(p.qty) ?? 0));
      u += num(p.unrealized_pl) ?? 0;
    }
    unrealizedPnl = u;
  } else {
    for (const t of tradeList) {
      if (t.status === "open" && t.entry_price !== null) openCost += Math.abs(t.qty * t.entry_price);
    }
    if (openCost > 0 && positionsValue !== null) unrealizedPnl = positionsValue - openCost;
  }
  let closedCost = 0;
  for (const t of tradeList) {
    if (t.status === "closed" && t.entry_price !== null) closedCost += Math.abs(t.qty * t.entry_price);
  }
  const activeInvested = openCost > 0 ? openCost : null;
  const investedCapital = openCost + closedCost > 0 ? openCost + closedCost : null;
  const pnl = equity !== null ? equity - STARTING_CAPITAL : null;
  // Prefer broker equity P&L (realized + unrealized) so transient DB/broker sync lag can never produce a bogus negative %
  const netInvestedPnl = pnl ?? (unrealizedPnl !== null ? unrealizedPnl + (stats?.realizedPnl ?? 0) : null);
  const returnOnInvestedPct = investedCapital && netInvestedPnl !== null ? (netInvestedPnl / investedCapital) * 100 : null;
  const activeReturnPct = activeInvested && unrealizedPnl !== null ? (unrealizedPnl / activeInvested) * 100 : null;

  const totalReturnPct = equity !== null ? (equity / STARTING_CAPITAL - 1) * 100 : null;
  // Compare only from the moment money first went in. Before that the account is all cash, and "beating SPY" would
  // just mean SPY fell while we held cash, which is not a result.
  const investedFrom = await firstEntryTime().catch(() => null);
  let comparePct: number | null = null, spyReturnPct: number | null = null;
  if (investedFrom && equity !== null) {
    const base = await equityAt(investedFrom);
    const totalWindowPct = base ? (equity / base - 1) * 100 : null;
    // Compare invested capital return (excluding idle cash) against SPY so cash drag doesn't distort alpha.
    comparePct = returnOnInvestedPct ?? totalWindowPct;
    spyReturnPct = await getSpyReturnPct(investedFrom).catch(() => null);
  }
  const rules = await getRules().catch(() => null);
  const lastRun = (await getRuns(1).catch(() => []))[0] ?? null;

  const start = env.pilotStart(), end = env.pilotEnd(), today = nyDate();
  const dailyBars = computeDailyRealized(tradeList);
  const todayBar = dailyBars.find(b => b.date === today);
  const todayRealizedPnl = todayBar?.pnl ?? 0;
  const todayClosedCount = todayBar?.trades ?? 0;
  const dailyPnl = equity !== null && lastEquity !== null ? Math.round((equity - lastEquity) * 100) / 100 : (todayClosedCount > 0 ? todayRealizedPnl : null);
  const dailyReturnPct = dailyPnl !== null && lastEquity && lastEquity > 0 ? (dailyPnl / lastEquity) * 100 : null;

  return {
    equity, cash, positionsValue, cashPct: equity && cash !== null ? (cash / equity) * 100 : null, equitySource,
    totalReturnPct, pnl,
    dailyPnl, dailyReturnPct, todayRealizedPnl, todayClosedCount,
    investedCapital, activeInvested, unrealizedPnl, returnOnInvestedPct, activeReturnPct,
    investedFrom, comparePct, spyReturnPct,
    alphaPct: comparePct !== null && spyReturnPct !== null ? comparePct - spyReturnPct : null,
    openPositions, stats, rules, lastRun,
    pilot: { start, end, today, live: tradingLive(today), phase: today < start ? "before" : "during" },
    warnings,
  };
}

/** When the first trade was entered (ISO), or null if nothing has been bought yet. */
export async function firstEntryTime(): Promise<string | null> {
  const r = await one<{ t: unknown }>("SELECT min(entry_at) AS t FROM trades WHERE entry_at IS NOT NULL");
  return r?.t ? iso(r.t) : null;
}

/** Account equity at or just before `at` (our snapshots); the starting capital if there is none. */
async function equityAt(at: string): Promise<number | null> {
  const r = await one<{ equity: number }>("SELECT equity FROM equity_snapshots WHERE taken_at <= $1::timestamptz ORDER BY taken_at DESC LIMIT 1", [at]);
  return r ? Number(r.equity) : STARTING_CAPITAL;
}

/** SPY % change from `since` (ISO time) to now: our snapshot prices first, else Alpaca daily bars. Null if unknown. */
export async function getSpyReturnPct(since: string): Promise<number | null> {
  try {
    const r = await q(
      `SELECT (SELECT spy_price FROM equity_snapshots WHERE spy_price IS NOT NULL AND taken_at >= $1::timestamptz ORDER BY taken_at ASC LIMIT 1) AS first,
              (SELECT spy_price FROM equity_snapshots WHERE spy_price IS NOT NULL ORDER BY taken_at DESC LIMIT 1) AS last`, [since]);
    const f = num(r[0]?.first), l = num(r[0]?.last);
    if (f && l) return (l / f - 1) * 100;
  } catch { /* fall through */ }
  const day = nyDate(new Date(since));
  const from = new Date(new Date(day + "T00:00:00Z").getTime() - 7 * 864e5).toISOString().slice(0, 10);
  const bars = (await alpaca.dailyBars("SPY", from)).bars ?? [];
  const before = bars.filter(b => b.t.slice(0, 10) < day);
  const base = before.length ? before[before.length - 1].c : bars.find(b => b.t.slice(0, 10) >= day)?.o;
  if (!base) return null;
  const last = await alpaca.latestTrade("SPY").catch(() => bars[bars.length - 1]?.c);
  return last ? (last / base - 1) * 100 : null;
}

// ---------------------------------------------------------------- costs
export type DailyCost = { date: string; calls: number; input_tokens: number; output_tokens: number; cost_usd: number; models: string };

export async function getDailyCosts(): Promise<DailyCost[]> {
  const rows = await q(
    `SELECT to_char((created_at AT TIME ZONE 'America/New_York')::date, 'YYYY-MM-DD') AS date,
            count(*)::int AS calls, COALESCE(sum(input_tokens),0)::float8 AS input_tokens,
            COALESCE(sum(output_tokens),0)::float8 AS output_tokens, COALESCE(sum(cost_usd),0)::float8 AS cost_usd,
            string_agg(DISTINCT model, ', ') AS models
       FROM ai_usage GROUP BY 1 ORDER BY 1 DESC`);
  return rows.map(r => ({
    date: String(r.date), calls: num(r.calls) ?? 0, input_tokens: num(r.input_tokens) ?? 0, output_tokens: num(r.output_tokens) ?? 0,
    cost_usd: num(r.cost_usd) ?? 0, models: String(r.models ?? ""),
  }));
}

// ---------------------------------------------------------------- sources & trust
export type Source = { key: string; name: string; kind: string; trust: number; trades: number; wins: number; cum_alpha: number; updated_at: string | null };
export type TrustChange = { id: number; source_key: string; trade_id: number | null; old_trust: number | null; new_trust: number | null; alpha: number | null; created_at: string | null };

export async function getSources(): Promise<Source[]> {
  const rows = await q("SELECT key, name, kind, trust, trades, wins, cum_alpha, updated_at FROM sources ORDER BY trust DESC, key");
  return rows.map(r => ({
    key: String(r.key), name: String(r.name), kind: String(r.kind), trust: num(r.trust) ?? 0, trades: num(r.trades) ?? 0,
    wins: num(r.wins) ?? 0, cum_alpha: num(r.cum_alpha) ?? 0, updated_at: iso(r.updated_at),
  }));
}

export async function getTrustHistory(limit = 200): Promise<TrustChange[]> {
  const rows = await q("SELECT id, source_key, trade_id, old_trust, new_trust, alpha, created_at FROM trust_history ORDER BY created_at DESC, id DESC LIMIT $1", [limit]);
  return rows.map(r => ({
    id: Number(r.id), source_key: String(r.source_key), trade_id: num(r.trade_id), old_trust: num(r.old_trust),
    new_trust: num(r.new_trust), alpha: num(r.alpha), created_at: iso(r.created_at),
  }));
}

// ---------------------------------------------------------------- rules / emails / runs
export type RuleChange = { id: number; email_id: number | null; summary: string; before: unknown; after: unknown; created_at: string | null };
export async function getRuleChanges(limit = 100): Promise<RuleChange[]> {
  const rows = await q("SELECT id, email_id, summary, before, after, created_at FROM rule_changes ORDER BY created_at DESC, id DESC LIMIT $1", [limit]);
  return rows.map(r => ({ id: Number(r.id), email_id: num(r.email_id), summary: String(r.summary), before: r.before, after: r.after, created_at: iso(r.created_at) }));
}
export { getRules };

export type EmailRow = {
  id: number; direction: string; from_addr: string | null; to_addr: string | null; subject: string | null; body: string | null;
  authenticated: boolean | null; classification: string | null; action_taken: string | null; received_at: string | null;
};
export async function getEmails(limit = 100): Promise<EmailRow[]> {
  const rows = await q(
    "SELECT id, direction, from_addr, to_addr, subject, body, authenticated, classification, action_taken, received_at FROM emails WHERE classification IS DISTINCT FROM 'ignored' ORDER BY received_at DESC, id DESC LIMIT $1", [limit]);
  return rows.map(r => ({
    id: Number(r.id), direction: String(r.direction), from_addr: str(r.from_addr), to_addr: str(r.to_addr), subject: str(r.subject),
    body: str(r.body), authenticated: r.authenticated === null || r.authenticated === undefined ? null : Boolean(r.authenticated),
    classification: str(r.classification), action_taken: str(r.action_taken), received_at: iso(r.received_at),
  }));
}

export type RunRow = {
  id: number; kind: string; started_at: string | null; finished_at: string | null; status: string; dry_run: boolean;
  error: string | null; log_count: number; last_msg: string | null;
};
export async function getRuns(limit = 100): Promise<RunRow[]> {
  const rows = await q(
    `SELECT id, kind, started_at, finished_at, status, dry_run, error,
            jsonb_array_length(log) AS log_count, log->(jsonb_array_length(log)-1)->>'msg' AS last_msg
       FROM runs ORDER BY started_at DESC, id DESC LIMIT $1`, [limit]);
  return rows.map(r => ({
    id: Number(r.id), kind: String(r.kind), started_at: iso(r.started_at), finished_at: iso(r.finished_at), status: String(r.status),
    dry_run: Boolean(r.dry_run), error: str(r.error), log_count: num(r.log_count) ?? 0, last_msg: str(r.last_msg),
  }));
}

// ---------------------------------------------------------------- families
export type Family = { id: number; name: string; contact: string; share_pct: number };
export type FamilyWithdrawal = { id: number; family_id: number; amount: number; note: string; equity_at_request: number | null; created_at: string | null };

export async function getFamilies(): Promise<Family[]> {
  const rows = await q("SELECT id, name, contact, share_pct FROM families ORDER BY id");
  return rows.map(r => ({ id: Number(r.id), name: String(r.name), contact: String(r.contact), share_pct: num(r.share_pct) ?? 0 }));
}

export async function getFamily(id: number): Promise<Family | null> {
  if (!Number.isInteger(id) || id < 1) return null;
  const rows = await q("SELECT id, name, contact, share_pct FROM families WHERE id = $1", [id]);
  const r = rows[0];
  return r ? { id: Number(r.id), name: String(r.name), contact: String(r.contact), share_pct: num(r.share_pct) ?? 0 } : null;
}

export async function getFamilyWithdrawals(familyId?: number): Promise<FamilyWithdrawal[]> {
  const rows = familyId
    ? await q("SELECT id, family_id, amount, note, equity_at_request, created_at FROM family_withdrawals WHERE family_id = $1 ORDER BY created_at DESC, id DESC", [familyId])
    : await q("SELECT id, family_id, amount, note, equity_at_request, created_at FROM family_withdrawals ORDER BY created_at DESC, id DESC");
  return rows.map(r => ({
    id: Number(r.id),
    family_id: Number(r.family_id),
    amount: num(r.amount) ?? 0,
    note: String(r.note ?? ""),
    equity_at_request: num(r.equity_at_request),
    created_at: iso(r.created_at),
  }));
}
