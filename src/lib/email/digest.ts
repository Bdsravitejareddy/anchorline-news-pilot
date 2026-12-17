// Twice-daily trading summaries (midday and end of day).
// Designed to be scannable and low-density: plain-English share impact (no scoring jargon),
// clean tables for trades executed, separate Gainers & Losers tables with totals, and Net Realised.
import { q } from "../db";
import { alpaca } from "../alpaca";
import { env, nyDate } from "../config";
import type { Run } from "../runs";
import { sendMail } from "./send";
import { esc, safeUrl, ymd } from "./util";
import { money, sourceName } from "./trades";
import { explainShareImpact, shortCatalyst } from "./plain-impact";

export type DigestKind = "midday" | "end_of_day";

type TradeRow = {
  id: number; symbol: string; status: string; qty: number; entry_price: number | null; exit_price: number | null;
  entry_at: string | null; exit_at: string | null; deadline_date: unknown; catalyst: string; thesis?: string | null;
  conviction: number | null; source_key: string | null; source_trust: number | null; news_ids: number[];
  exit_reason: string | null; pnl: number | null; return_pct: number | null; alpha_pct: number | null;
};

const EXIT_WORDS: Record<string, string> = {
  stop_loss: "stop-loss", take_profit: "take-profit", deadline: "hold limit",
  pilot_end: "pilot ended", rule_change: "rule change", news: "news", manual: "manual",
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
const signedUsd = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : ""}$${Math.abs(x).toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;
const pct = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(2)}%`;
const shortDate = (d: string | null | undefined) =>
  d ? new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { day: "numeric", month: "short", timeZone: "UTC" }) : "—";

const FONT = "font-family:Arial,Helvetica,sans-serif;";
const C = { text: "#111827", muted: "#6b7280", border: "#e5e7eb", head: "#f9fafb", pos: "#047857", neg: "#b91c1c", accent: "#111827" };
const TH = `${FONT}font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:${C.muted};padding:7px 8px;border-bottom:1px solid ${C.border};background:${C.head};text-align:left;font-weight:bold;`;
const TD = `${FONT}font-size:13px;line-height:18px;color:${C.text};padding:7px 8px;border-bottom:1px solid ${C.border};vertical-align:top;`;
const TF = `${FONT}font-size:13px;line-height:18px;color:${C.text};padding:8px;border-top:2px solid ${C.text};background:${C.head};font-weight:bold;`;

function renderTable(headers: string[], rows: string[][], footer?: string[]): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;width:100%;margin-top:6px;">
<thead><tr>${headers.map((h, i) => `<th style="${TH}${i >= headers.length - 1 ? "text-align:right;" : ""}">${esc(h)}</th>`).join("")}</tr></thead>
<tbody>${rows.map(r => `<tr>${r.map((c, i) => `<td style="${TD}${i >= r.length - 1 ? "text-align:right;white-space:nowrap;" : ""}">${c}</td>`).join("")}</tr>`).join("\n")}</tbody>
${footer ? `<tfoot><tr>${footer.map((c, i) => `<td style="${TF}${i >= footer.length - 1 ? "text-align:right;white-space:nowrap;" : ""}">${c}</td>`).join("")}</tr></tfoot>` : ""}
</table>`;
}

type PerfRow = {
  symbol: string;
  status: string;
  qty: number;
  entry: number | null;
  current: number | null;
  pnl: number;
  pctVal: number | null;
};

export async function sendDigest(run: Run, kind: DigestKind): Promise<{ sent: string; buys: number; sells: number; open: number }> {
  const today = nyDate();
  const since = nyMidnight(today);

  const [buys, sells, open, account, positions] = await Promise.all([
    q<TradeRow>(`SELECT * FROM trades WHERE COALESCE(entry_at, created_at) >= $1 AND status NOT IN ('cancelled','canceled','failed','rejected')
                 ORDER BY COALESCE(entry_at, created_at)`, [since]),
    q<TradeRow>("SELECT * FROM trades WHERE status = 'closed' AND exit_at >= $1 ORDER BY exit_at", [since]),
    q<TradeRow>("SELECT * FROM trades WHERE status IN ('pending','open') ORDER BY deadline_date NULLS LAST, id"),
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

  // Build unified performance rows (open positions + trades sold today) split into Gainers & Losers.
  const perfRows: PerfRow[] = [];
  let investedTotal = 0;
  let unrealised = 0;

  for (const t of open) {
    const p = posBy.get(t.symbol);
    const entry = n(p?.avg_entry_price) ?? n(t.entry_price);
    const current = n(p?.current_price);
    const upl = p ? (n(p.unrealized_pl) ?? 0) : 0;
    const uplPct = p && n(p.unrealized_plpc) !== null ? n(p.unrealized_plpc)! * 100 : null;
    if (entry !== null) investedTotal += Math.abs(entry * Number(t.qty));
    unrealised += upl;
    perfRows.push({
      symbol: t.symbol,
      status: t.status === "pending" ? "Queued" : "Held",
      qty: Number(t.qty),
      entry,
      current,
      pnl: upl,
      pctVal: uplPct,
    });
  }

  for (const t of sells) {
    const entry = n(t.entry_price);
    const exit = n(t.exit_price);
    const pnl = n(t.pnl) ?? 0;
    if (entry !== null) investedTotal += Math.abs(entry * Number(t.qty));
    const why = EXIT_WORDS[t.exit_reason ?? ""] ?? t.exit_reason ?? "sold";
    perfRows.push({
      symbol: t.symbol,
      status: `Sold (${why})`,
      qty: Number(t.qty),
      entry,
      current: exit,
      pnl,
      pctVal: n(t.return_pct),
    });
  }

  const gainers = perfRows.filter(r => r.pnl > 0).sort((a, b) => (b.pctVal ?? 0) - (a.pctVal ?? 0));
  const losers = perfRows.filter(r => r.pnl < 0).sort((a, b) => (a.pctVal ?? 0) - (b.pctVal ?? 0));
  const flatCount = perfRows.length - gainers.length - losers.length;

  const totalGains = gainers.reduce((s, r) => s + r.pnl, 0);
  const totalLosses = losers.reduce((s, r) => s + r.pnl, 0);
  const netCombined = unrealised + realised;
  const returnOnInvested = investedTotal > 0 ? (netCombined / investedTotal) * 100 : null;

  const label = kind === "midday" ? "midday update" : "end-of-day report";
  const dayName = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", day: "numeric", month: "short" }).format(new Date());
  const subject = `Anchorline ${label}, ${dayName}: ${buys.length} bought, ${sells.length} sold` +
    (returnOnInvested !== null ? `, ${pct(returnOnInvested)} on invested` : equity !== null ? `, equity ${usd(equity)}` : "");

  const intro = kind === "midday"
    ? "Quick snapshot of today's trades (New York time)."
    : "End-of-day summary after US market close (New York time).";

  const htmlParts: string[] = [];
  const textParts: string[] = [intro, ""];

  // 1. At-a-glance scorecard
  const summaryRows: [string, string, string][] = [
    ["Account value", equity !== null ? `<b>${esc(usd(equity))}</b>${dayPct !== null ? ` (${esc(pct(dayPct))} today)` : ""}` : "–",
      equity !== null ? `${usd(equity)}${dayPct !== null ? ` (${pct(dayPct)} today)` : ""}` : "–"],
    ["Gain on invested", returnOnInvested !== null
      ? `<b style="color:${netCombined >= 0 ? C.pos : C.neg};">${esc(pct(returnOnInvested))}</b> (${esc(signedUsd(netCombined))} on ${esc(usd(investedTotal))} invested)`
      : "–",
      returnOnInvested !== null ? `${pct(returnOnInvested)} (${signedUsd(netCombined)} on ${usd(investedTotal)} invested)` : "–"],
    ["Total gainers", `<span style="color:${C.pos};font-weight:bold;">${esc(signedUsd(totalGains))}</span> (${gainers.length} stock${gainers.length === 1 ? "" : "s"})`,
      `${signedUsd(totalGains)} (${gainers.length} stocks)`],
    ["Total losers", `<span style="color:${C.neg};font-weight:bold;">${esc(signedUsd(totalLosses))}</span> (${losers.length} stock${losers.length === 1 ? "" : "s"})`,
      `${signedUsd(totalLosses)} (${losers.length} stocks)`],
    ["Net realised (sold today)", `<b style="color:${realised >= 0 ? C.pos : C.neg};">${esc(signedUsd(realised))}</b>${sells.length ? ` (${sells.length} closed)` : " (none sold today)"}`,
      `${signedUsd(realised)}${sells.length ? ` (${sells.length} closed)` : " (none sold today)"}`],
    ["Cash available", cash !== null ? esc(usd(cash)) : "–", cash !== null ? usd(cash) : "–"],
  ];

  htmlParts.push(
    `<h3 style="font-size:15px;margin:16px 0 4px;color:${C.accent};">Summary</h3>` +
    renderTable(["Metric", "Value"], summaryRows.map(r => [`<span style="color:${C.muted};">${esc(r[0])}</span>`, r[1]])),
  );
  textParts.push("SUMMARY", ...summaryRows.map(r => `- ${r[0]}: ${r[2]}`), "");

  // 2. Gainers table
  htmlParts.push(`<h3 style="font-size:15px;margin:20px 0 4px;color:${C.pos};">Gainers (${gainers.length})</h3>`);
  if (gainers.length) {
    htmlParts.push(renderTable(
      ["Stock", "Status", "Qty @ Entry", "Now / Exit", "Gain"],
      gainers.map(r => [
        `<b>${esc(r.symbol)}</b>`,
        `<span style="color:${C.muted};">${esc(r.status)}</span>`,
        `${esc(r.qty)} @ ${r.entry !== null ? esc(money(r.entry)) : "—"}`,
        r.current !== null ? esc(money(r.current)) : "—",
        `<span style="color:${C.pos};font-weight:bold;">${esc(signedUsd(r.pnl))}${r.pctVal !== null ? ` (${esc(pct(r.pctVal))})` : ""}</span>`,
      ]),
      ["Total gainers", `${gainers.length} stock${gainers.length === 1 ? "" : "s"}`, "", "", `<span style="color:${C.pos};">${esc(signedUsd(totalGains))}</span>`],
    ));
    textParts.push(
      `GAINERS (${gainers.length})`,
      ...gainers.map(r => `- ${r.symbol} (${r.status}): ${r.qty} @ ${money(r.entry)} -> ${money(r.current)} | ${signedUsd(r.pnl)}${r.pctVal !== null ? ` (${pct(r.pctVal)})` : ""}`),
      `  Total gainers: ${signedUsd(totalGains)}`,
      "",
    );
  } else {
    htmlParts.push(`<p style="margin:4px 0;color:${C.muted};font-size:13px;">No gainers yet.</p>`);
    textParts.push("GAINERS", "- None yet.", "");
  }

  // 3. Losers table
  htmlParts.push(`<h3 style="font-size:15px;margin:20px 0 4px;color:${C.neg};">Losers (${losers.length})</h3>`);
  if (losers.length) {
    htmlParts.push(renderTable(
      ["Stock", "Status", "Qty @ Entry", "Now / Exit", "Loss"],
      losers.map(r => [
        `<b>${esc(r.symbol)}</b>`,
        `<span style="color:${C.muted};">${esc(r.status)}</span>`,
        `${esc(r.qty)} @ ${r.entry !== null ? esc(money(r.entry)) : "—"}`,
        r.current !== null ? esc(money(r.current)) : "—",
        `<span style="color:${C.neg};font-weight:bold;">${esc(signedUsd(r.pnl))}${r.pctVal !== null ? ` (${esc(pct(r.pctVal))})` : ""}</span>`,
      ]),
      ["Total losers", `${losers.length} stock${losers.length === 1 ? "" : "s"}`, "", "", `<span style="color:${C.neg};">${esc(signedUsd(totalLosses))}</span>`],
    ));
    textParts.push(
      `LOSERS (${losers.length})`,
      ...losers.map(r => `- ${r.symbol} (${r.status}): ${r.qty} @ ${money(r.entry)} -> ${money(r.current)} | ${signedUsd(r.pnl)}${r.pctVal !== null ? ` (${pct(r.pctVal)})` : ""}`),
      `  Total losers: ${signedUsd(totalLosses)}`,
      "",
    );
  } else {
    htmlParts.push(`<p style="margin:4px 0;color:${C.muted};font-size:13px;">No losers.</p>`);
    textParts.push("LOSERS", "- None.", "");
  }

  if (flatCount > 0) {
    htmlParts.push(`<p style="margin:6px 0 0;color:${C.muted};font-size:12px;">Plus ${flatCount} flat/queued position${flatCount === 1 ? "" : "s"} at $0.00.</p>`);
  }

  // 4. Trades executed today (clean table with plain-English share impact, no scoring methodology)
  htmlParts.push(`<h3 style="font-size:15px;margin:22px 0 4px;color:${C.accent};">Trades bought today (${buys.length})</h3>`);
  if (buys.length) {
    htmlParts.push(renderTable(
      ["Stock", "Qty @ Price", "News", "What it means for the share", "Sell by"],
      buys.map(t => {
        const nw = (t.news_ids ?? []).map(id => newsById.get(Number(id))).find(Boolean);
        const px = n(t.entry_price);
        const url = nw ? safeUrl(nw.url) : null;
        const srcTag = nw ? (url ? `<a href="${esc(url)}" style="color:${C.muted};font-size:11px;">${esc(sourceName(nw.source_key))}</a>` : `<span style="color:${C.muted};font-size:11px;">${esc(sourceName(nw.source_key))}</span>`) : "";
        return [
          `<b>${esc(t.symbol)}</b>`,
          `${esc(t.qty)} @ ${px !== null ? esc(money(px)) : "mkt"}`,
          `${esc(shortCatalyst(t.catalyst, 80))}${srcTag ? `<br>${srcTag}` : ""}`,
          esc(explainShareImpact(t.catalyst, t.thesis)),
          esc(shortDate(ymd(t.deadline_date) || null)),
        ];
      }),
    ));
    textParts.push(
      `TRADES BOUGHT TODAY (${buys.length})`,
      ...buys.map(t => {
        const px = n(t.entry_price);
        return `- ${t.symbol} (${t.qty} @ ${px !== null ? money(px) : "mkt"}, sell by ${shortDate(ymd(t.deadline_date) || null)}): ${shortCatalyst(t.catalyst, 85)} — ${explainShareImpact(t.catalyst, t.thesis)}`;
      }),
      "",
    );
  } else {
    htmlParts.push(`<p style="margin:4px 0;color:${C.muted};font-size:13px;">Nothing bought ${kind === "midday" ? "so far today" : "today"}.</p>`);
    textParts.push("TRADES BOUGHT TODAY", `- Nothing bought ${kind === "midday" ? "so far today" : "today"}.`, "");
  }

  const app = env.appUrl();
  const footer = [
    `Live dashboard & full trade log: ${app}/trades`,
    "Paper trading only; nothing here is investment advice.",
  ];
  textParts.push(...footer);

  const html = `<!doctype html><html><body style="margin:0;padding:16px;background:#ffffff;${FONT}color:${C.text};">
<div style="max-width:720px;margin:0 auto;">
  <p style="margin:0 0 10px;font-size:14px;color:${C.muted};">${esc(intro)}</p>
  ${htmlParts.join("\n")}
  <p style="margin-top:20px;padding-top:10px;border-top:1px solid ${C.border};color:${C.muted};font-size:12px;">
    <a href="${esc(app)}/trades" style="color:${C.text};font-weight:bold;">Open live dashboard &amp; trade log →</a><br>
    Paper trading only; nothing here is investment advice.
  </p>
</div></body></html>`;

  const id = await sendMail({ to: env.reportTo(), subject, text: textParts.join("\n"), html, classification: "digest", actionTaken: `${label} (run ${run.id})` });
  run.note(`${label} sent: ${buys.length} bought, ${sells.length} sold, ${open.length} open`, { messageId: id });
  return { sent: id, buys: buys.length, sells: sells.length, open: open.length };
}
