import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";
import { q } from "../db";

export type SendMailInput = {
  to: string;
  subject: string;
  html: string;
  text: string;
  inReplyTo?: string;
  references?: string | string[];
  /** emails.classification for the outbound row (default 'ack'; the daily report uses 'report'). */
  classification?: string;
  /** emails.action_taken for the outbound row. */
  actionTaken?: string;
};

let _tx: Transporter | null = null;
/** True when the system can send email (Gmail configured, or the test harness's capture transport). */
export const mailConfigured = () => process.env.MAIL_TRANSPORT === "json" || !!(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD);

function transport(): Transporter {
  // Test harness only (scripts/sim): render messages to JSON instead of sending them.
  if (!_tx && process.env.MAIL_TRANSPORT === "json") _tx = nodemailer.createTransport({ jsonTransport: true });
  if (!_tx) {
    const user = process.env.GMAIL_USER, pass = process.env.GMAIL_APP_PASSWORD;
    if (!user || !pass) throw new Error("GMAIL_USER / GMAIL_APP_PASSWORD not set");
    _tx = nodemailer.createTransport({
      host: "smtp.gmail.com", port: 465, secure: true,
      auth: { user, pass: pass.replace(/\s+/g, "") }, // app passwords are often pasted with spaces
      connectionTimeout: 20_000, greetingTimeout: 15_000, socketTimeout: 30_000,
    });
  }
  return _tx;
}

export function senderAddress(): string {
  return (process.env.GMAIL_USER || "").trim().toLowerCase();
}

/** Send an email through Gmail SMTP and log it in `emails` (direction 'out'). Returns the Message-ID. */
export async function sendMail(m: SendMailInput): Promise<string> {
  const user = process.env.GMAIL_USER || "";
  const refs = Array.isArray(m.references) ? m.references.filter(Boolean).join(" ") : m.references;
  const info = await transport().sendMail({
    from: { name: "Anchorline Pilot", address: user },
    to: m.to,
    subject: m.subject,
    html: m.html,
    text: m.text,
    ...(m.inReplyTo ? { inReplyTo: m.inReplyTo } : {}),
    ...(refs ? { references: refs } : {}),
    headers: { "Auto-Submitted": "auto-generated", "X-Anchorline-Pilot": "1" },
  });
  const messageId: string = info.messageId || `<local-${Date.now()}-${Math.random().toString(36).slice(2)}@anchorline>`;
  await q(
    `INSERT INTO emails (direction, message_id, from_addr, to_addr, subject, body, classification, action_taken)
     VALUES ('out',$1,$2,$3,$4,$5,$6,$7) ON CONFLICT (message_id) DO NOTHING`,
    [messageId, user, m.to, m.subject, m.text.slice(0, 20000), m.classification ?? "ack", m.actionTaken ?? (m.inReplyTo ? `reply to ${m.inReplyTo}` : "sent")],
  ).catch(e => console.error("[email] failed to log outbound email", e));
  return messageId;
}
