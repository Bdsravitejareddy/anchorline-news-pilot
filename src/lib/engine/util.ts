// Shared helpers for the trading engine. Pure functions here are unit-testable without DB/Alpaca.
import type { RuleParams, Rules } from "../config";
import { env, nyDate } from "../config";
import { alpaca } from "../alpaca";

/**
 * The buy score: trustWeight × trust + (1 − trustWeight) × conviction, with trustWeight 0.5 (so trust × 0.5 +
 * conviction × 0.5). Trust runs 0..2, so a source that keeps being right can push its score above 1; that is what
 * raises the size of its trades (see trancheFor).
 */
export function blendedScore(conviction: number, trust: number, trustWeight: number): number {
  const t = clamp(trust, TRUST_MIN, TRUST_MAX), w = clamp(trustWeight, 0, 1);
  return w * t + (1 - w) * conviction;
}

/**
 * Trade size by score (tranches). Returns how many shares, or dollars of the portfolio, to buy.
 * 0.75-0.85: one share · 0.85-1.0: $500 · 1.0-1.15: $1,000 · 1.15 and above: 10% of the portfolio.
 */
export function trancheFor(score: number, equity: number): { shares?: number; dollars?: number; label: string } {
  if (score < 0.85) return { shares: 1, label: "one share" };
  if (score < 1.0) return { dollars: 500, label: "$500" };
  if (score < 1.15) return { dollars: 1000, label: "$1,000" };
  return { dollars: equity * 0.1, label: "10% of the portfolio" };
}

/** Defaults mirror the seeded rules row; used if a key is ever missing from rules.params. */
export const DEFAULT_PARAMS: RuleParams = {
  maxPositionPct: 10, targetPositionPct: 7, minCashPct: 10, maxOpenPositions: 30,
  maxHoldTradingDays: 3, stopLossPct: 4, takeProfitPct: 8, minScore: 0.75, trustWeight: 0.5, sharesPerTrade: 1,
  maxNewTradesPerRun: 20, allowShort: false, minPrice: 5, blockedSymbols: [], blockedSectors: [],
  tradingPaused: false,
  dailyLossPct: 2, maxDrawdownPct: 8, cooldownDays: 7, minAdvUsd: 5_000_000, maxAtrPct: 5, minSourceWinRate: 0.25,
  baseStakeUsd: 100, stakeTenfoldPerTrust: 0.5,
};

export function effectiveParams(rules: Rules): RuleParams {
  const p = { ...DEFAULT_PARAMS, ...(rules.params || {}) } as RuleParams;
  p.blockedSymbols = (p.blockedSymbols || []).map(s => String(s).trim().toUpperCase()).filter(Boolean);
  p.blockedSectors = (p.blockedSectors || []).map(s => String(s).trim().toLowerCase()).filter(Boolean);
  // Committee hard cap: never hold longer than 3 trading days, never > 10% per name, whatever the rules row says.
  p.maxHoldTradingDays = Math.min(Math.max(0, Math.floor(p.maxHoldTradingDays)), 3);
  p.maxPositionPct = Math.min(p.maxPositionPct, 10);
  return p;
}

export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
export const num = (x: unknown): number | null => {
  if (x === null || x === undefined || x === "") return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
};
export const round2 = (x: number) => Math.round(x * 100) / 100;

export function addDays(date: string, days: number): string {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Decode the handful of HTML entities that survive XML parsing (feeds often double-encode). */
export function decodeEntities(s: string): string {
  let out = s;
  for (let i = 0; i < 2; i++) {
    out = out
      .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
      .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'")
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
  }
  return out;
}
export function stripHtml(s: string): string {
  return decodeEntities(s).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Deadline math (pure). `tradingDays` = sorted YYYY-MM-DD trading days covering entry onward.
 * Entry day counts as day 1; the position must be sold on trading day N = maxHoldTradingDays at the latest.
 * With N=3 and entry Mon → deadline Wed. N<=1 → same day.
 */
export function deadlineFromCalendar(tradingDays: string[], entryDate: string, maxHold: number): string | null {
  const days = tradingDays.filter(d => d >= entryDate).sort();
  if (!days.length) return null;
  const idx = Math.max(0, Math.floor(maxHold) - 1);
  return days[Math.min(idx, days.length - 1)] ?? null;
}

/** Deadline for a position entered on `entryDate` (or the next session if that's not a trading day), clamped to pilot end. */
export async function computeDeadline(entryDate: string, maxHold: number): Promise<string> {
  const cal = await alpaca.calendar(entryDate, addDays(entryDate, 14));
  const d = deadlineFromCalendar(cal.map(c => c.date), entryDate, maxHold) ?? entryDate;
  const end = env.pilotEnd();
  // Clamp to the pilot's last day, but only when we're inside the pilot (dry runs before it keep real math).
  return entryDate <= end && d > end ? end : d;
}

/** Trading days from today (inclusive) through pilot end. */
export async function tradingDaysLeft(today = nyDate()): Promise<number> {
  const end = env.pilotEnd();
  if (today > end) return 0;
  const start = today < env.pilotStart() ? env.pilotStart() : today;
  const cal = await alpaca.calendar(start, end);
  return cal.length;
}

/** Source trust: every source starts at 1 (no track record); learning from closed trades moves it between 0 and 2. */
export const TRUST_MIN = 0;
export const TRUST_MAX = 2;
export const TRUST_START = 1;

/**
 * Dollar stake for a trade, from the trust its news source has earned (pure).
 * $baseStakeUsd at trust 1.0; x10 for every `stakeTenfoldPerTrust` of trust above that, and less below it.
 * With the defaults ($100, 0.5): trust 0.5 -> $10, 1.0 -> $100, 1.25 -> $316, 1.5 -> $1,000, 2.0 -> $10,000 (then capped).
 */
export function stakeFor(trust: number, p: Pick<RuleParams, "baseStakeUsd" | "stakeTenfoldPerTrust">): number {
  const t = clamp(trust, TRUST_MIN, TRUST_MAX);
  return p.baseStakeUsd * Math.pow(10, (t - TRUST_START) / Math.max(0.1, p.stakeTenfoldPerTrust));
}

/**
 * Position sizing (pure). Returns a whole-share qty (0 = no trade, with `why`).
 * - size comes from the score's tranche (trancheFor): one share, $500, $1,000 or 10% of the portfolio
 * - hard cap = maxPositionPct - 1% headroom; budget = cash - minCash - pending buys - already committed this run (no margin, ever)
 * - price padded by 2% because market orders queued pre-open can gap up
 */
export function sizePosition(a: {
  equity: number; cash: number; pendingBuyValue: number; committedThisRun: number; price: number; score: number; params: RuleParams;
}): { qty: number; stake: number; capValue: number; budget: number; tranche: string; why?: string } {
  const p = a.params;
  const tr = trancheFor(a.score, a.equity);
  const capValue = Math.max(0, a.equity * (p.maxPositionPct - 1) / 100);
  const budget = a.cash - a.equity * (p.minCashPct / 100) - a.pendingBuyValue - a.committedThisRun;
  const limit = Math.min(capValue, budget);
  const padded = a.price * 1.02;
  const wanted = tr.shares !== undefined ? tr.shares * a.price : (tr.dollars ?? 0);
  const stake = wanted;
  const base = { stake, capValue, budget, tranche: tr.label };
  if (!(padded > 0)) return { qty: 0, ...base, why: "no price available" };
  if (limit <= 0) return { qty: 0, ...base, why: `insufficient free cash (budget $${budget.toFixed(0)})` };
  if (tr.shares !== undefined) {
    if (padded > limit) return { qty: 0, ...base, why: `one share ($${a.price.toFixed(2)}) would exceed the ${p.maxPositionPct}% cap or the free cash` };
    return { qty: 1, ...base };
  }
  const qty = Math.floor(Math.min(wanted, limit) / padded);
  if (qty < 1) {
    if (padded <= limit) return { qty: 1, ...base };
    return { qty: 0, ...base, why: `one share ($${a.price.toFixed(2)}) would exceed the ${p.maxPositionPct}% cap or the free cash (cap $${capValue.toFixed(0)}, free cash $${budget.toFixed(0)})` };
  }
  return { qty, ...base };
}

/** Lower-case words of an asset name with corporate boilerplate removed (for "is this news about the company" checks). */
export function nameTokens(name: string): string[] {
  const stop = new Set(["inc", "corp", "corporation", "co", "company", "common", "stock", "class", "a", "b", "c", "holdings", "holding",
    "the", "group", "ltd", "limited", "plc", "incorporated", "shares", "ordinary", "american", "depositary", "depository", "receipts",
    "sa", "nv", "ag", "se", "lp", "llc", "trust", "new", "and", "of", "&", "each", "representing", "share", "units", "unit"]);
  return name.toLowerCase().replace(/[^a-z0-9& ]+/g, " ").split(/\s+/).filter(w => w.length >= 3 && !stop.has(w));
}

/** Does any of this text plausibly refer to the company (ticker or leading name word)? */
export function textMentionsCompany(text: string, symbol: string, assetName: string): boolean {
  if (new RegExp(`(^|[^A-Za-z])${symbol.replace(".", "\\.")}([^A-Za-z]|$)`).test(text)) return true;
  const first = nameTokens(assetName)[0];
  return !!first && text.toLowerCase().includes(first);
}

export type TradeRow = {
  id: number; symbol: string; status: string; qty: number; entry_order_id: string | null; exit_order_id: string | null;
  entry_price: number | null; exit_price: number | null; entry_at: string | null; exit_at: string | null; deadline_date: string | null;
  stop_price: number | null; take_profit_price: number | null; catalyst: string; reason: string; news_ids: number[];
  source_key: string | null; conviction: number | null; source_trust: number | null; exit_reason: string | null;
  pnl: number | null; return_pct: number | null; spy_return_pct: number | null; alpha_pct: number | null; lesson: string | null;
  run_id: number | null; created_at: string;
  protect_order_id?: string | null; // OCO stop/take-profit placed after a pre-open entry fills
  thesis?: string | null; expected_move_pct?: number | null; horizon_days?: number | null;
};

/** Postgres DATE may come back as a Date or string depending on driver; normalise to YYYY-MM-DD. */
export function dateStr(d: unknown): string | null {
  if (!d) return null;
  if (d instanceof Date) return d.toISOString().slice(0, 10);
  return String(d).slice(0, 10);
}

/** Order statuses in which an order can still execute (and thus still reserves shares/cash). */
export const LIVE_ORDER_STATUSES = new Set(["new", "accepted", "held", "partially_filled", "pending_new", "accepted_for_bidding", "pending_replace", "calculated", "done_for_day"]);
export const DEAD_ORDER_STATUSES = new Set(["canceled", "expired", "rejected", "replaced", "suspended", "stopped"]);
