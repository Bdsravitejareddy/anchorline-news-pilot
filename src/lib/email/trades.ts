// One email per trade event, to the pilot's report recipients: buy placed, buy filled, position closed.
// Never throws: a failed trade email is recorded as a problem but must not stop trading.
import { env } from "../config";
import type { Run } from "../runs";
import { sendMail } from "./send";

export type TradeEvent = {
  kind: "queued" | "filled" | "closed";
  symbol: string;
  qty: number;
  /** Price the event happened at: order price for queued, fill for filled, exit fill for closed. */
  price: number | null;
  entryPrice?: number | null;
  stop?: number | null;
  takeProfit?: number | null;
  deadline?: string | null;
  /** The written reason (includes the news headline, source and link). */
  reason: string;
  exitReason?: string | null;
  pnl?: number | null;
  returnPct?: number | null;
  /** Shown at the top and in the subject so sample / test emails can't be mistaken for real trades. */
  label?: string;
};

const usd = (n: number | null | undefined) => (n == null || !Number.isFinite(Number(n)) ? "n/a" : `$${Number(n).toFixed(2)}`);
const EXIT_TEXT: Record<string, string> = {
  take_profit: "take-profit reached",
  stop_loss: "stop-loss triggered",
  deadline: "3-trading-day holding limit reached",
  rule_change: "closed after a rule change",
  position_cap: "closed because it grew above the per-stock cap",
  pilot_end: "closed at the end of the pilot",
  manual: "closed manually",
  external: "closed at the broker",
};

export function tradeEmail(ev: TradeEvent): { subject: string; text: string; html: string } {
  const tag = ev.label ? `${ev.label} ` : "";
  const pnlText = ev.pnl != null ? `${Number(ev.pnl) >= 0 ? "+" : "-"}$${Math.abs(Number(ev.pnl)).toFixed(2)}` : "P&L n/a";
  const headline =
    ev.kind === "queued" ? `${tag}BUY ${ev.qty} ${ev.symbol} — order placed` :
    ev.kind === "filled" ? `${tag}BUY ${ev.qty} ${ev.symbol} — filled at ${usd(ev.price)}` :
    `${tag}SELL ${ev.qty} ${ev.symbol} — closed at ${usd(ev.price)} (${pnlText})`;

  const body: string[] = [headline, ""];
  if (ev.kind === "queued") body.push("The order is with the broker and fills at the market open. Stop-loss and take-profit are set once it fills.");
  if (ev.kind === "filled") {
    body.push(`Entry price: ${usd(ev.price)}`, `Stop-loss: ${usd(ev.stop)}   Take-profit: ${usd(ev.takeProfit)}`,
      `Must be sold by: ${ev.deadline ?? "n/a"} (3-trading-day limit)`);
  }
  if (ev.kind === "closed") {
    body.push(`Entry: ${usd(ev.entryPrice)}   Exit: ${usd(ev.price)}`,
      `Result: ${ev.returnPct != null ? `${Number(ev.returnPct).toFixed(2)}%` : "n/a"}`,
      `Why it closed: ${EXIT_TEXT[ev.exitReason ?? ""] ?? ev.exitReason ?? "n/a"}`);
  }
  body.push("", "Why we bought:", ev.reason, "", `Dashboard: ${env.appUrl() || "(set APP_URL)"}/trades`, "", "— Anchorline Pilot (automated trade notice)");

  const text = (ev.label ? `${ev.label}\n\n` : "") + body.join("\n");
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html =
    `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111;max-width:640px">` +
    (ev.label ? `<p style="color:#b45309;font-weight:bold;margin:0 0 8px">${esc(ev.label)}</p>` : "") +
    `<pre style="white-space:pre-wrap;font-family:Arial,sans-serif;margin:0">${esc(body.join("\n"))}</pre></div>`;
  return { subject: `[Anchorline trade] ${tag}${headline.slice(tag.length)}`, text, html };
}

/** Email a trade event to the report recipients. Failures are recorded on the run, never thrown. */
export async function notifyTrade(run: Run | null, ev: TradeEvent): Promise<void> {
  try {
    const m = tradeEmail(ev);
    await sendMail({ to: env.reportTo(), subject: m.subject, html: m.html, text: m.text,
      classification: ev.label ? "sample" : "trade", actionTaken: `trade ${ev.kind}: ${ev.symbol}` });
  } catch (e) {
    run?.problem(`trade email for ${ev.symbol} (${ev.kind})`, e);
  }
}
