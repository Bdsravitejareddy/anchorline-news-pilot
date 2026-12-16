import { NextResponse } from "next/server";
import { Run, authorized } from "@/lib/runs";
import { env, tradingLive, isLastPilotDay, nyDate } from "@/lib/config";
import { tradingCycle, exitCycle, reconcile } from "@/lib/engine";
import { processInbox, sendDailyReport } from "@/lib/email";
import { sendDigest } from "@/lib/email/digest";

type Step = "inbox" | "sync" | "trade" | "exit" | "report" | "digest";

/**
 * The daily trading slots, in New York time. Each slot runs at most once per day, inside its window.
 * Vercel's daily crons can fire anywhere in their hour, so the 10-minute external scheduler (/api/cron/inbox) also starts
 * a slot as soon as its window opens; whichever call comes first runs it, and the other is skipped.
 */
export const SLOTS: { kind: string; steps: Step[]; start: string; end: string }[] = [
  { kind: "morning", steps: ["inbox", "sync", "report"], start: "06:00", end: "09:25" }, // pre-open daily report (no buys before 10:30 NY)
  { kind: "midday", steps: ["inbox", "trade"], start: "10:30", end: "11:45" },            // 1 hour after US open (09:30 -> 10:30 NY)
  { kind: "afternoon", steps: ["inbox", "trade"], start: "12:00", end: "13:30" },
  { kind: "midday_report", steps: ["inbox", "sync", "digest"], start: "13:35", end: "14:25" }, // trades so far today
  { kind: "exit", steps: ["inbox", "exit"], start: "14:30", end: "15:45" },               // before the close
  { kind: "eod_report", steps: ["inbox", "sync", "digest"], start: "16:05", end: "18:00" },  // after the close
];

/** New York date, weekday (0 = Sunday) and HH:MM for a moment. */
export function nyClock(d = new Date()): { date: string; weekday: number; hm: string } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(d).map(p => [p.type, p.value]));
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday);
  return { date: nyDate(d), weekday, hm: `${parts.hour}:${parts.minute}` };
}

/** The instant a slot opens on a New York date (DST-safe: tries both UTC offsets New York uses). */
export function slotStartInstant(date: string, hm: string): Date {
  for (const offset of ["-05:00", "-04:00"]) {
    const d = new Date(`${date}T${hm}:00${offset}`);
    if (nyClock(d).hm === hm && nyDate(d) === date) return d;
  }
  return new Date(`${date}T${hm}:00-05:00`);
}

/** The slot whose window is open now and that has not run yet today (pilot weekdays only), if any. */
export async function dueSlot(now = new Date()) {
  const c = nyClock(now);
  if (c.weekday === 0 || c.weekday === 6) return null;
  if (c.date < env.pilotStart() || c.date > env.pilotEnd()) return null;
  for (const s of SLOTS) {
    if (c.hm < s.start || c.hm >= s.end) continue;
    if (!(await Run.slotTaken(s.kind, slotStartInstant(c.date, s.start)))) return s;
  }
  return null;
}

/** The 10-minute scheduler: runs a due trading slot if one is open, otherwise the plain inbox check + Alpaca sync. */
export async function runScheduled(req: Request) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const slot = await dueSlot();
  return slot ? runCron(req, slot.kind, slot.steps) : runCron(req, "inbox", ["inbox", "sync"]);
}

/** Shared cron runner. Every step is isolated: one failure is logged, the rest still run. */
export async function runCron(req: Request, kind: string, steps: Step[]) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const slot = SLOTS.find(s => s.kind === kind);
  let run: Run | null;
  if (slot) {
    // A trading slot runs once per day: skip if it already ran since it opened today (e.g. Vercel's cron arriving late).
    const c = nyClock();
    const opened = slotStartInstant(c.date, slot.start);
    run = c.hm >= slot.start ? await Run.startSlot(kind, !tradingLive(), opened) : await Run.start(kind, !tradingLive());
    if (!run) return NextResponse.json({ skipped: `${kind} already ran today (since ${slot.start} New York)` }, { status: 200 });
  } else {
    run = await Run.start(kind, !tradingLive());
  }
  const out: Record<string, unknown> = { run: run.id, dryRun: run.dryRun };
  let firstError: unknown = null;
  for (const step of steps) {
    try {
      if (step === "inbox") out.inbox = await processInbox(run);
      if (step === "sync") out.sync = await reconcile(run);
      if (step === "trade") out.trade = await tradingCycle(run);
      if (step === "exit") out.exit = await exitCycle(run, isLastPilotDay());
      if (step === "digest") { await run.flush(); out.digest = await sendDigest(run, kind === "eod_report" ? "end_of_day" : "midday"); }
      if (step === "report") { await run.flush(); await sendDailyReport(run); out.report = "sent"; }
      run.note(`step ${step} ok`, out[step]);
    } catch (e) {
      firstError ??= e;
      run.note(`step ${step} FAILED: ${(e as Error).message}`);
      run.problem(`${kind} run: ${step} step`, e);
      out[step] = { error: (e as Error).message };
    }
  }
  await run.finish(firstError ?? undefined);
  return NextResponse.json(out, { status: firstError ? 500 : 200 });
}
