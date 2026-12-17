// Read models + plain-language insight generation for the Overview, Owner and Family pages.
// Everything here is read-only and never throws: each loader is wrapped in `safe()`.
import { q } from "./db";
import { alpaca, type Position } from "./alpaca";
import { cached } from "./cache";
import { env, nyDate } from "./config";
import {
  getEquitySeries, getOverview, getRuleChanges, getSources, getTrades, getTrustHistory, safe,
  STARTING_CAPITAL, TARGET_TRADES, type EquitySeries, type Overview, type RuleChange, type Source, type Trade, type TrustChange,
} from "./metrics";

export type Tone = "pos" | "neg" | "warn" | "info" | "accent" | "muted" | "";

/** One generated insight: optional bold lead, sentence, optional link. */
export type InsightItem = { key: string; tone: Tone; icon: string; lead?: string; text: string; href?: string; cta?: string; priority: number };

// ---------------------------------------------------------------- small helpers
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const usd0 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sp = (n: number, d = 1) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(d)}%`;
const sm = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${usd0.format(Math.abs(n))}`;
const smc = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${usd2.format(Math.abs(n))}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const dayLabel = (ymd: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${ymd}T12:00:00Z`));
const listSymbols = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** Shorten a catalyst sentence for tables and insights. */
export function shortText(s: string | null | undefined, max = 72): string {
  const t = (s ?? "").replace(/\s+/g, " ").trim().replace(/\.$/, "");
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max - 12)).replace(/[,;:\s]+$/, "")}…`;
}

const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const isWeekday = (ymd: string) => { const d = new Date(`${ymd}T12:00:00Z`).getUTCDay(); return d >= 1 && d <= 5; };
/** Weekdays in [from, to] inclusive. */
function weekdaysBetween(from: string, to: string): number {
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) if (isWeekday(d)) n++;
  return n;
}

// ---------------------------------------------------------------- pilot calendar
export type PilotClock = {
  today: string; start: string; end: string; phase: "before" | "during" | "after";
  totalDays: number; dayNumber: number | null; tradingDaysLeft: number; daysUntilStart: number;
};
export function pilotClock(now = new Date()): PilotClock {
  const today = nyDate(now), start = env.pilotStart(), end = env.pilotEnd();
  const phase = today < start ? "before" : today > end ? "after" : "during";
  const totalDays = weekdaysBetween(start, end);
  // Today still counts as a trading day until the exit run (19:30 UTC) has passed.
  const afterExit = now.getUTCHours() * 60 + now.getUTCMinutes() > 19 * 60 + 45;
  const from = phase === "before" ? start : afterExit ? addDays(today, 1) : today;
  return {
    today, start, end, phase, totalDays,
    dayNumber: phase === "during" ? weekdaysBetween(start, today) : null,
    tradingDaysLeft: phase === "after" ? 0 : weekdaysBetween(from, end),
    daysUntilStart: phase === "before" ? Math.round((Date.parse(`${start}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 864e5) : 0,
  };
}

// ---------------------------------------------------------------- schedule
export type ScheduledRun = { kind: string; label: string; what: string; at: string };
const SCHEDULE = [
  { kind: "morning", label: "Morning run", what: "Inbox, sync & daily report (buys wait until 10:30 NY)", h: 11, m: 0 },
  { kind: "midday", label: "Midday run", what: "1h after open — fresh news check, may buy", h: 15, m: 30 },
  { kind: "afternoon", label: "Afternoon run", what: "Inbox, then fresh news check, may buy", h: 17, m: 0 },
  { kind: "exit", label: "Exit run", what: "Sells positions that are due", h: 19, m: 30 },
];
/** Next scheduled cron runs (Mon–Fri UTC, from vercel.json). */
export function nextRuns(n = 3, now = new Date()): ScheduledRun[] {
  const out: ScheduledRun[] = [];
  for (let i = 0; i < 10 && out.length < n; i++) {
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + i));
    const dow = day.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    for (const s of SCHEDULE) {
      const at = new Date(day.getTime() + (s.h * 60 + s.m) * 60000);
      if (at > now && out.length < n) out.push({ kind: s.kind, label: s.label, what: s.what, at: at.toISOString() });
    }
  }
  return out;
}

// ---------------------------------------------------------------- dry-run ideas & latest runs
export type DryIdea = {
  id: number; symbol: string; company: string | null; catalyst: string; score: number | null;
  qty: number | null; price: number | null; amount: number | null; sellBy: string | null; created_at: string | null;
};
export type CycleDay = {
  day: string;                 // NY date of the latest day with morning/midday runs
  runs: number; dryRuns: number; newsReviewed: number; candidates: number;
  ideas: DryIdea[];            // decisions with action='skip' AND skip_reason='dry_run'
  quietReason: string | null;  // latest run's "no trade" reason
  lastRunAt: string | null; lastRunKind: string | null; lastRunStatus: string | null;
};

function parseIdea(r: Record<string, unknown>): DryIdea {
  const reason = String(r.reason ?? "");
  const qty = num(reason.match(/^Bought\s+([\d.]+)\s/)?.[1]);
  const price = num(reason.match(/at ~\$([\d,.]+)/)?.[1]?.replace(/,/g, ""));
  const amount = num(reason.match(/\(~\$([\d,.]+),/)?.[1]?.replace(/,/g, "")) ?? (qty && price ? qty * price : null);
  const catalyst = reason.match(/news event:\s*(.+?)\.\s+Thesis:/)?.[1] ?? reason.match(/news event:\s*([^.]+)/)?.[1] ?? reason.slice(0, 140);
  return {
    id: Number(r.id), symbol: String(r.symbol), company: reason.match(/^Bought\s+\S+\s+\S+\s+\(([^)]+)\)/)?.[1] ?? null,
    catalyst: catalyst.trim(), score: num(r.score), qty, price, amount,
    sellBy: reason.match(/sold by (\d{4}-\d{2}-\d{2})/)?.[1] ?? null,
    created_at: r.created_at ? new Date(String(r.created_at)).toISOString() : null,
  };
}

type LogEntry = { msg?: string; data?: { noTradeReason?: string | null } | unknown };

export async function getLatestCycleDay(): Promise<CycleDay | null> {
  const runs = await q(
    `WITH d AS (SELECT max((started_at AT TIME ZONE 'America/New_York')::date) AS day FROM runs WHERE kind IN ('morning','midday','afternoon'))
     SELECT r.id, r.kind, r.started_at, r.status, r.dry_run, r.log, to_char(d.day, 'YYYY-MM-DD') AS day
       FROM runs r, d
      WHERE r.kind IN ('morning','midday','afternoon') AND (r.started_at AT TIME ZONE 'America/New_York')::date = d.day
      ORDER BY r.started_at ASC`);
  if (!runs.length) return null;
  let newsReviewed = 0, candidates = 0, quietReason: string | null = null;
  for (const r of runs) {
    const log = (Array.isArray(r.log) ? r.log : []) as LogEntry[];
    let reason: string | null = null;
    for (const e of log) {
      const m = String(e.msg ?? "").match(/analysis:\s*(\d+)\s+news items\D+(\d+)\s+candidates?/);
      if (m) { newsReviewed += Number(m[1]); candidates += Number(m[2]); }
      const d = e.data as { noTradeReason?: string | null } | undefined;
      if (d && typeof d === "object" && d.noTradeReason) reason = String(d.noTradeReason);
      if (/^(Trading paused|Market closed)/.test(String(e.msg ?? ""))) reason = String(e.msg);
    }
    quietReason = reason; // keep the latest run's reason only
  }
  const ids = runs.map(r => Number(r.id));
  const dec = await q(
    `SELECT id, symbol, score, reason, created_at FROM decisions
      WHERE run_id = ANY($1::int[]) AND action = 'skip' AND skip_reason = 'dry_run' ORDER BY score DESC NULLS LAST, id`, [ids]);
  const last = runs[runs.length - 1];
  return {
    day: String(runs[0].day), runs: runs.length, dryRuns: runs.filter(r => r.dry_run).length, newsReviewed, candidates,
    ideas: dec.map(parseIdea), quietReason,
    lastRunAt: last.started_at ? new Date(String(last.started_at)).toISOString() : null,
    lastRunKind: String(last.kind), lastRunStatus: String(last.status),
  };
}

/** Dry-run ideas over the last `days` days (for the family "this week" view). */
export async function getRecentDryIdeas(days = 7): Promise<DryIdea[]> {
  const rows = await q(
    `SELECT id, symbol, score, reason, created_at FROM decisions
      WHERE action = 'skip' AND skip_reason = 'dry_run' AND created_at > now() - ($1::int * interval '1 day')
      ORDER BY created_at DESC LIMIT 10`, [days]);
  return rows.map(parseIdea);
}

export type LastRun = { kind: string; status: string; dry_run: boolean; started_at: string | null };
export type AiCost = { total: number; calls: number; today: number };
async function getAiCost(): Promise<AiCost> {
  const r = await q(
    `SELECT COALESCE(sum(cost_usd),0)::float8 AS total, count(*)::int AS calls,
            COALESCE(sum(cost_usd) FILTER (WHERE (created_at AT TIME ZONE 'America/New_York')::date = (now() AT TIME ZONE 'America/New_York')::date),0)::float8 AS today
       FROM ai_usage`);
  return { total: num(r[0]?.total) ?? 0, calls: num(r[0]?.calls) ?? 0, today: num(r[0]?.today) ?? 0 };
}

// ---------------------------------------------------------------- positions
export type OpenRow = {
  tradeId: number | null; symbol: string; status: string; catalyst: string; qty: number | null; entry: number | null;
  current: number | null; marketValue: number | null; pnl: number | null; pnlPct: number | null; weightPct: number | null;
  sellBy: string | null; stop: number | null; target: number | null;
};

function openRows(trades: Trade[], positions: Position[] | null, equity: number | null): OpenRow[] {
  const bySym = new Map((positions ?? []).map(p => [p.symbol, p]));
  const rows: OpenRow[] = trades.filter(t => t.status === "open" || t.status === "pending").map(t => {
    const p = bySym.get(t.symbol);
    bySym.delete(t.symbol);
    const mv = num(p?.market_value) ?? (t.entry_price !== null ? t.entry_price * t.qty : null);
    return {
      tradeId: t.id, symbol: t.symbol, status: t.status, catalyst: t.catalyst, qty: num(p?.qty) ?? t.qty,
      entry: num(p?.avg_entry_price) ?? t.entry_price, current: num(p?.current_price), marketValue: mv,
      pnl: num(p?.unrealized_pl), pnlPct: p ? (num(p.unrealized_plpc) ?? 0) * 100 : null,
      weightPct: mv !== null && equity ? (mv / equity) * 100 : null,
      sellBy: t.deadline_date, stop: t.stop_price, target: t.take_profit_price,
    };
  });
  // Broker positions with no matching trade row (shouldn't happen, but never hide money).
  for (const p of bySym.values()) {
    const mv = num(p.market_value);
    rows.push({
      tradeId: null, symbol: p.symbol, status: "open", catalyst: "", qty: num(p.qty), entry: num(p.avg_entry_price), current: num(p.current_price),
      marketValue: mv, pnl: num(p.unrealized_pl), pnlPct: (num(p.unrealized_plpc) ?? 0) * 100, weightPct: mv !== null && equity ? (mv / equity) * 100 : null,
      sellBy: null, stop: null, target: null,
    });
  }
  return rows.sort((a, b) => (a.sellBy ?? "9999").localeCompare(b.sellBy ?? "9999") || a.symbol.localeCompare(b.symbol));
}

// ---------------------------------------------------------------- dashboard bundle
export type Dashboard = {
  overview: Overview | null;
  trades: Trade[];
  tradesError: string | null;
  series: EquitySeries | null;
  open: OpenRow[];
  cycle: CycleDay | null;
  ruleChanges: RuleChange[];
  trust: (TrustChange & { name: string })[];
  cost: AiCost | null;
  clock: PilotClock;
  lastRun: LastRun | null;
  errors: string[];
};

export async function getDashboard(): Promise<Dashboard> {
  return cached("dashboard:main", 60_000, async () => {
    const trades = await safe(() => getTrades());
    const [ov, series, positions, cycle, changes, trust, sources, cost] = await Promise.all([
      safe(() => getOverview(trades.data)), safe(() => getEquitySeries()), safe(() => alpaca.positions()), safe(() => getLatestCycleDay()),
      safe(() => getRuleChanges(10)), safe(() => getTrustHistory(10)), safe(() => getSources()), safe(() => getAiCost()),
    ]);
    const names = new Map((sources.data ?? []).map((s: Source) => [s.key, s.name]));
    const o = ov.data;
    const lr = o?.lastRun;
    return {
      overview: o, trades: trades.data ?? [], tradesError: trades.error, series: series.data,
      open: openRows(trades.data ?? [], positions.data, o?.equity ?? null),
      cycle: cycle.data, ruleChanges: changes.data ?? [],
      trust: (trust.data ?? []).map(t => ({ ...t, name: names.get(t.source_key) ?? t.source_key })),
      cost: cost.data, clock: pilotClock(),
      lastRun: lr ? { kind: lr.kind, status: lr.status, dry_run: lr.dry_run, started_at: lr.started_at } : null,
      errors: [trades.error, ov.error, series.error].filter((e): e is string => !!e),
    };
  });
}

// ---------------------------------------------------------------- sentences
/** One-line status for the page header. */
export function statusSentence(d: Dashboard): string {
  const { clock } = d;
  const paused = d.overview?.rules?.params.tradingPaused;
  const held = d.overview?.stats?.open ?? d.open.filter(x => x.status === "open").length;
  const queued = d.overview?.stats?.pending ?? d.open.filter(x => x.status === "pending").length;
  const closed = d.overview?.stats?.closed ?? 0;
  let s: string;
  if (paused) s = "New trading is paused by the investment head; open positions are still managed.";
  else if (clock.phase === "before")
    s = `Dry run — the pilot starts ${dayLabel(clock.start)}${clock.daysUntilStart > 0 ? ` (in ${plural(clock.daysUntilStart, "day")})` : ""}. The system runs on schedule but places no orders.`;
  else if (clock.phase === "after") s = `The pilot finished on ${dayLabel(clock.end)}.`;
  else s = `Trading day ${clock.dayNumber} of ${clock.totalDays} · ${queued} queued · ${held} held · ${closed} closed · ${plural(clock.tradingDaysLeft, "trading day")} left.`;
  if (!d.overview && !d.trades.length) s = "Live data isn't connected yet — numbers will appear once the database and broker are reachable.";
  return s;
}

/** Plain verdict vs the market, for the owner page. */
export function verdict(d: Dashboard): { text: string; tone: Tone } {
  const o = d.overview;
  if (d.clock.phase === "before") return { text: `Not started — trading begins ${dayLabel(d.clock.start)}.`, tone: "" };
  if (o?.investedFrom == null) return { text: "Nothing invested yet, so there is nothing to compare with the market.", tone: "" };
  if (o?.alphaPct === null || o?.alphaPct === undefined) return { text: "Too early to compare with the market.", tone: "" };
  const a = o.alphaPct;
  if (Math.abs(a) < 0.05) return { text: "Level with the market so far.", tone: "" };
  return a > 0
    ? { text: `Ahead of the market by ${Math.abs(a).toFixed(1)}%.`, tone: "pos" }
    : { text: `Behind the market by ${Math.abs(a).toFixed(1)}%.`, tone: "neg" };
}

export function largestPosition(d: Dashboard): OpenRow | null {
  return d.open.filter(r => r.weightPct !== null).sort((a, b) => (b.weightPct ?? 0) - (a.weightPct ?? 0))[0] ?? null;
}

/** 4–6 generated insight sentences, most important first. */
export function buildInsights(d: Dashboard, max = 6): InsightItem[] {
  const out: InsightItem[] = [];
  const o = d.overview, s = o?.stats, { clock } = d;
  const p = o?.rules?.params;

  // Trading paused — the most important thing to know.
  if (p?.tradingPaused) out.push({ key: "paused", priority: 100, tone: "warn", icon: "⏸", lead: "Trading is paused.", text: "No new positions will be opened until the pause is lifted; exits still run.", href: "/strategy", cta: "Strategy" });

  // Performance vs SPY (apples-to-apples on invested capital, excluding idle cash)
  if (o?.comparePct != null && o.spyReturnPct != null && o.alphaPct != null) {
    const a = o.alphaPct;
    out.push({
      key: "perf", priority: 90, tone: a >= 0 ? "pos" : "neg", icon: a >= 0 ? "▲" : "▼",
      lead: a >= 0 ? `Beating the market by ${Math.abs(a).toFixed(2)}%.` : `Trailing the market by ${Math.abs(a).toFixed(2)}%.`,
      text: `On invested capital since our first trade, your trades are ${sp(o.comparePct, 2)} against ${sp(o.spyReturnPct, 2)} for the S&P 500 (SPY). Idle cash is excluded.`,
    });
  }

  // Positions that must be sold today
  const dueToday = d.open.filter(r => r.sellBy && r.sellBy <= clock.today);
  if (dueToday.length) {
    out.push({
      key: "due", priority: 85, tone: "warn", icon: "⏰", lead: `${plural(dueToday.length, "position")} must be sold today:`,
      text: `${listSymbols(dueToday.map(r => r.symbol))} hit the ${p?.maxHoldTradingDays ?? 3}-day holding limit; the exit run sells them at 14:30 NY.`,
      href: dueToday.length === 1 && dueToday[0].tradeId ? `/trades/${dueToday[0].tradeId}` : "/trades", cta: "View",
    });
  }

  // Pace toward 20 completed trades
  if (s && clock.phase !== "before") {
    const remaining = Math.max(0, TARGET_TRADES - s.closed);
    const inFlight = s.open + s.pending;
    if (remaining === 0) out.push({ key: "pace", priority: 60, tone: "pos", icon: "✓", lead: `Target reached:`, text: `${s.closed} trades completed (goal ${TARGET_TRADES}).` });
    else if (clock.tradingDaysLeft > 0) {
      const perDay = (remaining - inFlight) / clock.tradingDaysLeft;
      const behind = perDay > (p?.maxNewTradesPerRun ?? 4); // more than one full run's worth per day
      out.push({
        key: "pace", priority: behind ? 80 : 55, tone: behind ? "warn" : "info", icon: "◔",
        lead: `${s.closed} of ${TARGET_TRADES} trades completed.`,
        text: `${inFlight ? `${inFlight} more in progress; ` : ""}${perDay > 0 ? `about ${Math.ceil(perDay)} new trade${Math.ceil(perDay) === 1 ? "" : "s"} a day needed over the ${plural(clock.tradingDaysLeft, "trading day")} left.` : "enough positions in flight to reach the target."}`,
        href: "/trades", cta: "Trades",
      });
    } else out.push({ key: "pace", priority: 55, tone: "warn", icon: "◔", lead: `${s.closed} of ${TARGET_TRADES} trades completed.`, text: "No trading days left in the pilot." });
  } else if (clock.phase === "before") {
    out.push({
      key: "pace", priority: 40, tone: "info", icon: "◔", lead: `Goal: ${TARGET_TRADES} completed trades in ${clock.totalDays} days.`,
      text: `That is about ${Math.ceil(TARGET_TRADES / Math.max(1, clock.totalDays))} a day, each held at most ${p?.maxHoldTradingDays ?? 3} trading days.`,
    });
  }

  // Best / worst closed trade
  if (s?.best && s.best.pnl !== null) {
    const b = s.best;
    const label = (b.pnl ?? 0) > 0 ? "Best trade" : "Latest closed trade";
    out.push({
      key: "best", priority: 65, tone: (b.pnl ?? 0) >= 0 ? "pos" : "neg", icon: "★",
      lead: `${label}: ${b.symbol} ${sm(b.pnl ?? 0)}${b.return_pct !== null ? ` (${sp(b.return_pct)})` : ""}.`,
      text: `Bought on “${shortText(b.catalyst, 60)}”.`, href: `/trades/${b.id}`, cta: "Details",
    });
  }
  if (s?.worst && s.worst.pnl !== null && (s.worst.pnl ?? 0) < 0) {
    const w = s.worst;
    out.push({
      key: "worst", priority: 62, tone: "neg", icon: "▾",
      lead: `Worst trade: ${w.symbol} ${sm(w.pnl ?? 0)}${w.return_pct !== null ? ` (${sp(w.return_pct)})` : ""}.`,
      text: w.lesson ? `Lesson: ${shortText(w.lesson, 90)}` : `Closed: ${w.exit_reason?.replace(/_/g, " ") ?? "—"}.`, href: `/trades/${w.id}`, cta: "Details",
    });
  }

  // Dry-run summary (before the pilot, or when the latest runs were dry)
  const c = d.cycle;
  if (c && (clock.phase === "before" || c.dryRuns > 0)) {
    const when = c.day === clock.today ? "In today's dry runs" : `In the dry runs on ${dayLabel(c.day)}`;
    const top = c.ideas[0];
    const ideaText = c.ideas.length
      ? ` and would have bought ${plural(c.ideas.length, "stock")}: ${top.symbol} (${shortText(top.catalyst, 64)})${c.ideas.length > 1 ? ` and ${c.ideas.length - 1} more` : ""}.`
      : " and found nothing worth buying.";
    out.push({
      key: "dry", priority: 75, tone: "info", icon: "◇", lead: `${when} the AI reviewed ${c.newsReviewed} news items`,
      text: `${ideaText.trim()} No orders were placed.`, href: "/trades?status=ideas", cta: "Ideas",
    });
  }

  // Quiet-day reason — only show when ZERO trades were actually placed on that day
  const tradesOnCycleDay = c
    ? d.trades.filter(t => t.status !== "cancelled" && nyDate(new Date(t.entry_at ?? t.created_at ?? 0)) === c.day).length
    : 0;
  if (c?.quietReason && tradesOnCycleDay === 0) {
    out.push({
      key: "quiet", priority: 58, tone: "", icon: "◌", lead: c.day === clock.today ? "Why no trade today:" : `Why no trade on ${dayLabel(c.day)}:`,
      text: shortText(c.quietReason, 150), href: "/activity", cta: "Activity",
    });
  }

  // Rule change / intervention in the last 24h
  const recentChange = d.ruleChanges.find(r => r.created_at && Date.now() - Date.parse(r.created_at) < 24 * 3600e3);
  if (recentChange) out.push({ key: "rule", priority: 82, tone: "warn", icon: "✎", lead: "Rule change in the last 24h:", text: shortText(recentChange.summary, 140), href: "/strategy", cta: "Strategy" });

  // Source whose trust moved most recently
  const t = d.trust.find(x => x.old_trust !== null && x.new_trust !== null);
  if (t && t.old_trust !== null && t.new_trust !== null) {
    const up = t.new_trust >= t.old_trust;
    out.push({
      key: "trust", priority: 50, tone: up ? "pos" : "warn", icon: up ? "↑" : "↓",
      lead: `Trust in ${t.name} ${up ? "rose" : "fell"} ${t.old_trust.toFixed(2)} → ${t.new_trust.toFixed(2)}`,
      text: t.alpha !== null ? `after a trade that ${t.alpha >= 0 ? "beat" : "lagged"} SPY by ${Math.abs(t.alpha).toFixed(1)}%.` : "after its latest trade closed.",
      href: "/sources", cta: "Sources",
    });
  }

  // Cash below the floor
  if (o?.cashPct != null && p && o.cashPct < p.minCashPct) {
    out.push({ key: "cash", priority: 78, tone: "warn", icon: "!", lead: `Cash is ${o.cashPct.toFixed(1)}%`, text: `— below the ${p.minCashPct}% floor; no new buys until it recovers.`, href: "/strategy", cta: "Rules" });
  }

  // Account readiness before the pilot
  if (clock.phase === "before" && o?.equity != null) {
    out.push({
      key: "ready", priority: 35, tone: "pos", icon: "✓", lead: "Paper account ready:",
      text: `${usd0.format(o.equity)} with ${o.cashPct != null ? `${o.cashPct.toFixed(0)}% in cash` : "cash available"} and ${plural(o.openPositions ?? 0, "open position")}.`,
    });
  }

  // AI cost to date
  if (d.cost && d.cost.calls > 0) {
    out.push({
      key: "cost", priority: 30, tone: "", icon: "$", lead: `AI cost to date: ${usd2.format(d.cost.total)}`,
      text: `across ${plural(d.cost.calls, "model call")}${d.cost.today > 0 ? ` (${usd2.format(d.cost.today)} today)` : ""}.`, href: "/costs", cta: "Costs",
    });
  }

  if (!out.length) {
    out.push({ key: "empty", priority: 0, tone: "", icon: "◌", lead: "Nothing to report yet.", text: "Insights appear after the first scheduled run records news, decisions or trades." });
  }
  return out.sort((a, b) => b.priority - a.priority).slice(0, max);
}

// ---------------------------------------------------------------- family stories
export type Story = { key: string; title: string; when: string | null; body: string; result: string | null; tone: Tone };

const nyDay = (iso: string | null) =>
  iso ? new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", weekday: "long", day: "numeric", month: "short" }).format(new Date(iso)) : null;
const EXIT_PLAIN: Record<string, string> = {
  deadline: "because our 3-day holding limit was reached", stop_loss: "when its safety stop was triggered to limit the loss",
  take_profit: "after it reached its profit target", news: "because new news changed the picture",
  rule_change: "after the investment head changed the rules", pilot_end: "at the end of the pilot",
};

/** Plain-language trade stories (no jargon) for the family view. `k` = family share (0..1). */
export function familyStories(trades: Trade[], ideas: DryIdea[], k: number, days = 7): Story[] {
  const since = Date.now() - days * 864e5;
  const recent = trades.filter(t => t.status !== "cancelled" && Date.parse(t.entry_at ?? t.created_at ?? "") >= since);
  const stories: Story[] = recent.map(t => {
    const news = shortText(t.catalyst, 110).replace(/^[A-Z](?=[a-z])/, c => c.toLowerCase());
    if (t.status === "closed") {
      const yours = t.pnl !== null ? t.pnl * k : null;
      return {
        key: `t${t.id}`, title: `${t.symbol}: bought and sold`, when: nyDay(t.exit_at ?? t.entry_at),
        body: `We bought ${t.symbol} after the news that ${news}. We sold it ${EXIT_PLAIN[t.exit_reason ?? ""] ?? "as planned"}.`,
        result: yours !== null ? `${yours >= 0 ? "Gain" : "Loss"} for your family: ${smc(yours)}` : null,
        tone: yours === null ? "" : yours >= 0 ? "pos" : "neg",
      };
    }
    return {
      key: `t${t.id}`, title: t.status === "pending" ? `${t.symbol}: queued for market open` : `${t.symbol}: held`, when: nyDay(t.entry_at ?? t.created_at),
      body: t.status === "pending"
        ? `A buy order for ${t.symbol} is queued for the next US market open (not filled yet) after the news that ${news}. Once filled, it will be sold within a few days with a safety stop in place.`
        : `We bought ${t.symbol} after the news that ${news}. It will be sold within a few days at the latest, with a safety stop in place.`,
      result: null, tone: t.status === "pending" ? "warn" : "info",
    };
  });
  if (!stories.length) {
    for (const i of ideas.slice(0, 3)) {
      stories.push({
        key: `d${i.id}`, title: `Practice run: ${i.symbol}`, when: nyDay(i.created_at),
        body: `In a practice run the system would have bought ${i.company ?? i.symbol} after ${shortText(i.catalyst, 110).replace(/^[A-Z](?=[a-z])/, c => c.toLowerCase())}. No money was used — this was a rehearsal before the pilot starts.`,
        result: null, tone: "muted",
      });
    }
  }
  return stories;
}

export { STARTING_CAPITAL, TARGET_TRADES };
