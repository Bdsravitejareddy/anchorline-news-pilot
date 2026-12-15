import { runScheduled } from "../_handler";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
// Every ~10 min (external scheduler, on time): if a trading slot's window is open and it has not run today, run it now
// (Vercel's daily crons can fire up to an hour late). Otherwise read the inbox and sync with Alpaca, so a filled
// pre-open buy gets its stop-loss / take-profit within minutes of the open instead of at the next trading run.
export const GET = (req: Request) => runScheduled(req);
