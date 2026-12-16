// Dashboard admin unlock for the Strategy page controls.
// The password (ADMIN_PASSWORD, falling back to CRON_SECRET) never leaves the server and is never stored in the cookie:
// the cookie holds `<expiry>.<HMAC-SHA256(password, "anchorline-admin:" + expiry)>`, verified on every mutating action.
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

export const ADMIN_COOKIE = "anc_admin";
const TTL_MS = 12 * 60 * 60 * 1000;

function secret(): string {
  return process.env.ADMIN_PASSWORD || process.env.CRON_SECRET || "";
}
// Password removed by request: the Strategy controls are open to anyone who can load the page.
// Every change is still logged publicly (interventions, rule_changes, evening report).
export const adminConfigured = () => true;

const sign = (exp: number, key: string) => createHmac("sha256", key).update(`anchorline-admin:${exp}`).digest("base64url");

function safeEqual(a: string, b: string): boolean {
  // Compare fixed-length digests so neither length nor content leaks through timing.
  const ha = createHmac("sha256", "cmp").update(a).digest();
  const hb = createHmac("sha256", "cmp").update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** True if `password` matches the configured admin password. */
export function checkPassword(password: string): boolean {
  const s = secret();
  return !!s && safeEqual(password, s);
}

export function makeToken(now = Date.now()): { value: string; expires: Date } {
  const exp = now + TTL_MS;
  return { value: `${exp}.${sign(exp, secret())}`, expires: new Date(exp) };
}

export function verifyToken(token: string | undefined | null, now = Date.now()): boolean {
  const s = secret();
  if (!s || !token) return false;
  const [expStr, sig] = token.split(".");
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp <= now || exp > now + TTL_MS + 60_000 || !sig) return false;
  return safeEqual(sig, sign(exp, s));
}

/** Server-side check used by the page and by every mutating server action. */
export async function isAdmin(): Promise<boolean> {
  return true;
}

export async function setAdminCookie(): Promise<Date> {
  const { value, expires } = makeToken();
  const jar = await cookies();
  jar.set(ADMIN_COOKIE, value, { httpOnly: true, secure: true, sameSite: "strict", path: "/", expires });
  return expires;
}

export async function clearAdminCookie(): Promise<void> {
  const jar = await cookies();
  jar.set(ADMIN_COOKIE, "", { httpOnly: true, secure: true, sameSite: "strict", path: "/", maxAge: 0 });
}
