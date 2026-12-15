// One-time cleanup (CRON_SECRET): personal mail that was read from the shared inbox before the inbox was limited to
// pilot-related mail. Removes sender, subject and body from the public email log and from run logs. Idempotent.
import { NextResponse } from "next/server";
import { authorized } from "@/lib/runs";
import { q } from "@/lib/db";

export const dynamic = "force-dynamic";

const NAMED = "(anchorline|pilot|karthik|anand|committee)";

export async function POST(req: Request) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const emails = await q(
    `UPDATE emails SET from_addr = NULL, to_addr = NULL, subject = NULL, body = NULL, classification = 'ignored',
            action_taken = 'unrelated mail from a non-authorized sender — not stored, no action'
     WHERE classification = 'unauthorized' AND COALESCE(subject, '') !~* $1 RETURNING id`, [NAMED]);
  // Replies the old filter sent to personal mail (the pilot's own address) — keep the fact, drop the content.
  const replies = await q(
    `UPDATE emails SET subject = NULL, body = NULL, classification = 'ignored',
            action_taken = 'automated reply to unrelated personal mail (content removed)'
     WHERE direction = 'out' AND action_taken = 'unauthorized-reply' AND COALESCE(subject, '') !~* $1 RETURNING id`, [NAMED]);
  const runs = await q(
    `UPDATE runs SET log = (
       SELECT COALESCE(jsonb_agg(CASE WHEN e->>'msg' LIKE 'inbox: unauthorized email from %'
                                      THEN jsonb_build_object('t', e->'t', 'msg', 'inbox: skipped unrelated mail from a non-authorized sender')
                                      ELSE e END ORDER BY ord), '[]'::jsonb)
       FROM jsonb_array_elements(log) WITH ORDINALITY AS x(e, ord))
     WHERE log::text LIKE '%inbox: unauthorized email from %' RETURNING id`);
  return NextResponse.json({ emails: emails.length, replies: replies.length, runs: runs.length });
}
