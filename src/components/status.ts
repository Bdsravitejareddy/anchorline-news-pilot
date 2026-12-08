import type { Overview } from "../lib/metrics";
import { ymd, timeBoth } from "./format";

/** One plain-English sentence describing where the pilot stands. */
export function statusLine(o: Overview | null): string {
  if (!o) return "Live data is not available yet — the dashboard will fill in once the system is connected.";
  const { phase, start, end } = o.pilot;
  if (o.rules?.params.tradingPaused) return "Trading is paused by the investment head; open positions are still managed.";
  const run = o.lastRun ? ` Last automated run: ${o.lastRun.kind} (${o.lastRun.status}${o.lastRun.dry_run ? ", dry run" : ""}) at ${timeBoth(o.lastRun.started_at)}.` : "";
  if (phase === "before") return `Pilot starts ${ymd(start)} — the system is warming up in dry-run mode, no orders yet.${run}`;
  if (phase === "after") return `Pilot finished on ${ymd(end)} — all positions are being, or have been, closed.${run}`;
  return `Pilot is live (${ymd(start)} – ${ymd(end)}).${run}`;
}
