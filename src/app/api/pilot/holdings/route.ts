import { NextResponse } from "next/server";
import { q, one } from "@/lib/db";
import { alpaca } from "@/lib/alpaca";
import { cached } from "@/lib/cache";
import { nyMidnight } from "@/lib/email/digest";
import { nyDate } from "@/lib/config";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type Status = "HELD" | "BUY PENDING" | "SOLD TODAY" | "RECOMMENDED";
type Sector = "TECH" | "FINANCIALS" | "HEALTHCARE" | "INDUSTRIALS" | "ENERGY";

const KNOWN_SECTORS: Record<string, Sector> = {
  AAPL: "TECH", MSFT: "TECH", NVDA: "TECH", GOOG: "TECH", GOOGL: "TECH", META: "TECH", AMZN: "TECH",
  AMD: "TECH", INTC: "TECH", STM: "TECH", BIDU: "TECH", AVGO: "TECH", TSM: "TECH", QCOM: "TECH",
  TXN: "TECH", MU: "TECH", ORCL: "TECH", CRM: "TECH", ADBE: "TECH", NOW: "TECH", NFLX: "TECH",
  CSCO: "TECH", IBM: "TECH", PLTR: "TECH", SNOW: "TECH", PANW: "TECH", CRWD: "TECH", SHOP: "TECH",
  JPM: "FINANCIALS", BAC: "FINANCIALS", WFC: "FINANCIALS", GS: "FINANCIALS", MS: "FINANCIALS",
  C: "FINANCIALS", V: "FINANCIALS", MA: "FINANCIALS", BLK: "FINANCIALS", SCHW: "FINANCIALS",
  AXP: "FINANCIALS", PYPL: "FINANCIALS", COIN: "FINANCIALS", BRK: "FINANCIALS",
  UNH: "HEALTHCARE", JNJ: "HEALTHCARE", LLY: "HEALTHCARE", PFE: "HEALTHCARE", MRK: "HEALTHCARE",
  ABBV: "HEALTHCARE", TMO: "HEALTHCARE", AMGN: "HEALTHCARE", GILD: "HEALTHCARE", BMY: "HEALTHCARE",
  ISRG: "HEALTHCARE", VRTX: "HEALTHCARE", REGN: "HEALTHCARE", CVS: "HEALTHCARE",
  UPS: "INDUSTRIALS", FDX: "INDUSTRIALS", NDSN: "INDUSTRIALS", TRMB: "INDUSTRIALS", CAT: "INDUSTRIALS",
  DE: "INDUSTRIALS", HON: "INDUSTRIALS", GE: "INDUSTRIALS", BA: "INDUSTRIALS", LMT: "INDUSTRIALS",
  RTX: "INDUSTRIALS", UNP: "INDUSTRIALS", WM: "INDUSTRIALS", ETN: "INDUSTRIALS", MMM: "INDUSTRIALS",
  XOM: "ENERGY", CVX: "ENERGY", COP: "ENERGY", SLB: "ENERGY", EOG: "ENERGY", OXY: "ENERGY",
  MPC: "ENERGY", VLO: "ENERGY", PSX: "ENERGY", HAL: "ENERGY", BKR: "ENERGY", KMI: "ENERGY",
};

function inferSector(symbol: string, text = ""): Sector {
  const known = KNOWN_SECTORS[symbol.toUpperCase()];
  if (known) return known;
  const hay = text.toLowerCase();
  if (/\b(fda|clinical|pharma|biotech|medical|health|drug|therap|oncology|hospital|patient)\b/.test(hay)) return "HEALTHCARE";
  if (/\b(oil|gas|energy|petroleum|refin|pipeline|lng|solar|wind|drilling|crude)\b/.test(hay)) return "ENERGY";
  if (/\b(bank|financial|insurance|credit|lending|mortgage|asset management|broker|capital markets|fintech)\b/.test(hay)) return "FINANCIALS";
  if (/\b(industrial|aerospace|defense|logistics|shipping|freight|transport|manufacturing|machinery|construction|aviation|rail)\b/.test(hay)) return "INDUSTRIALS";
  return "TECH";
}

/**
 * The stocks the pilot is trading or recommends (bought, pending, sold today, or recommended by the latest run and not yet bought), for the landing page's
 * floating-stock animation. Held stocks carry their real average entry price and unrealised change; pending buys
 * use the latest trade price; sold stocks their final return. Read-only: symbol, price and change only.
 */
export async function GET() {
  const payload = await cached("api:pilot:holdings", 25_000, async () => {
    const since = nyMidnight(nyDate());
    const trades = await q<{ symbol: string; status: string; entry_price: number | null; return_pct: number | null; catalyst: string | null }>(
      `SELECT symbol, status, entry_price, return_pct, catalyst FROM trades
        WHERE status IN ('open', 'pending')
           OR (status = 'closed' AND COALESCE(exit_at, entry_at, created_at) >= $1)
        ORDER BY id`, [since]);
    // Recommendations: the stocks the most recent completed analysis run accepted, whether or not an order exists yet.
    // A stock leaves the list when a later run no longer accepts it, so the page always shows what is recommended now.
    const latestRun = await one<{ id: number; kind: string; started_at: string; status: string }>(
      `SELECT id, kind, started_at, status FROM runs WHERE kind IN ('morning','midday','afternoon') AND status <> 'running'
          AND started_at > now() - interval '3 days' ORDER BY started_at DESC LIMIT 1`);
    const recs = latestRun
      ? await q<{ symbol: string; reason: string | null }>("SELECT DISTINCT ON (symbol) symbol, reason FROM decisions WHERE action = 'buy' AND run_id = $1 ORDER BY symbol, id DESC", [latestRun.id])
      : [];
    const openSymbols = [...new Set([...trades.filter(t => t.status !== "closed").map(t => t.symbol), ...recs.map(r => r.symbol)])];
    const [positions, snaps] = await Promise.all([
      alpaca.positions().catch(() => []),
      openSymbols.length ? alpaca.snapshots(openSymbols).catch(() => ({})) : Promise.resolve({}),
    ]);
    const posBy = new Map(positions.map(p => [p.symbol, p]));
    const snapBy = snaps as Record<string, { latestTrade?: { p: number } | null; dailyBar?: { c: number } | null }>;
    const seen = new Set<string>();
    const holdings: { ticker: string; status: Status; sector: Sector; basePrice: number; pct: number }[] = [];
    for (const t of trades) {
      if (seen.has(t.symbol)) continue;
      seen.add(t.symbol);
      const sector = inferSector(t.symbol, t.catalyst ?? "");
      if (t.status === "closed") {
        const base = Number(t.entry_price), pct = Number(t.return_pct ?? 0);
        if (base > 0) holdings.push({ ticker: t.symbol, status: "SOLD TODAY", sector, basePrice: base, pct: Number(pct.toFixed(2)) });
        continue;
      }
      const p = posBy.get(t.symbol);
      if (p && t.status === "open") {
        const base = Number(p.avg_entry_price), pct = Number(p.unrealized_plpc) * 100;
        if (Number.isFinite(base) && base > 0 && Number.isFinite(pct)) {
          holdings.push({ ticker: t.symbol, status: "HELD", sector, basePrice: base, pct: Number(pct.toFixed(2)) });
          continue;
        }
      }
      const last = snapBy[t.symbol];
      const px = last?.latestTrade?.p ?? last?.dailyBar?.c;
      if (px && px > 0) holdings.push({ ticker: t.symbol, status: t.status === "open" ? "HELD" : "BUY PENDING", sector, basePrice: px, pct: 0 });
    }
    // Recommended today but not yet bought: sits on the waterline (0%) until an order fills.
    for (const r of recs) {
      if (seen.has(r.symbol)) continue;
      seen.add(r.symbol);
      const last = snapBy[r.symbol];
      const px = last?.latestTrade?.p ?? last?.dailyBar?.c;
      if (px && px > 0) holdings.push({ ticker: r.symbol, status: "RECOMMENDED", sector: inferSector(r.symbol, r.reason ?? ""), basePrice: px, pct: 0 });
    }
    // Which run the recommendations came from, so the page's source can be checked.
    const source = latestRun
      ? { runId: latestRun.id, kind: latestRun.kind, startedAt: latestRun.started_at, status: latestRun.status, recommended: recs.length }
      : null;
    return { holdings, source, asOf: new Date().toISOString() };
  });
  return NextResponse.json(payload, { headers: { "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60" } });
}
