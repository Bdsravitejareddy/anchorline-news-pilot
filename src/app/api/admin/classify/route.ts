// Operator dry run (CRON_SECRET): how would the system read an email from the investment head?
// Classifies and computes the parameter patch WITHOUT saving rules, replying or touching the inbox.
// POST {"subject": "...", "body": "..."}
import { NextResponse } from "next/server";
import { authorized, Run } from "@/lib/runs";
import { getRules, RULE_BOUNDS } from "@/lib/config";
import { classify } from "@/lib/email/inbox";
import { applyParamPatch } from "@/lib/email/util";
import { q } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(req: Request) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { subject = "", body = "" } = (await req.json().catch(() => ({}))) as { subject?: string; body?: string };
  const rules = await getRules();
  const held = (await q<{ symbol: string }>("SELECT DISTINCT symbol FROM trades WHERE status IN ('open','pending')")).map(r => r.symbol);
  const cls = await classify(new Run(0, "dryrun", true), { subject, body }, rules, held);
  const patch = applyParamPatch(rules.params, cls.param_changes as Record<string, unknown>, RULE_BOUNDS);
  return NextResponse.json({ classification: cls, wouldApply: patch.applied, notes: patch.notes });
}
