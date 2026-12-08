// Learning loop: after each closed trade, update the cited source's trust and write a short post-mortem.
import { q, one } from "../db";
import { askJson } from "../gemini";
import type { Run } from "../runs";
import { clamp, type TradeRow } from "./util";

/**
 * Trust update (pure). Momentum step on alpha (tanh keeps one outlier from dominating), blended with the
 * Laplace-smoothed win rate so trust converges to the source's hit rate as evidence accumulates.
 */
export function updatedTrust(old: number, alphaPct: number, trades: number, wins: number): number {
  const momentum = old + 0.15 * Math.tanh(alphaPct / 3);
  const laplace = (wins + 1) / (trades + 2);
  const w = trades / (trades + 4); // weight on win rate grows with sample size (0.2 after 1 trade, 0.5 after 4)
  return clamp((1 - w) * momentum + w * laplace, 0.05, 0.95);
}

export async function learn(run: Run, trade: TradeRow): Promise<void> {
  const alpha = Number(trade.alpha_pct ?? 0);
  if (trade.source_key) {
    const src = await one<{ trust: number; trades: number; wins: number }>("SELECT trust, trades, wins FROM sources WHERE key = $1", [trade.source_key]);
    if (src) {
      const trades = src.trades + 1, wins = src.wins + (alpha > 0 ? 1 : 0);
      const newTrust = updatedTrust(Number(src.trust), alpha, trades, wins);
      await q("UPDATE sources SET trades = $2, wins = $3, cum_alpha = cum_alpha + $4, trust = $5, updated_at = now() WHERE key = $1",
        [trade.source_key, trades, wins, alpha, newTrust]);
      await q("INSERT INTO trust_history (source_key, trade_id, old_trust, new_trust, alpha) VALUES ($1,$2,$3,$4,$5)",
        [trade.source_key, trade.id, src.trust, newTrust, alpha]);
      run.note(`learn: ${trade.source_key} trust ${Number(src.trust).toFixed(3)} → ${newTrust.toFixed(3)} (alpha ${alpha.toFixed(2)}%)`);
    }
  }
  try {
    const r = await askJson<{ lesson?: string }>({
      purpose: "lesson", runId: run.id, temperature: 0.3,
      system: `You write terse post-mortems for an event-driven trading desk. Given one closed trade, return JSON {"lesson":"..."}
with 1-2 sentences: was the catalyst read correctly, and what concrete, reusable rule should the analyst apply next time?
Do not just restate the numbers.`,
      prompt: `Symbol: ${trade.symbol}
Catalyst: ${trade.catalyst}
Rationale at entry: ${trade.reason}
Source: ${trade.source_key} (trust at entry ${trade.source_trust ?? "?"}), conviction ${trade.conviction ?? "?"}
Entry $${trade.entry_price} at ${trade.entry_at}; exit $${trade.exit_price} at ${trade.exit_at}; exit reason: ${trade.exit_reason}
Return ${trade.return_pct?.toFixed(2)}% vs SPY ${trade.spy_return_pct?.toFixed(2)}% → alpha ${alpha.toFixed(2)}%.`,
    });
    if (r?.lesson) await q("UPDATE trades SET lesson = $2 WHERE id = $1", [trade.id, String(r.lesson).slice(0, 600)]);
  } catch (e) {
    run.note(`learn: lesson generation failed for trade ${trade.id}`, String(e));
  }
}
