// Incidents: every error the system hits, explained in plain language (what happened, root cause, what to do),
// stored for the dashboard (/health) and the daily report, and emailed to the operator when it needs attention.
import { q, one } from "./db";

export type Severity = "critical" | "warning";
export type Explanation = {
  code: string;
  severity: Severity;
  title: string;      // one line
  what: string;       // what happened, in plain words
  rootCause: string;  // why it happened
  steps: string[];    // what to do about it
};

type Rule = { code: string; test: RegExp; explain: (msg: string, where: string) => Omit<Explanation, "code"> };

const VERCEL_ENV = "In Vercel: Project → Settings → Environment Variables (Production), then Deployments → Redeploy.";
const status = (msg: string) => Number(/->\s*(\d{3})/.exec(msg)?.[1] || 0);

/** Ordered: the first matching rule wins. */
const RULES: Rule[] = [
  // ---- configuration
  { code: "config_database_url", test: /DATABASE_URL is not set/i, explain: () => ({
    severity: "critical", title: "Database connection is not configured",
    what: "The system could not open its database, so it cannot record trades, read rules or show the dashboard.",
    rootCause: "The DATABASE_URL environment variable is missing in Vercel (it may have been renamed or deleted).",
    steps: ["Add DATABASE_URL with the Neon connection string (Neon → your project → Connection details).", VERCEL_ENV] }) },
  { code: "db_schema", test: /relation "[^"]+" does not exist|rules row missing/i, explain: () => ({
    severity: "critical", title: "Database tables are missing",
    what: "A database table the system needs was not found.",
    rootCause: "The database is new or was reset, and the automatic table setup has not run (or failed) on it.",
    steps: ["Open any dashboard page once: the app creates its tables on first use.", "If it persists, check DATABASE_URL points to the right Neon database (not a different branch)."] }) },
  { code: "db_unreachable", test: /neon|postgres|database/i, explain: (m) => ({
    severity: "critical", title: "Database is unreachable",
    what: "The system could not reach its Neon database.",
    rootCause: /password|auth/i.test(m) ? "The database rejected the credentials in DATABASE_URL." : "Neon was unavailable or the connection timed out (free-tier databases can be suspended or briefly down).",
    steps: ["Check the Neon console that the project is active and not over its free-tier limits.", "If the password was reset in Neon, update DATABASE_URL. " + VERCEL_ENV, "The next scheduled run retries automatically."] }) },
  { code: "config_alpaca_keys", test: /ALPACA_KEY_ID \/ ALPACA_SECRET_KEY not set/i, explain: () => ({
    severity: "critical", title: "Alpaca keys are not configured",
    what: "The system cannot read the paper account or place orders.",
    rootCause: "ALPACA_KEY_ID and/or ALPACA_SECRET_KEY are missing in Vercel.",
    steps: ["In Alpaca (paper account) → API Keys, copy the key ID and secret.", "Add them as ALPACA_KEY_ID and ALPACA_SECRET_KEY. " + VERCEL_ENV] }) },
  { code: "config_gemini_key", test: /GEMINI_API_KEY not set/i, explain: () => ({
    severity: "critical", title: "AI key is not configured",
    what: "The system cannot analyse news or read the investment head's emails, so it will not trade.",
    rootCause: "No Gemini API key is set (GEMINI_API_KEY or GEMINI_API_KEY1..3).",
    steps: ["Create a key at aistudio.google.com → Get API key.", "Add it as GEMINI_API_KEY. " + VERCEL_ENV] }) },
  { code: "config_gmail", test: /GMAIL_USER \/ GMAIL_APP_PASSWORD not set/i, explain: () => ({
    severity: "critical", title: "Email is not configured",
    what: "The system cannot send reports or read the investment head's emails.",
    rootCause: "GMAIL_USER and/or GMAIL_APP_PASSWORD are missing in Vercel.",
    steps: ["Set GMAIL_USER to the system's Gmail address.", "Create an app password at myaccount.google.com/apppasswords (2-Step Verification must be on) and set GMAIL_APP_PASSWORD.", VERCEL_ENV] }) },

  // ---- Alpaca
  { code: "alpaca_auth", test: /Alpaca .*-> (401|403)\b(?!.*buying power)/i, explain: () => ({
    severity: "critical", title: "Alpaca rejected the API keys",
    what: "Alpaca refused the request, so the system cannot see the account or trade.",
    rootCause: "The keys are wrong, were regenerated in Alpaca, or are live-account keys instead of paper keys.",
    steps: ["In Alpaca, switch to the PAPER account and regenerate the API keys.", "Update ALPACA_KEY_ID and ALPACA_SECRET_KEY. " + VERCEL_ENV] }) },
  { code: "alpaca_buying_power", test: /insufficient (buying power|qty|day trading buying power)/i, explain: (_m, w) => ({
    severity: "warning", title: "Order rejected: not enough cash",
    what: `Alpaca rejected an order (${w}) because the account did not have enough free cash.`,
    rootCause: "Cash was already committed to other orders, or prices moved up between sizing and the order.",
    steps: ["No action needed if it happens once: the system never uses margin and simply skips the trade.", "If it repeats, lower the position size or raise the cash floor (Strategy page or email)."] }) },
  { code: "alpaca_order_rejected", test: /Alpaca POST \/v2\/orders -> 4\d\d/i, explain: (m) => ({
    severity: "warning", title: "Alpaca rejected an order",
    what: "An order could not be placed.",
    rootCause: /not tradable|inactive|halt/i.test(m) ? "The stock is halted or not tradable on Alpaca right now."
      : /wash trade|opposite side/i.test(m) ? "Alpaca blocked it as a potential wash trade (an open order on the opposite side)."
      : /market.*closed|not open/i.test(m) ? "The market was closed for this order type."
      : "Alpaca's order checks rejected it (see the technical detail).",
    steps: ["Nothing to do for a one-off: the trade is skipped and logged.", "If many orders fail the same way, check the Alpaca dashboard for account restrictions."] }) },
  { code: "alpaca_rate_limit", test: /Alpaca .*-> 429/i, explain: () => ({
    severity: "warning", title: "Alpaca rate limit hit",
    what: "Alpaca asked the system to slow down.",
    rootCause: "Too many requests in a short time (for example several runs triggered at once).",
    steps: ["No action needed: the next run retries.", "Avoid triggering trading runs manually in quick succession."] }) },
  { code: "alpaca_outage", test: /Alpaca .*-> 5\d\d/i, explain: () => ({
    severity: "warning", title: "Alpaca was unavailable",
    what: "Alpaca's servers returned an error.",
    rootCause: "A temporary problem on Alpaca's side.",
    steps: ["No action needed: the next scheduled run retries.", "If it lasts more than an hour, check status.alpaca.markets."] }) },

  // ---- AI
  { code: "ai_quota", test: /RESOURCE_EXHAUSTED|exceeded your current quota|"code":\s*429|Gemini.*429/i, explain: () => ({
    severity: "critical", title: "AI usage limit reached",
    what: "Gemini refused requests on every configured key, so news was not analysed and emails may not be understood.",
    rootCause: "The free-tier daily or per-minute quota is used up on all keys.",
    steps: ["Add another key as GEMINI_API_KEY2 / GEMINI_API_KEY3 (from a different Google project) or enable billing on the existing one.", VERCEL_ENV, "Quotas reset daily (midnight Pacific)."] }) },
  { code: "ai_auth", test: /API key not valid|API_KEY_INVALID|PERMISSION_DENIED|Gemini.*40[13]/i, explain: () => ({
    severity: "critical", title: "AI key rejected",
    what: "Gemini rejected the API key.",
    rootCause: "The key is wrong, deleted, or restricted.",
    steps: ["Create a new key at aistudio.google.com and replace GEMINI_API_KEY. " + VERCEL_ENV] }) },
  { code: "ai_unavailable", test: /"status":\s*"(UNAVAILABLE|INTERNAL)"|model is overloaded|"code":\s*50\d/i, explain: () => ({
    severity: "warning", title: "AI service temporarily unavailable",
    what: "Gemini was overloaded or returned a server error on every key.",
    rootCause: "A temporary problem on Google's side.",
    steps: ["No action needed: unanalysed news stays queued for the next run."] }) },
  { code: "ai_bad_output", test: /JSON|Unexpected token|unparsable|invalid classification|empty answer/i, explain: (_m, w) => ({
    severity: "warning", title: "AI returned an unreadable answer",
    what: `The AI's reply could not be read (${w}).`,
    rootCause: "The model occasionally returns malformed or incomplete output.",
    steps: ["No action needed for a one-off: the step is retried on the next run (emails get a 'please resend' reply).", "If it repeats, check the model name in GEMINI_MODEL."] }) },

  // ---- email
  { code: "gmail_auth", test: /Invalid credentials|AUTHENTICATIONFAILED|Username and Password not accepted|Application-specific password required|\b535\b/i, explain: () => ({
    severity: "critical", title: "Gmail rejected the login",
    what: "The system could not log in to Gmail, so it cannot send reports or read emails.",
    rootCause: "The app password is wrong or was revoked, 2-Step Verification was turned off, or GMAIL_USER is a different account.",
    steps: ["Create a new app password at myaccount.google.com/apppasswords for the system's Gmail account.", "Update GMAIL_APP_PASSWORD (and check GMAIL_USER). " + VERCEL_ENV] }) },
  { code: "email_send", test: /smtp|EENVELOPE|ESOCKET|ECONNECTION|EMESSAGE|recipient|Daily user sending limit/i, explain: (m) => ({
    severity: "critical", title: "An email could not be sent",
    what: "Sending an email (report or reply) failed.",
    rootCause: /limit/i.test(m) ? "Gmail's daily sending limit was reached." : /recipient|EENVELOPE/i.test(m) ? "A recipient address is invalid (check REPORT_TO)." : "Gmail's mail server could not be reached or refused the message.",
    steps: ["Check REPORT_TO contains valid addresses separated by commas.", "The next report or reply is attempted on schedule; to resend the report now, call /api/cron/report with the cron secret."] }) },

  // ---- news / network / time
  { code: "news_feed", test: /HTTP \d{3}|feed failed|source .* failed/i, explain: (_m, w) => ({
    severity: "warning", title: "A news source could not be read",
    what: `One news feed failed (${w}); the others were still used.`,
    rootCause: "The feed was down, changed its address, or blocked the request.",
    steps: ["No action needed if it recovers on the next run.", "If one source fails every run, mute it on the Sources page so it doesn't slow runs down."] }) },
  { code: "run_stopped", test: /stopped by the host/i, explain: (_m, w) => ({
    severity: "critical", title: "A run was cut off before it finished",
    what: `${w} was stopped by Vercel at the 5-minute limit. Whatever it had not finished (reading news, checking risk, placing orders) did not happen.`,
    rootCause: "One step ran too long, most often a slow AI response, so the run hit the host's time limit.",
    steps: [
      "No action needed for a one-off: the 10-minute scheduler retries the slot while its window is open.",
      "Open the run on the Activity page: its log shows the last step it reached.",
      "If it repeats, add more Gemini keys (GEMINI_API_KEYS, comma-separated, from different Google projects) so news batches are read in parallel.",
    ] }) },
  { code: "timeout", test: /timed? ?out|ETIMEDOUT|FUNCTION_INVOCATION_TIMEOUT|aborted/i, explain: () => ({
    severity: "warning", title: "A step took too long",
    what: "A request or step timed out.",
    rootCause: "A slow external service (broker, AI, email or news feed), or the 5-minute serverless limit.",
    steps: ["No action needed for a one-off: the next run retries.", "If it repeats, check which service is slow in the technical detail."] }) },
  { code: "network", test: /fetch failed|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up/i, explain: () => ({
    severity: "warning", title: "Network error",
    what: "A connection to an outside service failed.",
    rootCause: "A temporary network problem between Vercel and the service.",
    steps: ["No action needed: the next run retries."] }) },
];

/** Plain-language explanation for any error. Pure (no I/O). */
export function explainError(err: unknown, where: string): Explanation & { detail: string } {
  const detail = String((err as Error)?.message || err || "unknown error").slice(0, 2000);
  for (const r of RULES) if (r.test.test(detail)) return { code: r.code, ...r.explain(detail, where), detail };
  return {
    code: "unexpected", severity: "warning", title: "Unexpected error",
    what: `Something unexpected went wrong in "${where}".`,
    rootCause: "Not a known failure pattern — most likely a bug or an unusual response from an outside service.",
    steps: ["Check the technical detail below and the run log on the Activity page.", "If it repeats on the next run, it needs a code fix."], detail,
  };
}

export const alertTo = () =>
  (process.env.ALERT_TO || (process.env.REPORT_TO || "").split(",")[0] || "").trim();

const REPEAT_WINDOW_H = 12;

/**
 * Record an incident (deduplicated per code+where within 12h) and email the operator when it is new and critical,
 * or a warning that has now happened 3 times. Never throws.
 */
// Incidents are written one at a time: several feeds can fail at the same moment, and a read-then-insert
// without this queue would store the same problem as several rows, so the repeat count and alert never trigger.
let queue: Promise<void> = Promise.resolve();
export function recordIncident(where: string, err: unknown, runId: number | null = null): Promise<void> {
  const next = queue.then(() => writeIncident(where, err, runId));
  queue = next.catch(() => {});
  return next;
}

async function writeIncident(where: string, err: unknown, runId: number | null): Promise<void> {
  try {
    const e = explainError(err, where);
    const existing = await one<{ id: number; count: number; notified_at: string | null }>(
      `SELECT id, count, notified_at FROM incidents WHERE code = $1 AND where_ = $2 AND last_seen > now() - make_interval(hours => $3)
       ORDER BY id DESC LIMIT 1`, [e.code, where, REPEAT_WINDOW_H]);
    let id: number, count: number, notified: boolean;
    if (existing) {
      const r = await one<{ count: number }>(`UPDATE incidents SET count = count + 1, last_seen = now(), detail = $2, run_id = $3 WHERE id = $1 RETURNING count`,
        [existing.id, e.detail, runId]);
      id = existing.id; count = r?.count ?? existing.count + 1; notified = !!existing.notified_at;
    } else {
      const r = await one<{ id: number }>(
        `INSERT INTO incidents (code, where_, severity, title, what, root_cause, next_steps, detail, run_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [e.code, where, e.severity, e.title, e.what, e.rootCause, e.steps, e.detail, runId]);
      id = r!.id; count = 1; notified = false;
    }
    if (!notified && (e.severity === "critical" || count >= 3)) await notify(id, e, where, count, runId);
  } catch (x) {
    console.error("[incident] could not record", where, x, err);
  }
}

async function notify(id: number, e: Explanation & { detail: string }, where: string, count: number, runId: number | null) {
  const to = alertTo();
  const { sendMail, mailConfigured } = await import("./email/send");
  if (!to || !mailConfigured() || /^(email_send|gmail_auth|config_gmail)$/.test(e.code)) return; // email itself is broken
  const { env } = await import("./config");
  const app = env.appUrl();
  const lines = [
    `What happened: ${e.what}${count > 1 ? ` (seen ${count} times in the last ${REPEAT_WINDOW_H} hours)` : ""}`,
    `Why (root cause): ${e.rootCause}`,
    "What to do:", ...e.steps.map((s, i) => `  ${i + 1}. ${s}`),
    "", `Where: ${where}${runId ? ` (run #${runId})` : ""}`, `Technical detail: ${e.detail.slice(0, 600)}`,
    ...(app ? ["", `System health page: ${app}/health`] : []),
    "", "— Anchorline Pilot (automated alert)",
  ];
  const esc = (s: string) => s.replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));
  const P = "font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:20px;color:#1f2937;margin:0 0 10px 0;";
  const html = `<div style="max-width:640px">
<p style="${P}"><b style="color:${e.severity === "critical" ? "#b91c1c" : "#92400e"}">${e.severity === "critical" ? "Needs attention" : "Repeated warning"}:</b> ${esc(e.title)}</p>
<p style="${P}"><b>What happened.</b> ${esc(e.what)}${count > 1 ? ` (seen ${count} times in the last ${REPEAT_WINDOW_H} hours)` : ""}</p>
<p style="${P}"><b>Why (root cause).</b> ${esc(e.rootCause)}</p>
<p style="${P}"><b>What to do.</b></p><ol style="${P}">${e.steps.map(s => `<li>${esc(s)}</li>`).join("")}</ol>
<p style="${P}color:#6b7280;font-size:12px;">Where: ${esc(where)}${runId ? ` (run #${runId})` : ""}<br>Technical detail: ${esc(e.detail.slice(0, 600))}</p>
${app ? `<p style="${P}"><a href="${app}/health">Open the system health page</a></p>` : ""}
<p style="${P}color:#6b7280;">— Anchorline Pilot (automated alert)</p></div>`;
  await sendMail({ to, subject: `[Anchorline alert] ${e.title}`, html, text: lines.join("\n"), classification: "alert", actionTaken: `alert for incident #${id}` });
  await q("UPDATE incidents SET notified_at = now() WHERE id = $1", [id]);
}

export type IncidentRow = {
  id: number; code: string; where_: string; severity: Severity; title: string; what: string; root_cause: string;
  next_steps: string[]; detail: string; run_id: number | null; count: number; first_seen: string; last_seen: string; notified_at: string | null;
};
export type ResolvedIncident = IncidentRow & {
  resolved: boolean;
  resolvedAt: string | null;
  resolvedNote: string | null;
  occurrences: number;
};

export async function recentIncidents(hours = 72, limit = 50): Promise<IncidentRow[]> {
  return q<IncidentRow>(
    `SELECT * FROM incidents WHERE last_seen > now() - make_interval(hours => $1) ORDER BY (severity = 'critical') DESC, last_seen DESC LIMIT $2`, [hours, limit]);
}

/**
 * Deduplicates recent incidents by `code` (so 20 identical 401s from one run collapse into one card)
 * and checks live recovery signals (subsequent healthy snapshots, AI calls, emails, or ok runs)
 * to automatically flag recovered alerts as `resolved: true`.
 */
export async function recentIncidentsWithStatus(hours = 72, limit = 50): Promise<ResolvedIncident[]> {
  const [rows, recovery] = await Promise.all([
    recentIncidents(hours, Math.max(limit * 4, 100)),
    one<{ last_snap: string | null; last_ok_run: string | null; last_ai: string | null; last_email: string | null }>(
      `SELECT
        (SELECT max(taken_at) FROM equity_snapshots) AS last_snap,
        (SELECT max(COALESCE(finished_at, started_at)) FROM runs WHERE status = 'ok') AS last_ok_run,
        (SELECT max(created_at) FROM ai_usage) AS last_ai,
        (SELECT max(received_at) FROM emails WHERE direction = 'out') AS last_email`,
    ).catch(() => null),
  ]);

  // Group by code so the same outage doesn't repeat 10+ times across symbols.
  const byCode = new Map<string, ResolvedIncident>();
  for (const r of rows) {
    const existing = byCode.get(r.code);
    const cnt = Number(r.count) || 1;
    if (!existing) {
      byCode.set(r.code, { ...r, count: cnt, occurrences: cnt, resolved: false, resolvedAt: null, resolvedNote: null });
    } else {
      existing.count += cnt;
      existing.occurrences += cnt;
      if (Date.parse(String(r.last_seen)) > Date.parse(String(existing.last_seen))) {
        existing.last_seen = r.last_seen;
        existing.detail = r.detail;
        existing.run_id = r.run_id;
        existing.where_ = r.where_;
      }
      if (r.notified_at && !existing.notified_at) existing.notified_at = r.notified_at;
    }
  }

  const ts = (v: unknown) => {
    if (!v) return null;
    const t = v instanceof Date ? v.getTime() : Date.parse(String(v));
    return Number.isFinite(t) ? t : null;
  };
  const iso = (v: unknown) => {
    const t = ts(v);
    return t !== null ? new Date(t).toISOString() : null;
  };

  const snapTs = ts(recovery?.last_snap);
  const runTs = ts(recovery?.last_ok_run);
  const aiTs = ts(recovery?.last_ai);
  const mailTs = ts(recovery?.last_email);

  const list = [...byCode.values()].map(item => {
    const seenTs = ts(item.last_seen) ?? 0;
    if (/^(alpaca_|config_alpaca_keys)/.test(item.code)) {
      const recTs = Math.max(snapTs ?? 0, runTs ?? 0);
      if (recTs > seenTs) {
        return { ...item, resolved: true, resolvedAt: iso(recTs), resolvedNote: "Broker connection recovered and subsequent runs succeeded." };
      }
    } else if (/^(ai_|config_gemini)/.test(item.code)) {
      if (aiTs && aiTs > seenTs) {
        return { ...item, resolved: true, resolvedAt: iso(aiTs), resolvedNote: "Subsequent AI calls succeeded." };
      }
    } else if (/^(gmail_|email_|config_gmail)/.test(item.code)) {
      if (mailTs && mailTs > seenTs) {
        return { ...item, resolved: true, resolvedAt: iso(mailTs), resolvedNote: "Subsequent emails sent successfully." };
      }
    } else if (/^(db_|config_database)/.test(item.code)) {
      return { ...item, resolved: true, resolvedAt: new Date().toISOString(), resolvedNote: "Database connection is healthy." };
    } else if (runTs && runTs > seenTs) {
      return { ...item, resolved: true, resolvedAt: iso(runTs), resolvedNote: "Subsequent scheduled run completed cleanly." };
    }
    return item;
  });

  // Unresolved critical first, then unresolved warnings, then resolved.
  list.sort((a, b) => {
    if (a.resolved !== b.resolved) return a.resolved ? 1 : -1;
    if (a.severity !== b.severity) return a.severity === "critical" ? -1 : 1;
    return (ts(b.last_seen) ?? 0) - (ts(a.last_seen) ?? 0);
  });

  return list.slice(0, limit);
}
