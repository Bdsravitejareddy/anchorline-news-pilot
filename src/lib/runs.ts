import { q, one } from "./db";
import { recordIncident } from "./incidents";

export class Run {
  log: { t: string; msg: string; data?: unknown }[] = [];
  constructor(public id: number, public kind: string, public dryRun: boolean) {}
  static async start(kind: string, dryRun: boolean) {
    const r = await one<{ id: number }>("INSERT INTO runs (kind, dry_run) VALUES ($1,$2) RETURNING id", [kind, dryRun]);
    return new Run(r!.id, kind, dryRun);
  }
  note(msg: string, data?: unknown) {
    this.log.push({ t: new Date().toISOString(), msg, data });
    console.log(`[run ${this.id} ${this.kind}] ${msg}`, data ?? "");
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
    await q("UPDATE runs SET finished_at = now(), status = $2, log = $3, error = $4 WHERE id = $1",
      [this.id, error ? "error" : "ok", JSON.stringify(this.log), error ? String((error as Error)?.stack || error) : null]);
  }
}

/** Cron endpoints accept `Authorization: Bearer $CRON_SECRET` (Vercel Cron) or `?key=$CRON_SECRET` (external schedulers). */
export function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return true;
  const url = new URL(req.url);
  return req.headers.get("authorization") === `Bearer ${secret}` || url.searchParams.get("key") === secret;
}
