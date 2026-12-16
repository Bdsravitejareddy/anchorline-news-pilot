// Order submission for risk-approved candidates (bracket buy = entry + stop-loss + take-profit).
import { q, one } from "../db";
import { alpaca } from "../alpaca";
import { nyDate, tradingLive, type Rules } from "../config";
import type { Run } from "../runs";
import type { Accepted } from "./risk";
import { recordDecision } from "./risk";
import { computeDeadline, effectiveParams, round2 } from "./util";
import { notifyTrade } from "../email/trades";

export type ExecResult = { bought: { symbol: string; qty: number; reason: string }[]; skipped: { symbol: string; why: string }[] };

const MIN_MINUTES_BEFORE_CLOSE = 20;

const SOURCE_NAMES: Record<string, string> = {
  alpaca_news: "Benzinga (via Alpaca)", sec_8k: "an SEC 8-K filing", businesswire: "Business Wire", prnewswire: "PR Newswire",
  globenewswire: "GlobeNewswire", fed: "the Federal Reserve", google_alerts: "a news alert",
};
export const sourceName = (key: string) => SOURCE_NAMES[key] ?? key;

/**
 * Written rationale stored on the trade and shown on the dashboard and in the trade email. Plain English, no formulas.
 * It names the news, the reason it matters, how confident we were, and the exit levels.
 */
export function writeReason(a: Accepted, deadline: string, stop: number, tp: number): string {
  const n = a.cited[0];
  const news = n ? `${sourceName(n.source_key)} reported "${n.headline}" (${n.url}).` : "";
  const setup = a.conviction >= 0.75 ? "a strong" : a.conviction >= 0.6 ? "a reasonable" : "a cautious";
  const t = a.sourceTrust;
  const trust = t >= 1.2 ? `has been right more often than not (trust ${t.toFixed(2)} of 2), so the position is larger`
    : t > 0.95 ? `has no meaningful track record yet (trust ${t.toFixed(2)}; every source starts at 1.0), so the position is small`
    : `has led us wrong before (trust ${t.toFixed(2)}), so the position is smaller and the news had to be stronger`;
  return `${news} ${a.catalyst.trim()} ${a.thesis.trim()} We rated this ${setup} setup. The source ${trust}.`;
}

/**
 * May we submit buys now?
 * Clause: wait the first 1 hour after the 09:30 NY market open (no pre-open bell orders, no buys before 10:30 NY)
 * so opening-bell volatility settles first, and stop buying 20 minutes before the close.
 */
const FIRST_BUY_NY_HM = "10:30";

function nyHm(d: Date): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(d).map(p => [p.type, p.value]));
  return `${parts.hour}:${parts.minute}`;
}

export async function buyWindow(): Promise<{ ok: boolean; why?: string; entryDate: string; preOpen?: boolean }> {
  const clock = await alpaca.clock();
  const today = nyDate();
  if (clock.is_open) {
    const hm = nyHm(new Date(clock.timestamp));
    if (hm < FIRST_BUY_NY_HM) {
      return { ok: false, why: `waiting for the first hour of market trading to settle (buys start at ${FIRST_BUY_NY_HM} NY; now ${hm} NY)`, entryDate: today };
    }
    const mins = (new Date(clock.next_close).getTime() - new Date(clock.timestamp).getTime()) / 60000;
    if (mins < MIN_MINUTES_BEFORE_CLOSE) return { ok: false, why: `market closes in ${mins.toFixed(0)} min`, entryDate: today };
    return { ok: true, entryDate: today };
  }
  if (nyDate(new Date(clock.next_open)) === today) {
    return { ok: false, why: `waiting until 1 hour after the US open (${FIRST_BUY_NY_HM} NY) before investing`, entryDate: today };
  }
  return { ok: false, why: `market closed; next open ${clock.next_open}`, entryDate: today };
}

export async function executeBuys(run: Run, rules: Rules, accepted: Accepted[]): Promise<ExecResult> {
  const p = effectiveParams(rules);
  const res: ExecResult = { bought: [], skipped: [] };
  if (!accepted.length) return res;
  const dry = run.dryRun || !tradingLive();

  const win = await buyWindow();
  const deadline = await computeDeadline(win.entryDate, p.maxHoldTradingDays);

  for (const a of accepted) {
    const stop = round2(a.price * (1 - p.stopLossPct / 100));
    const tp = round2(a.price * (1 + p.takeProfitPct / 100));
    const reason = writeReason(a, deadline, stop, tp);
    const base = { runId: run.id, symbol: a.symbol, conviction: a.conviction, sourceTrust: a.sourceTrust, score: a.score, reason, newsIds: a.news_ids, sourceKey: a.sourceKey };

    if (dry) {
      // Dry run: no orders, no trades rows — just the decision, flagged.
      await recordDecision({ ...base, action: "skip", skipReason: "dry_run" });
      res.skipped.push({ symbol: a.symbol, why: "dry_run (would buy " + a.qty + ")" });
      run.note(`execute[dry]: would buy ${a.qty} ${a.symbol}`, { stop, tp, deadline });
      continue;
    }
    if (!win.ok) {
      await recordDecision({ ...base, action: "skip", skipReason: `market_window: ${win.why}` });
      res.skipped.push({ symbol: a.symbol, why: win.why ?? "market window" });
      continue;
    }
    // Final guard against a race with another run: re-check we hold nothing in this symbol.
    const dup = await one("SELECT id FROM trades WHERE symbol = $1 AND status IN ('pending','open')", [a.symbol]);
    if (dup) { res.skipped.push({ symbol: a.symbol, why: "already held (race)" }); continue; }

    try {
      // Before the open the quote can be hours old (or yesterday's close). A stop set from it can sit above the
      // opening price, e.g. on a gap-down, and would sell at the open. So pre-open entries are plain market buys,
      // and reconcile places the stop/take-profit from the actual fill price.
      const clientOrderId = `anc-${run.id}-${a.symbol}-${Date.now()}`;
      const order = win.preOpen
        ? await alpaca.marketBuy(a.symbol, a.qty, clientOrderId)
        : await alpaca.bracketBuy({ symbol: a.symbol, qty: a.qty, stop, takeProfit: tp, clientOrderId });
      await q(
        `INSERT INTO trades (symbol, status, qty, entry_order_id, deadline_date, stop_price, take_profit_price, catalyst, reason,
           news_ids, source_key, conviction, source_trust, run_id, thesis, expected_move_pct, horizon_days)
         VALUES ($1,'pending',$2,$3,$4::date,$5,$6,$7,$8,$9::int[],$10,$11,$12,$13,$14,$15,$16)`,
        [a.symbol, a.qty, order.id, deadline, stop, tp, a.catalyst, reason, a.news_ids, a.sourceKey, a.conviction, a.sourceTrust, run.id,
         a.thesis, a.expected_move_pct, a.horizon_days],
      );
      await recordDecision({ ...base, action: "buy", skipReason: null });
      await notifyTrade(run, {
        kind: "queued", symbol: a.symbol, qty: a.qty, price: a.price, stop, takeProfit: tp, deadline, reason,
        catalyst: a.catalyst, thesis: a.thesis, conviction: a.conviction, sourceKey: a.sourceKey, sourceTrust: a.sourceTrust,
        expectedMovePct: a.expected_move_pct, horizonDays: a.horizon_days, portfolioPct: (100 * a.qty * a.price) / a.equity,
        news: a.cited.map(n => ({ headline: n.headline, url: n.url, sourceKey: n.source_key })),
      });
      res.bought.push({ symbol: a.symbol, qty: a.qty, reason });
      run.note(`execute: ${win.preOpen ? "pre-open market buy (stop/take-profit set after the fill)" : "bracket buy"} ${a.qty} ${a.symbol}`, { orderId: order.id, stop, tp, deadline });
    } catch (e) {
      const msg = String((e as Error)?.message || e).slice(0, 300);
      await recordDecision({ ...base, action: "skip", skipReason: `order_error: ${msg}` });
      res.skipped.push({ symbol: a.symbol, why: `order error: ${msg}` });
      run.problem(`buy order for ${a.symbol}`, msg);
    }
  }
  return res;
}
