// Deterministic risk gate + sizing. Nothing the LLM says can bypass these checks.
import { one, q } from "../db";
import { alpaca } from "../alpaca";
import { askJson } from "../gemini";
import { nyDate, type Rules, type RuleParams } from "../config";
import type { Run } from "../runs";
import type { Analysis, Candidate, NewsRow } from "./analyze";
import { TRUST_START, blendedScore, effectiveParams, num, sizePosition, textMentionsCompany } from "./util";

const ALLOWED_EXCHANGES = new Set(["NYSE", "NASDAQ", "ARCA", "AMEX", "BATS"]);
/** Hard daily cap: at most this many buys may be opened in a single New York trading day. */
export const MAX_BUYS_PER_DAY = 20;

/** 20-day average traded value and 14-day average daily range (%), from daily bars. Null if unknown. */
export async function marketQuality(symbol: string): Promise<{ advUsd: number | null; atrPct: number | null }> {
  try {
    const from = new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10);
    const bars = ((await alpaca.dailyBars(symbol, from)).bars ?? []).filter(b => b.c > 0);
    const last20 = bars.slice(-20), last14 = bars.slice(-14);
    if (last20.length < 5) return { advUsd: null, atrPct: null };
    const advUsd = last20.reduce((s, b) => s + b.c * b.v, 0) / last20.length;
    const atrPct = (last14.reduce((s, b) => s + (b.h - b.l) / b.c, 0) / last14.length) * 100;
    return { advUsd, atrPct };
  } catch {
    return { advUsd: null, atrPct: null };
  }
}

export type Accepted = Candidate & {
  price: number; qty: number; score: number; sourceKey: string; sourceTrust: number; assetName: string; cited: NewsRow[];
  equity: number;
};
export type Rejected = { symbol: string; why: string; candidate: Candidate; score: number | null; sourceTrust: number | null; sourceKey?: string | null };

export async function recordDecision(d: {
  runId: number; symbol: string; conviction: number | null; sourceTrust: number | null; score: number | null;
  action: "buy" | "skip"; reason: string; skipReason: string | null; newsIds: number[]; sourceKey?: string | null;
}) {
  // source_trust is the effective trust used in the score; learned_trust / manual_weight snapshot its two factors.
  await q(
    `INSERT INTO decisions (run_id, symbol, conviction, source_trust, score, action, reason, skip_reason, news_ids, source_key, learned_trust, manual_weight)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::int[],$10,
       (SELECT trust FROM sources WHERE key = $10), (SELECT manual_weight FROM sources WHERE key = $10))`,
    [d.runId, d.symbol, d.conviction, d.sourceTrust, d.score, d.action, d.reason, d.skipReason, d.newsIds, d.sourceKey ?? null],
  ).catch(e => console.error("decision insert failed", e));
}

const candReason = (c: Candidate) => `${c.catalyst} — ${c.thesis}${c.risks ? ` Risks: ${c.risks}` : ""}`;

/** Sector check against the model-reported sector (Alpaca assets carry no sector field). */
function sectorBlocked(c: Candidate, assetName: string, p: RuleParams): string | null {
  const hay = `${c.sector} ${assetName}`.toLowerCase();
  return p.blockedSectors.find(s => hay.includes(s)) ?? null;
}

/** Optional LLM double-check of each surviving candidate against the investment head's free-text conditions. Fails closed. */
async function extraInstructionCheck(run: Run, rules: Rules, list: { c: Candidate; assetName: string }[]): Promise<Map<string, { ok: boolean; why: string }>> {
  const out = new Map<string, { ok: boolean; why: string }>();
  if (!rules.extra_instructions?.length || !list.length) return out;
  try {
    const r = await askJson<{ verdicts?: { symbol?: string; allowed?: boolean; why?: string }[] }>({
      purpose: "rule_check", runId: run.id, temperature: 0,
      system: `You are a compliance officer. For each proposed BUY, decide whether it complies with EVERY one of the investment head's
binding instructions. When an instruction is ambiguous, or you are unsure, answer allowed=false. Return ONLY JSON:
{"verdicts":[{"symbol":"ABC","allowed":true,"why":"short justification naming the instruction(s) checked"}]}`,
      prompt: `Today (New York): ${nyDate()}. An instruction that starts on a later date does not apply yet; one that ended before today no longer applies.\n\nBinding instructions:\n${rules.extra_instructions.map((s, i) => `${i + 1}. ${s}`).join("\n")}\n\nProposed buys:\n` +
        list.map(({ c, assetName }) => `- ${c.symbol} (${assetName}; sector: ${c.sector || "unknown"}): ${c.catalyst}. ${c.thesis}`).join("\n"),
    });
    for (const v of r.verdicts || []) if (v.symbol) out.set(String(v.symbol).toUpperCase(), { ok: v.allowed === true, why: String(v.why || "") });
  } catch (e) {
    run.note("risk: extra-instruction check failed — rejecting all candidates (fail closed)", String(e));
    run.problem("compliance check of the investment head's instructions", e);
  }
  for (const { c } of list) if (!out.has(c.symbol)) out.set(c.symbol, { ok: false, why: "no compliance verdict" });
  return out;
}

export async function riskFilter(run: Run, rules: Rules, analysis: Analysis): Promise<{ accepted: Accepted[]; rejected: Rejected[] }> {
  const p = effectiveParams(rules);
  const accepted: Accepted[] = [];
  const rejected: Rejected[] = [];
  const reject = (c: Candidate, why: string, score: number | null = null, sourceTrust: number | null = null, sourceKey: string | null = null) =>
    rejected.push({ symbol: c.symbol, why, candidate: c, score, sourceTrust, sourceKey });

  const [account, positions, openOrders, ourOpen, todayBuysRow] = await Promise.all([
    alpaca.account(), alpaca.positions(), alpaca.orders("open"),
    q<{ symbol: string }>("SELECT symbol FROM trades WHERE status IN ('pending','open')"),
    one<{ n: number }>(
      `SELECT count(*)::int AS n FROM trades
        WHERE status <> 'cancelled' AND (created_at AT TIME ZONE 'America/New_York')::date = $1::date`,
      [nyDate()],
    ),
  ]);
  const boughtToday = Number(todayBuysRow?.n ?? 0);
  const equity = Number(account.equity), cash = Number(account.cash);

  // Halt: no new positions after a bad day or a deep drawdown. Exits still run.
  const dayPct = Number(account.last_equity) ? (equity / Number(account.last_equity) - 1) * 100 : 0;
  const peak = num((await one<{ peak: number }>("SELECT max(equity) AS peak FROM equity_snapshots"))?.peak);
  const ddPct = peak ? (equity / peak - 1) * 100 : 0;
  const halt = dayPct <= -p.dailyLossPct ? `the account is down ${Math.abs(dayPct).toFixed(1)}% today (limit ${p.dailyLossPct}%)`
    : ddPct <= -p.maxDrawdownPct ? `the account is ${Math.abs(ddPct).toFixed(1)}% below its peak (limit ${p.maxDrawdownPct}%)` : null;
  if (halt) {
    for (const c of analysis.candidates) reject(c, `trading halted: ${halt}`);
    run.problem("risk: trading halted", new Error(halt));
    return { accepted: [], rejected };
  }
  const held = new Set<string>([...positions.map(x => x.symbol), ...openOrders.map(o => o.symbol), ...ourOpen.map(t => t.symbol)]);
  const openCount = Math.max(new Set([...positions.map(x => x.symbol), ...ourOpen.map(t => t.symbol)]).size, ourOpen.length);

  // Cash already promised to unfilled buy orders (cash balance doesn't reflect them yet).
  const pendingBuys = openOrders.filter(o => o.side === "buy");
  const pendingPx = await alpaca.latestTrades([...new Set(pendingBuys.map(o => o.symbol))]).catch(() => ({} as Record<string, number>));
  const pendingBuyValue = pendingBuys.reduce((s, o) => s + (Number(o.qty) - Number(o.filled_qty || 0)) * (pendingPx[o.symbol] ?? 0) * 1.02, 0);

  // 1) Per-candidate deterministic validation.
  type Scored = { c: Candidate; price: number; score: number; sourceKey: string; sourceTrust: number; assetName: string; cited: NewsRow[] };
  const scored: Scored[] = [];
  const seen = new Set<string>();
  for (const c of analysis.candidates) {
    if (seen.has(c.symbol)) { reject(c, "duplicate candidate"); continue; }
    seen.add(c.symbol);
    if (!/^[A-Z]{1,5}(\.[A-Z])?$/.test(c.symbol)) { reject(c, "invalid symbol format"); continue; }
    if (!c.news_ids.length) { reject(c, "no news cited"); continue; }
    const bad = c.news_ids.filter(id => !analysis.batch.has(id));
    if (bad.length) { reject(c, `cited news ids not in analysed batch: ${bad.join(",")}`); continue; }
    const cited = c.news_ids.map(id => analysis.batch.get(id)!);
    if (!c.catalyst.trim() || !c.thesis.trim()) { reject(c, "missing catalyst/thesis"); continue; }
    if (c.expected_move_pct <= 0) { reject(c, "not a long thesis (expected move ≤ 0)"); continue; }
    if (p.blockedSymbols.includes(c.symbol)) { reject(c, "symbol blocked by rules"); continue; }
    if (held.has(c.symbol)) { reject(c, "already held or order pending"); continue; }

    const asset = await alpaca.asset(c.symbol);
    if (!asset) { reject(c, "unknown asset"); continue; }
    if (!asset.tradable || asset.status !== "active") { reject(c, "asset not tradable/active"); continue; }
    if (!ALLOWED_EXCHANGES.has(asset.exchange)) { reject(c, `exchange ${asset.exchange} not allowed`); continue; }
    const sb = sectorBlocked(c, asset.name, p);
    if (sb) { reject(c, `sector blocked by rules (${sb})`); continue; }

    // The cited news must actually be about this company (guards against mis-attributed citations).
    const about = cited.some(n => n.symbols.includes(c.symbol) || textMentionsCompany(`${n.headline} ${n.summary ?? ""}`, c.symbol, asset.name));
    if (!about) { reject(c, "cited news does not mention this company"); continue; }

    // Effective trust (learned × manual weight, 0..2, every source starts at 1) of the best cited source.
    let sourceKey = cited[0].source_key, sourceTrust = -1;
    for (const n of cited) {
      const t = analysis.sources.get(n.source_key)?.trust ?? TRUST_START;
      if (t > sourceTrust) { sourceTrust = t; sourceKey = n.source_key; }
    }
    // Trust is the main input; the AI's conviction in the news is the other part (see blendedScore in util.ts).
    const score = blendedScore(c.conviction, sourceTrust, p.trustWeight);
    if (score < p.minScore) { reject(c, `score ${score.toFixed(2)} is below minScore ${p.minScore}`, score, sourceTrust, sourceKey); continue; }

    const price = num(await alpaca.latestTrade(c.symbol).catch(() => null));
    if (!price) { reject(c, "no price available", score, sourceTrust, sourceKey); continue; }
    if (price < p.minPrice) { reject(c, `price $${price} < minPrice $${p.minPrice}`, score, sourceTrust, sourceKey); continue; }

    // Quality filters. A stop-loss only makes sense on a liquid stock whose normal daily range is smaller than the stop.
    const cooled = await one("SELECT 1 FROM trades WHERE symbol = $1 AND status = 'closed' AND exit_reason = 'stop_loss' AND exit_at > now() - make_interval(days => $2)", [c.symbol, p.cooldownDays]);
    if (cooled) { reject(c, `cooling down: stopped out of ${c.symbol} within ${p.cooldownDays} days`, score, sourceTrust, sourceKey); continue; }
    const src = await one<{ trades: number; wins: number; status: string }>("SELECT trades, wins, status FROM sources WHERE key = $1", [sourceKey]);
    // Discovered sources are measured on trials and cannot trigger a buy until they pass (discover.ts).
    if (src && src.status === "probation") {
      reject(c, `source ${sourceKey} is on probation: its track record is still being measured`, score, sourceTrust, sourceKey); continue;
    }
    if (src && src.trades >= 4 && src.wins / src.trades < p.minSourceWinRate) {
      reject(c, `source ${sourceKey} disabled: ${src.wins} wins in ${src.trades} closed trades`, score, sourceTrust, sourceKey); continue;
    }
    const liq = await marketQuality(c.symbol);
    if (liq.advUsd !== null && liq.advUsd < p.minAdvUsd) { reject(c, `too thinly traded: $${(liq.advUsd / 1e6).toFixed(1)}M a day (min $${p.minAdvUsd / 1e6}M)`, score, sourceTrust, sourceKey); continue; }
    if (liq.atrPct !== null && liq.atrPct > p.maxAtrPct) { reject(c, `too volatile for a ${p.stopLossPct}% stop: average daily range ${liq.atrPct.toFixed(1)}% (max ${p.maxAtrPct}%)`, score, sourceTrust, sourceKey); continue; }

    scored.push({ c, price, score, sourceKey, sourceTrust, assetName: asset.name, cited });
  }

  // 2) Rank, then the investment head's free-text conditions (LLM compliance check, fail-closed).
  scored.sort((a, b) => b.score - a.score || b.sourceTrust - a.sourceTrust);
  const verdicts = await extraInstructionCheck(run, rules, scored.map(s => ({ c: s.c, assetName: s.assetName })));

  // 3) Allocate slots and cash in score order.
  let committed = 0;
  for (const s of scored) {
    const v = verdicts.get(s.c.symbol);
    if (v && !v.ok) { reject(s.c, `fails investment-head instructions: ${v.why}`, s.score, s.sourceTrust, s.sourceKey); continue; }
    if (boughtToday + accepted.length >= MAX_BUYS_PER_DAY) { reject(s.c, `daily buy cap (${MAX_BUYS_PER_DAY} buys per day) reached`, s.score, s.sourceTrust, s.sourceKey); continue; }
    if (accepted.length >= p.maxNewTradesPerRun) { reject(s.c, `maxNewTradesPerRun (${p.maxNewTradesPerRun}) reached`, s.score, s.sourceTrust, s.sourceKey); continue; }
    if (openCount + accepted.length >= p.maxOpenPositions) { reject(s.c, `maxOpenPositions (${p.maxOpenPositions}) reached`, s.score, s.sourceTrust, s.sourceKey); continue; }
    const size = sizePosition({ equity, cash, pendingBuyValue, committedThisRun: committed, price: s.price, score: s.score, params: p });
    if (size.qty < 1) { reject(s.c, size.why ?? "position too small", s.score, s.sourceTrust, s.sourceKey); continue; }
    run.note(`size ${s.c.symbol}: ${size.qty} sh ≈ $${(size.qty * s.price).toFixed(0)} (score ${s.score.toFixed(2)}, tranche ${size.tranche}, ${s.sourceKey} trust ${s.sourceTrust.toFixed(2)})`);
    committed += size.qty * s.price * 1.02;
    accepted.push({ ...s.c, price: s.price, qty: size.qty, score: s.score, sourceKey: s.sourceKey, sourceTrust: s.sourceTrust, assetName: s.assetName, cited: s.cited, equity });
  }

  for (const r of rejected) {
    await recordDecision({
      runId: run.id, symbol: r.symbol, conviction: r.candidate.conviction, sourceTrust: r.sourceTrust, score: r.score,
      action: "skip", reason: candReason(r.candidate), skipReason: r.why, sourceKey: r.sourceKey ?? null, newsIds: r.candidate.news_ids.filter(id => analysis.batch.has(id)),
    });
  }
  // Record the recommendations too (action 'buy'), so the day's picks show on the site even before the order fills.
  for (const a of accepted) {
    await recordDecision({
      runId: run.id, symbol: a.symbol, conviction: a.conviction, sourceTrust: a.sourceTrust, score: a.score,
      action: "buy", reason: candReason(a), skipReason: null, sourceKey: a.sourceKey ?? null, newsIds: a.news_ids.filter(id => analysis.batch.has(id)),
    });
  }
  run.note(`risk: ${accepted.length} accepted, ${rejected.length} rejected`, rejected.map(r => `${r.symbol}: ${r.why}`));
  return { accepted, rejected };
}
