// Runs once when the server starts (Next.js instrumentation hook).
// Accept the alternative variable names used in the original key file, so the app works whichever names
// were entered in Vercel. The canonical name always wins if both are set.
const ALIASES: Record<string, string[]> = {
  DATABASE_URL: ["neon_key", "NEON_KEY", "NEON_DATABASE_URL", "POSTGRES_URL"],
  ALPACA_KEY_ID: ["alpaca_public", "ALPACA_PUBLIC", "ALPACA_API_KEY", "APCA_API_KEY_ID"],
  ALPACA_SECRET_KEY: ["alpaca_secret", "ALPACA_SECRET", "APCA_API_SECRET_KEY"],
  GEMINI_API_KEY: ["GEMINI_API_KEY1", "gemini_api_key1", "GOOGLE_API_KEY"],
  GMAIL_USER: ["GMAIL_ADDRESS", "gmail_address"],
};

export function register() {
  const e = process.env;
  for (const [canonical, alts] of Object.entries(ALIASES)) {
    if (e[canonical]) continue;
    const found = alts.find(a => e[a]);
    if (found) e[canonical] = e[found];
  }
  // Several Gemini keys (GEMINI_API_KEY1..3) → GEMINI_API_KEYS for rate-limit fallback.
  if (!e.GEMINI_API_KEYS) {
    const keys = [1, 2, 3].map(n => e[`GEMINI_API_KEY${n}`] || e[`gemini_api_key${n}`]).filter(Boolean) as string[];
    if (keys.length > 1) e.GEMINI_API_KEYS = keys.join(",");
  }
  // CRON_SECRET written as "CRON_SECRET: value" can't be pasted into Vercel that way; nothing to alias.
  if (e.GMAIL_APP_PASSWORD) e.GMAIL_APP_PASSWORD = e.GMAIL_APP_PASSWORD.replace(/\s+/g, "");
}
