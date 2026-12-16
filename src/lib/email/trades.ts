// Trade emails to the pilot's report recipients: order placed, order filled, position closed.
// Written for the families and committee: what we bought, why, how it ended. Never throws: a failed trade email is
// recorded as a problem but must not stop trading.
import { env, getRules, type RuleParams } from "../config";
import { effectiveParams } from "../engine/util";
import type { Run } from "../runs";
import { sendMail } from "./send";

export type NewsRef = { headline: string; url: string; sourceKey: string };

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
  entryAt?: string | null;
  exitAt?: string | null;
  /** Why we bought: the event, our view, and how sure we were. */
  catalyst?: string | null;
  thesis?: string | null;
  conviction?: number | null;
  sourceKey?: string | null;
  sourceTrust?: number | null;
  expectedMovePct?: number | null;
  horizonDays?: number | null;
  portfolioPct?: number | null;
  news?: NewsRef[];
  /** The plain-English reason stored on the trade; used when the structured fields are missing. */
  reason?: string | null;
  exitReason?: string | null;
  pnl?: number | null;
  returnPct?: number | null;
  /** Set for sample / test emails so they can't be mistaken for real trades. */
  sample?: boolean;
  /** Rule-based trades (the price-only test) have no AI conviction; say so instead of showing a number. */
  ruleBased?: boolean;
};

const SOURCE_NAMES: Record<string, string> = {
  alpaca_news: "Benzinga (via Alpaca)", sec_8k: "an SEC 8-K filing", businesswire: "Business Wire", prnewswire: "PR Newswire",
  globenewswire: "GlobeNewswire", fed: "the Federal Reserve", google_alerts: "a news alert", google_news: "Google News",
};
export const sourceName = (k: string | null | undefined) => (k ? SOURCE_NAMES[k] ?? k : "a news source");

export const money = (n: number | null | undefined) => (n == null || !Number.isFinite(Number(n)) ? "an unknown price" : `$${Number(n).toFixed(2)}`);
const pct = (n: number) => `${Math.abs(n).toFixed(1)}%`;
export const plainDate = (d: string | null | undefined) =>
  d ? new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }) : "the deadline";
/** Trading days held (weekdays after the entry day up to the exit day; market holidays are not excluded). */
const dayCount = (a: string | null | undefined, b: string | null | undefined) => {
  if (!a || !b) return null;
  const start = new Date(a), end = new Date(b);
  let n = 0;
  for (let d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + 1)); d <= end; d = new Date(d.getTime() + 864e5)) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) n++;
  }
  return n;
};
const trust = (t: number | null | undefined) =>
  t == null ? "" : t >= 0.7 ? "a strong track record" : t >= 0.55 ? "a reasonable track record" : "a limited track record";
const confidence = (c: number | null | undefined) =>
  c == null ? "" : c >= 0.75 ? "high" : c >= 0.6 ? "moderate" : "modest";

/** How the trading works, with the numbers taken from the live rules so the email can't go stale. */
export function howItWorks(p: Pick<RuleParams, "maxPositionPct" | "minCashPct" | "stopLossPct" | "takeProfitPct" | "maxHoldTradingDays" | "baseStakeUsd">): string[] {
  const days = p.maxHoldTradingDays === 1 ? "one trading day" : `${p.maxHoldTradingDays} trading days`;
  return [
    "We read company news as it arrives and only act on specific, recent events: an analyst upgrade, a contract win, earnings, or a regulatory filing.",
    "An AI model judges each event and gives a confidence score. We buy only when the news itself is convincing, and a source that has led us wrong needs stronger news.",
    `How much we buy depends on how far we trust the source: a source with no track record gets a small $${p.baseStakeUsd} position, and the stake grows tenfold for each step of proven accuracy, never above ${p.maxPositionPct}% of the portfolio per stock. We always keep at least ${p.minCashPct}% in cash.`,
    `Right after a buy we set a stop-loss ${p.stopLossPct}% below the price and a take-profit ${p.takeProfitPct}% above it. A loss is capped and a gain is locked in.`,
    `Every trade is sold within ${days}. If neither level is hit, we sell on the deadline at whatever the price is.`,
    "When a trade closes, we compare its return with the S&P 500 (SPY) and adjust how much we trust that news source next time.",
  ];
}

/** The live rules, read once per email. Null if the database can't be reached. */
export async function livePolicy(): Promise<RuleParams | null> {
  try { return effectiveParams(await getRules()); } catch { return null; }
}

/** Headlines and links for the news items a trade cited. */
export async function newsFor(ids: number[]): Promise<NewsRef[]> {
  if (!ids?.length) return [];
  const { q } = await import("../db");
  const rows = await q<{ headline: string; url: string; source_key: string }>(
    "SELECT headline, url, source_key FROM news_items WHERE id = ANY($1::int[]) ORDER BY published_at DESC NULLS LAST", [ids]);
  return rows.map(r => ({ headline: r.headline, url: r.url, sourceKey: r.source_key }));
}

/** The "why we bought" lines, in order. Plain sentences, no formulas. */
export function rationale(ev: TradeEvent): string[] {
  const out: string[] = [];
  const n = ev.news?.[0];
  if (n) out.push(`${sourceName(n.sourceKey)} reported: "${n.headline}" (${n.url}).`);
  if (ev.catalyst) out.push(ev.catalyst.trim());
  if (ev.thesis) out.push(`What we expected: ${ev.thesis.trim()}`);
  if (ev.ruleBased) {
    out.push("Confidence: none. This is a fixed rule, not an AI judgement.");
  } else if (ev.conviction != null) {
    const t = trust(ev.sourceTrust);
    const exp = ev.expectedMovePct != null ? ` We expected a move of about +${Number(ev.expectedMovePct).toFixed(1)}%${ev.horizonDays ? ` within ${ev.horizonDays} trading day${ev.horizonDays === 1 ? "" : "s"}` : ""}.` : "";
    out.push(`Our confidence was ${confidence(ev.conviction)} (${Number(ev.conviction).toFixed(2)} out of 1, our estimate of the chance it beats the S&P 500)${t ? `, and ${ev.sourceKey ? sourceName(ev.sourceKey) : "the source"} has ${t}` : ""}.${exp}`);
  }
  if (!out.length && ev.reason) out.push(ev.reason.trim());
  return out;
}

/** How a closed trade ended, with the actual levels. */
export function howItEnded(ev: TradeEvent): string[] {
  const entry = Number(ev.entryPrice), exit = Number(ev.price);
  const change = entry ? ((exit / entry) - 1) * 100 : null;
  const held = dayCount(ev.entryAt, ev.exitAt);
  const heldText = held == null ? "" : ` We held it for ${held === 0 ? "less than a day" : `${held} day${held === 1 ? "" : "s"}`}.`;
  const result = ev.pnl != null
    ? `${Number(ev.pnl) >= 0 ? "a gain" : "a loss"} of ${money(Math.abs(Number(ev.pnl)))}${change != null ? ` (${change >= 0 ? "+" : "-"}${pct(change)})` : ""}`
    : "";
  const lines: string[] = [];
  switch (ev.exitReason) {
    case "stop_loss": {
      const stop = Number(ev.stop);
      lines.push(exit < stop
        ? `The stock fell through our stop-loss of ${money(ev.stop)}. It opened below that level, so our sell order filled at ${money(ev.price)}, worse than the stop.`
        : `The stock fell to our stop-loss of ${money(ev.stop)}, and we sold there to limit the loss.`);
      break;
    }
    case "take_profit":
      lines.push(`The stock reached our take-profit of ${money(ev.takeProfit)}, so we sold and locked in the gain.`);
      break;
    case "deadline":
      lines.push(`We reached the sell-by date (${plainDate(ev.deadline)}) without hitting either level, so we sold at the market.`);
      break;
    case "rule_change":
      lines.push("The rules for the pilot changed, so we closed this position.");
      break;
    case "position_cap":
      lines.push("The position had grown above our per-stock limit, so we closed it.");
      break;
    case "pilot_end":
      lines.push("The pilot period ended, so we closed every open position.");
      break;
    default:
      lines.push("We closed this position.");
  }
  lines.push(`Result: ${result || "not available"}.${heldText}`);
  return lines;
}

export function tradeEmail(ev: TradeEvent, policy: RuleParams | null = null): { subject: string; text: string; html: string } {
  const rules = policy ?? { maxPositionPct: 10, minCashPct: 10, stopLossPct: 4, takeProfitPct: 8, maxHoldTradingDays: 3, baseStakeUsd: 100 };
  const qty = ev.qty;
  const headline =
    ev.kind === "queued" ? `We placed an order to buy ${qty} ${ev.symbol}` :
    ev.kind === "filled" ? `We bought ${qty} ${ev.symbol} at ${money(ev.price)}` :
    `We sold ${qty} ${ev.symbol} at ${money(ev.price)}`;

  const lead: string[] = [];
  if (ev.kind === "queued") {
    lead.push(`Our order to buy ${qty} ${ev.symbol} is with the broker. It fills at the market open, and we'll set the stop-loss and take-profit as soon as it does.`);
  }
  if (ev.kind === "filled") {
    lead.push(`The order filled at ${money(ev.price)}. The stop-loss (${money(ev.stop)}) and take-profit (${money(ev.takeProfit)}) are now live, and the position must be sold by ${plainDate(ev.deadline)}.`);
  }
  if (ev.kind === "closed") {
    lead.push(`We sold our ${qty} ${ev.symbol} at ${money(ev.price)}. We had bought at ${money(ev.entryPrice)}.`);
  }

  const plan = ev.kind === "closed" ? [] : [
    `Buy ${qty} shares${ev.portfolioPct != null ? `, about ${Number(ev.portfolioPct).toFixed(1)}% of the portfolio` : ""}.`,
    `Stop-loss at ${money(ev.stop)}, take-profit at ${money(ev.takeProfit)}.`,
    `Sell by ${plainDate(ev.deadline)} at the latest.`,
  ];
  const why = rationale(ev);
  const steps = howItWorks(rules);
  const app = env.appUrl();
  const dashboard = app ? `${app}/trades` : "";

  const sections: { title: string; lines: string[] }[] = [];
  if (ev.kind === "closed") sections.push({ title: "How it ended", lines: howItEnded(ev) });
  sections.push({ title: "Why we bought it", lines: why });
  if (plan.length) sections.push({ title: "The plan", lines: plan });
  sections.push({ title: "How the trading works", lines: steps.map((s, i) => `${i + 1}. ${s}`) });

  const text = [
    ...(ev.sample ? ["SAMPLE: built from historical prices. Not a real trade; no money was used.", ""] : []),
    "Hello,", "", ...lead, "",
    ...sections.flatMap(s => [s.title, ...s.lines.map(l => (l.match(/^\d+\./) ? l : `- ${l}`)), ""]),
    dashboard ? `Every trade is on the dashboard: ${dashboard}` : "",
    "", "Thank you for following along,", "The Anchorline Pilot",
  ].filter((l, i, arr) => !(l === "" && arr[i - 1] === "")).join("\n");

  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html =
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1f2937;max-width:620px">` +
    (ev.sample ? `<p style="background:#fef3c7;padding:8px 10px;border-radius:6px;margin:0 0 16px">SAMPLE: built from historical prices. Not a real trade; no money was used.</p>` : "") +
    `<p>Hello,</p>` + lead.map(p => `<p>${esc(p)}</p>`).join("") +
    sections.map(s => {
      const numbered = s.title === "How the trading works";
      const items = s.lines.map(l => numbered ? `<li style="margin-bottom:6px">${esc(l.replace(/^\d+\.\s*/, ""))}</li>` : `<li style="margin-bottom:6px">${esc(l)}</li>`).join("");
      return `<h3 style="font-size:16px;margin:20px 0 6px">${esc(s.title)}</h3><ul style="padding-left:20px;margin:0">${items}</ul>`;
    }).join("") +
    (dashboard ? `<p style="margin-top:20px">Every trade is on the dashboard: <a href="${esc(dashboard)}">${esc(dashboard)}</a></p>` : "") +
    `<p>Thank you for following along,<br>The Anchorline Pilot</p></div>`;

  return { subject: `${ev.sample ? "[SAMPLE] " : ""}${headline}`, text, html };
}

/** Email a trade event to the report recipients. Failures are recorded on the run, never thrown. */
export async function notifyTrade(run: Run | null, ev: TradeEvent): Promise<void> {
  // Trades are summarised in the midday and end-of-day emails (digest.ts); one email per trade only if TRADE_EMAILS=each.
  if (!ev.sample && process.env.TRADE_EMAILS !== "each") return;
  try {
    const m = tradeEmail(ev, await livePolicy());
    await sendMail({ to: env.reportTo(), subject: m.subject, html: m.html, text: m.text,
      classification: ev.sample ? "sample" : "trade", actionTaken: `trade ${ev.kind}: ${ev.symbol}` });
  } catch (e) {
    run?.problem(`trade email for ${ev.symbol} (${ev.kind})`, e);
  }
}
