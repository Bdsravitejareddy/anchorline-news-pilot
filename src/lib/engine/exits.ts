// Exit management: enforce the holding deadline, rule changes, the per-stock cap and the pilot end.
import { q, one } from "../db";
import { alpaca, type Order } from "../alpaca";
import { env, getRules, nyDate, tradingLive } from "../config";
import type { Run } from "../runs";
import { effectiveParams, LIVE_ORDER_STATUSES, sleep, type TradeRow } from "./util";

export type ExitAction = { symbol: string; qty: number; reason: string; orderId?: string; dryRun?: boolean; error?: string };

const liveLegs = (entry: Order | null) => (entry?.legs || []).filter(l => LIVE_ORDER_STATUSES.has(l.status));

/** Live protective sells: bracket legs of the entry, or the OCO protect order and its stop leg. */
const liveProtect = (o: Order | null) => o ? [...(o.side === "sell" && LIVE_ORDER_STATUSES.has(o.status) ? [o] : []), ...liveLegs(o)] : [];

/** Cancel bracket legs / the OCO protect order (they reserve the shares) and wait briefly until Alpaca confirms. */
async function cancelLegs(run: Run, entryOrderId: string | null, protectOrderId: string | null = null): Promise<void> {
  for (const id of [entryOrderId, protectOrderId]) {
    if (!id) continue;
    let o = await alpaca.order(id);
    for (const leg of liveProtect(o)) await alpaca.cancelOrder(leg.id).catch(e => run.note(`exits: cancel leg ${leg.id} failed`, String(e)));
    for (let i = 0; i < 8 && liveProtect(o).length; i++) {
      await sleep(1000);
      o = await alpaca.order(id);
    }
    if (liveProtect(o).length) throw new Error(`stop/take-profit orders still live after cancel: ${liveProtect(o).map(l => `${l.id}:${l.status}`).join(",")}`);
  }
}

/**
 * Sell one open trade now: cancel its bracket legs, re-read the position, market-sell what we hold, record the exit.
 * Caller must already have checked market open / live trading. Returns null if the position turned out to be flat.
 */
async function sellOpenTrade(run: Run, t: TradeRow, reason: string): Promise<ExitAction | null> {
  await cancelLegs(run, t.entry_order_id, t.protect_order_id ?? null);
  // Re-read the position after cancelling: a leg may have filled in the meantime. Never sell more than we hold (no shorts).
  const fresh = (await alpaca.positions()).find(x => x.symbol === t.symbol);
  const qty = Math.floor(Number(fresh?.qty ?? 0));
  if (qty <= 0) { run.note(`exits: ${t.symbol} already flat after leg cancel`); return null; }
  const order = await alpaca.marketSell(t.symbol, qty, `anc-x-${run.id}-${t.symbol}-${Date.now()}`);
  await q("UPDATE trades SET exit_order_id = $2, exit_reason = $3 WHERE id = $1", [t.id, order.id, reason]);
  run.note(`exits: market sell ${qty} ${t.symbol} (${reason})`, { orderId: order.id });
  return { symbol: t.symbol, qty, reason, orderId: order.id };
}

/**
 * Close a single open trade immediately (e.g. a manual intervention from the Strategy page).
 * Refuses — with a plain-language reason — when the market is closed, trading is not live (dry run),
 * the trade isn't open, or an exit order is already working.
 */
export async function closeTrade(run: Run, tradeId: number, reason = "manual"): Promise<{ ok: boolean; message: string; action?: ExitAction }> {
  const t = await one<TradeRow>("SELECT * FROM trades WHERE id = $1", [tradeId]);
  if (!t) return { ok: false, message: `Trade #${tradeId} not found.` };
  if (t.status !== "open") return { ok: false, message: `${t.symbol} is ${t.status}, not an open position — nothing to sell.` };
  if (run.dryRun || !tradingLive()) return { ok: false, message: `Trading is not live (dry run until ${env.pilotStart()}), so no orders can be placed.` };
  const clock = await alpaca.clock();
  if (!clock.is_open) return { ok: false, message: `The market is closed (next open ${clock.next_open}); a market sell can't be placed now.` };
  const position = (await alpaca.positions()).find(x => x.symbol === t.symbol);
  if (!position || Number(position.qty) <= 0) return { ok: false, message: `No ${t.symbol} shares are held at the broker (already flat; the next reconcile will close the row).` };
  if (t.exit_order_id) {
    const ex = await alpaca.order(t.exit_order_id);
    if (LIVE_ORDER_STATUSES.has(ex.status) || ex.status === "filled") return { ok: false, message: `An exit order for ${t.symbol} is already ${ex.status}.` };
  }
  const action = await sellOpenTrade(run, t, reason);
  if (!action) return { ok: false, message: `${t.symbol} was already flat after cancelling its bracket legs.` };
  return { ok: true, message: `Market sell of ${action.qty} ${t.symbol} submitted (order ${action.orderId}).`, action };
}

export async function runExits(run: Run, opts: { final: boolean }): Promise<ExitAction[]> {
  const actions: ExitAction[] = [];
  const clock = await alpaca.clock();
  if (!clock.is_open) { run.note("exits: market closed — nothing to do"); return actions; }
  const dry = run.dryRun || !tradingLive();
  const p = effectiveParams(await getRules());
  const today = nyDate();

  // Pilot end: pending entries must not fill after we've flattened.
  if (opts.final) {
    const pending = await q<TradeRow>("SELECT * FROM trades WHERE status = 'pending'");
    for (const t of pending) {
      if (dry || !t.entry_order_id) { run.note(`exits${dry ? "[dry]" : ""}: would cancel pending entry ${t.symbol}`); continue; }
      await alpaca.cancelOrder(t.entry_order_id).catch(e => run.note(`exits: cancel entry ${t.symbol} failed`, String(e)));
    }
  }

  const open = await q<TradeRow & { due: boolean }>(
    "SELECT *, (deadline_date IS NULL OR deadline_date <= $1::date) AS due FROM trades WHERE status = 'open' ORDER BY id", [today]);

  const [acct, positions] = await Promise.all([alpaca.account(), alpaca.positions()]);
  const equity = Number(acct.equity);
  const pos = new Map(positions.map(x => [x.symbol, x]));

  // Pilot end: also flatten any long position we don't track (e.g. an order whose trades row failed to insert).
  if (opts.final) {
    const tracked = new Set(open.map(t => t.symbol));
    for (const x of positions) {
      const qty = Math.floor(Number(x.qty));
      if (tracked.has(x.symbol) || qty <= 0) continue;
      if (dry) { run.note(`exits[dry]: would sell untracked ${qty} ${x.symbol}`); continue; }
      try {
        for (const o of (await alpaca.orders("open")).filter(o => o.symbol === x.symbol)) await alpaca.cancelOrder(o.id).catch(() => {});
        await sleep(1500);
        const order = await alpaca.marketSell(x.symbol, qty, `anc-x-${run.id}-${x.symbol}-${Date.now()}`);
        actions.push({ symbol: x.symbol, qty, reason: "pilot_end_untracked", orderId: order.id });
      } catch (e) {
        actions.push({ symbol: x.symbol, qty, reason: "error", error: String((e as Error)?.message || e).slice(0, 300) });
      }
    }
  }
  if (!open.length) return actions;

  for (const t of open) {
    try {
      const position = pos.get(t.symbol);
      if (!position || Number(position.qty) <= 0) continue; // already flat; reconcile will close the row
      const entry = t.entry_order_id ? await alpaca.order(t.entry_order_id) : null;

      // Skip if an exit we placed earlier is still working.
      if (t.exit_order_id) {
        const ex = await alpaca.order(t.exit_order_id);
        if (LIVE_ORDER_STATUSES.has(ex.status) || ex.status === "filled") continue;
      }

      const px = Number(position.current_price);
      const mv = Number(position.market_value);
      const prot = t.protect_order_id ? await alpaca.order(t.protect_order_id).catch(() => null) : null;
      const noLegs = liveLegs(entry).length === 0 && liveProtect(prot).length === 0;
      let reason: string | null = null;
      if (opts.final) reason = "pilot_end";
      else if (p.blockedSymbols.includes(t.symbol)) reason = "rule_change";
      else if (t.due) reason = "deadline";
      // Committee cap: no single stock > maxPositionPct of equity. We close the whole position rather than
      // partially trimming, because a partial sell would orphan the bracket's protective legs.
      else if (mv > equity * p.maxPositionPct / 100) reason = "position_cap";
      // Bracket legs are day orders and expire at the close, so overnight positions get a software stop/take-profit.
      else if (noLegs && t.stop_price && px <= Number(t.stop_price)) reason = "stop_loss";
      else if (noLegs && t.take_profit_price && px >= Number(t.take_profit_price)) reason = "take_profit";
      if (!reason) continue;

      if (dry) {
        actions.push({ symbol: t.symbol, qty: Number(position.qty), reason, dryRun: true });
        run.note(`exits[dry]: would sell ${position.qty} ${t.symbol} (${reason})`);
        continue;
      }

      const sold = await sellOpenTrade(run, t, reason);
      if (sold) actions.push(sold);
    } catch (e) {
      const msg = String((e as Error)?.message || e).slice(0, 300);
      actions.push({ symbol: t.symbol, qty: Number(t.qty), reason: "error", error: msg });
      run.problem(`exit order for ${t.symbol}`, msg);
    }
  }
  return actions;
}
