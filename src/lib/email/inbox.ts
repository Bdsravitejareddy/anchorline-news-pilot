import { createHash } from "node:crypto";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import type { ParsedMail, AddressObject } from "mailparser";
import { q, one } from "../db";
import { env, getRules, saveRules, RULE_BOUNDS, nyDate } from "../config";
import type { RuleParams, Rules } from "../config";
import { askJson } from "../gemini";
import type { Run } from "../runs";
import { sendMail, senderAddress } from "./send";
import {
  applyParamPatch, esc, evaluateAuthResults, fmtTime, htmlToText, isAutomatedSender, normAddr, normSymbol,
  PARAM_LABELS, stripQuoted, usd, pct, ymd,
} from "./util";

const MAX_PER_RUN = 25;
// A rule change is applied at once only when the classifier is this sure of it. Otherwise he is asked to confirm first.
const CONFIRM_MIN_CONFIDENCE = 0.85;
const PENDING_TTL_HOURS = 48;
const CONFIRM_RE = /^\s*(yes|yep|yeah|confirm|confirmed|approve|approved|correct|go ahead|apply( it| them| these)?)\b/i;
const CANCEL_RE = /^\s*(cancel|discard|ignore that)\b/i;
const MAX_INSTRUCTIONS = 25;
const MAX_INSTRUCTION_LEN = 600;

type Classification = "rule_change" | "question" | "unclear" | "other";
type ClassifyResult = {
  classification: Classification;
  param_changes?: Partial<Record<keyof RuleParams, unknown>>;
  add_instructions?: string[];
  remove_instructions?: string[];
  close_symbols?: string[];
  summary?: string;
  question?: string;
  /** 0-1: how sure the model is that the patch matches what he meant. */
  confidence?: number;
  /** True when any part needed a judgement call (a conditional read two ways, a derived value, a guess). */
  ambiguous?: boolean;
  /** One plain sentence per change, exactly as understood, so he can check it. */
  interpretation?: string[];
};

type Inbound = {
  uid: number;
  messageId: string;
  from: string;
  fromName: string;
  to: string;
  subject: string;
  body: string;            // new text only (quotes stripped)
  references: string[];
  authorized: boolean;     // address is on the allow-list
  authenticated: boolean;  // allow-listed AND DKIM/SPF/DMARC aligned pass
  authDetail: string;
  automated: boolean;
  ownMessage: boolean;
};

// ---------------------------------------------------------------- entry point

export async function processInbox(run: Run): Promise<{ processed: number; ruleChanges: string[] }> {
  const user = process.env.GMAIL_USER, pass = process.env.GMAIL_APP_PASSWORD;
  const ruleChanges: string[] = [];
  let processed = 0;
  if (!user || !pass) {
    run.note("inbox: GMAIL_USER / GMAIL_APP_PASSWORD not set — skipping");
    return { processed, ruleChanges };
  }

  const client = new ImapFlow({
    host: "imap.gmail.com", port: 993, secure: true,
    auth: { user, pass: pass.replace(/\s+/g, "") },
    logger: false,
  });
  client.on("error", (e: unknown) => run.problem("inbox (Gmail IMAP connection)", e));

  await client.connect();
  try {
    const lock = await client.getMailboxLock("INBOX");
    try {
      // Only look at recent mail (this may be a personal inbox with years of unread mail).
      // Rolling window (default: last 24 hours). IMAP SINCE only matches by date, so we also filter by exact time below.
      const lookbackHours = Number(process.env.INBOX_LOOKBACK_HOURS || 24);
      const since = new Date(Date.now() - lookbackHours * 3600_000);
      const found = await client.search({ seen: false, since }, { uid: true });
      const recent = Array.isArray(found) ? found : [];
      if (!recent.length) { run.note("inbox: no recent unseen mail"); return { processed, ruleChanges }; }

      // Cheap envelope pass: drop messages already handled, put authorized senders first.
      const envs = await client.fetchAll(recent, { uid: true, envelope: true }, { uid: true });
      const ids = envs.map(e => (e.envelope?.messageId || "").trim()).filter(Boolean);
      const known = new Set(ids.length
        ? (await q<{ message_id: string }>("SELECT message_id FROM emails WHERE message_id = ANY($1)", [ids])).map(r => r.message_id)
        : []);
      const authorizedList = env.authorizedSenders();
      const inWindow = (e: typeof envs[number]) => { const d = e.envelope?.date; return !d || new Date(d) >= since; };
      const fresh = envs.filter(e => inWindow(e) && !known.has((e.envelope?.messageId || "").trim()));
      const isAuth = (e: typeof envs[number]) => authorizedList.includes(normAddr(e.envelope?.from?.[0]?.address));
      const uids = [...fresh.filter(isAuth), ...fresh.filter(e => !isAuth(e))].map(e => e.uid).slice(0, MAX_PER_RUN);
      run.note(`inbox: ${recent.length} recent unseen, ${uids.length} new to process`);
      if (!uids.length) return { processed, ruleChanges };

      // source fetch uses BODY.PEEK, so messages stay unseen until we explicitly flag them.
      const msgs = await client.fetchAll(uids, { uid: true, source: true }, { uid: true });
      for (const msg of msgs) {
        let markSeen = false;
        try {
          if (!msg.source) { markSeen = true; continue; }
          const outcome = await processRawEmail(run, msg.uid, msg.source);
          markSeen = outcome.markSeen;
          if (outcome.handled) processed++;
          if (outcome.ruleChange) ruleChanges.push(outcome.ruleChange);
        } catch (e) {
          // Failure before the message was logged (e.g. DB unreachable): leave it unseen so the next run retries.
          run.problem("inbox: processing an email", e);
        }
        if (markSeen) {
          await client.messageFlagsAdd(String(msg.uid), ["\\Seen"], { uid: true })
            .catch(e => run.note(`inbox: could not mark uid ${msg.uid} seen`, String(e)));
        }
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => client.close());
  }
  run.note(`inbox: processed ${processed}, rule changes ${ruleChanges.length}`, ruleChanges);
  return { processed, ruleChanges };
}

/** Parse one raw RFC 822 message and handle it (also used by the test harness with mock emails). */
export async function processRawEmail(run: Run, uid: number, source: Buffer): Promise<Outcome> {
  const parsed = await simpleParser(source);
  return handleMessage(run, toInbound(uid, parsed, source));
}

// ---------------------------------------------------------------- parsing

function headerValues(parsed: ParsedMail, name: string): string[] {
  const key = name.toLowerCase();
  return (parsed.headerLines || [])
    .filter(h => h.key.toLowerCase() === key)
    .map(h => { const i = h.line.indexOf(":"); return i >= 0 ? h.line.slice(i + 1) : h.line; });
}

function firstAddress(a: AddressObject | AddressObject[] | undefined): { address: string; name: string; count: number } {
  const list = (Array.isArray(a) ? a : a ? [a] : []).flatMap(o => o.value || []);
  const first = list[0];
  return { address: normAddr(first?.address), name: first?.name || "", count: list.length };
}

function toInbound(uid: number, parsed: ParsedMail, source: Buffer): Inbound {
  const from = firstAddress(parsed.from);
  const to = firstAddress(parsed.to as AddressObject | AddressObject[] | undefined);
  const messageId = (parsed.messageId || "").trim() ||
    `<sha-${createHash("sha256").update(source).digest("hex").slice(0, 32)}@anchorline.local>`;
  const rawText = parsed.text && parsed.text.trim() ? parsed.text : htmlToText(typeof parsed.html === "string" ? parsed.html : "");
  const body = stripQuoted(rawText).slice(0, 8000);
  const refs = Array.isArray(parsed.references) ? parsed.references : parsed.references ? [parsed.references] : [];

  const onList = from.count === 1 && env.authorizedSenders().includes(from.address);
  const auth = evaluateAuthResults(headerValues(parsed, "authentication-results"), from.address);
  return {
    uid, messageId,
    from: from.address, fromName: from.name, to: to.address,
    subject: (parsed.subject || "").slice(0, 500),
    body, references: refs,
    authorized: onList,
    authenticated: onList && auth.pass,
    authDetail: auth.detail,
    automated: isAutomatedSender(from.address, {
      autoSubmitted: headerValues(parsed, "auto-submitted")[0],
      precedence: headerValues(parsed, "precedence")[0],
      listId: headerValues(parsed, "list-id")[0],
    }),
    ownMessage: headerValues(parsed, "x-anchorline-pilot").length > 0 || (!!from.address && from.address === senderAddress() && !onList),
  };
}

// ---------------------------------------------------------------- per-message handling

type Outcome = { handled: boolean; markSeen: boolean; ruleChange?: string };


const PILOT_NAMED = /\b(anchorline|pilot|karthik|anand|committee)\b/i;

async function handleMessage(run: Run, m: Inbound): Promise<Outcome> {
  // Unrelated mail from anyone not authorized (e.g. personal mail in a shared inbox): record only that we
  // skipped it — no subject/body stored (the email log is shown on the dashboard), no reply, left unread.
  // Only mail that names the pilot is kept: generic finance words ("stocks", "buy") appear in every newsletter, and the
  // email log is public on the dashboard, so anything else from a non-authorized sender is never stored.
  if (!m.authorized && !m.ownMessage && (m.automated || !PILOT_NAMED.test(`${m.subject}\n${m.body}`))) {
    await q(`INSERT INTO emails (direction, message_id, classification, action_taken)
             VALUES ('in',$1,'ignored','unrelated mail from a non-authorized sender — not stored, no action') ON CONFLICT (message_id) DO NOTHING`,
      [m.messageId]);
    return { handled: false, markSeen: false };
  }
  // Idempotency: claim the message id first. If it's already in the table we've processed it before.
  const row = await one<{ id: number }>(
    `INSERT INTO emails (direction, message_id, from_addr, to_addr, subject, body, authenticated, classification, action_taken)
     VALUES ('in',$1,$2,$3,$4,$5,$6,'processing','processing') ON CONFLICT (message_id) DO NOTHING RETURNING id`,
    [m.messageId, m.from, m.to, m.subject, m.body, m.authenticated],
  );
  if (!row) {
    run.note(`inbox: ${m.messageId} already processed — marking seen`);
    return { handled: false, markSeen: true };
  }
  const emailId = row.id;
  const finish = (classification: string, action: string) =>
    q("UPDATE emails SET classification = $2, action_taken = $3 WHERE id = $1", [emailId, classification, action.slice(0, 4000)]);

  try {
    if (m.ownMessage) {
      await finish("other", "ignored: message sent by the pilot itself");
      return { handled: true, markSeen: true };
    }

    if (!m.authenticated) {
      const why = !m.authorized
        ? `sender ${m.from || "(unknown)"} is not on the authorized list`
        : `sender address is authorized but authentication failed (${m.authDetail}) — possible spoof`;
      let action = `unauthorized: ${why}; no rule change`;
      if (!m.automated && m.from && PILOT_NAMED.test(`${m.subject}\n${m.body}`)) {
        const recent = await one(
          `SELECT 1 FROM emails WHERE direction='out' AND lower(to_addr)=$1 AND action_taken LIKE 'unauthorized-reply%'
           AND received_at > now() - interval '24 hours' LIMIT 1`, [m.from]);
        if (recent) action += "; reply suppressed (already replied in last 24h)";
        else {
          try {
            await replyUnauthorized(m);
            action += "; polite reply sent";
          } catch (e) {
            action += `; reply failed: ${String((e as Error)?.message || e)}`;
          }
        }
      } else action += m.automated ? "; no reply (automated sender)" : "; no reply (does not mention the pilot)";
      await finish("unauthorized", action);
      run.note(`inbox: unauthorized email about the pilot from ${m.from}`, { why });
      return { handled: true, markSeen: true };
    }

    // ---- authenticated investment head
    run.note(`inbox: email from investment head ${m.from}`, { subject: m.subject });
    const rules = await getRules();
    const held = await heldSymbols();
    const sender = normAddr(m.from);
    const pending = await one<{ id: number; cls: ClassifyResult; summary: string }>(
      `SELECT id, cls, summary FROM pending_rule_changes
        WHERE status = 'pending' AND from_addr = $1 AND created_at > now() - make_interval(hours => $2)
        ORDER BY id DESC LIMIT 1`, [sender, PENDING_TTL_HOURS]);
    const firstLine = stripQuoted(m.body).trim().split("\n")[0] || "";
    if (pending && CONFIRM_RE.test(firstLine)) {
      // He confirmed the change we asked about: apply exactly what we proposed, re-checked against the current rules.
      await q("UPDATE pending_rule_changes SET status = 'confirmed', resolved_at = now() WHERE id = $1", [pending.id]);
      const res = await applyRuleChange(run, m, emailId, rules, held, pending.cls);
      await finish("rule_change", `confirmed pending change #${pending.id} (${pending.summary}): ${res.action}`);
      return { handled: true, markSeen: true, ruleChange: res.summary ?? undefined };
    }
    if (pending && CANCEL_RE.test(firstLine)) {
      await q("UPDATE pending_rule_changes SET status = 'cancelled', resolved_at = now() WHERE id = $1", [pending.id]);
      await reply(m, null, ["Cancelled. The proposed change was not applied and no rules were changed."]);
      await finish("other", `cancelled pending change #${pending.id}; no rule change`);
      return { handled: true, markSeen: true };
    }
    let cls: ClassifyResult;
    try {
      cls = await classify(run, m, rules, held);
    } catch (e) {
      const err = String((e as Error)?.message || e);
      run.problem("inbox: understanding an email from the investment head", e);
      await reply(m, null,
        [`I received your email but could not interpret it automatically (${err.slice(0, 200)}).`,
          "No rules were changed. Please resend it, ideally stating each change on its own line."]);
      await finish("other", `error: classification failed (${err.slice(0, 300)}); asked sender to resend`);
      return { handled: true, markSeen: true };
    }

    if (cls.classification === "rule_change" && ((cls.confidence ?? 0) < CONFIRM_MIN_CONFIDENCE || cls.ambiguous)) {
      // Not sure enough to change the pilot: store the proposal and ask him to confirm it (or correct it).
      await q("UPDATE pending_rule_changes SET status = 'superseded', resolved_at = now() WHERE from_addr = $1 AND status = 'pending'", [sender]);
      const pid = await one<{ id: number }>(
        "INSERT INTO pending_rule_changes (email_id, from_addr, cls, summary) VALUES ($1, $2, $3, $4) RETURNING id",
        [emailId, sender, JSON.stringify(cls), (cls.summary || "").slice(0, 500)]);
      const items = (cls.interpretation?.length ? cls.interpretation : [cls.summary || "(no summary)"]).map(x => String(x).slice(0, 300));
      await reply(m, null, [
        "I understood your email as a change to the pilot, but I am not certain I have read it exactly as you meant it, so nothing has been changed yet.",
        "This is what I would apply:",
      ], [{ title: "Proposed change", items }, { title: "Limits", items: [`Values are checked against the allowed ranges when applied; out-of-range values are clamped and I will tell you.`] }],
        `pending change #${pid?.id}: asked to confirm; no rule change`);
      await finish("pending", `asked to confirm change #${pid?.id} (confidence ${cls.confidence ?? "n/a"}${cls.ambiguous ? ", ambiguous" : ""}); no rule change yet`);
      return { handled: true, markSeen: true };
    }
    if (cls.classification === "rule_change") {
      const res = await applyRuleChange(run, m, emailId, rules, held, cls);
      await finish("rule_change", res.action);
      return { handled: true, markSeen: true, ruleChange: res.summary ?? undefined };
    }
    if (cls.classification === "unclear") {
      // Wants a change, but too vague or contradictory to apply safely: change nothing and ask.
      const ask = (cls.question || "").trim() || "Could you tell me exactly which limit you want changed, and to what value?";
      await reply(m, null, [
        "I read your email as a request to change how the pilot trades, but it is not specific enough for me to apply safely, so nothing has been changed yet.",
        ask,
        "Reply to this email with the exact change and I will apply it from the next run.",
      ]);
      await finish("unclear", `clarification requested: ${ask.slice(0, 300)}; no rule change`);
      return { handled: true, markSeen: true };
    }
    if (cls.classification === "question") {
      const action = await answerQuestion(run, m, rules, cls.question || m.body);
      await finish("question", action);
      return { handled: true, markSeen: true };
    }
    // Always acknowledge the investment head, so he knows the system received his email.
    await reply(m, null, [
      "Received and logged. This email did not change any pilot conditions or positions.",
      "To change a condition, state it plainly (for example: \"From tomorrow, no single stock above 5% of the portfolio\"). Questions about trades or performance are answered automatically.",
    ]);
    await finish("other", "acknowledged; no rule change (not a rule change or question)");
    return { handled: true, markSeen: true };
  } catch (e) {
    const err = String((e as Error)?.message || e);
    run.problem(`inbox: handling email "${m.subject.slice(0, 60)}" from ${m.from}`, e);
    await finish("other", `error: ${err}`).catch(() => {});
    return { handled: true, markSeen: true };
  }
}

async function heldSymbols(): Promise<string[]> {
  const rows = await q<{ symbol: string }>("SELECT DISTINCT symbol FROM trades WHERE status IN ('open','pending') ORDER BY symbol");
  return rows.map(r => r.symbol);
}

// ---------------------------------------------------------------- classification

export async function classify(run: Run, m: Pick<Inbound, "subject" | "body">, rules: Rules, held: string[]): Promise<ClassifyResult> {
  const system = `You process emails for "Anchorline Capital", an autonomous news-driven paper-trading pilot.
The sender has been VERIFIED as the investment head (Karthik), who is entitled to change the pilot's conditions.
Classify the email and, for rule changes, translate it into a precise structured patch. Be faithful: change only what he asked for.

Classifications:
- "rule_change": he changes/adds/removes any trading condition, limit, restriction, pause/resume, or asks to exit positions.
- "question": he asks for information (performance, positions, why something happened) without changing rules.
- "unclear": he seems to want the trading conditions changed, but the request is too vague or contradictory to turn into a
  precise change without guessing (e.g. "be more careful with risk", "trade less", "cut back on the volatile stuff", two
  conflicting numbers with no indication which wins). Do NOT guess a patch. Put ONE short clarifying question in "question"
  that offers 2-3 concrete options with numbers taken from the current parameters (e.g. "Should I lower the per-stock limit
  from 10% to 5%, tighten the stop-loss from 4% to 3%, or raise the cash floor from 10% to 25%?").
  If an email has clear instructions AND vague ones, classify it as "rule_change", apply the clear parts, and mention the vague
  part in "summary".
- "other": anything else (thanks, acknowledgements, test messages, chit-chat).

Complex emails: one email may hold several changes, conditions, exceptions or relative values. Split it into separate changes,
each handled on its own. Resolve relative values against the current parameters (e.g. "half the current cap" = maxPositionPct / 2,
and state the number you derived). "Do not buy X" or "stay out of X" means blockedSymbols. "Except for X" means the change applies
to everything else. Anything conditional ("if the market falls 3%, pause") that no parameter can express goes in add_instructions.

Confidence: set "confidence" (0-1) to how sure you are that the patch matches what he meant. Set "ambiguous": true if any part
needed a judgement call: a condition that could be read two ways, a value you derived, a word like "a bit" or "a few", or
instructions that conflict. Use a confidence below 0.85 or ambiguous: true whenever you are not certain. The system then asks
him to confirm before anything changes, so when in doubt, say so rather than guess.
Interpretation: one plain sentence per change, exactly as you understood it, including any derived number. He will read these.

Configurable parameters (current values given below) and allowed ranges:
${Object.entries(PARAM_LABELS).map(([k, l]) => `- ${k}: ${l}${RULE_BOUNDS[k] ? ` [${RULE_BOUNDS[k][0]}–${RULE_BOUNDS[k][1]}]` : ""}`).join("\n")}
Percentages are plain numbers (10 means 10%). minScore is 0–1.

Rules for building the patch:
- param_changes: only parameters he explicitly changes. Put the value he asked for even if it is outside the range (the system clamps and explains).
- blockedSymbols / blockedSectors in param_changes must be the COMPLETE new list (current list plus/minus his changes).
- close_symbols: tickers he wants sold/exited now. If he says "close everything" use all currently held symbols.
- add_instructions: any condition that does not map exactly onto a parameter (e.g. "no more than 2 tech stocks", "only trade on SEC filings", "avoid companies with earnings this week"). Write each as a self-contained, binding imperative rule for the trading engine. If a change only starts at a future date/time, do NOT put it in param_changes; write it as an add_instruction stating the start date explicitly (New York dates).
- remove_instructions: exact text of existing extra instructions he cancels or replaces.
- summary: one sentence describing the change in plain English.
- question: for "question", restate his question in one line; for "unclear", the clarifying question to send him.
Return ONLY JSON: {"classification": "...", "param_changes": {}, "add_instructions": [], "remove_instructions": [], "close_symbols": [], "summary": "", "question": "", "confidence": 0.0, "ambiguous": false, "interpretation": []}`;

  const prompt = `Today (New York): ${nyDate()}
Current parameters: ${JSON.stringify(rules.params)}
Current extra instructions: ${JSON.stringify(rules.extra_instructions)}
Currently held or queued symbols: ${JSON.stringify(held)}

Email subject: ${m.subject}
Email body (new text only):
"""
${m.body}
"""`;

  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await askJson<ClassifyResult>({ purpose: "email_classify", runId: run.id, system, prompt, temperature: 0 });
      if (!r || !["rule_change", "question", "unclear", "other"].includes(r.classification)) throw new Error("invalid classification in model output");
      return r;
    } catch (e) { lastErr = e; }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

// ---------------------------------------------------------------- rule change

function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string").map(s => s.trim()).filter(Boolean) : [];
}

async function applyRuleChange(run: Run, m: Inbound, emailId: number, rules: Rules, held: string[], cls: ClassifyResult): Promise<{ action: string; summary: string | null }> {
  const { params, applied, notes } = applyParamPatch(rules.params, cls.param_changes as Record<string, unknown>, RULE_BOUNDS);

  // close_symbols → blockedSymbols (the engine's exit routine sells held positions in blocked symbols)
  const closeReq = strList(cls.close_symbols);
  const closing: string[] = [];
  for (const raw of closeReq) {
    const s = normSymbol(raw);
    if (!s) { notes.push(`"${raw}" is not a valid ticker — nothing closed.`); continue; }
    if (!params.blockedSymbols.includes(s)) params.blockedSymbols.push(s);
    closing.push(s);
    if (!held.includes(s)) notes.push(`${s} is not currently held; it has been blocked so it won't be bought.`);
  }
  if (closing.length) {
    const before = rules.params.blockedSymbols || [];
    const added = closing.filter(s => !before.includes(s));
    if (added.length && !applied.some(a => a.startsWith(PARAM_LABELS.blockedSymbols))) {
      applied.push(`${PARAM_LABELS.blockedSymbols}: ${before.length ? before.join(", ") : "(none)"} → ${params.blockedSymbols.join(", ")}`);
    }
  }

  // Extra instructions
  let extra = [...(rules.extra_instructions || [])];
  const removed: string[] = [];
  for (const r of strList(cls.remove_instructions)) {
    const needle = r.toLowerCase();
    const idx = extra.findIndex(x => x.toLowerCase() === needle) >= 0
      ? extra.findIndex(x => x.toLowerCase() === needle)
      : extra.findIndex(x => x.toLowerCase().includes(needle) || needle.includes(x.toLowerCase()));
    if (idx >= 0) { removed.push(extra[idx]); extra.splice(idx, 1); }
    else notes.push(`Could not find an existing instruction matching "${r}" to remove.`);
  }
  const added: string[] = [];
  for (let a of strList(cls.add_instructions)) {
    if (a.length > MAX_INSTRUCTION_LEN) { a = a.slice(0, MAX_INSTRUCTION_LEN); notes.push(`An instruction was truncated to ${MAX_INSTRUCTION_LEN} characters.`); }
    if (extra.some(x => x.toLowerCase() === a.toLowerCase())) continue;
    if (extra.length >= MAX_INSTRUCTIONS) { notes.push(`Not added (limit of ${MAX_INSTRUCTIONS} standing instructions reached): "${a}"`); continue; }
    const stamped = `[from ${m.from}, ${nyDate()}] ${a}`;
    extra.push(stamped); added.push(a);
  }

  const changed = applied.length > 0 || added.length > 0 || removed.length > 0;
  const now = new Date();
  const when = `${fmtTime(now, "Asia/Kolkata", "IST")} / ${fmtTime(now, "America/New_York", "ET")}`;
  const summary = (cls.summary || "").trim() || "Rule change from investment head";

  if (changed) {
    await saveRules(params, extra);
    await q("INSERT INTO rule_changes (email_id, summary, before, after) VALUES ($1,$2,$3,$4)", [
      emailId, summary,
      JSON.stringify({ params: rules.params, extra_instructions: rules.extra_instructions }),
      JSON.stringify({ params, extra_instructions: extra, applied, added_instructions: added, removed_instructions: removed, close_symbols: closing, notes }),
    ]);
    run.note("inbox: rules updated", { summary, applied, added, removed, closing, notes });
  }

  const pending = await q<{ symbol: string; qty: number }>("SELECT symbol, qty FROM trades WHERE status = 'pending' ORDER BY symbol");

  const lines: string[] = [];
  const sections: { title: string; items: string[] }[] = [];
  if (changed) {
    lines.push(`Your instruction has been applied. Summary: ${summary}`);
    lines.push(`Effective immediately — saved ${when}. Every trading decision from the next scheduled run onward follows it, including management of positions already open.`);
  } else {
    lines.push("I read your email as a change to the pilot's conditions, but nothing could be changed (see below). The rules are unchanged.");
  }
  if (applied.length) sections.push({ title: "Parameters changed", items: applied });
  if (added.length) sections.push({ title: "New standing instructions (binding on every trading decision)", items: added });
  if (removed.length) sections.push({ title: "Instructions removed", items: removed });
  if (closing.length) sections.push({
    title: "Positions to exit",
    items: closing.map(s => held.includes(s)
      ? `${s}: will be sold at the next exit run (next market session) and blocked from re-purchase until you unblock it.`
      : `${s}: not held; blocked from purchase.`),
  });
  if (notes.length) sections.push({ title: "Could not be applied exactly as asked", items: notes });
  if (changed && pending.length) sections.push({
    title: "Note",
    items: [`Orders already queued for the next open before this change: ${pending.map(p => `${p.symbol} (${p.qty})`).join(", ")}. Positions are re-checked against the new rules at the next run.`],
  });
  sections.push({ title: "Current key limits", items: [
    `Max per stock ${params.maxPositionPct}% · min cash ${params.minCashPct}% · hold ≤ ${params.maxHoldTradingDays} trading days · stop-loss ${params.stopLossPct}% · take-profit ${params.takeProfitPct}%${params.tradingPaused ? " · TRADING PAUSED" : ""}`,
  ] });

  let replyNote = "confirmation sent";
  try { await reply(m, null, lines, sections); }
  catch (e) { replyNote = `confirmation email FAILED: ${String((e as Error)?.message || e)}`; run.problem("inbox: confirming a rule change to the investment head", e); }
  const action = changed
    ? `rules updated (${[...applied, ...added.map(a => `+instr: ${a}`), ...removed.map(r => `-instr: ${r}`)].join("; ")})${notes.length ? `; notes: ${notes.join(" ")}` : ""}; ${replyNote}`
    : `no change applied (${notes.join(" ") || "nothing actionable"}); ${replyNote.replace("confirmation", "explanation")}`;
  return { action, summary: changed ? summary : null };
}

// ---------------------------------------------------------------- questions

async function answerQuestion(run: Run, m: Inbound, rules: Rules, question: string): Promise<string> {
  const [open, pending, closed, agg, snap, first] = await Promise.all([
    q(`SELECT symbol, qty, entry_price, entry_at, deadline_date, stop_price, take_profit_price, catalyst FROM trades WHERE status='open' ORDER BY entry_at`),
    q(`SELECT symbol, qty, catalyst, created_at FROM trades WHERE status='pending' ORDER BY created_at`),
    q(`SELECT symbol, qty, entry_price, exit_price, exit_at, exit_reason, pnl, return_pct, alpha_pct, lesson FROM trades WHERE status='closed' ORDER BY exit_at DESC LIMIT 15`),
    one(`SELECT count(*)::int AS n, coalesce(sum(pnl),0)::float AS pnl, avg(alpha_pct)::float AS avg_alpha,
           count(*) FILTER (WHERE pnl > 0)::int AS wins FROM trades WHERE status='closed'`),
    one(`SELECT taken_at, equity, cash, positions_value, spy_price FROM equity_snapshots ORDER BY taken_at DESC LIMIT 1`),
    one(`SELECT equity, spy_price FROM equity_snapshots WHERE spy_price IS NOT NULL ORDER BY taken_at ASC LIMIT 1`),
  ]);
  const data = {
    today_ny: nyDate(), starting_capital: 100000, completed_trades_target: 20,
    latest_equity_snapshot: snap, first_snapshot: first,
    open_positions: open, queued_orders: pending, closed_trades_summary: agg, recent_closed_trades: closed,
    rules: rules.params, extra_instructions: rules.extra_instructions,
  };
  let answer: string;
  try {
    const r = await askJson<{ answer: string }>({
      purpose: "email_answer", runId: run.id, temperature: 0.2,
      system: `You answer the investment head's questions about the Anchorline news-driven paper-trading pilot.
Use ONLY the data provided; if the data doesn't contain the answer, say so. Be brief (under 150 words), plain text, concrete numbers (USD, %).
Do not change or promise to change any rules. Return JSON: {"answer": "..."}`,
      prompt: `Question: ${question}\n\nFull email:\n"""\n${m.body}\n"""\n\nData (JSON):\n${JSON.stringify(data)}`,
    });
    answer = String(r?.answer || "").trim();
    if (!answer) throw new Error("empty answer");
  } catch (e) {
    // Deterministic fallback so the question still gets real numbers.
    const eq = snap ? `Equity ${usd(snap.equity)} (${pct(((Number(snap.equity) / 100000) - 1) * 100)} vs $100k start), cash ${usd(snap.cash)}.` : "No equity snapshot yet.";
    answer = `${eq} Open positions: ${open.map(o => `${o.symbol} x${o.qty} (exit by ${ymd(o.deadline_date)})`).join(", ") || "none"}. ` +
      `Completed trades: ${agg?.n ?? 0} of 20, realised P&L ${usd(agg?.pnl)}. (Automatic answer drafting failed: ${String((e as Error)?.message || e).slice(0, 120)}.)`;
  }
  await reply(m, null, answer.split(/\n{2,}/), env.appUrl() ? [{ title: "Dashboard", items: [env.appUrl()] }] : []);
  return `answered: ${answer.slice(0, 500)}`;
}

// ---------------------------------------------------------------- replies

function reSubject(subject: string, fallback: string | null): string {
  const s = subject?.trim() || fallback || "Anchorline pilot";
  return /^re:/i.test(s) ? s : `Re: ${s}`;
}

async function reply(m: Inbound, subjectOverride: string | null, paragraphs: string[], sections: { title: string; items: string[] }[] = [], actionTaken?: string): Promise<string> {
  const greet = m.fromName ? `Hi ${m.fromName.split(/\s+/)[0]},` : "Hello,";
  const sign = "— Anchorline Pilot (automated)";
  const text = [greet, "", ...paragraphs.flatMap(p => [p, ""]),
    ...sections.flatMap(s => [s.title + ":", ...s.items.map(i => `  • ${i}`), ""]), sign].join("\n");
  const P = "margin:0 0 12px 0;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:20px;color:#1f2937;";
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1f2937;max-width:640px;">
<p style="${P}">${esc(greet)}</p>
${paragraphs.map(p => `<p style="${P}">${esc(p).replace(/\n/g, "<br>")}</p>`).join("\n")}
${sections.map(s => `<p style="${P}margin-bottom:4px;font-weight:bold;">${esc(s.title)}</p>
<ul style="margin:0 0 12px 20px;padding:0;">${s.items.map(i => `<li style="${P}margin-bottom:4px;">${esc(i)}</li>`).join("")}</ul>`).join("\n")}
<p style="${P}color:#6b7280;">${esc(sign)}</p></div>`;
  return sendMail({
    to: m.from,
    subject: subjectOverride ? `Re: ${subjectOverride}` : reSubject(m.subject, null),
    html, text,
    inReplyTo: m.messageId,
    references: [...m.references, m.messageId],
    classification: "ack",
    actionTaken: actionTaken ?? `reply to ${m.messageId}`,
  });
}

async function replyUnauthorized(m: Inbound): Promise<void> {
  const paragraphs = [
    "Thank you for your message. This is an automated mailbox for the Anchorline Capital pilot.",
    "The pilot's conditions and trading rules can only be changed by the investment head, from their registered address. Your message has been logged, and no changes have been made.",
  ];
  if (m.authorized) paragraphs.push("Note: this message used an authorized address but did not pass email authentication checks, so it was treated as unverified.");
  await reply(m, null, paragraphs, [], "unauthorized-reply");
}
