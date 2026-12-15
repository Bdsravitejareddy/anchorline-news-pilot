// Trade emails to the pilot's report recipients: order placed, order filled, position closed.
// Written in plain English for the families and committee. Never throws: a failed trade email is recorded as a
// problem but must not stop trading.
import { env, getRules, type RuleParams } from "../config";
import { effectiveParams } from "../engine/util";
import type { Run } from "../runs";
import { sendMail } from "./send";

export type TradeEvent = {
  kind: "queued" | "filled" | "closed";
  symbol: string;
  qty: number;
  /** Order price for queued, fill price for filled, exit price for closed. */
  price: number | null;
  entryPrice?: number | null;
  stop?: number | null;
  takeProfit?: number | null;
  /** YYYY-MM-DD, the last day the position may be held. */
  deadline?: string | null;
  /** The plain-English reason we bought (from writeReason). */
  reason: string;
  exitReason?: string | null;
  pnl?: number | null;
  returnPct?: number | null;
  /** Set for sample / test emails so they can't be mistaken for real trades. */
  sample?: boolean;
};

const money = (n: number | null | undefined) => (n == null || !Number.isFinite(Number(n)) ? "an unknown price" : `$${Number(n).toFixed(2)}`);
const plainDate = (d: string | null | undefined) =>
  d ? new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }) : "the deadline";

const HOW_WE_EXITED: Record<string, string> = {
  take_profit: "The price reached our profit target, so we took the gain.",
  stop_loss: "The price fell to our safety level, so we sold to limit the loss.",
  deadline: "We hold each trade for at most three trading days, so we sold as planned.",
  rule_change: "The rules for the pilot changed, so we closed this position.",
  position_cap: "The position had grown above our per-stock limit, so we closed it.",
  pilot_end: "The pilot period ended, so we closed every open position.",
  manual: "We closed this position by hand.",
  external: "The broker closed this position.",
};

/** How the trading works, with the numbers taken from the live rules so the email can't go stale. */
export function howItWorks(p: Pick<RuleParams, "maxPositionPct" | "minCashPct" | "stopLossPct" | "takeProfitPct" | "maxHoldTradingDays">): string[] {
  const days = p.maxHoldTradingDays === 1 ? "one trading day" : `${p.maxHoldTradingDays} trading days`;
  return [
    "We read company news as it arrives and only act on specific, recent events, such as an analyst upgrade, a contract win, earnings or a regulatory filing.",
    "An AI model judges each event. It gives a confidence score, and we weigh that by how much we trust the news source. Weak ideas are skipped.",
    `We never put more than ${p.maxPositionPct}% of the portfolio into one stock, and we always keep at least ${p.minCashPct}% in cash.`,
    `Right after a buy, we set a stop-loss ${p.stopLossPct}% below the price and a take-profit ${p.takeProfitPct}% above it. Losses are capped and gains are locked in.`,
    `Every trade must be sold within ${days}. If neither level is hit, we sell on the deadline at whatever the price is.`,
    "When a trade closes, we compare its return with the S&P 500 (SPY) and adjust how much we trust that news source going forward.",
  ];
}

/** The live rules, read once per email. Falls back to the defaults if the database is unreachable. */
export async function livePolicy(): Promise<RuleParams | null> {
  try { return effectiveParams(await getRules()); } catch { return null; }
}

export function tradeEmail(ev: TradeEvent, policy: RuleParams | null = null): { subject: string; text: string; html: string } {
  const rules = policy ?? { maxPositionPct: 10, minCashPct: 10, stopLossPct: 4, takeProfitPct: 8, maxHoldTradingDays: 3 };
  const qty = ev.qty;
  const headline =
    ev.kind === "queued" ? `We placed an order to buy ${qty} ${ev.symbol}` :
    ev.kind === "filled" ? `We bought ${qty} ${ev.symbol} at ${money(ev.price)}` :
    `We sold ${qty} ${ev.symbol} at ${money(ev.price)}`;

  const opening: string[] = [];
  if (ev.kind === "queued") {
    opening.push(`The order is with the broker. It will fill at the market open, and as soon as it does we'll set the stop-loss and take-profit.`);
  }
  if (ev.kind === "filled") {
    opening.push(`The order filled at ${money(ev.price)}. Our safety levels are now in place: we sell automatically if the price falls to ${money(ev.stop)}, or if it reaches ${money(ev.takeProfit)}. We have to sell by ${plainDate(ev.deadline)} at the latest.`);
  }
  if (ev.kind === "closed") {
    const pnl = Number(ev.pnl ?? 0);
    const ret = ev.returnPct != null ? `${Math.abs(Number(ev.returnPct)).toFixed(2)}%` : "";
    const result = pnl >= 0
      ? `a gain of $${pnl.toFixed(2)}${ret ? ` (+${ret})` : ""}`
      : `a loss of $${Math.abs(pnl).toFixed(2)}${ret ? ` (-${ret})` : ""}`;
    opening.push(`We closed the position with ${result}. We had bought at ${money(ev.entryPrice)}.`);
    opening.push(HOW_WE_EXITED[ev.exitReason ?? ""] ?? "We closed the position.");
  }

  const app = env.appUrl();
  const body: string[] = [];
  if (ev.sample) body.push("This is a SAMPLE built from historical prices. It is not a real trade, and no money was used.", "");
  body.push("Hello,", "");
  body.push(...opening, "");
  body.push("Why we bought it", ev.reason, "");
  const steps = howItWorks(rules);
  body.push("How the trading works", ...steps.map((s, i) => `${i + 1}. ${s}`), "");
  body.push(`You can see every trade on the dashboard: ${app ? `${app}/trades` : "(dashboard link not configured)"}.`);
  body.push("", "Thank you for following along,", "The Anchorline Pilot");

  const subject = `${ev.sample ? "[SAMPLE] " : ""}${headline}`;
  const text = body.join("\n");
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html =
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1f2937;max-width:620px">` +
    (ev.sample ? `<p style="background:#fef3c7;padding:8px 10px;border-radius:6px;margin:0 0 16px">This is a SAMPLE built from historical prices. It is not a real trade, and no money was used.</p>` : "") +
    `<p>Hello,</p>` +
    opening.map(p => `<p>${esc(p)}</p>`).join("") +
    `<h3 style="font-size:16px;margin:20px 0 6px">Why we bought it</h3><p>${esc(ev.reason)}</p>` +
    `<h3 style="font-size:16px;margin:20px 0 6px">How the trading works</h3><ol style="padding-left:20px">` +
    steps.map(s => `<li style="margin-bottom:6px">${esc(s)}</li>`).join("") + `</ol>` +
    `<p>You can see every trade on the dashboard: ${app ? `<a href="${esc(app)}/trades">${esc(app)}/trades</a>` : "(dashboard link not configured)"}.</p>` +
    `<p>Thank you for following along,<br>The Anchorline Pilot</p></div>`;
  return { subject, text, html };
}

/** Email a trade event to the report recipients. Failures are recorded on the run, never thrown. */
export async function notifyTrade(run: Run | null, ev: TradeEvent): Promise<void> {
  try {
    const m = tradeEmail(ev, await livePolicy());
    await sendMail({ to: env.reportTo(), subject: m.subject, html: m.html, text: m.text,
      classification: ev.sample ? "sample" : "trade", actionTaken: `trade ${ev.kind}: ${ev.symbol}` });
  } catch (e) {
    run?.problem(`trade email for ${ev.symbol} (${ev.kind})`, e);
  }
}
