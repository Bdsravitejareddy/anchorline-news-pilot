import { NextResponse } from "next/server";
import { cached } from "@/lib/cache";
import { getFamilies, getOverview, STARTING_CAPITAL } from "@/lib/metrics";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Real family and portfolio figures for the embedded preview (landing and family pages).
 * Each family's share of the pilot: starting value, current value and gain, plus the portfolio's return and
 * the comparison with the S&P 500. Read-only; no account or contact details beyond the family name.
 */
export async function GET() {
  const payload = await cached("api:pilot:summary", 25_000, async () => {
    const [families, ov] = await Promise.all([getFamilies().catch(() => []), getOverview().catch(() => null)]);
    const equity = ov?.equity ?? null;
    const out: Record<number, { name: string; share: number; starting: number; value: number | null; gain: number | null }> = {};
    for (const f of families) {
      const k = f.share_pct / 100;
      const starting = STARTING_CAPITAL * k;
      const value = equity !== null ? equity * k : null;
      out[f.id] = { name: f.name, share: f.share_pct, starting, value, gain: value !== null ? value - starting : null };
    }
    return {
      families: out,
      portfolio: {
        equity,
        totalReturnPct: ov?.totalReturnPct ?? null,
        comparePct: ov?.comparePct ?? null,
        spyReturnPct: ov?.spyReturnPct ?? null,
        alphaPct: ov?.alphaPct ?? null,
        investedFrom: ov?.investedFrom ?? null,
      },
      asOf: new Date().toISOString(),
    };
  });
  return NextResponse.json(payload, { headers: { "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60" } });
}
