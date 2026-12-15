// Engine entry points used by the cron routes.
//   tradingCycle: reconcile → ingest news → analyse → risk gate → execute
//   exitCycle:    reconcile → exits → reconcile
import { getRules, isLastPilotDay, nyDate } from "../config";
import { alpaca } from "../alpaca";
import type { Run } from "../runs";
import { reconcile } from "./reconcile";
import { ingestNews } from "./news";
import { analyzeNews } from "./analyze";
import { riskFilter } from "./risk";
import { executeBuys } from "./execute";
import { runExits, type ExitAction } from "./exits";
import { effectiveParams, sleep } from "./util";

export { reconcile } from "./reconcile";
export { ingestNews } from "./news";
export { runExits, closeTrade } from "./exits";
export type { ExitAction } from "./exits";

export type TradingCycleResult = {
  ingested: number;
  candidates: number;
  bought: { symbol: string; qty: number; reason: string }[];
  skipped: { symbol: string; why: string }[];
  noTradeReason?: string;
};

/** How long after the run starts the news analysis must be done (Vercel stops functions at 300s). */
const ANALYSIS_DEADLINE_MS = 200_000;

export async function tradingCycle(run: Run): Promise<TradingCycleResult> {
  await reconcile(run).catch(e => run.problem("reconcile (sync with Alpaca)", e));
  const ingested = await ingestNews(run);
  const rules = await getRules();
  const p = effectiveParams(rules);
  const out: TradingCycleResult = { ingested, candidates: 0, bought: [], skipped: [] };

  if (p.tradingPaused) {
    out.noTradeReason = "Trading paused by rule (tradingPaused=true).";
    run.note(out.noTradeReason);
    return out;
  }
  // Don't burn fresh news on an analysis whose orders couldn't be placed (weekend/holiday/after hours):
  // leave it unanalysed for the next session's morning run.
  const clock = await alpaca.clock();
  const today = nyDate();
  if (!clock.is_open && nyDate(new Date(clock.next_open)) !== today) {
    out.noTradeReason = `Market closed (next open ${clock.next_open}); news ingested, analysis deferred.`;
    run.note(out.noTradeReason);
    return out;
  }

  // The host stops a run after 5 minutes: finish reading news by ~200s so risk checks, orders and the report still fit.
  const analysis = await analyzeNews(run, rules, { deadline: run.startedAt + ANALYSIS_DEADLINE_MS });
  out.candidates = analysis.candidates.length;
  if (!analysis.candidates.length) {
    out.noTradeReason = analysis.noTradeReason ?? "No candidates.";
    return out;
  }
  const { accepted, rejected } = await riskFilter(run, rules, analysis);
  out.skipped.push(...rejected.map(r => ({ symbol: r.symbol, why: r.why })));
  const exec = await executeBuys(run, rules, accepted);
  out.bought = exec.bought;
  out.skipped.push(...exec.skipped);
  if (!out.bought.length) out.noTradeReason = accepted.length ? "Approved candidates were not executed (see skipped)." : "No candidate passed the risk rules.";
  return out;
}

export async function exitCycle(run: Run, final = isLastPilotDay()): Promise<{ exits: ExitAction[]; closed: string[] }> {
  await reconcile(run).catch(e => run.problem("reconcile (sync with Alpaca)", e));
  const exits = await runExits(run, { final });
  if (exits.some(e => e.orderId)) await sleep(3000); // give market orders a moment to fill before re-syncing
  const r = await reconcile(run);
  return { exits, closed: r.closed };
}
