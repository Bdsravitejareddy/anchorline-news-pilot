import { runCron } from "../_handler";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
export const GET = (req: Request) => runCron(req, "morning", ["inbox", "trade", "report"]);
