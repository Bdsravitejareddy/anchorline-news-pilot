import { NextResponse } from "next/server";
import { q } from "@/lib/db";
import { alpaca } from "@/lib/alpaca";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * The stocks the pilot holds or is about to buy, for the landing page's floating-stock animation.
 * Held stocks carry their real average entry price and unrealised change; pending buys use the latest trade price.
 * Read-only and no secrets: only symbol, price and change.
 */
export async function GET() {
  const trades = await q<{ symbol: string; status: string }>(
    "SELECT symbol, status FROM trades WHERE status IN ('open','pending') ORDER BY id");
  const symbols = [...new Set(trades.map(t => t.symbol))];
  const [positions, snaps] = await Promise.all([
    alpaca.positions().catch(() => []),
    symbols.length ? alpaca.snapshots(symbols).catch(() => ({} as Record<string, never>)) : Promise.resolve({} as Record<string, never>),
  ]);
  const posBy = new Map(positions.map(p => [p.symbol, p]));
  const seen = new Set<string>();
  const holdings: { ticker: string; status: "HELD" | "BUY PENDING"; basePrice: number; pct: number }[] = [];
  for (const t of trades) {
    if (seen.has(t.symbol)) continue;
    seen.add(t.symbol);
    const p = posBy.get(t.symbol);
    if (p && t.status === "open") {
      const base = Number(p.avg_entry_price), pct = Number(p.unrealized_plpc) * 100;
      if (Number.isFinite(base) && base > 0 && Number.isFinite(pct)) {
        holdings.push({ ticker: t.symbol, status: "HELD", basePrice: base, pct: Number(pct.toFixed(2)) });
        continue;
      }
    }
    const last = (snaps as Record<string, { latestTrade?: { p: number } | null; dailyBar?: { c: number } | null }>)[t.symbol];
    const px = last?.latestTrade?.p ?? last?.dailyBar?.c;
    if (px && px > 0) holdings.push({ ticker: t.symbol, status: t.status === "open" ? "HELD" : "BUY PENDING", basePrice: px, pct: 0 });
  }
  return NextResponse.json({ holdings, asOf: new Date().toISOString() }, { headers: { "Cache-Control": "no-store" } });
}
