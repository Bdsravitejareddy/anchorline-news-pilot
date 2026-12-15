import { runCron } from "../_handler";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
// 12:00 New York: read the inbox, then a third trading pass (news since midday; analyst actions settle after the open).
export const GET = (req: Request) => runCron(req, "afternoon", ["inbox", "trade"]);
