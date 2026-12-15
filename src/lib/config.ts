import { q, one } from "./db";

export type RuleParams = {
  maxPositionPct: number;      // hard cap per stock, % of equity (committee rule: 10)
  targetPositionPct: number;   // normal size for a full-conviction trade
  minCashPct: number;          // cash we always keep un-invested
  maxOpenPositions: number;
  maxHoldTradingDays: number;  // must sell within N trading days (committee rule: 3)
  stopLossPct: number;
  takeProfitPct: number;
  minScore: number;            // conviction x source trust threshold
  maxNewTradesPerRun: number;
  allowShort: boolean;
  minPrice: number;
  blockedSymbols: string[];
  blockedSectors: string[];
  tradingPaused: boolean;
};

export type Rules = { params: RuleParams; extra_instructions: string[]; updated_at: string };

export const RULE_BOUNDS: Record<string, [number, number]> = {
  maxPositionPct: [1, 10], targetPositionPct: [0.5, 10], // committee cap: no stock above 10% (enforced again in effectiveParams)
  minCashPct: [0, 90], maxOpenPositions: [1, 30],
  maxHoldTradingDays: [0, 3], stopLossPct: [0.5, 25], takeProfitPct: [0.5, 50], minScore: [0, 1], maxNewTradesPerRun: [0, 10], minPrice: [0, 1000],
};

export async function getRules(): Promise<Rules> {
  const r = await one<Rules>("SELECT params, extra_instructions, updated_at FROM rules WHERE id = 1");
  if (!r) throw new Error("rules row missing — run db:migrate");
  return r;
}

export async function saveRules(params: RuleParams, extra: string[]) {
  await q("UPDATE rules SET params = $1, extra_instructions = $2, updated_at = now() WHERE id = 1", [JSON.stringify(params), extra]);
}

export const env = {
  reportTo: () => process.env.REPORT_TO || "squad_1@pg27.mesaschool.co",
  authorizedSenders: () => (process.env.AUTHORIZED_SENDERS || "squad_1@pg27.mesaschool.co").split(",").map(s => s.trim().toLowerCase()).filter(Boolean),
  // APP_URL may still hold the .env.example placeholder ("https://<your-app>.vercel.app"): fall back to Vercel's production domain.
  appUrl: () => {
    const v = (process.env.APP_URL || "").trim().replace(/\/+$/, "");
    if (v && !/[<>]|your-app/i.test(v)) return v;
    const prod = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
    return prod ? `https://${prod}` : "";
  },
  pilotStart: () => process.env.PILOT_START || "2026-12-14",
  pilotEnd: () => process.env.PILOT_END || "2026-12-18",
  forceTrading: () => process.env.FORCE_TRADING === "true",
  secUserAgent: () => process.env.SEC_USER_AGENT || "AnchorlinePilot ops@example.com",
};

/** Today's date in New York (YYYY-MM-DD) */
export function nyDate(d = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(d);
}

/** True when orders may actually be placed (inside the pilot window or FORCE_TRADING). */
export function tradingLive(date = nyDate()): boolean {
  return env.forceTrading() || (date >= env.pilotStart() && date <= env.pilotEnd());
}
export function isLastPilotDay(date = nyDate()): boolean {
  return date === env.pilotEnd();
}
