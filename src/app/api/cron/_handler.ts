import { NextResponse } from "next/server";
import { Run, authorized } from "@/lib/runs";
import { tradingLive, isLastPilotDay } from "@/lib/config";
import { tradingCycle, exitCycle } from "@/lib/engine";
import { processInbox, sendDailyReport } from "@/lib/email";

type Step = "inbox" | "trade" | "exit" | "report";

/** Shared cron runner. Every step is isolated: one failure is logged, the rest still run. */
export async function runCron(req: Request, kind: string, steps: Step[]) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const run = await Run.start(kind, !tradingLive());
  const out: Record<string, unknown> = { run: run.id, dryRun: run.dryRun };
  let firstError: unknown = null;
  for (const step of steps) {
    try {
      if (step === "inbox") out.inbox = await processInbox(run);
      if (step === "trade") out.trade = await tradingCycle(run);
      if (step === "exit") out.exit = await exitCycle(run, isLastPilotDay());
      if (step === "report") { await run.flush(); await sendDailyReport(run); out.report = "sent"; }
      run.note(`step ${step} ok`, out[step]);
    } catch (e) {
      firstError ??= e;
      run.note(`step ${step} FAILED: ${(e as Error).message}`);
      out[step] = { error: (e as Error).message };
    }
  }
  await run.finish(firstError ?? undefined);
  return NextResponse.json(out, { status: firstError ? 500 : 200 });
}
