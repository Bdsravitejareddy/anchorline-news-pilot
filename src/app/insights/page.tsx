import { q } from "@/lib/db";
import { getFamilies, getSources, safe, STARTING_CAPITAL, TARGET_TRADES } from "@/lib/metrics";
import { getDashboard, statusSentence } from "@/lib/insights";
import { Empty, PageHeader } from "@/components/ui";
import InsightsClient, { type InsightsPayload } from "./InsightsClient";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function InsightsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const rawFam = typeof sp.family === "string" ? Number(sp.family) : null;
  const initialFamilyId = rawFam && Number.isInteger(rawFam) && rawFam >= 1 ? rawFam : "all";
  const [dashRes, famRes, sourcesRes, newsStatsRes, probRes, emailRes, trustRes] = await Promise.all([
    safe(() => getDashboard()),
    safe(() => getFamilies()),
    safe(() => getSources()),
    safe(() => q<{ source_key: string; n24: number; ntot: number }>(
      `SELECT source_key,
              count(*) FILTER (WHERE COALESCE(published_at, fetched_at) > now() - interval '24 hours')::int AS n24,
              count(*)::int AS ntot
         FROM news_items GROUP BY source_key`,
    )),
    safe(() => q<{ key: string; name: string; trials: number }>(
      `SELECT s.key, s.name, count(t.news_id)::int AS trials
         FROM sources s LEFT JOIN source_trials t ON t.source_key = s.key
        WHERE s.status = 'probation'
        GROUP BY s.key, s.name ORDER BY s.proposed_at DESC NULLS LAST`,
    )),
    safe(() => q<{ dir: string; n: number }>(
      `SELECT direction AS dir, count(*)::int AS n FROM emails WHERE classification <> 'ignored' GROUP BY direction`,
    )),
    safe(() => q<{ n: number }>("SELECT count(*)::int AS n FROM trust_history")),
  ]);

  const d = dashRes.data;
  if (!d) {
    return (
      <>
        <PageHeader title="Insights" sub="Portfolio performance and executive summary." />
        <Empty error={dashRes.error}>Insights data isn&apos;t available right now.</Empty>
      </>
    );
  }

  const o = d.overview;
  const p = o?.rules?.params;
  const newsBySource = new Map((newsStatsRes.data ?? []).map(r => [r.source_key, r]));
  const news24h = (newsStatsRes.data ?? []).reduce((s, r) => s + Number(r.n24), 0);
  const newsTotal = (newsStatsRes.data ?? []).reduce((s, r) => s + Number(r.ntot), 0);

  const activeSources = (sourcesRes.data ?? [])
    .map(s => ({
      key: s.key,
      name: s.name,
      trust: s.trust,
      news24h: Number(newsBySource.get(s.key)?.n24 ?? 0),
      trades: s.trades,
      wins: s.wins,
    }))
    .sort((a, b) => b.trust - a.trust || b.news24h - a.news24h);

  const quietSources = activeSources.filter(s => s.news24h === 0).map(s => s.name);
  const closedTrades = d.trades.filter(t => t.status === "closed" && t.pnl !== null);
  const best = [...closedTrades].sort((a, b) => (b.pnl ?? 0) - (a.pnl ?? 0))[0] ?? null;
  const pendingSymbols = d.trades.filter(t => t.status === "pending").map(t => t.symbol);
  const largest = [...d.open].filter(x => x.weightPct !== null).sort((a, b) => (b.weightPct ?? 0) - (a.weightPct ?? 0))[0] ?? null;
  const emailsIn = Number((emailRes.data ?? []).find(r => r.dir === "in")?.n ?? 0);
  const emailsOut = Number((emailRes.data ?? []).find(r => r.dir === "out")?.n ?? 0);

  const payload: InsightsPayload = {
    startingCapital: STARTING_CAPITAL,
    targetTrades: TARGET_TRADES,
    dayNumber: d.clock.dayNumber,
    totalDays: d.clock.totalDays,
    tradingDaysLeft: d.clock.tradingDaysLeft,
    equity: o?.equity ?? null,
    cash: o?.cash ?? null,
    cashPct: o?.cashPct ?? null,
    pnl: o?.pnl ?? null,
    dailyPnl: o?.dailyPnl ?? null,
    todayRealizedPnl: o?.todayRealizedPnl ?? 0,
    todayClosedCount: o?.todayClosedCount ?? 0,
    totalReturnPct: o?.totalReturnPct ?? null,
    investedCapital: o?.investedCapital ?? null,
    activeInvested: o?.activeInvested ?? null,
    returnOnInvestedPct: o?.returnOnInvestedPct ?? null,
    dailyRealized: d.dailyRealized,
    alphaPct: o?.alphaPct ?? null,
    comparePct: o?.comparePct ?? null,
    spyReturnPct: o?.spyReturnPct ?? null,
    investedFrom: o?.investedFrom ?? null,
    minCashPct: p?.minCashPct ?? 10,
    maxPositionPct: p?.maxPositionPct ?? 10,
    maxHoldDays: p?.maxHoldTradingDays ?? 3,
    stopLossPct: p?.stopLossPct ?? 4,
    maxOpenPositions: p?.maxOpenPositions ?? 30,
    openCount: o?.stats?.open ?? 0,
    pendingCount: o?.stats?.pending ?? 0,
    closedCount: o?.stats?.closed ?? 0,
    winsCount: o?.stats?.wins ?? 0,
    winRate: o?.stats?.winRate ?? null,
    realizedPnl: o?.stats?.realizedPnl ?? 0,
    largestWeightPct: largest?.weightPct ?? null,
    largestSymbol: largest?.symbol ?? null,
    pendingSymbols,
    bestTrade: best ? { id: best.id, symbol: best.symbol, pnl: best.pnl ?? 0, returnPct: best.return_pct } : null,
    points: d.series?.points ?? [],
    news24h,
    newsTotal,
    activeSources,
    probationSources: (probRes.data ?? []).map(r => ({ key: r.key, name: r.name, trials: Number(r.trials) })),
    quietSources,
    trustMoves: Number(trustRes.data?.[0]?.n ?? 0),
    emailsIn,
    emailsOut,
    ruleChangesCount: d.ruleChanges.length,
    latestRuleChange: d.ruleChanges[0]?.summary ?? null,
    aiCostUsd: d.cost?.total ?? 0,
    aiCalls: d.cost?.calls ?? 0,
    aiCostTodayUsd: d.cost?.today ?? 0,
    families: (famRes.data ?? []).map(f => ({ id: f.id, name: f.name, contact: f.contact, share_pct: f.share_pct })),
  };

  return (
    <>
      <PageHeader
        title="Insights"
        sub={`${statusSentence(d)} Filter performance by overall portfolio or any of the 14 client families.`}
      />
      <InsightsClient data={payload} initialFamilyId={initialFamilyId} />
    </>
  );
}
