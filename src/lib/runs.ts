import { q, one } from "./db";
import { recordIncident } from "./incidents";

/** Vercel stops a function after 300s; a run still 'running' after this long was stopped and will never finish. */
const STALE_RUN_MINUTES = 6;

export class Run {
  log: { t: string; msg: string; data?: unknown }[] = [];
  /** When this run started (epoch ms): steps use it to stay inside the host's time limit. */
  readonly startedAt = Date.now();
  constructor(public id: number, public kind: string, public dryRun: boolean) {}
  static async start(kind: string, dryRun: boolean) {
    await closeStaleRuns().catch(e => console.error("closeStaleRuns failed", e));
    const r = await one<{ id: number }>("INSERT INTO runs (kind, dry_run, started_at) VALUES ($1,$2,$3) RETURNING id", [kind, dryRun, new Date()]);
    return new Run(r!.id, kind, dryRun);
  }
  /**
   * Start a scheduled slot run (morning, midday, ...) only if that slot has not already run since `slotStart` today:
   * a finished run (ok or error) or one still running inside the time limit counts; a run the host stopped does not,
   * so the slot is retried. Returns null when the slot is already taken (e.g. Vercel's own cron arriving late).
   */
  static async startSlot(kind: string, dryRun: boolean, slotStart: Date): Promise<Run | null> {
    await closeStaleRuns().catch(e => console.error("closeStaleRuns failed", e));
    const now = new Date();
    const r = await one<{ id: number }>(
      `INSERT INTO runs (kind, dry_run, started_at)
       SELECT $1::text, $2::boolean, $3::timestamptz
        WHERE NOT EXISTS (SELECT 1 FROM runs WHERE kind = $1::text AND started_at >= $4::timestamptz
                            AND (status IN ('ok','error') OR (status = 'running' AND started_at > $5::timestamptz)))
       RETURNING id`,
      [kind, dryRun, now, slotStart, new Date(now.getTime() - STALE_RUN_MINUTES * 60_000)]);
    return r ? new Run(r.id, kind, dryRun) : null;
  }
  /** Has this slot already run (or is it running) since `slotStart`? */
  static async slotTaken(kind: string, slotStart: Date): Promise<boolean> {
    const r = await one(
      `SELECT 1 FROM runs WHERE kind = $1 AND started_at >= $2
          AND (status IN ('ok','error') OR (status = 'running' AND started_at > $3)) LIMIT 1`,
      [kind, slotStart, new Date(Date.now() - STALE_RUN_MINUTES * 60_000)]);
    return !!r;
  }
  private lastSave = 0;
  private saving: Promise<void> = Promise.resolve();
  note(msg: string, data?: unknown) {
    this.log.push({ t: new Date().toISOString(), msg, data });
    console.log(`[run ${this.id} ${this.kind}] ${msg}`, data ?? "");
    // Save the log as we go (at most every 2s), so a run the host stops part-way still shows how far it got.
    if (this.id && Date.now() - this.lastSave > 2_000) {
      this.lastSave = Date.now();
      this.saving = this.saving.then(() => this.flush()).catch(() => {});
    }
  }
  private pending: Promise<void>[] = [];
  /** Log an error AND record it as an incident (plain-language explanation, alert email if it needs attention). */
  problem(where: string, err: unknown) {
    this.note(`${where} failed`, String((err as Error)?.message || err));
    this.pending.push(recordIncident(where, err, this.id || null));
  }
  /** Persist the log so far (e.g. so the report step can read this run's notes). */
  async flush() {
    await q("UPDATE runs SET log = $2 WHERE id = $1", [this.id, JSON.stringify(this.log)]);
  }
  async finish(error?: unknown) {
    await Promise.all(this.pending);
    await this.saving; // a progress save must not land after (and overwrite) the final log
    await q("UPDATE runs SET finished_at = now(), status = $2, log = $3, error = $4 WHERE id = $1",
      [this.id, error ? "error" : "ok", JSON.stringify(this.log), error ? String((error as Error)?.stack || error) : null]);
  }
}

/**
 * Runs the host stopped part-way (time limit) stay 'running' forever. Mark them 'timeout' and raise a plain-language incident,
 * so the dashboard and reports show what happened and the slot can be retried.
 */
export async function closeStaleRuns(): Promise<number> {
  const stale = await q<{ id: number; kind: string }>(
    `UPDATE runs SET status = 'timeout', finished_at = now(),
            error = 'Stopped by the host before it finished (over the 5-minute limit). The log shows how far it got.'
      WHERE status = 'running' AND started_at < $1
      RETURNING id, kind`, [new Date(Date.now() - STALE_RUN_MINUTES * 60_000)]);
  for (const r of stale) {
    await recordIncident(`${r.kind} run #${r.id}`, new Error(`Run timed out: stopped by the host (FUNCTION_INVOCATION_TIMEOUT) before it finished`), r.id);
  }
  return stale.length;
}

/** Cron endpoints accept `Authorization: Bearer $CRON_SECRET` (Vercel Cron) or `?key=$CRON_SECRET` (external schedulers). */
export function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return true;
  const url = new URL(req.url);
  return req.headers.get("authorization") === `Bearer ${secret}` || url.searchParams.get("key") === secret;
}
