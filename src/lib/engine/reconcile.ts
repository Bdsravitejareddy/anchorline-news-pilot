// Reconciliation: make the trades table agree with Alpaca. Idempotent — safe to run any number of times.
import { q, one } from "../db";
import { alpaca, type Order } from "../alpaca";
import { getRules, nyDate } from "../config";
import type { Run } from "../runs";
import { learn } from "./learn";
import { newsFor, notifyTrade } from "../email/trades";

/** The structured reasoning stored on a trade, for its emails. */
async function reasoning(t: TradeRow) {
  return {
    catalyst: t.catalyst, thesis: t.thesis ?? null, conviction: t.conviction, sourceKey: t.source_key,
    sourceTrust: t.source_trust, expectedMovePct: t.expected_move_pct ?? null, horizonDays: t.horizon_days ?? null,
    news: await newsFor(t.news_ids ?? []).catch(() => []), reason: t.reason,
  };
}
import { addDays, DEAD_ORDER_STATUSES, effectiveParams, num, round2, type TradeRow } from "./util";

export type ReconcileResult = { opened: string[]; closed: string[]; cancelled: string[] };

function nyHour(iso: string): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(new Date(iso)));
}

/**
 * SPY price as close as we can get to time `iso`: our own equity snapshot within 45 min, else the daily bar
 * (open for morning timestamps, close otherwise), else the latest trade. Approximation documented in the report.
 */
export async function spyAt(iso: string): Promise<number | null> {
  const snap = await one<{ spy_price: number }>(
    `SELECT spy_price FROM equity_snapshots WHERE spy_price IS NOT NULL AND abs(extract(epoch FROM taken_at - $1::timestamptz)) < 2700
     ORDER BY abs(extract(epoch FROM taken_at - $1::timestamptz)) LIMIT 1`, [iso]).catch(() => null);
  if (snap?.spy_price) return Number(snap.spy_price);
  const day = nyDate(new Date(iso));
  try {
    const r = await alpaca.dailyBars("SPY", day, addDays(day, 1));
    const bar = (r.bars || []).find(b => nyDate(new Date(b.t)) === day);
    if (bar) return nyHour(iso) < 12 ? bar.o : bar.c;
  } catch { /* fall through */ }
  return num(await alpaca.latestTrade("SPY").catch(() => null));
}

async function closeTrade(run: Run, t: TradeRow, exitPrice: number, exitAt: string, exitReason: string): Promise<boolean> {
  const entry = Number(t.entry_price), qty = Number(t.qty);
  const pnl = (exitPrice - entry) * qty;
  const ret = entry ? (exitPrice / entry - 1) * 100 : 0;
  let spyRet: number | null = null;
  if (t.entry_at) {
    const [s0, s1] = await Promise.all([spyAt(new Date(t.entry_at).toISOString()), spyAt(exitAt)]);
    if (s0 && s1) spyRet = (s1 / s0 - 1) * 100;
  }
  const alpha = spyRet === null ? ret : ret - spyRet;
  // status guard makes this idempotent: only the first reconcile that sees the exit closes it (and triggers learning).
  const row = await one<TradeRow>(
    `UPDATE trades SET status = 'closed', exit_price = $2, exit_at = $3, exit_reason = $4, pnl = $5, return_pct = $6,
       spy_return_pct = $7, alpha_pct = $8 WHERE id = $1 AND status = 'open' RETURNING *`,
    [t.id, exitPrice, exitAt, exitReason, pnl, ret, spyRet, alpha]);
  if (!row) return false;
  run.note(`reconcile: closed ${t.symbol} (${exitReason}) ret ${ret.toFixed(2)}% alpha ${alpha.toFixed(2)}%`);
  await notifyTrade(run, { kind: "closed", symbol: t.symbol, qty: Number(t.qty), price: exitPrice, entryPrice: entry,
    entryAt: t.entry_at, exitAt, stop: t.stop_price, takeProfit: t.take_profit_price, deadline: t.deadline_date,
    exitReason, pnl, returnPct: ret, ...(await reasoning(t)) });
  await learn(run, row).catch(e => run.note(`learn failed for trade ${t.id}`, String(e)));
  return true;
}

/** Find a filled sell for this trade: a bracket leg, or the OCO protect order (take-profit = limit, stop-loss = stop). */
function findFilledLeg(entry: Order | null, protect: Order | null = null): { o: Order; reason: string } | null {
  for (const leg of [...(entry?.legs || []), ...(protect ? [protect] : []), ...(protect?.legs || [])]) {
    if (leg.side === "sell" && leg.status === "filled" && leg.filled_avg_price) {
      return { o: leg, reason: leg.type === "limit" ? "take_profit" : "stop_loss" };
    }
  }
  return null;
}

/**
 * A pre-open entry has just filled: set the stop-loss / take-profit from the real fill price and place them as one
 * OCO sell order. If that order fails, the exit run's software stop/take-profit still uses the stored prices.
 */
async function protect(run: Run, t: TradeRow, fill: number, qty: number): Promise<TradeRow> {
  const p = effectiveParams(await getRules());
  const stop = round2(fill * (1 - p.stopLossPct / 100)), tp = round2(fill * (1 + p.takeProfitPct / 100));
  await q("UPDATE trades SET stop_price = $2, take_profit_price = $3 WHERE id = $1", [t.id, stop, tp]);
  t = { ...t, stop_price: stop, take_profit_price: tp };
  try {
    const o = await alpaca.ocoSell({ symbol: t.symbol, qty: Math.floor(qty), stop, takeProfit: tp, clientOrderId: `anc-p-${t.id}-${Date.now()}` });
    await q("UPDATE trades SET protect_order_id = $2 WHERE id = $1", [t.id, o.id]);
    run.note(`reconcile: ${t.symbol} protected from fill $${fill}: stop $${stop}, take-profit $${tp}`, { orderId: o.id });
    return { ...t, protect_order_id: o.id };
  } catch (e) {
    run.problem(`stop-loss order for ${t.symbol}`, e);
    return t;
  }
}

export async function reconcile(run: Run): Promise<ReconcileResult> {
  const res: ReconcileResult = { opened: [], closed: [], cancelled: [] };
  const trades = await q<TradeRow>("SELECT * FROM trades WHERE status IN ('pending','open') ORDER BY id");
  let positions: Map<string, number> | null = null;
  const getPositions = async () => (positions ??= new Map((await alpaca.positions()).map(p => [p.symbol, Number(p.qty)])));

  for (let t of trades) {
    try {
      let entry: Order | null = t.entry_order_id ? await alpaca.order(t.entry_order_id) : null;

      if (t.status === "pending") {
        if (!entry) continue;
        const filledQty = Number(entry.filled_qty || 0);
        if (entry.status === "filled" || (DEAD_ORDER_STATUSES.has(entry.status) && filledQty > 0)) {
          const row = await one<TradeRow>(
            `UPDATE trades SET status = 'open', qty = $2, entry_price = $3, entry_at = $4 WHERE id = $1 AND status = 'pending' RETURNING *`,
            [t.id, filledQty, Number(entry.filled_avg_price), entry.filled_at ?? new Date().toISOString()]);
          if (!row) continue;
          t = row;
          res.opened.push(t.symbol);
          run.note(`reconcile: ${t.symbol} entry filled ${filledQty} @ ${entry.filled_avg_price}`);
          await notifyTrade(run, { kind: "filled", symbol: t.symbol, qty: filledQty, price: Number(entry.filled_avg_price),
            entryAt: t.entry_at, stop: t.stop_price, takeProfit: t.take_profit_price, deadline: t.deadline_date, ...(await reasoning(t)) });
          if (entry.order_class !== "bracket") t = await protect(run, t, Number(entry.filled_avg_price), filledQty);
        } else if (DEAD_ORDER_STATUSES.has(entry.status)) {
          await q("UPDATE trades SET status = 'cancelled', exit_reason = $2 WHERE id = $1 AND status = 'pending'", [t.id, `entry_${entry.status}`]);
          res.cancelled.push(t.symbol);
          run.note(`reconcile: ${t.symbol} entry ${entry.status} unfilled → cancelled`);
          continue;
        } else continue; // still working
      }

      // ---- open trade: has it been exited? ----
      // 1) Our own exit order (deadline / rule change / pilot end / cap).
      if (t.exit_order_id) {
        const ex = await alpaca.order(t.exit_order_id);
        if (ex.status === "filled" && ex.filled_avg_price) {
          if (await closeTrade(run, t, Number(ex.filled_avg_price), ex.filled_at ?? new Date().toISOString(), t.exit_reason || "deadline")) res.closed.push(t.symbol);
          continue;
        }
        if (DEAD_ORDER_STATUSES.has(ex.status) && Number(ex.filled_qty || 0) === 0) {
          // Exit didn't happen (e.g. day order expired) — clear it so the next exit run retries.
          await q("UPDATE trades SET exit_order_id = NULL WHERE id = $1", [t.id]);
          run.note(`reconcile: exit order for ${t.symbol} ${ex.status}; will retry`);
        }
      }
      // 2) Bracket legs.
      const prot = t.protect_order_id ? await alpaca.order(t.protect_order_id) : null;
      const leg = findFilledLeg(entry, prot);
      if (leg) {
        if (await closeTrade(run, t, Number(leg.o.filled_avg_price), leg.o.filled_at ?? new Date().toISOString(), leg.reason)) res.closed.push(t.symbol);
        continue;
      }
      // 3) Position vanished without a known exit (manual close in dashboard, etc.): look for any filled sell since entry.
      const pos = await getPositions();
      const enteredLongAgo = t.entry_at && Date.now() - new Date(t.entry_at).getTime() > 5 * 60_000;
      if (!pos.has(t.symbol) && enteredLongAgo) {
        const sells = (await alpaca.orders("closed", new Date(t.entry_at!).toISOString())).filter(o => o.symbol === t.symbol && o.side === "sell" && o.status === "filled" && o.filled_avg_price);
        const s = sells[0]; // direction=desc → most recent
        const px = s ? Number(s.filled_avg_price) : num(await alpaca.latestTrade(t.symbol).catch(() => null));
        if (px && await closeTrade(run, t, px, s?.filled_at ?? new Date().toISOString(), t.exit_reason || "external")) res.closed.push(t.symbol);
      }
    } catch (e) {
      run.problem(`reconcile trade ${t.id} (${t.symbol})`, e);
    }
  }

  // Equity snapshot for the dashboard and for SPY-at-time lookups.
  try {
    const [acct, pos, spy] = await Promise.all([alpaca.account(), alpaca.positions(), alpaca.latestTrade("SPY").catch(() => null)]);
    const posValue = pos.reduce((s, p) => s + Number(p.market_value), 0);
    await q("INSERT INTO equity_snapshots (equity, cash, positions_value, spy_price) VALUES ($1,$2,$3,$4)",
      [Number(acct.equity), Number(acct.cash), posValue, spy]);
  } catch (e) {
    run.problem("equity snapshot", e);
  }
  if (res.opened.length || res.closed.length || res.cancelled.length) run.note("reconcile summary", res);
  return res;
}
