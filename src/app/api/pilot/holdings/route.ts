import { NextResponse } from "next/server";
import { q } from "@/lib/db";
import { alpaca } from "@/lib/alpaca";
import { nyMidnight } from "@/lib/email/digest";
import { nyDate } from "@/lib/config";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type Status = "HELD" | "BUY PENDING" | "SOLD TODAY";

/**
 * The stocks the pilot recommended today (bought, pending, or already sold today), for the landing page's
 * floating-stock animation. Held stocks carry their real average entry price and unrealised change; pending buys
 * use the latest trade price; sold stocks their final return. Read-only: symbol, price and change only.
 */
export async function GET() {
  const since = nyMidnight(nyDate());
  const trades = await q<{ symbol: string; status: string; entry_price: number | null; return_pct: number | null }>(
    `SELECT symbol, status, entry_price, return_pct FROM trades
      WHERE status <> 'cancelled' AND COALESCE(entry_at, created_at) >= $1 ORDER BY id`, [since]);
  const openSymbols = [...new Set(trades.filter(t => t.status !== "closed").map(t => t.symbol))];
  const [positions, snaps] = await Promise.all([
    alpaca.positions().catch(() => []),
    openSymbols.length ? alpaca.snapshots(openSymbols).catch(() => ({})) : Promise.resolve({}),
  ]);
  const posBy = new Map(positions.map(p => [p.symbol, p]));
  const snapBy = snaps as Record<string, { latestTrade?: { p: number } | null; dailyBar?: { c: number } | null }>;
  const seen = new Set<string>();
  const holdings: { ticker: string; status: Status; basePrice: number; pct: number }[] = [];
  for (const t of trades) {
    if (seen.has(t.symbol)) continue;
    seen.add(t.symbol);
    if (t.status === "closed") {
      const base = Number(t.entry_price), pct = Number(t.return_pct ?? 0);
      if (base > 0) holdings.push({ ticker: t.symbol, status: "SOLD TODAY", basePrice: base, pct: Number(pct.toFixed(2)) });
      continue;
    }
    const p = posBy.get(t.symbol);
    if (p && t.status === "open") {
      const base = Number(p.avg_entry_price), pct = Number(p.unrealized_plpc) * 100;
      if (Number.isFinite(base) && base > 0 && Number.isFinite(pct)) {
        holdings.push({ ticker: t.symbol, status: "HELD", basePrice: base, pct: Number(pct.toFixed(2)) });
        continue;
      }
    }
    const last = snapBy[t.symbol];
    const px = last?.latestTrade?.p ?? last?.dailyBar?.c;
    if (px && px > 0) holdings.push({ ticker: t.symbol, status: t.status === "open" ? "HELD" : "BUY PENDING", basePrice: px, pct: 0 });
  }
  return NextResponse.json({ holdings, asOf: new Date().toISOString() }, { headers: { "Cache-Control": "no-store" } });
}
