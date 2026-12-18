import { q, one } from "./db";

export type RuleParams = {
  maxPositionPct: number;      // hard cap per stock, % of equity (committee rule: 10)
  targetPositionPct: number;   // normal size for a full-conviction trade
  minCashPct: number;          // cash we always keep un-invested
  maxOpenPositions: number;
  maxHoldTradingDays: number;  // must sell within N trading days (committee rule: 3)
  stopLossPct: number;
  takeProfitPct: number;
  minScore: number;            // buy only if the score (trustWeight x trust + (1 - trustWeight) x conviction) is above this
  trustWeight: number;         // weight of source trust in the score (0 = conviction only, 1 = trust only)
  maxNewTradesPerRun: number;
  allowShort: boolean;
  minPrice: number;
  blockedSymbols: string[];
  blockedSectors: string[];
  tradingPaused: boolean;
  // Loss limits and quality filters, beyond the brief's rules (see risk.ts).
  dailyLossPct: number;        // no new buys once the account is down this much on the day
  maxDrawdownPct: number;      // no new buys once the account is this far below its peak
  cooldownDays: number;        // no re-buy of a stock for this many calendar days after a stop-loss
  minAdvUsd: number;           // average daily traded value (20 days) needed to trade a stock
  maxAtrPct: number;           // a stock whose average daily range is wider than this would trigger the stop on noise
  minSourceWinRate: number;    // a source with 4+ closed trades and a lower win rate is ignored
  // Buy score = trustWeight x trust (0..2, every source starts at 1) + (1 - trustWeight) x conviction. Size follows the score's tranche (util.ts trancheFor).
  sharesPerTrade: number;      // no longer used for sizing (size comes from the score tranche in util.ts trancheFor); kept for the record
  baseStakeUsd: number;        // $ per trade from a source at trust 1.0 (no longer used for sizing; kept for the record)
  stakeTenfoldPerTrust: number; // trust gain that multiplies the stake by 10 (0.5: trust 1.5 -> 10x, 2.0 -> 100x, capped by maxPositionPct)
};

export type Rules = { params: RuleParams; extra_instructions: string[]; updated_at: string };

export const RULE_BOUNDS: Record<string, [number, number]> = {
  maxPositionPct: [1, 10], targetPositionPct: [0.5, 10], // committee cap: no stock above 10% (enforced again in effectiveParams)
  minCashPct: [0, 90], maxOpenPositions: [1, 30],
  maxHoldTradingDays: [0, 3], stopLossPct: [0.5, 25], takeProfitPct: [0.5, 50], minScore: [0, 1], trustWeight: [0, 1], maxNewTradesPerRun: [0, 20], minPrice: [0, 1000],
  sharesPerTrade: [1, 100], baseStakeUsd: [10, 10_000], stakeTenfoldPerTrust: [0.1, 2],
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
  // Continuous trading mode: no fixed end date (kept far in future for any legacy date displays).
  pilotEnd: () => "2099-12-31",
  forceTrading: () => process.env.FORCE_TRADING === "true",
  secUserAgent: () => process.env.SEC_USER_AGENT || "AnchorlinePilot ops@example.com",
};

/** Today's date in New York (YYYY-MM-DD) */
export function nyDate(d = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(d);
}

/** True when orders may actually be placed (continuous live paper trading from pilotStart onward). */
export function tradingLive(date = nyDate()): boolean {
  return env.forceTrading() || date >= env.pilotStart();
}
/** Pilot period removed: never force-liquidate all positions on an end date. */
export function isLastPilotDay(_date = nyDate()): boolean {
  return false;
}
