// Operator preview (CRON_SECRET): run the analysis on the current unanalysed news WITHOUT marking it analysed,
// recording decisions or placing orders. Shows the market-reaction lines and the model's candidates with scores.
import { NextResponse } from "next/server";
import { authorized, Run } from "@/lib/runs";
import { getRules } from "@/lib/config";
import { analyzeNews } from "@/lib/engine/analyze";
import { MIN_CONVICTION } from "@/lib/engine/risk";
import { effectiveParams } from "@/lib/engine/util";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: Request) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const run = new Run(0, "preview", true);
  const rules = await getRules();
  const p = effectiveParams(rules);
  const a = await analyzeNews(run, rules, { preview: true });
  const candidates = a.candidates.map(c => {
    const trust = Math.max(0, ...c.news_ids.map(id => a.sources.get(a.batch.get(id)?.source_key ?? "")?.trust ?? 0));
    const score = c.conviction * trust;
    return { ...c, trust: +trust.toFixed(2), score: +score.toFixed(2),
      passes: c.conviction >= MIN_CONVICTION && score >= p.minScore,
      cited: c.news_ids.map(id => a.batch.get(id)?.headline ?? `(id ${id} not in batch)`) };
  });
  return NextResponse.json({ batchSize: a.batch.size, minScore: p.minScore, minConviction: MIN_CONVICTION,
    macroNote: a.macroNote, noTradeReason: a.noTradeReason, candidates, log: run.log });
}
