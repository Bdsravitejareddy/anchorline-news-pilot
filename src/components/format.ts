// Shared display formatters (safe on server and client).
const usd0 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd4 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4 });
const int = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const dec2 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const DASH = "—";
type N = number | null | undefined;
const ok = (n: N): n is number => typeof n === "number" && Number.isFinite(n);

export const money = (n: N, cents = false) => (ok(n) ? (cents ? usd2 : usd0).format(n) : DASH);
export const moneyPrecise = (n: N) => (ok(n) ? usd4.format(n) : DASH);
export const signedMoney = (n: N, cents = false) => (ok(n) ? `${n > 0 ? "+" : n < 0 ? "−" : ""}${(cents ? usd2 : usd0).format(Math.abs(n))}` : DASH);
/** n is in percent units (2.5 => "2.50%") */
export const pct = (n: N, digits = 2) => (ok(n) ? `${n.toFixed(digits)}%` : DASH);
export const signedPct = (n: N, digits = 2) => (ok(n) ? `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(digits)}%` : DASH);
export const integer = (n: N) => (ok(n) ? int.format(n) : DASH);
export const decimal = (n: N) => (ok(n) ? dec2.format(n) : DASH);
export const price = (n: N) => (ok(n) ? usd2.format(n) : DASH);
/** Score/trust 0..1 → "0.62" */
export const score = (n: N) => (ok(n) ? n.toFixed(2) : DASH);

export const tone = (n: N) => (ok(n) ? (n > 0 ? "pos" : n < 0 ? "neg" : "") : "");

const nyFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
const istFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
const istDay = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short" });
const nyDay = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", weekday: "short", day: "numeric", month: "short" });

const parse = (s: string | null | undefined) => {
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
};
/** "15 Dec, 09:45 NY" */
export const timeNY = (s: string | null | undefined) => { const d = parse(s); return d ? `${nyFmt.format(d)} NY` : DASH; };
/** "15 Dec, 20:15 IST" */
export const timeIST = (s: string | null | undefined) => { const d = parse(s); return d ? `${istFmt.format(d)} IST` : DASH; };
export const timeBoth = (s: string | null | undefined) => { const d = parse(s); return d ? `${timeNY(s)} · ${timeIST(s)}` : DASH; };
/** Day only, in New York (trading calendar) */
export const dayNY = (s: string | null | undefined) => { const d = parse(s); return d ? nyDay.format(d) : DASH; };
export const dayIST = (s: string | null | undefined) => { const d = parse(s); return d ? istDay.format(d) : DASH; };
/** "2026-12-14" → "Mon 14 Dec" */
export const ymd = (s: string | null | undefined) => {
  if (!s) return DASH;
  const d = new Date(`${s.slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? s : new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(d);
};

export const EXIT_REASON_LABEL: Record<string, string> = {
  deadline: "3-day holding limit reached", stop_loss: "stop-loss hit", take_profit: "profit target hit", news: "new news changed the view",
  rule_change: "rule change from investment head", pilot_end: "pilot ended", manual: "closed manually from the Strategy page", position_cap: "trimmed: over the 10% position cap",
};
export const exitLabel = (r: string | null | undefined) => (r ? EXIT_REASON_LABEL[r] ?? r.replace(/_/g, " ") : DASH);
