import { NextResponse } from "next/server";
import { authorized } from "@/lib/runs";
import { env } from "@/lib/config";
import { tradeEmail, livePolicy, type TradeEvent } from "@/lib/email/trades";
import { sendMail } from "@/lib/email/send";

export const dynamic = "force-dynamic";

/**
 * Sends ONE sample trade email, built by the same code that sends real trade emails, so the layout can be checked.
 * POST { to, event } with the CRON_SECRET (Authorization: Bearer). `to` must be an authorised sender address.
 * The subject and body are labelled as a sample, so it can't be mistaken for a real trade.
 */
export async function POST(req: Request) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { to?: string; event?: TradeEvent } | null;
  const to = (body?.to || "").trim().toLowerCase();
  if (!to || !env.authorizedSenders().includes(to)) {
    return NextResponse.json({ error: "to must be one of the authorised sender addresses" }, { status: 400 });
  }
  if (!body?.event?.symbol) return NextResponse.json({ error: "event is required" }, { status: 400 });
  const ev: TradeEvent = { ...body.event, sample: true };
  const m = tradeEmail(ev, await livePolicy());
  const messageId = await sendMail({ to, subject: m.subject, html: m.html, text: m.text, classification: "sample", actionTaken: `sample trade email: ${ev.symbol}` });
  return NextResponse.json({ sent: true, to, messageId });
}
