import { q, one } from "../db";
import { env, getRules, tradingLive, nyDate } from "../config";
import type { Run } from "../runs";
import { sendMail } from "./send";
import { recentIncidentsWithStatus } from "../incidents";
import { esc, istDate, num, pct, safeUrl, shortDay, signedUsd, toDate, usd, ymd, fmtTime } from "./util";
import { explainShareImpact, shortCatalyst } from "./plain-impact";

const START_CAPITAL = 100_000;
const TRADE_TARGET = 20;

type TradeRow = {
  id: number; symbol: string; status: string; qty: number; entry_price: number | null; exit_price: number | null;
  entry_at: unknown; exit_at: unknown; deadline_date: unknown; catalyst: string; reason: string; news_ids: number[] | null;
  source_key: string | null; conviction: number | null; exit_reason: string | null; pnl: number | null; return_pct: number | null;
  spy_return_pct: number | null; alpha_pct: number | null; lesson: string | null; stop_price: number | null; take_profit_price: number | null;
  created_at: unknown;
};
type NewsRow = { id: number; url: string; headline: string; source_key: string };
type Snap = { taken_at: unknown; equity: number; cash: number; positions_value: number; spy_price: number | null };

// ---------------------------------------------------------------- data

async function loadReportData() {
  const last = await one<{ received_at: unknown }>(
    "SELECT received_at FROM emails WHERE classification = 'report' AND direction = 'out' ORDER BY received_at DESC LIMIT 1");
  const since = toDate(last?.received_at) ?? new Date(0);
  const sinceIso = since.toISOString();

  const tradeCols = `id, symbol, status, qty, entry_price, exit_price, entry_at, exit_at, deadline_date, catalyst, reason, news_ids, source_key,
    conviction, exit_reason, pnl, return_pct, spy_return_pct, alpha_pct, lesson, stop_price, take_profit_price, created_at`;

  const [bought, sold, open, closedAgg, latest, sinceSnap, firstSpy, latestSpy, ruleChanges, trust, costSince, costTotal, lastTradeRun] = await Promise.all([
    q<TradeRow>(`SELECT ${tradeCols} FROM trades
      WHERE status <> 'cancelled' AND (status = 'pending' OR created_at > $1 OR entry_at > $1)
      ORDER BY coalesce(entry_at, created_at)`, [sinceIso]),
    q<TradeRow>(`SELECT ${tradeCols} FROM trades WHERE status = 'closed' AND exit_at > $1 ORDER BY exit_at`, [sinceIso]),
    q<TradeRow>(`SELECT ${tradeCols} FROM trades WHERE status = 'open' ORDER BY deadline_date NULLS LAST, entry_at`),
    one<{ n: number; pnl: number; wins: number; avg_alpha: number | null }>(
      `SELECT count(*)::int AS n, coalesce(sum(pnl),0)::float AS pnl, count(*) FILTER (WHERE pnl > 0)::int AS wins, avg(alpha_pct)::float AS avg_alpha
       FROM trades WHERE status = 'closed'`),
    one<Snap>("SELECT taken_at, equity, cash, positions_value, spy_price FROM equity_snapshots ORDER BY taken_at DESC LIMIT 1"),
    one<Snap>("SELECT taken_at, equity, cash, positions_value, spy_price FROM equity_snapshots WHERE taken_at <= $1 ORDER BY taken_at DESC LIMIT 1", [sinceIso]),
    one<Snap>("SELECT taken_at, equity, cash, positions_value, spy_price FROM equity_snapshots WHERE spy_price IS NOT NULL AND spy_price > 0 ORDER BY taken_at ASC LIMIT 1"),
    one<Snap>("SELECT taken_at, equity, cash, positions_value, spy_price FROM equity_snapshots WHERE spy_price IS NOT NULL AND spy_price > 0 ORDER BY taken_at DESC LIMIT 1"),
    q<{ summary: string; created_at: unknown; after: { applied?: string[]; added_instructions?: string[]; removed_instructions?: string[]; close_symbols?: string[]; notes?: string[] } | null }>(
      "SELECT summary, created_at, after FROM rule_changes WHERE created_at > $1 ORDER BY created_at", [sinceIso]),
    q<{ source_key: string; name: string | null; first_old: number | null; last_new: number | null; n: number; current: number | null }>(
      `SELECT h.source_key, s.name, s.trust AS current,
              (array_agg(h.old_trust ORDER BY h.created_at ASC))[1] AS first_old,
              (array_agg(h.new_trust ORDER BY h.created_at DESC))[1] AS last_new,
              count(*)::int AS n
       FROM trust_history h LEFT JOIN sources s ON s.key = h.source_key
       WHERE h.created_at > $1 GROUP BY h.source_key, s.name, s.trust ORDER BY h.source_key`, [sinceIso]),
    one<{ cost: number; calls: number }>("SELECT coalesce(sum(cost_usd),0)::float AS cost, count(*)::int AS calls FROM ai_usage WHERE created_at > $1", [sinceIso]),
    one<{ cost: number }>("SELECT coalesce(sum(cost_usd),0)::float AS cost FROM ai_usage"),
    one<{ id: number; kind: string; started_at: unknown; log: unknown; dry_run: boolean; status: string }>(
      "SELECT id, kind, started_at, log, dry_run, status FROM runs WHERE kind IN ('morning','midday','afternoon') ORDER BY started_at DESC LIMIT 1"),
  ]);

  // Only count buys that actually belong to "since last report": pending (queued for open) or created/entered since.
  const newsIds = [...new Set([...bought, ...sold].flatMap(t => t.news_ids || []))].filter(n => Number.isInteger(n));
  const news = newsIds.length
    ? await q<NewsRow>("SELECT id, url, headline, source_key FROM news_items WHERE id = ANY($1::int[])", [newsIds])
    : [];

  let skips: { symbol: string; skip_reason: string | null; reason: string | null; score: number | null }[] = [];
  if (lastTradeRun) {
    skips = await q("SELECT symbol, skip_reason, reason, score FROM decisions WHERE run_id = $1 AND action = 'skip' ORDER BY score DESC NULLS LAST LIMIT 8", [lastTradeRun.id]);
  }

  return { since, hasPrevReport: !!last, bought, sold, open, closedAgg, latest, sinceSnap, firstSpy, latestSpy, ruleChanges, trust, costSince, costTotal, lastTradeRun, news, skips };
}

/** Pull a "no trade" reason out of a run's JSON log. */
function noTradeReasons(log: unknown): string[] {
  if (!Array.isArray(log)) return [];
  const out: string[] = [];
  for (const e of log as { msg?: unknown; data?: unknown }[]) {
    const d = e?.data as Record<string, unknown> | undefined;
    if (d && typeof d === "object" && !Array.isArray(d) && d.noTradeReason) out.push(String(d.noTradeReason));
    // Inbox/report steps share the run log; their "skipping" lines are not trading reasons.
    else if (typeof e?.msg === "string" && !/^(inbox|report|step )/i.test(e.msg) && /no[ -]?trade|nothing to (buy|trade)|no candidates|skipp/i.test(e.msg)) out.push(e.msg);
  }
  return [...new Set(out)].slice(0, 5);
}

// ---------------------------------------------------------------- rendering helpers

const FONT = "font-family:Arial,Helvetica,sans-serif;";
const C = { text: "#1f2937", muted: "#6b7280", border: "#e5e7eb", head: "#f3f4f6", pos: "#047857", neg: "#b91c1c", accent: "#0f3d5e" };
const TD = `${FONT}font-size:13px;line-height:18px;color:${C.text};padding:6px 8px;border-bottom:1px solid ${C.border};vertical-align:top;`;
const TH = `${FONT}font-size:12px;line-height:16px;color:${C.muted};padding:6px 8px;border-bottom:1px solid ${C.border};background:${C.head};text-align:left;font-weight:bold;`;

function color(n: number | null): string {
  return n === null ? C.text : n > 0 ? C.pos : n < 0 ? C.neg : C.text;
}
function colored(v: unknown, s: string): string {
  return `<span style="color:${color(num(v))};">${esc(s)}</span>`;
}
function section(title: string, inner: string): string {
  return `<tr><td style="padding:18px 0 6px 0;${FONT}font-size:16px;line-height:22px;font-weight:bold;color:${C.accent};">${esc(title)}</td></tr>
<tr><td style="padding:0;">${inner}</td></tr>`;
}
function table(headers: string[], rows: string[][]): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;width:100%;">
<tr>${headers.map(h => `<th style="${TH}">${esc(h)}</th>`).join("")}</tr>
${rows.map(r => `<tr>${r.map(c => `<td style="${TD}">${c}</td>`).join("")}</tr>`).join("\n")}
</table>`;
}
function para(html: string, muted = false): string {
  return `<p style="margin:0 0 8px 0;${FONT}font-size:13px;line-height:19px;color:${muted ? C.muted : C.text};">${html}</p>`;
}
function list(items: string[]): string {
  return `<ul style="margin:0 0 8px 18px;padding:0;">${items.map(i => `<li style="margin:0 0 4px 0;${FONT}font-size:13px;line-height:19px;color:${C.text};">${i}</li>`).join("")}</ul>`;
}
function trunc(s: string | null | undefined, n: number): string {
  const t = (s || "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

// ---------------------------------------------------------------- main

export async function sendDailyReport(run: Run): Promise<void> {
  const d = await loadReportData();
  const rules = await getRules().catch(() => null);
  const now = new Date();
  const newsById = new Map(d.news.map(n => [n.id, n]));
  const appUrl = safeUrl(env.appUrl());

  // ---- headline numbers
  const equity = num(d.latest?.equity);
  const totalRetPct = equity !== null ? (equity / START_CAPITAL - 1) * 100 : null;
  const prevEq = num(d.sinceSnap?.equity);
  const dayChange = equity !== null && prevEq !== null && d.hasPrevReport ? equity - prevEq : null;
  const dayChangePct = dayChange !== null && prevEq ? (dayChange / prevEq) * 100 : null;

  const buys = d.bought;
  const queued = buys.filter(b => b.status === "pending");
  const sells = d.sold;
  const completed = d.closedAgg?.n ?? 0;
  const hasFilledTrades = d.open.length > 0 || completed > 0;

  let spyLine: string | null = null;
  let spyText: string | null = null;
  const s0 = num(d.firstSpy?.spy_price), s1 = num(d.latestSpy?.spy_price), e0 = num(d.firstSpy?.equity), e1 = num(d.latestSpy?.equity);
  if (s0 && s1 && e0 && e1 && d.firstSpy && d.latestSpy && toDate(d.firstSpy.taken_at)?.getTime() !== toDate(d.latestSpy.taken_at)?.getTime()) {
    const spyRet = (s1 / s0 - 1) * 100, ourRet = (e1 / e0 - 1) * 100;
    const prefix = hasFilledTrades ? "Portfolio" : "Cash portfolio vs. market";
    spyText = `${prefix} ${pct(ourRet)} vs S&P 500 (SPY) ${pct(spyRet)} since ${ymd(d.firstSpy.taken_at)} (diff ${pct(ourRet - spyRet)}${hasFilledTrades ? "" : "; strategy benchmark starts after first fill"})`;
    spyLine = `${prefix} ${colored(ourRet, pct(ourRet))} vs S&amp;P 500 (SPY) ${colored(spyRet, pct(spyRet))} since ${esc(ymd(d.firstSpy.taken_at))} → diff <b>${colored(ourRet - spyRet, pct(ourRet - spyRet))}</b>${hasFilledTrades ? "" : ` <span style="color:${C.muted};">(strategy benchmark starts after first fill)</span>`}`;
  }

  const reportDay = shortDay(istDate(now));
  const subject = `Anchorline pilot — daily report ${reportDay}: ${queued.length} queued · ${d.open.length} held · ${completed} closed, ` +
    (equity !== null ? `equity ${usd(equity, 0)} (${pct(totalRetPct)})` : "equity n/a");

  const html: string[] = [];
  const text: string[] = [];
  const sinceLabel = d.hasPrevReport ? `since last report (${fmtTime(d.since, "Asia/Kolkata", "IST")})` : "since the pilot began";

  // ---- Summary
  const sumRows: [string, string, string][] = [
    ["Equity", equity !== null ? `<b>${esc(usd(equity))}</b>` : "no snapshot yet", equity !== null ? usd(equity) : "no snapshot yet"],
    ["Change " + (d.hasPrevReport ? "since last report" : ""), dayChange !== null ? colored(dayChange, `${signedUsd(dayChange)} (${pct(dayChangePct)})`) : "–",
      dayChange !== null ? `${signedUsd(dayChange)} (${pct(dayChangePct)})` : "–"],
    ["Total return vs $100,000", totalRetPct !== null ? colored(totalRetPct, `${signedUsd(equity! - START_CAPITAL)} (${pct(totalRetPct)})`) : "–",
      totalRetPct !== null ? `${signedUsd(equity! - START_CAPITAL)} (${pct(totalRetPct)})` : "–"],
    [hasFilledTrades ? "vs SPY" : "Cash portfolio vs. market", spyLine ?? "not enough snapshots yet", spyText ?? "not enough snapshots yet"],
    ["Cash / invested", d.latest ? `${esc(usd(d.latest.cash))} / ${esc(usd(d.latest.positions_value))}` : "–", d.latest ? `${usd(d.latest.cash)} / ${usd(d.latest.positions_value)}` : "–"],
    ["Orders & positions", `<b>${queued.length} queued · ${d.open.length} held · ${completed} closed</b> (target ${TRADE_TARGET}) · realised P&amp;L ${colored(d.closedAgg?.pnl, signedUsd(d.closedAgg?.pnl ?? 0))}` +
      (completed ? ` · ${d.closedAgg?.wins ?? 0} winners${d.closedAgg?.avg_alpha !== null && d.closedAgg?.avg_alpha !== undefined ? ` · avg alpha ${esc(pct(d.closedAgg.avg_alpha))}` : ""}` : ""),
      `${queued.length} queued · ${d.open.length} held · ${completed} closed (target ${TRADE_TARGET}), realised P&L ${signedUsd(d.closedAgg?.pnl ?? 0)}${completed ? `, ${d.closedAgg?.wins ?? 0} winners` : ""}`],
  ];
  if (rules?.params.tradingPaused) sumRows.push(["Status", `<b style="color:${C.neg};">TRADING PAUSED</b>`, "TRADING PAUSED"]);
  if (!tradingLive(nyDate())) sumRows.push(["Mode", "Dry run (outside pilot window — no real paper orders)", "Dry run (outside pilot window)"]);
  html.push(section("Summary", table(["", ""], sumRows.map(r => [`<span style="color:${C.muted};">${esc(r[0])}</span>`, r[1]]))));
  text.push("SUMMARY", ...sumRows.map(r => `- ${r[0]}: ${r[2]}`), "");

  // ---- Bought
  const newsLinks = (ids: number[] | null) => (ids || []).map(id => newsById.get(id)).filter((n): n is NewsRow => !!n);
  if (buys.length) {
    html.push(section(`Bought ${sinceLabel}`, table(["Stock", "Qty @ entry", "News", "What it means for the share"], buys.map(b => {
      const link = newsLinks(b.news_ids)[0];
      const u = link ? safeUrl(link.url) : null;
      return [
        `<b>${esc(b.symbol)}</b>${b.status === "pending" ? `<br><span style="color:${C.muted};font-size:12px;">queued for open</span>` : ""}`,
        `${esc(b.qty)} @ ${b.entry_price !== null ? esc(usd(b.entry_price)) : "market"}${b.deadline_date ? `<br><span style="color:${C.muted};font-size:12px;">sell by ${esc(ymd(b.deadline_date))}</span>` : ""}`,
        `${esc(shortCatalyst(b.catalyst, 90))}${link ? `<br>${u ? `<a href="${esc(u)}" style="color:${C.accent};font-size:12px;">Read source</a>` : `<span style="color:${C.muted};font-size:12px;">${esc(trunc(link.headline, 60))}</span>`}` : ""}`,
        esc(explainShareImpact(b.catalyst)),
      ];
    }))));
    text.push(`BOUGHT ${sinceLabel.toUpperCase()}`);
    for (const b of buys) {
      text.push(`- ${b.symbol} ${b.qty} @ ${b.entry_price !== null ? usd(b.entry_price) : "market"}${b.status === "pending" ? " (queued)" : ""}${b.deadline_date ? `, sell by ${ymd(b.deadline_date)}` : ""}: ${shortCatalyst(b.catalyst, 90)} — ${explainShareImpact(b.catalyst)}`);
    }
    text.push("");
  }

  // ---- Sold
  if (sells.length) {
    html.push(section(`Sold ${sinceLabel}`, table(["Stock", "Exit", "P&L", "Return / alpha vs SPY", "Lesson"], sells.map(t => [
      `<b>${esc(t.symbol)}</b><br><span style="color:${C.muted};font-size:12px;">${esc(t.qty)} sh</span>`,
      `${esc(t.exit_reason || "–")}<br><span style="color:${C.muted};font-size:12px;">${esc(usd(t.entry_price))} → ${esc(usd(t.exit_price))}</span>`,
      colored(t.pnl, signedUsd(t.pnl)),
      `${colored(t.return_pct, pct(t.return_pct))} / ${colored(t.alpha_pct, pct(t.alpha_pct))}`,
      esc(trunc(t.lesson, 300) || "–"),
    ]))));
    text.push(`SOLD ${sinceLabel.toUpperCase()}`);
    for (const t of sells) text.push(`- ${t.symbol} ${t.qty} sh, exit: ${t.exit_reason || "–"}, ${usd(t.entry_price)} -> ${usd(t.exit_price)}, P&L ${signedUsd(t.pnl)} (${pct(t.return_pct)}), alpha ${pct(t.alpha_pct)}`,
      ...(t.lesson ? [`  Lesson: ${trunc(t.lesson, 300)}`] : []));
    text.push("");
  }

  // ---- No trades — why
  if (!buys.length && !sells.length) {
    const reasons: string[] = [];
    if (rules?.params.tradingPaused) reasons.push("Trading is paused by the rules.");
    if (!tradingLive(nyDate())) reasons.push(`Outside the pilot window (${env.pilotStart()} to ${env.pilotEnd()}) — the system runs in dry-run mode.`);
    if (d.lastTradeRun) {
      reasons.push(...noTradeReasons(d.lastTradeRun.log));
      if (d.lastTradeRun.status === "error") reasons.push(`The last trading run (#${d.lastTradeRun.id}) ended with an error.`);
      if (d.lastTradeRun.status === "timeout") reasons.push(`The last trading run (#${d.lastTradeRun.id}) was cut off by the 5-minute limit before it finished.`);
    } else reasons.push("No trading run has completed yet.");
    const skipItems = d.skips.map(s => `<b>${esc(s.symbol)}</b>${s.score !== null ? ` (score ${esc(Number(s.score).toFixed(2))})` : ""}: ${esc(trunc(s.skip_reason || s.reason || "no reason recorded", 200))}`);
    const inner = (reasons.length ? list(reasons.map(esc)) : para("The engine found no candidate that met the rules.")) +
      (skipItems.length ? para(`Candidates considered and skipped in the last run${d.lastTradeRun ? ` (${esc(d.lastTradeRun.kind)}, ${esc(fmtTime(toDate(d.lastTradeRun.started_at) ?? now, "Asia/Kolkata", "IST"))})` : ""}:`) + list(skipItems) : "");
    html.push(section("No trades — why", inner));
    text.push("NO TRADES — WHY", ...(reasons.length ? reasons : ["The engine found no candidate that met the rules."]).map(r => `- ${r}`),
      ...(d.skips.length ? ["Skipped candidates:", ...d.skips.map(s => `  - ${s.symbol}: ${trunc(s.skip_reason || s.reason || "no reason recorded", 200)}`)] : []), "");
  }

  // ---- Open positions
  if (d.open.length || queued.length) {
    const rows = [...d.open, ...queued].map(t => [
      `<b>${esc(t.symbol)}</b>${t.status === "pending" ? ` <span style="color:${C.muted};font-size:12px;">(queued)</span>` : ""}`,
      `${esc(t.qty)} @ ${t.entry_price !== null ? esc(usd(t.entry_price)) : "market"}`,
      t.stop_price !== null || t.take_profit_price !== null ? `${esc(usd(t.stop_price))} / ${esc(usd(t.take_profit_price))}` : "–",
      `<b>${esc(t.deadline_date ? shortDay(ymd(t.deadline_date)) : "–")}</b>`,
    ]);
    html.push(section("Open positions", table(["Stock", "Qty @ entry", "Stop / target", "Must sell by"], rows)));
    text.push("OPEN POSITIONS", ...[...d.open, ...queued].map(t =>
      `- ${t.symbol} ${t.qty} @ ${t.entry_price !== null ? usd(t.entry_price) : "market"}${t.status === "pending" ? " (queued)" : ""}, stop ${usd(t.stop_price)} / target ${usd(t.take_profit_price)}, sell by ${t.deadline_date ? ymd(t.deadline_date) : "–"}`), "");
  }

  // ---- Rule changes
  if (d.ruleChanges.length) {
    const items = d.ruleChanges.map(r => {
      const a = r.after || {};
      const details = [...(a.applied || []), ...(a.added_instructions || []).map(x => `New instruction: ${x}`),
        ...(a.removed_instructions || []).map(x => `Removed: ${x}`), ...(a.notes || []).map(x => `Note: ${x}`)];
      return { head: `${fmtTime(toDate(r.created_at) ?? now, "Asia/Kolkata", "IST")}: ${r.summary}`, details };
    });
    html.push(section("Rule changes applied", list(items.map(i => `<b>${esc(i.head)}</b>${i.details.length ? `<br>${i.details.map(esc).join("<br>")}` : ""}`))));
    text.push("RULE CHANGES APPLIED", ...items.flatMap(i => [`- ${i.head}`, ...i.details.map(x => `    ${x}`)]), "");
  }

  // ---- System health (errors in the last 24h, deduplicated & marked ✓ Resolved when recovered)
  const incidents = await recentIncidentsWithStatus(24, 10).catch(() => []);
  if (incidents.length) {
    const htmlItems = incidents.map(i => {
      const cnt = i.count > 1 ? ` (${i.count}×)` : "";
      if (i.resolved) {
        return `<span style="display:inline-block;background:#ecfdf5;color:${C.pos};border:1px solid #a7f3d0;padding:1px 6px;border-radius:3px;font-size:11px;font-weight:bold;">✓ RESOLVED</span> ` +
          `<b>${esc(i.title)}${esc(cnt)}</b><br>` +
          `<span style="color:${C.muted};">${esc(i.resolvedNote ?? "Recovered automatically.")}${i.resolvedAt ? ` Verified ${esc(fmtTime(toDate(i.resolvedAt) ?? now, "Asia/Kolkata", "IST"))}.` : ""}</span>`;
      }
      const badge = i.severity === "critical"
        ? `<span style="display:inline-block;background:#fef2f2;color:${C.neg};border:1px solid #fecaca;padding:1px 6px;border-radius:3px;font-size:11px;font-weight:bold;">NEEDS ATTENTION</span>`
        : `<span style="display:inline-block;background:#fffbeb;color:#92400e;border:1px solid #fde68a;padding:1px 6px;border-radius:3px;font-size:11px;font-weight:bold;">WARNING</span>`;
      return `${badge} <b>${esc(i.title)}${esc(cnt)}</b><br>` +
        `What happened: ${esc(i.what)}<br>Why: ${esc(i.root_cause)}<br>What to do: ${esc(i.next_steps.join(" "))}`;
    });
    const textItems = incidents.flatMap(i => {
      const cnt = i.count > 1 ? ` (${i.count}x)` : "";
      if (i.resolved) {
        return [`- [✓ RESOLVED] ${i.title}${cnt}: ${i.resolvedNote ?? "Recovered automatically."}`];
      }
      return [
        `- [${i.severity === "critical" ? "NEEDS ATTENTION" : "WARNING"}] ${i.title}${cnt}`,
        `    What happened: ${i.what}`,
        `    Why: ${i.root_cause}`,
        `    What to do: ${i.next_steps.join(" ")}`,
      ];
    });
    html.push(section("System health", list(htmlItems)));
    text.push("SYSTEM HEALTH", ...textItems, "");
  } else {
    html.push(section("System health", para(`<span style="color:${C.pos};font-weight:bold;">✓ Healthy</span> — No errors in the last 24 hours.`)));
    text.push("SYSTEM HEALTH", "- ✓ Healthy — No errors in the last 24 hours.", "");
  }

  // ---- Source trust
  if (d.trust.length) {
    const rows = d.trust.map(t => {
      const delta = (num(t.last_new) ?? 0) - (num(t.first_old) ?? 0);
      return [esc(t.name || t.source_key), `${esc(num(t.first_old)?.toFixed(2) ?? "–")} → <b>${esc(num(t.last_new)?.toFixed(2) ?? "–")}</b>`,
        colored(delta, (delta > 0 ? "+" : "") + delta.toFixed(2)), esc(t.n)];
    });
    html.push(section("Source trust changes", table(["Source", "Trust", "Change", "Trades scored"], rows)));
    text.push("SOURCE TRUST CHANGES", ...d.trust.map(t => `- ${t.name || t.source_key}: ${num(t.first_old)?.toFixed(2) ?? "–"} -> ${num(t.last_new)?.toFixed(2) ?? "–"} (${t.n} trade(s))`), "");
  }

  // ---- Cost
  const costSince = num(d.costSince?.cost) ?? 0, costTotal = num(d.costTotal?.cost) ?? 0;
  const costLine = `AI (Gemini): ${usd(costSince, 4)} ${d.hasPrevReport ? "since last report" : "so far"} (${d.costSince?.calls ?? 0} calls); ${usd(costTotal, 4)} total for the pilot.`;
  const infraLine = "Infrastructure (hosting, database, scheduler, Alpaca paper account, email, news feeds) runs on free tiers: $0.";
  html.push(section("Cost of running", para(esc(costLine)) + para(esc(infraLine), true)));
  text.push("COST OF RUNNING", `- ${costLine}`, `- ${infraLine}`, "");

  // ---- Footer
  if (appUrl) {
    html.push(`<tr><td style="padding:18px 0 0 0;"><a href="${esc(appUrl)}" style="display:inline-block;background:${C.accent};color:#ffffff;${FONT}font-size:14px;font-weight:bold;text-decoration:none;padding:10px 16px;border-radius:4px;">Open the live dashboard</a></td></tr>`);
    text.push(`Dashboard: ${appUrl}`);
  }
  html.push(`<tr><td style="padding:16px 0 0 0;${FONT}font-size:11px;line-height:16px;color:${C.muted};">Automated report from the Anchorline Capital news-driven pilot (Alpaca paper account, $100,000 start). Generated ${esc(fmtTime(now, "Asia/Kolkata", "IST"))} / ${esc(fmtTime(now, "America/New_York", "ET"))}. Reply to this email with questions; only the investment head can change the pilot's rules.</td></tr>`);

  const fullHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#ffffff;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ffffff;"><tr><td align="center" style="padding:16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:720px;width:100%;">
<tr><td style="${FONT}font-size:20px;line-height:26px;font-weight:bold;color:${C.accent};padding:0 0 4px 0;">Anchorline pilot — daily report ${esc(reportDay)}</td></tr>
<tr><td style="${FONT}font-size:13px;line-height:18px;color:${C.muted};padding:0 0 4px 0;">Covers ${esc(sinceLabel)}. Sent before the US open.</td></tr>
${html.join("\n")}
</table></td></tr></table></body></html>`;

  const fullText = [`Anchorline pilot — daily report ${reportDay}`, `Covers ${sinceLabel}.`, "", ...text,
    "Automated report from the Anchorline Capital news-driven pilot (Alpaca paper account)."].join("\n");

  const id = await sendMail({ to: env.reportTo(), subject, html: fullHtml, text: fullText, classification: "report", actionTaken: `daily report (run ${run.id})` });
  run.note("report: sent", { messageId: id, to: env.reportTo(), subject });
}
