import { runCron } from "../_handler";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
// Every ~10 min (external scheduler): read the inbox and sync with Alpaca, so a filled pre-open buy gets its
// stop-loss / take-profit within minutes of the open instead of at the next trading run.
export const GET = (req: Request) => runCron(req, "inbox", ["inbox", "sync"]);
