// LLM analysis: the freshest unanalysed news, read in batches (in parallel across Gemini keys) within a time budget.
// The model only PROPOSES candidates; every hard rule is enforced afterwards in risk.ts.
import { q } from "../db";
import { askJson, keyCount } from "../gemini";
import { mapLimit } from "./sec8kText";
import { env, nyDate, type Rules } from "../config";
import type { Run } from "../runs";
import { clamp, dateStr, effectiveParams, num, tradingDaysLeft } from "./util";
import { alpaca } from "../alpaca";
import { formatReaction, marketReactions, type Reaction } from "./market";

export type NewsRow = {
  id: number; source_key: string; url: string; headline: string; summary: string | null; symbols: string[]; published_at: string | null;
};
/** `trust` is the EFFECTIVE trust = clamp(learned × manual_weight, 0, 2); every source starts at 1. Learning only ever updates learned_trust. */
export type SourceRow = {
  key: string; name: string; kind: string; trust: number; learned_trust: number; manual_weight: number;
  trades: number; wins: number; cum_alpha: number;
};

export const effectiveTrust = (learned: number, weight: number) => clamp(learned * weight, 0, 2);

export type Candidate = {
  symbol: string; news_ids: number[]; catalyst: string; thesis: string; conviction: number;
  expected_move_pct: number; horizon_days: number; risks: string; sector: string;
};
export type Analysis = {
  batch: Map<number, NewsRow>;           // exactly the news the model saw (citations must come from here)
  candidates: Candidate[];
  macroNote: string | null;
  noTradeReason: string | null;
  sources: Map<string, SourceRow>;
};

const MAX_ITEMS = 240;            // unanalysed items read per run (was 80)
const BATCH_SIZE = 40;            // items per Gemini call (60 timed out at 100s); calls run in parallel, one per API key
const SUMMARY_CHARS = 280;
const SEC8K_SUMMARY_CHARS = 1700; // 8-K item list + opening of the press release (see sec8kText.ts)
const PER_SOURCE_CAP = 80;
const PILOT_TARGET_TRADES = 20;

const SYSTEM = `You are the event-driven equity analyst for Anchorline Capital's news-driven paper-trading pilot.
Your job: find, in the supplied news batch ONLY, specific company-level events that are clearly GOOD news for a US-listed
stock, and propose buying it for the next 1-3 trading days, with a written reason anyone can check.

How we trade (read this first):
- We cannot be faster than the market. By the time we read a headline, the first price reaction has already happened.
  That is expected and is NOT a reason to skip: we are betting that clearly good, material company news keeps supporting
  the stock over the next few days. A stock that has already risen on its news is still a valid buy.
- Positions start small ($100) and grow only for news sources that prove right. A reasonable trade that loses costs little
  and teaches us which sources to trust, so do not hold back a clear, specific, positive event out of caution.

Hard constraints (violations are discarded by deterministic code, so don't waste candidates on them):
- Long-only. Liquid US-listed common stocks on NYSE/NASDAQ/NYSE American/Arca. No OTC, no penny stocks (< $5), no ETFs,
  funds, SPACs, warrants, units, preferreds, or bankruptcy/delisting situations.
- Every candidate must be caused by a specific, identifiable news event in the batch. Cite the news ids ([id]) of the items
  that report it; only ids from this batch are valid. Do not cite generic sector/macro news as the reason for a stock pick.
- Positions are held at most the stated number of trading days, so the news should matter within that window.
- Do not propose symbols we already hold or have pending.
- Treat the investment head's instructions as binding constraints that override your own preferences.

Good news to act on:
- Earnings beats, raised guidance, record results; analyst upgrades and price-target raises; contract wins, partnerships and
  large customer deals; regulatory approvals (FDA and similar); product launches with real revenue impact; buybacks and
  dividend increases; insider buying; index inclusion; activist stakes.
- Also valid: a sharp overreaction gap-down (8% or more) on news that does not break the company often rebounds within
  3 days, especially after a down day for the S&P 500.
- The price reaction shown after each news line as {mkt: ...} is context for risk, not a veto.

Skip only clear traps:
- Company-breaking news: fraud, accounting problems, going-concern doubts, delisting, bankruptcy, a failed pivotal trial,
  dilutive financing by a cash-burning small cap. Energy stocks moving with the oil price.
- M&A targets after a cash deal is announced (the price is pinned at the offer, so there is no upside left).
- Pure promotion with no business impact: awards, "named to a list", conference attendance, routine 8-K items.
- News that is not about the company itself (sector or macro commentary).

conviction (0..1) = how clearly and strongly the news is positive for this stock over the next few trading days:
  0.5-0.65 = clearly positive but ordinary (a routine upgrade, a modest contract, a solid beat);
  0.65-0.8 = strong, material news (a big beat with raised guidance, a major contract, an approval);
  above 0.8 = exceptional. Below 0.5 = not clearly positive.
- Consider source reliability: SEC filings are primary documents; newswire releases are written by the company and can oversell.
- If nothing in the batch is clearly good company news, return zero candidates.

Return ONLY JSON of the form:
{"candidates":[{"symbol":"ABC","news_ids":[123],"catalyst":"one-line description of the specific event",
"thesis":"2-3 sentences: why this should move the price within the holding window","conviction":0.0,
"expected_move_pct":0.0,"horizon_days":1,"risks":"main ways this goes wrong","sector":"GICS-style sector"}],
"macro_note":"one sentence on the macro backdrop from the batch, or null",
"no_trade_reason":"if candidates is empty, why; else null"}`;

export async function loadSources(): Promise<Map<string, SourceRow>> {
  const rows = await q<Omit<SourceRow, "learned_trust">>("SELECT key, name, kind, trust, COALESCE(manual_weight, 1) AS manual_weight, trades, wins, cum_alpha FROM sources");
  return new Map(rows.map(r => {
    const learned = Number(r.trust), weight = Number(r.manual_weight);
    return [r.key, { ...r, learned_trust: learned, manual_weight: weight, trust: effectiveTrust(learned, weight) }];
  }));
}

/** Default time allowed for the whole analysis when the caller gives no deadline. */
const DEFAULT_ANALYSIS_BUDGET_MS = 150_000;
/** Don't start a batch with less time left than this; it is left unanalysed for the next run. */
const MIN_BATCH_TIME_MS = 25_000;
/** Per-call limit for one batch. */
const BATCH_TIMEOUT_MS = 100_000;

/**
 * `deadline` (epoch ms): the analysis must be finished by then, so the run still has time to check risk and place orders
 * before the host's 5-minute limit. Batches that cannot finish in time are left unanalysed for the next run.
 */
export async function analyzeNews(run: Run, rules: Rules, opts: { preview?: boolean; deadline?: number } = {}): Promise<Analysis> {
  const deadline = opts.deadline ?? Date.now() + DEFAULT_ANALYSIS_BUDGET_MS;
  const params = effectiveParams(rules);
  const sources = await loadSources();

  // Freshest unanalysed items, company-specific first; a few macro items for context.
  const news = await q<NewsRow>(
    `SELECT id, source_key, url, headline, summary, symbols, published_at FROM (
       SELECT *, row_number() OVER (PARTITION BY source_key ORDER BY (cardinality(symbols) > 0 OR source_key = 'google_alerts') DESC, COALESCE(published_at, fetched_at) DESC) AS rn
       FROM news_items WHERE analyzed = false AND COALESCE(published_at, fetched_at) > now() - interval '24 hours'
         AND source_key NOT IN (SELECT key FROM sources WHERE manual_weight <= 0)  -- weight 0 = source muted from the dashboard
     ) t WHERE rn <= $2  -- per-source cap so 8-K volume can't crowd out the newswires
     ORDER BY (cardinality(symbols) > 0 OR source_key = 'google_alerts') DESC, COALESCE(published_at, fetched_at) DESC LIMIT $1`, [MAX_ITEMS, PER_SOURCE_CAP]);
  const batch = new Map(news.map(n => [n.id, n]));
  if (!news.length) return { batch, candidates: [], macroNote: null, noTradeReason: "No fresh unanalysed news in the last 24h.", sources };

  const [open, lessons, completed, daysLeft] = await Promise.all([
    q<{ symbol: string; status: string; deadline_date: string | null; catalyst: string }>(
      "SELECT symbol, status, deadline_date, catalyst FROM trades WHERE status IN ('pending','open') ORDER BY id"),
    q<{ symbol: string; alpha_pct: number | null; lesson: string }>(
      "SELECT symbol, alpha_pct, lesson FROM trades WHERE status = 'closed' AND lesson IS NOT NULL ORDER BY exit_at DESC NULLS LAST LIMIT 10"),
    q<{ n: number }>("SELECT count(*)::int AS n FROM trades WHERE status = 'closed' AND entry_at >= $1::date", [env.pilotStart()]),
    tradingDaysLeft().catch(() => null),
  ]);
  const completedN = completed[0]?.n ?? 0;

  // How each news stock has already traded (gap, move today, prior day), plus SPY and whether the market is open.
  const [reactions, clock] = await Promise.all([
    marketReactions(news.flatMap(n => n.symbols.slice(0, 3))).catch(() => new Map<string, Reaction>()),
    alpaca.clock().catch(() => null),
  ]);
  const marketOpen = !!clock?.is_open;
  const mkt = (syms: string[]) => {
    const lines = syms.slice(0, 3).map(sym => reactions.get(sym)).filter((r): r is Reaction => !!r).map(r => formatReaction(r, marketOpen));
    return lines.length ? ` {mkt: ${lines.join(" | ")}}` : "";
  };
  const spy = reactions.get("SPY");

  const fmtNewsOf = (items: NewsRow[]) => items.map(n => {
    const pub = n.published_at ? new Date(n.published_at).toISOString().slice(0, 16).replace("T", " ") + "Z" : "unknown";
    const sum = (n.summary || "").slice(0, n.source_key === "sec_8k" ? SEC8K_SUMMARY_CHARS : SUMMARY_CHARS);
    return `[${n.id}] (${n.source_key}, ${pub}) ${n.symbols.length ? n.symbols.join(",") : "-"} | ${n.headline}${sum ? ` — ${sum}` : ""}${mkt(n.symbols)}`;
  }).join("\n");

  const extra = rules.extra_instructions?.length
    ? rules.extra_instructions.map((s, i) => `${i + 1}. ${s}`).join("\n")
    : "(none)";

  const promptFor = (chunk: NewsRow[]) => `Today (New York): ${nyDate()}.
Session: ${marketOpen ? "market OPEN — market orders fill now" : "PRE-OPEN — market orders fill at today's open"}.
Market: ${spy ? formatReaction(spy, marketOpen) : "SPY data unavailable"}.

## Source reliability (0..2; every source starts at 1.0 = no track record). Effective trust = learned trust (from our realised alpha) × manual weight set by the desk. A source below 1.0 has been leading us wrong, so its news needs more conviction; a source above 1.0 has been right and gets bigger positions. Judge the news itself: your conviction is about the event, not the source.
${[...sources.values()].map(s => s.manual_weight <= 0
    ? `- ${s.key}: ${s.name} — MUTED by the desk (manual weight 0); its items are excluded`
    : `- ${s.key}: ${s.name} — effective trust ${s.trust.toFixed(2)} (learned ${s.learned_trust.toFixed(2)} × manual weight ${s.manual_weight.toFixed(1)}; ${s.trades} trades, ${s.wins} beat SPY)`).join("\n")}

## Current rules
- Max holding period: ${params.maxHoldTradingDays} trading days (entry day counts as day 1).
- Stop-loss ${params.stopLossPct}%, take-profit ${params.takeProfitPct}% (bracket orders). The take-profit is a CAP that locks in an
  unusually large gain early, not a required move: positions also exit at market on their deadline, so a catalyst worth
  +2-4% over the window is a valid trade. Judge candidates on expected move vs. the stop-loss risk.
- Blocked symbols: ${params.blockedSymbols.join(", ") || "none"}. Blocked sectors: ${params.blockedSectors.join(", ") || "none"}.
- Minimum price $${params.minPrice}. At most ${params.maxNewTradesPerRun} new positions this run.

## BINDING instructions from the investment head (must be obeyed; they override everything except the hard constraints)
${extra}

## Already held or pending (do not propose these)
${open.length ? open.map(o => `- ${o.symbol} (${o.status}, exit by ${dateStr(o.deadline_date) ?? "?"}): ${o.catalyst}`).join("\n") : "(none)"}

## Pace
Completed trades so far in the pilot: ${completedN} of a ${PILOT_TARGET_TRADES}-trade target. Trading days left including today: ${daysLeft ?? "unknown"}.
Every proposal needs a specific, checkable positive event about the company; within that, prefer acting over waiting.

## Lessons from our recent closed trades
${lessons.length ? lessons.map(l => `- ${l.symbol} (alpha ${l.alpha_pct?.toFixed(2) ?? "?"}%): ${l.lesson}`).join("\n") : "(none yet)"}

## News batch (format: [id] (source, published UTC) symbols | headline — summary {mkt: price reaction so far})
${fmtNewsOf(chunk)}

Propose at most ${Math.max(params.maxNewTradesPerRun + 2, 3)} candidates, best first.`;

  type Raw = { candidates?: unknown[]; macro_note?: unknown; no_trade_reason?: unknown };

  // Split the batch and read the chunks in parallel: one Gemini call per API key at a time.
  const chunks: NewsRow[][] = [];
  for (let i = 0; i < news.length; i += BATCH_SIZE) chunks.push(news.slice(i, i + BATCH_SIZE));
  type Outcome = { ok: true; raw: Raw } | { ok: false; error: unknown } | { ok: false; deferred: true };
  const results = await mapLimit(chunks, keyCount(), async (chunk): Promise<Outcome> => {
    const left = deadline - Date.now();
    if (left < MIN_BATCH_TIME_MS) return { ok: false, deferred: true }; // out of time: next run reads it
    try {
      const call = () => askJson<Raw>({
        purpose: "analysis", runId: run.id, system: SYSTEM, prompt: promptFor(chunk), temperature: 0.2,
        timeoutMs: Math.min(BATCH_TIMEOUT_MS, deadline - Date.now()),
      });
      let raw: Raw;
      try {
        raw = await call();
      } catch (e) {
        // A slow answer gets one more try if there is still time for it; any other error is passed on.
        const again = deadline - Date.now();
        if (!/timed out/i.test(String((e as Error)?.message || e)) || again < MIN_BATCH_TIME_MS) throw e;
        raw = await call();
      }
      // Only mark as analysed once the model actually saw them (a failed call leaves them for the next run).
      // (A preview leaves them unanalysed so the real run still sees them.)
      if (!opts.preview) await q("UPDATE news_items SET analyzed = true WHERE id = ANY($1::int[])", [chunk.map(n => n.id)]);
      return { ok: true, raw };
    } catch (error) {
      return { ok: false, error };
    }
  });
  const deferred = results.filter(r => !r.ok && "deferred" in r).length;
  const errors = results.flatMap(r => (!r.ok && "error" in r ? [r.error] : []));
  const read = results.length - deferred - errors.length;
  if (deferred) run.note(`analysis: ${deferred} of ${results.length} batches left for the next run (time budget used up)`);
  if (!read && errors.length) throw errors[0]; // nothing read and something broke: fail the step as before
  if (errors.length) run.problem(`analysis (${errors.length} of ${results.length} batches)`, errors[0]);

  // Merge the batches: one candidate per symbol (highest conviction wins; news ids from all its batches).
  const bySymbol = new Map<string, Candidate>();
  let macroNote: string | null = null;
  let modelNoTrade: string | null = null;
  for (const r of results) {
    if (!r.ok) continue;
    const raw = r.raw;
    if (!macroNote && raw?.macro_note) macroNote = String(raw.macro_note);
    if (!modelNoTrade && raw?.no_trade_reason) modelNoTrade = String(raw.no_trade_reason);
    for (const c of Array.isArray(raw?.candidates) ? raw.candidates : []) {
      const o = (c || {}) as Record<string, unknown>;
      const symbol = String(o.symbol ?? "").trim().toUpperCase().replace(/^\$/, "");
      if (!symbol) continue;
      const cand: Candidate = {
        symbol,
        news_ids: (Array.isArray(o.news_ids) ? o.news_ids : []).map(x => num(x)).filter((x): x is number => x !== null).map(Math.trunc),
        catalyst: String(o.catalyst ?? "").slice(0, 400),
        thesis: String(o.thesis ?? "").slice(0, 1200),
        conviction: clamp(num(o.conviction) ?? 0, 0, 1),
        expected_move_pct: num(o.expected_move_pct) ?? 0,
        horizon_days: num(o.horizon_days) ?? 1,
        risks: String(o.risks ?? "").slice(0, 600),
        sector: String(o.sector ?? "").slice(0, 80),
      };
      const prev = bySymbol.get(symbol);
      if (!prev) bySymbol.set(symbol, cand);
      else {
        const keep = cand.conviction > prev.conviction ? cand : prev;
        keep.news_ids = [...new Set([...prev.news_ids, ...cand.news_ids])];
        bySymbol.set(symbol, keep);
      }
    }
  }
  const candidates = [...bySymbol.values()].sort((a, b) => b.conviction - a.conviction);
  const noTradeReason = modelNoTrade && !candidates.length ? modelNoTrade : candidates.length ? null : "Model found no qualifying catalyst.";
  const batches = results.map(r => r.ok
    ? { status: "read", candidates: (Array.isArray(r.raw.candidates) ? r.raw.candidates.length : 0), noTradeReason: typeof r.raw.no_trade_reason === "string" ? r.raw.no_trade_reason : null }
    : { status: "deferred" in r ? "deferred" : "error", candidates: 0, noTradeReason: null });
  run.note(`analysis: ${news.length} news items in ${chunks.length} batch(es) → ${candidates.length} candidates`, { macroNote, noTradeReason, batches });
  return { batch, candidates, macroNote, noTradeReason, sources };
}
