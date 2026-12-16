// Pure helpers for the email layer (no DB / network imports, so they can be unit-tested in isolation).
import type { RuleParams } from "../config";

// ---------------------------------------------------------------- formatting

export function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Only http(s) links are ever rendered into emails. */
export function safeUrl(u: unknown): string | null {
  if (typeof u !== "string") return null;
  try {
    const url = new URL(u.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

export function usd(v: unknown, digits = 2): string {
  const n = num(v);
  if (n === null) return "–";
  const s = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return (n < 0 ? "-$" : "$") + s;
}

export function signedUsd(v: unknown): string {
  const n = num(v);
  if (n === null) return "–";
  return (n > 0 ? "+" : "") + usd(n);
}

export function pct(v: unknown, digits = 2, signed = true): string {
  const n = num(v);
  if (n === null) return "–";
  return (signed && n > 0 ? "+" : "") + n.toFixed(digits) + "%";
}

/** Dates from Postgres may arrive as Date or string. */
export function toDate(v: unknown): Date | null {
  if (v === null || v === undefined) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** YYYY-MM-DD for a DATE column (handles Date objects at UTC midnight and strings). */
export function ymd(v: unknown): string {
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  const d = toDate(v);
  return d ? d.toISOString().slice(0, 10) : "–";
}

/** "Mon 14 Dec" for a YYYY-MM-DD date. */
export function shortDay(ymdStr: string): string {
  const d = new Date(ymdStr + "T12:00:00Z");
  if (Number.isNaN(d.getTime())) return ymdStr;
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" })
    .format(d).replace(",", "");
}

export function fmtTime(d: Date, tz: string, label: string): string {
  const s = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(d).replace(",", "");
  return `${s} ${label}`;
}

export function istDate(d = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(d);
}

// ---------------------------------------------------------------- addresses

export function normAddr(a: string | null | undefined): string {
  return (a || "").trim().toLowerCase().replace(/^<|>$/g, "");
}

export function addrDomain(a: string): string {
  const i = a.lastIndexOf("@");
  return i >= 0 ? a.slice(i + 1).toLowerCase() : "";
}

/** Automated / non-human senders we never reply to. */
export function isAutomatedSender(addr: string, headers?: { autoSubmitted?: string; precedence?: string; listId?: string }): boolean {
  const a = normAddr(addr);
  if (!a || !a.includes("@")) return true;
  const local = a.split("@")[0];
  if (/^(no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer[-_.]?daemon|postmaster|bounce[s]?|notifications?|alerts?|daemon|auto[-_.]?reply|root|newsletter)([+._-].*)?$/i.test(local)) return true;
  if (/^bounce|[-_.]bounces?([+._-]|$)/i.test(local)) return true;
  if (headers?.autoSubmitted && !/^no$/i.test(headers.autoSubmitted.trim())) return true;
  if (headers?.precedence && /bulk|list|junk|auto_reply/i.test(headers.precedence)) return true;
  if (headers?.listId) return true;
  return false;
}

// ---------------------------------------------------------------- Authentication-Results

export type AuthResult = {
  /** authserv-id of the header we evaluated (e.g. mx.google.com), or null if none */
  authservId: string | null;
  dkimPass: boolean;   // dkim=pass with signing domain aligned to the From domain
  spfPass: boolean;    // spf=pass with smtp.mailfrom domain aligned to the From domain
  dmarcPass: boolean;  // dmarc=pass with header.from = From domain
  pass: boolean;
  detail: string;
};

function aligned(d: string, senderDomain: string): boolean {
  d = d.toLowerCase().replace(/^@/, "").replace(/\.$/, "");
  const s = senderDomain.toLowerCase();
  if (!d || !s || !d.includes(".")) return false;
  return d === s || s.endsWith("." + d) || d.endsWith("." + s);
}

function unfold(v: string): string {
  return v.replace(/\r?\n[ \t]+/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Evaluate the top-most Authentication-Results header (the one the receiving server — Gmail — prepended).
 * Headers added further down could have been forged by the sender, so only the first one counts,
 * and only if its authserv-id is a trusted receiver (default mx.google.com).
 * `rawHeaderValues` must be in message order (top first) and contain only the header values.
 */
export function evaluateAuthResults(rawHeaderValues: string[], senderAddr: string, trustedAuthserv: string[] = ["mx.google.com"]): AuthResult {
  const fail = (detail: string, authservId: string | null = null): AuthResult =>
    ({ authservId, dkimPass: false, spfPass: false, dmarcPass: false, pass: false, detail });
  const senderDomain = addrDomain(normAddr(senderAddr));
  if (!senderDomain) return fail("no sender domain");
  if (!rawHeaderValues.length) return fail("no Authentication-Results header");

  const value = unfold(rawHeaderValues[0]).replace(/\([^()]*\)/g, " "); // drop comments
  const parts = value.split(";").map(s => s.trim()).filter(Boolean);
  const authservId = (parts.shift() || "").split(/\s+/)[0].toLowerCase();
  if (!trustedAuthserv.map(s => s.toLowerCase()).includes(authservId)) return fail(`untrusted authserv-id '${authservId}'`, authservId);

  let dkimPass = false, spfPass = false, dmarcPass = false;
  const seen: string[] = [];
  for (const p of parts) {
    const m = /^([a-z0-9_-]+)\s*=\s*([a-z]+)\b(.*)$/i.exec(p);
    if (!m) continue;
    const method = m[1].toLowerCase(), result = m[2].toLowerCase();
    const props: Record<string, string> = {};
    for (const pm of m[3].matchAll(/([a-z0-9_-]+\.[a-z0-9_-]+)\s*=\s*("[^"]*"|\S+)/gi)) props[pm[1].toLowerCase()] = pm[2].replace(/^"|"$/g, "");
    seen.push(`${method}=${result}`);
    if (result !== "pass") continue;
    if (method === "dkim") {
      const d = props["header.d"] || props["header.i"]?.split("@").pop() || "";
      if (aligned(d, senderDomain)) dkimPass = true;
    } else if (method === "spf") {
      const mf = props["smtp.mailfrom"] || props["smtp.helo"] || "";
      const d = mf.includes("@") ? mf.split("@").pop()! : mf;
      if (aligned(d, senderDomain)) spfPass = true;
    } else if (method === "dmarc") {
      if (aligned(props["header.from"] || "", senderDomain)) dmarcPass = true;
    }
  }
  const pass = dkimPass || spfPass || dmarcPass;
  return { authservId, dkimPass, spfPass, dmarcPass, pass, detail: `${authservId}: ${seen.join(", ") || "no results"} (aligned: dkim=${dkimPass}, spf=${spfPass}, dmarc=${dmarcPass})` };
}

// ---------------------------------------------------------------- quote stripping

/** Remove quoted reply text and signatures, keep the new content the sender wrote. */
export function stripQuoted(text: string): string {
  const lines = (text || "").replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    // "On Mon, 14 Dec 2026 at 10:00, Name <a@b> wrote:" (possibly wrapped over 2–3 lines)
    if (/^on\b/i.test(t)) {
      const joined = [t, lines[i + 1]?.trim() ?? "", lines[i + 2]?.trim() ?? ""].join(" ");
      if (/^on\b.{0,250}\bwrote:/i.test(joined)) break;
    }
    if (/^-{2,}\s*original message\s*-{2,}$/i.test(t)) break;
    if (/^_{8,}$/.test(t)) break; // Outlook separator
    if (/^from:\s.+/i.test(t) && lines.slice(i + 1, i + 5).some(l => /^(sent|date|to|subject):\s/i.test(l.trim()))) break;
    if (/^-- ?$/.test(line)) break; // signature delimiter
    if (/^(sent from my|get outlook for)\b/i.test(t)) break;
    if (/^>/.test(t)) continue;
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Very small html→text fallback for html-only mails. */
export function htmlToText(html: string): string {
  return (html || "")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, "")       // quoted replies
    .replace(/<div class="gmail_quote[\s\S]*$/i, "")         // Gmail quote block to end
    .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n").trim();
}

// ---------------------------------------------------------------- rule patch validation

export type RuleBounds = Record<string, [number, number]>;

export type ParamPatchResult = {
  params: RuleParams;
  applied: string[];   // human-readable "maxPositionPct: 10 → 8"
  notes: string[];     // clamps / rejections, with reasons
};

const NUMERIC_KEYS = ["maxPositionPct", "targetPositionPct", "minCashPct", "maxOpenPositions", "maxHoldTradingDays", "stopLossPct",
  "takeProfitPct", "minScore", "trustWeight", "minConviction", "maxNewTradesPerRun", "minPrice"] as const;
const INTEGER_KEYS = new Set(["maxOpenPositions", "maxHoldTradingDays", "maxNewTradesPerRun"]);
const BOOL_KEYS = ["allowShort", "tradingPaused"] as const;
const LIST_KEYS = ["blockedSymbols", "blockedSectors"] as const;

export const PARAM_LABELS: Record<string, string> = {
  maxPositionPct: "Max per stock (% of equity)", targetPositionPct: "Normal position size (% of equity)", minCashPct: "Minimum cash kept (%)",
  maxOpenPositions: "Max open positions", maxHoldTradingDays: "Max holding period (trading days)", stopLossPct: "Stop-loss (%)",
  takeProfitPct: "Take-profit (%)", minScore: "Minimum signal score (0–1)", trustWeight: "Weight of source trust in the score (0–1)", minConviction: "Minimum AI conviction (0–1)", maxNewTradesPerRun: "Max new trades per run", minPrice: "Minimum share price ($)",
  allowShort: "Short selling allowed", tradingPaused: "Trading paused", blockedSymbols: "Blocked symbols", blockedSectors: "Blocked sectors",
};

function fmtVal(v: unknown): string {
  if (Array.isArray(v)) return v.length ? v.join(", ") : "(none)";
  if (typeof v === "boolean") return v ? "yes" : "no";
  return String(v);
}

function toBool(v: unknown): boolean | null {
  if (typeof v === "boolean") return v;
  if (typeof v === "string") { if (/^(true|yes|on)$/i.test(v.trim())) return true; if (/^(false|no|off)$/i.test(v.trim())) return false; }
  return null;
}

export function normSymbol(s: unknown): string | null {
  if (typeof s !== "string") return null;
  const t = s.trim().toUpperCase().replace(/^\$/, "");
  return /^[A-Z][A-Z0-9.\-]{0,9}$/.test(t) ? t : null;
}

/**
 * Apply a model-proposed patch to the current params, validating types and clamping numbers to bounds.
 * Unknown keys are rejected with a note. Never throws.
 */
export function applyParamPatch(current: RuleParams, patch: Record<string, unknown> | null | undefined, bounds: RuleBounds): ParamPatchResult {
  const params: RuleParams = { ...current, blockedSymbols: [...(current.blockedSymbols || [])], blockedSectors: [...(current.blockedSectors || [])] };
  const applied: string[] = [], notes: string[] = [];
  const p = patch && typeof patch === "object" ? patch : {};
  for (const [key, raw] of Object.entries(p)) {
    if (raw === null || raw === undefined) continue;
    const label = PARAM_LABELS[key] || key;
    if ((NUMERIC_KEYS as readonly string[]).includes(key)) {
      let n = num(raw);
      if (n === null) { notes.push(`${label}: "${String(raw)}" is not a number — not changed.`); continue; }
      const b = bounds[key];
      if (b) {
        const [lo, hi] = b;
        if (n < lo || n > hi) {
          const c = Math.min(hi, Math.max(lo, n));
          notes.push(`${label}: requested ${n} is outside the allowed range ${lo}–${hi}; applied ${c} instead.`);
          n = c;
        }
      }
      if (INTEGER_KEYS.has(key) && !Number.isInteger(n)) {
        const r = Math.floor(n);
        notes.push(`${label}: must be a whole number; requested ${n}, applied ${r}.`);
        n = r;
      }
      const k = key as (typeof NUMERIC_KEYS)[number];
      if (params[k] !== n) { applied.push(`${label}: ${fmtVal(params[k])} → ${n}`); params[k] = n; }
    } else if ((BOOL_KEYS as readonly string[]).includes(key)) {
      const v = toBool(raw);
      if (v === null) { notes.push(`${label}: "${String(raw)}" is not yes/no — not changed.`); continue; }
      const k = key as (typeof BOOL_KEYS)[number];
      if (params[k] !== v) { applied.push(`${label}: ${fmtVal(params[k])} → ${fmtVal(v)}`); params[k] = v; }
    } else if ((LIST_KEYS as readonly string[]).includes(key)) {
      if (!Array.isArray(raw)) { notes.push(`${label}: expected a list — not changed.`); continue; }
      const k = key as (typeof LIST_KEYS)[number];
      let vals: string[];
      if (k === "blockedSymbols") {
        vals = [];
        for (const r of raw) { const s = normSymbol(r); if (s) vals.push(s); else notes.push(`"${String(r)}" is not a valid ticker — not blocked.`); }
      } else vals = raw.filter((s): s is string => typeof s === "string" && !!s.trim()).map(s => s.trim());
      const uniq = [...new Set(vals)];
      if (uniq.join("|") !== params[k].join("|")) { applied.push(`${label}: ${fmtVal(params[k])} → ${fmtVal(uniq)}`); params[k] = uniq; }
    } else {
      notes.push(`"${key}" is not a configurable parameter — ignored.`);
    }
  }
  // Cross-field consistency: normal size can't exceed the hard cap.
  if (params.targetPositionPct > params.maxPositionPct) {
    notes.push(`Normal position size lowered from ${params.targetPositionPct}% to ${params.maxPositionPct}% so it does not exceed the per-stock cap.`);
    applied.push(`${PARAM_LABELS.targetPositionPct}: ${params.targetPositionPct} → ${params.maxPositionPct}`);
    params.targetPositionPct = params.maxPositionPct;
  }
  return { params, applied, notes };
}
