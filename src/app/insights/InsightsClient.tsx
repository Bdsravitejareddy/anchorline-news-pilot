"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import EquityChart, { type ChartPoint } from "@/components/EquityChart";
import { Delta, Kpi, Kpis, Panel, Pill } from "@/components/ui";
import { money, pct, signedMoney, signedPct, tone } from "@/components/format";

export type InsightsFamily = {
  id: number;
  name: string;
  contact: string;
  share_pct: number;
};

export type InsightsPayload = {
  startingCapital: number;
  targetTrades: number;
  dayNumber: number | null;
  totalDays: number;
  tradingDaysLeft: number;
  equity: number | null;
  cash: number | null;
  cashPct: number | null;
  pnl: number | null;
  totalReturnPct: number | null;
  alphaPct: number | null;
  comparePct: number | null;
  spyReturnPct: number | null;
  investedFrom: string | null;
  minCashPct: number;
  maxPositionPct: number;
  maxHoldDays: number;
  stopLossPct: number;
  maxOpenPositions: number;
  openCount: number;
  pendingCount: number;
  closedCount: number;
  winsCount: number;
  winRate: number | null;
  realizedPnl: number;
  largestWeightPct: number | null;
  largestSymbol: string | null;
  pendingSymbols: string[];
  bestTrade: { id: number; symbol: string; pnl: number; returnPct: number | null } | null;
  points: ChartPoint[];
  news24h: number;
  newsTotal: number;
  activeSources: { key: string; name: string; trust: number; news24h: number; trades: number; wins: number }[];
  probationSources: { key: string; name: string; trials: number }[];
  quietSources: string[];
  trustMoves: number;
  emailsIn: number;
  emailsOut: number;
  ruleChangesCount: number;
  latestRuleChange: string | null;
  aiCostUsd: number;
  aiCalls: number;
  aiCostTodayUsd: number;
  families: InsightsFamily[];
};

export default function InsightsClient({ data }: { data: InsightsPayload }) {
  const [selectedFamilyId, setSelectedFamilyId] = useState<number | "all">("all");

  const fam = useMemo(
    () => (selectedFamilyId === "all" ? null : data.families.find(f => f.id === selectedFamilyId) ?? null),
    [selectedFamilyId, data.families],
  );

  const scale = fam ? fam.share_pct / 100 : 1;
  const startVal = data.startingCapital * scale;
  const curVal = data.equity !== null ? data.equity * scale : null;
  const gainVal = data.pnl !== null ? data.pnl * scale : null;
  const cashVal = data.cash !== null ? data.cash * scale : null;
  const realizedVal = data.realizedPnl * scale;
  const aiCostShare = data.aiCostUsd * scale;
  const scopeTitle = fam ? `${fam.name} (${fam.share_pct}% share)` : "Overall Portfolio (All 14 Families)";

  const topSource = data.activeSources[0] ?? null;

  const tenPoints = useMemo(() => {
    const pts: { num: number; category: string; headline: string; detail: string; tone?: "pos" | "neg" | "warn" | "info" }[] = [
      {
        num: 1,
        category: fam ? "Family Valuation" : "Portfolio Valuation",
        headline: curVal !== null
          ? `${fam ? fam.name : "Portfolio"} stands at ${money(curVal, Boolean(fam))} (${signedPct(data.totalReturnPct)} since start)`
          : "Broker valuation is currently syncing",
        detail: gainVal !== null
          ? `Started at ${money(startVal)} (${fam ? `${fam.share_pct}% of $100,000` : "100% of paper capital"}). Net change is ${signedMoney(gainVal, Boolean(fam))}.`
          : `Starting allocation is ${money(startVal)}.`,
        tone: gainVal !== null && gainVal > 0 ? "pos" : gainVal !== null && gainVal < 0 ? "neg" : "info",
      },
      {
        num: 2,
        category: "Benchmark vs S&P 500",
        headline: data.alphaPct !== null
          ? `Alpha vs SPY is ${signedPct(data.alphaPct)} (Pilot ${signedPct(data.comparePct)} vs SPY ${signedPct(data.spyReturnPct)})`
          : "SPY benchmark comparison begins as soon as the first trade fills",
        detail: data.alphaPct !== null
          ? "Measured from the first filled position against holding the exact same capital in SPY over the identical window."
          : "No filled positions yet — equity is 100% cash until pending market-open buys fill.",
        tone: data.alphaPct !== null ? (data.alphaPct >= 0 ? "pos" : "warn") : undefined,
      },
      {
        num: 3,
        category: "Execution Pace",
        headline: `${data.closedCount} of ${data.targetTrades} completed trades · ${data.openCount} open · ${data.pendingCount} pending`,
        detail: data.pendingCount > 0
          ? `Queued for market open: ${data.pendingSymbols.join(", ")}. ${data.tradingDaysLeft} trading day${data.tradingDaysLeft === 1 ? "" : "s"} remaining in the 5-day pilot.`
          : `${data.tradingDaysLeft} trading day${data.tradingDaysLeft === 1 ? "" : "s"} left (Day ${data.dayNumber ?? "—"} of ${data.totalDays}).`,
        tone: data.closedCount >= data.targetTrades ? "pos" : data.pendingCount + data.openCount > 0 ? "info" : "warn",
      },
      {
        num: 4,
        category: "Trade Outcomes & P&L",
        headline: data.closedCount > 0
          ? `Win rate ${pct(data.winRate !== null ? data.winRate * 100 : null, 0)} (${data.winsCount}/${data.closedCount}) · Realized P&L ${signedMoney(realizedVal, Boolean(fam))}`
          : "Awaiting first closed trade to record realized P&L and win rate",
        detail: data.bestTrade
          ? `Top closed trade so far: ${data.bestTrade.symbol} (${signedMoney(data.bestTrade.pnl * scale, Boolean(fam))}, ${signedPct(data.bestTrade.returnPct)}).`
          : "Every position carries an automatic bracket/OCO stop-loss, take-profit, and 3-trading-day exit deadline.",
        tone: data.realizedPnl > 0 ? "pos" : data.realizedPnl < 0 ? "neg" : undefined,
      },
      {
        num: 5,
        category: "News Coverage",
        headline: `${data.news24h.toLocaleString()} news items ingested in the last 24h (${data.newsTotal.toLocaleString()} total)`,
        detail: `Actively scanning ${data.activeSources.filter(s => s.news24h > 0).length} live feeds (Alpaca/Benzinga, Google News, SEC EDGAR 8-K, PR Newswire, Business Wire).${data.quietSources.length ? ` Quiet in last 24h: ${data.quietSources.join(", ")}.` : ""}`,
        tone: "info",
      },
      {
        num: 6,
        category: "New Sources Evaluated",
        headline: data.probationSources.length
          ? `${data.probationSources.length} discovered source${data.probationSources.length === 1 ? "" : "s"} currently on probation`
          : "Autonomous source discovery is active (monitoring vetted regulatory & press feeds)",
        detail: data.probationSources.length
          ? `Probation sources (${data.probationSources.map(s => `${s.name}: ${s.trials} trials`).join("; ")}) are measured on real 7-day stock-vs-SPY trials before earning live trading access.`
          : "New candidate feeds (such as SEC & FDA press releases) are automatically tested on paper trials before they can trigger live buys.",
        tone: "info",
      },
      {
        num: 7,
        category: "Source Trust Learning",
        headline: topSource
          ? `Lead source: ${topSource.name} (trust ${topSource.trust.toFixed(2)} / 2.00)`
          : "All sources initialized at neutral trust 1.00 / 2.00",
        detail: data.trustMoves > 0
          ? `${data.trustMoves} trust update${data.trustMoves === 1 ? "" : "s"} recorded from closed trades. Score formula blends 50% source trust + 50% AI conviction (buy bar 0.75).`
          : "Every source starts at 1.00. As trades close, alpha vs SPY updates each source's learned trust and automatically scales future trade tranches.",
      },
      {
        num: 8,
        category: "Risk & Capital Protection",
        headline: `Cash reserve ${pct(data.cashPct, 1)} (${money(cashVal, Boolean(fam))}) vs ${data.minCashPct}% floor · Hard cap ${data.maxPositionPct}% per stock`,
        detail: data.largestSymbol && data.largestWeightPct !== null
          ? `Largest position: ${data.largestSymbol} at ${pct(data.largestWeightPct, 1)} of portfolio. Stop-loss ${data.stopLossPct}%, max hold ${data.maxHoldDays} trading days.`
          : `No single-stock concentration risk right now. Enforced in deterministic code: no margin, ${data.stopLossPct}% stop-loss, ≤${data.maxHoldDays} trading days hold.`,
        tone: "pos",
      },
      {
        num: 9,
        category: "Committee Adaptability",
        headline: `${data.ruleChangesCount} rule change${data.ruleChangesCount === 1 ? "" : "s"} / intervention${data.ruleChangesCount === 1 ? "" : "s"} logged · ${data.emailsIn} inbound, ${data.emailsOut} outbound emails`,
        detail: data.latestRuleChange
          ? `Most recent update: "${data.latestRuleChange}". Verified emails from Karthik update trading parameters automatically.`
          : "Inbox polls every 10 minutes with DKIM/SPF/DMARC verification for investment-head instructions.",
      },
      {
        num: 10,
        category: "Operating Cost & Efficiency",
        headline: `Total AI spend ${money(aiCostShare, true)}${fam ? ` (${money(data.aiCostUsd, true)} pilot total)` : ""} across ${data.aiCalls} model calls`,
        detail: `Today's AI spend: ${money(data.aiCostTodayUsd * scale, true)}. Hosting (Vercel), database (Neon), broker (Alpaca paper), and email (Gmail) all run on $0 free tiers.`,
        tone: "pos",
      },
    ];
    return pts;
  }, [data, fam, scale, startVal, curVal, gainVal, cashVal, realizedVal, aiCostShare, topSource]);

  return (
    <div className="ins-wrap">
      {/* Scope Filter Bar */}
      <div className="ins-filter-bar">
        <div className="ins-filter-head">
          <div>
            <div className="ins-kicker">PORTFOLIO VIEW</div>
            <h2 className="ins-scope-title">{scopeTitle}</h2>
          </div>
          <div className="ins-select-wrap">
            <label htmlFor="family-filter" className="ins-select-label">Filter by family</label>
            <select
              id="family-filter"
              className="ins-select"
              value={selectedFamilyId === "all" ? "all" : String(selectedFamilyId)}
              onChange={e => setSelectedFamilyId(e.target.value === "all" ? "all" : Number(e.target.value))}
            >
              <option value="all">Overall Portfolio (100% · $100,000)</option>
              {data.families.map(f => (
                <option key={f.id} value={String(f.id)}>
                  {f.name} ({f.share_pct}% · {money(data.startingCapital * (f.share_pct / 100))})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="ins-pills" role="tablist" aria-label="Quick family filter">
          <button
            type="button"
            className={`ins-pill${selectedFamilyId === "all" ? " on" : ""}`}
            onClick={() => setSelectedFamilyId("all")}
          >
            Overall (100%)
          </button>
          {data.families.map(f => (
            <button
              key={f.id}
              type="button"
              className={`ins-pill${selectedFamilyId === f.id ? " on" : ""}`}
              onClick={() => setSelectedFamilyId(f.id)}
            >
              {f.name.replace(" Family", "")} <span>{f.share_pct}%</span>
            </button>
          ))}
        </div>
      </div>

      {/* Dynamic KPIs */}
      <Kpis>
        <Kpi
          label={fam ? `${fam.name.replace(" Family", "")} share` : "Portfolio value"}
          value={money(curVal, Boolean(fam))}
          foot={gainVal !== null ? <><Delta n={gainVal}>{signedMoney(gainVal, Boolean(fam))}</Delta><span>({signedPct(data.totalReturnPct)}) vs {money(startVal)}</span></> : `Started at ${money(startVal)}`}
        />
        <Kpi
          label="Return vs SPY"
          value={data.alphaPct !== null ? signedPct(data.alphaPct) : "—"}
          tone={data.alphaPct !== null ? (tone(data.alphaPct) as "pos" | "neg" | "") : ""}
          foot={data.alphaPct !== null ? `Pilot ${signedPct(data.comparePct)} · SPY ${signedPct(data.spyReturnPct)}` : "Starts with first filled trade"}
        />
        <Kpi
          label="Completed trades"
          value={<>{data.closedCount}<span className="ov-of"> / {data.targetTrades}</span></>}
          meter={(data.closedCount / data.targetTrades) * 100}
          foot={`${data.openCount} open · ${data.pendingCount} pending`}
        />
        <Kpi
          label="Win rate"
          value={data.winRate !== null ? pct(data.winRate * 100, 0) : "—"}
          foot={data.closedCount ? `${data.winsCount} of ${data.closedCount} profitable` : "No closed trades yet"}
        />
        <Kpi
          label="Cash reserve"
          value={pct(data.cashPct, 1)}
          meter={data.cashPct}
          foot={`${money(cashVal, Boolean(fam))} · Floor ${data.minCashPct}%`}
        />
        <Kpi
          label={fam ? "Family AI cost" : "Total AI cost"}
          value={money(aiCostShare, true)}
          foot={`${data.aiCalls} Gemini calls · $0 infra`}
        />
      </Kpis>

      {/* Performance Chart */}
      <Panel
        title={fam ? `${fam.name} performance vs S&P 500` : "Overall portfolio performance vs S&P 500"}
        sub={`Live equity curve scaled to ${fam ? `${fam.share_pct}% (${money(startVal)})` : "$100,000"} against the same capital in SPY`}
        action={fam ? <Link href={`/family/${fam.id}`}>Open {fam.name} page →</Link> : <Link href="/family">All 14 families →</Link>}
      >
        <EquityChart
          points={data.points}
          scale={scale}
          baseline={data.startingCapital}
          height={310}
          label={fam ? fam.name : "Portfolio"}
        />
      </Panel>

      {/* 10-Point Executive Summary */}
      <Panel
        title="10-Point Executive Summary"
        sub="High-level synthesis of portfolio performance, news sources, risk controls, adaptability, and operating costs"
      >
        <ol className="ins-ten-grid">
          {tenPoints.map(pt => (
            <li key={pt.num} className="ins-ten-card">
              <div className="ins-ten-top">
                <span className="ins-ten-num">{String(pt.num).padStart(2, "0")}</span>
                <span className="ins-ten-cat">{pt.category}</span>
                {pt.tone ? <Pill tone={pt.tone}>{pt.tone === "pos" ? "healthy" : pt.tone === "warn" ? "watch" : pt.tone === "neg" ? "down" : "live"}</Pill> : null}
              </div>
              <div className="ins-ten-head">{pt.headline}</div>
              <p className="ins-ten-detail">{pt.detail}</p>
            </li>
          ))}
        </ol>
      </Panel>

      {/* Family Breakdown Table */}
      <Panel flush title="Client Family Allocation Breakdown" sub="Click any family to filter the performance curve and summary above">
        <div className="scroll-x">
          <table className="tbl">
            <thead>
              <tr>
                <th>Family</th>
                <th className="num">Share</th>
                <th className="num">Starting</th>
                <th className="num">Current value</th>
                <th className="num">Gain / loss</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {data.families.map(f => {
                const k = f.share_pct / 100;
                const val = data.equity !== null ? data.equity * k : null;
                const g = data.pnl !== null ? data.pnl * k : null;
                const active = selectedFamilyId === f.id;
                return (
                  <tr key={f.id} className={active ? "ins-row-active" : undefined}>
                    <td>
                      <button type="button" className="ins-row-btn" onClick={() => setSelectedFamilyId(active ? "all" : f.id)}>
                        <span className="sym">{f.name}</span>
                        <span className="sub">{f.contact.replace(/^Point of contact:\s*/i, "")}</span>
                      </button>
                    </td>
                    <td className="num">{pct(f.share_pct, 1)}</td>
                    <td className="num">{money(data.startingCapital * k)}</td>
                    <td className="num">{money(val, true)}</td>
                    <td className="num">{g !== null ? <Delta n={g}>{signedMoney(g, true)}</Delta> : "—"}</td>
                    <td className="num">
                      <button type="button" className="btn sm" onClick={() => setSelectedFamilyId(active ? "all" : f.id)}>
                        {active ? "Show all" : "Filter"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
