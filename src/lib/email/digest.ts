// Twice-daily trading summaries (midday and end of day), replacing one email per trade.
// Each lists what was bought (with the news and the reason), what was sold (and why), what is still open, and the
// account. Quiet periods are still reported. The pre-open daily report (report.ts) is separate and unchanged.
import { q } from "../db";
import { alpaca } from "../alpaca";
import { env, nyDate } from "../config";
import type { Run } from "../runs";
import { sendMail } from "./send";
import { esc, ymd } from "./util";
import { money, plainDate, sourceName } from "./trades";

export type DigestKind = "midday" | "end_of_day";

type TradeRow = {
  id: number; symbol: string; status: string; qty: number; entry_price: number | null; exit_price: number | null;
  entry_at: string | null; exit_at: string | null; deadline_date: unknown; catalyst: string; conviction: number | null;
  source_key: string | null; source_trust: number | null; news_ids: number[]; exit_reason: string | null;
  pnl: number | null; return_pct: number | null; alpha_pct: number | null;
};

const EXIT_WORDS: Record<string, string> = {
  stop_loss: "hit its stop-loss", take_profit: "hit its take-profit", deadline: "reached its holding limit",
  pilot_end: "the pilot ended", rule_change: "a rule change", news: "new news", manual: "closed by hand",
};

/** Midnight in New York on a NY date, as an instant (DST-safe). */
export function nyMidnight(date: string): Date {
  for (const off of ["-05:00", "-04:00"]) {
    const d = new Date(`${date}T00:00:00${off}`);
    const hour = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", hourCycle: "h23" }).format(d);
    if (nyDate(d) === date && hour === "00") return d;
  }
  return new Date(`${date}T00:00:00-05:00`);
}

const n = (x: unknown) => (x === null || x === undefined || !Number.isFinite(Number(x)) ? null : Number(x));
const usd = (x: number) => `${x < 0 ? "−" : ""}$${Math.abs(x).toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;
const pct = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(2)}%`;

export async function sendDigest(run: Run, kind: DigestKind): Promise<{ sent: string; buys: number; sells: number; open: number }> {
  const today = nyDate();
  const midnight = nyMidnight(today);
  // Midday covers the day so far; end of day covers the whole day, so it stands on its own.
  const since = midnight;

  const [buys, sells, open, ideas, account, positions] = await Promise.all([
    q<TradeRow>(`SELECT * FROM trades WHERE COALESCE(entry_at, created_at) >= $1 AND status NOT IN ('cancelled','canceled','failed','rejected')
                 ORDER BY COALESCE(entry_at, created_at)`, [since]),
    q<TradeRow>("SELECT * FROM trades WHERE status = 'closed' AND exit_at >= $1 ORDER BY exit_at", [since]),
    q<TradeRow>("SELECT * FROM trades WHERE status IN ('pending','open') ORDER BY deadline_date NULLS LAST, id"),
    q<{ considered: number; skipped: number }>(
      "SELECT count(*)::int AS considered, count(*) FILTER (WHERE action = 'skip')::int AS skipped FROM decisions WHERE created_at >= $1", [since]),
    alpaca.account().catch(() => null),
    alpaca.positions().catch(() => []),
  ]);

  const ids = [...new Set(buys.flatMap(t => t.news_ids ?? []))];
  const news = ids.length
    ? await q<{ id: number; headline: string; url: string; source_key: string }>("SELECT id, headline, url, source_key FROM news_items WHERE id = ANY($1::int[])", [ids])
    : [];
  const newsById = new Map(news.map(x => [Number(x.id), x]));
  const posBy = new Map(positions.map(p => [p.symbol, p]));

  const equity = n(account?.equity), last = n(account?.last_equity), cash = n(account?.cash);
  const dayPct = equity !== null && last ? (equity / last - 1) * 100 : null;
  const realised = sells.reduce((s, t) => s + (n(t.pnl) ?? 0), 0);

  const label = kind === "midday" ? "midday update" : "end-of-day report";
  const dayName = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", day: "numeric", month: "short" }).format(new Date());
  const subject = `Anchorline ${label}, ${dayName}: ${buys.length} bought, ${sells.length} sold` +
    (equity !== null ? `, equity ${usd(equity)}${dayPct !== null ? ` (${pct(dayPct)} today)` : ""}` : "");

  type Section = { title: string; lines: string[] };
  const sections: Section[] = [];
  const intro = kind === "midday"
    ? "Here is what the pilot has done so far today (New York time)."
    : "Here is what the pilot did today (New York time), after the market closed.";

  sections.push({ title: "Bought", lines: buys.length ? buys.map(t => {
    const nw = (t.news_ids ?? []).map(id => newsById.get(Number(id))).find(Boolean);
    const px = n(t.entry_price);
    const what = `${t.symbol}: ${t.qty} share${Number(t.qty) === 1 ? "" : "s"}${px !== null ? ` at ${money(px)} (about ${usd(px * Number(t.qty))})` : " (order placed, waiting to fill)"}`;
    const why = `Why: ${t.catalyst.trim().replace(/[.\s]+$/, "")}.`;
    const src = nw ? ` News: ${sourceName(nw.source_key)}, "${nw.headline}" ${nw.url}` : "";
    const conf = n(t.conviction) !== null ? ` Confidence in the news ${Number(t.conviction).toFixed(2)}; source trust ${n(t.source_trust)?.toFixed(2) ?? "1.00"}.` : "";
    return `${what}. ${why}${src}${src ? "." : ""}${conf} Sell by ${plainDate(ymd(t.deadline_date) || null)} at the latest.`;
  }) : ["Nothing bought" + (kind === "midday" ? " so far today." : " today.")] });

  sections.push({ title: "Sold", lines: sells.length ? sells.map(t => {
    const pnl = n(t.pnl), ret = n(t.return_pct), alpha = n(t.alpha_pct);
    const why = EXIT_WORDS[t.exit_reason ?? ""] ?? (t.exit_reason || "closed");
    return `${t.symbol}: ${t.qty} share${Number(t.qty) === 1 ? "" : "s"} sold at ${money(n(t.exit_price))} (bought at ${money(n(t.entry_price))}) because it ${why}.` +
      (pnl !== null ? ` Result ${usd(pnl)}${ret !== null ? ` (${pct(ret)})` : ""}${alpha !== null ? `, ${pct(alpha)} vs the S&P 500` : ""}.` : "");
  }) : ["Nothing sold" + (kind === "midday" ? " so far today." : " today.")] });

  sections.push({ title: "Still open", lines: open.length ? open.map(t => {
    const p = posBy.get(t.symbol);
    const upl = p ? n(p.unrealized_pl) : null, uplPct = p ? n(p.unrealized_plpc) : null;
    return `${t.symbol}: ${t.qty} share${Number(t.qty) === 1 ? "" : "s"}${n(t.entry_price) !== null ? ` from ${money(n(t.entry_price))}` : " (order pending)"}` +
      (upl !== null ? `, ${upl >= 0 ? "up" : "down"} ${usd(Math.abs(upl))}${uplPct !== null ? ` (${pct(uplPct * 100)})` : ""}` : "") + `; sell by ${plainDate(ymd(t.deadline_date) || null)}.`;
  }) : ["No open positions."] });

  const acct: string[] = [];
  if (equity !== null) acct.push(`Account value ${usd(equity)}${dayPct !== null ? `, ${pct(dayPct)} today` : ""}${cash !== null ? `; cash ${usd(cash)}` : ""}.`);
  if (sells.length) acct.push(`Realised result today: ${usd(realised)}.`);
  const idea = ideas[0];
  if (idea && idea.considered) acct.push(`Ideas the AI raised today: ${idea.considered}; ${idea.considered - idea.skipped} bought, ${idea.skipped} skipped by the rules (see the Trades page for each reason).`);
  if (!acct.length) acct.push("Account figures were not available from Alpaca at the time of this email.");
  sections.push({ title: "Account", lines: acct });

  const app = env.appUrl();
  const footer = [`Full detail, every reason and the news links: ${app}/trades`, "Paper trading only; nothing here is investment advice."];

  const text = [intro, "", ...sections.flatMap(s => [s.title.toUpperCase(), ...s.lines.map(l => `- ${l}`), ""]), ...footer].join("\n");
  const linkify = (s: string) => esc(s).replace(/(https?:\/\/[^\s"<]+)/g, '<a href="$1">$1</a>');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1f2937;max-width:640px">` +
    `<p>${esc(intro)}</p>` +
    sections.map(s => `<h3 style="font-size:16px;margin:18px 0 6px">${esc(s.title)}</h3><ul style="padding-left:20px;margin:0">${s.lines.map(l => `<li style="margin:4px 0">${linkify(l)}</li>`).join("")}</ul>`).join("") +
    `<p style="margin-top:18px;color:#6b7280;font-size:13px">${footer.map(linkify).join("<br>")}</p></div>`;

  const id = await sendMail({ to: env.reportTo(), subject, text, html, classification: "digest", actionTaken: `${label} (run ${run.id})` });
  run.note(`${label} sent: ${buys.length} bought, ${sells.length} sold, ${open.length} open`, { messageId: id });
  return { sent: id, buys: buys.length, sells: sells.length, open: open.length };
}
