// Not scheduled: sends the daily report on demand (CRON_SECRET), without trading. Used to test email delivery.
import { runCron } from "../_handler";
export const dynamic = "force-dynamic";
export const maxDuration = 120;
export const GET = (req: Request) => runCron(req, "report", ["report"]);
