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
  const [familyQuery, setFamilyQuery] = useState("");

  const fam = useMemo(
    () => (selectedFamilyId === "all" ? null : data.families.find(f => f.id === selectedFamilyId) ?? null),
    [selectedFamilyId, data.families],
  );

  const filteredFamilies = useMemo(() => {
    const q = familyQuery.trim().toLowerCase();
    if (!q) return data.families;
    return data.families.filter(f =>
      f.name.toLowerCase().includes(q) ||
      f.contact.toLowerCase().includes(q) ||
      String(f.share_pct).includes(q),
    );
  }, [familyQuery, data.families]);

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
    const who = fam ? fam.name : "The overall portfolio";
    const activeFeedCount = data.activeSources.filter(s => s.news24h > 0).length;
    const pts: { num: number; category: string; headline: string; detail: string; tone?: "pos" | "neg" | "warn" | "info" }[] = [
      {
        num: 1,
        category: fam ? "Your money today" : "Where the money stands",
        headline: curVal !== null
          ? (gainVal === null || Math.abs(gainVal) < 0.01
            ? `${who} is worth ${money(curVal, Boolean(fam))} today — right where it started.`
            : `${who} is ${gainVal > 0 ? "up" : "down"} ${money(Math.abs(gainVal), Boolean(fam))} (${signedPct(data.totalReturnPct)}), now at ${money(curVal, Boolean(fam))}.`)
          : "We are waiting on the latest balance from the broker.",
        detail: fam
          ? `Your family owns ${fam.share_pct}% of the $100,000 practice account, starting at ${money(startVal)}. Every family sees the exact same percentage gain or loss.`
          : `The experiment began with ${money(startVal)} in pretend paper-trading money across all 14 families. No real savings are at risk.`,
        tone: gainVal !== null && gainVal > 0 ? "pos" : gainVal !== null && gainVal < 0 ? "neg" : "info",
      },
      {
        num: 2,
        category: "Compared to the US market",
        headline: data.alphaPct !== null
          ? (data.alphaPct >= 0
            ? `The AI is beating the US stock market by ${signedPct(data.alphaPct)} since it started buying.`
            : `The AI is trailing the US stock market by ${pct(Math.abs(data.alphaPct), 1)} since it started buying.`)
          : "The market comparison starts as soon as the first trade goes through.",
        detail: data.alphaPct !== null
          ? `Over the same days, our account returned ${signedPct(data.comparePct)} while simply holding the S&P 500 (the 500 biggest US companies) returned ${signedPct(data.spyReturnPct)}.`
          : "Right now all of the money is still sitting in cash waiting for the US market to open, so there is nothing to compare against the S&P 500 yet.",
        tone: data.alphaPct !== null ? (data.alphaPct >= 0 ? "pos" : "warn") : undefined,
      },
      {
        num: 3,
        category: "How busy the system is",
        headline: data.pendingCount > 0
          ? `${data.pendingCount} stock${data.pendingCount === 1 ? " is" : "s are"} lined up to buy at today's US market open (${data.closedCount} of ${data.targetTrades} finished so far).`
          : `${data.closedCount} of the ${data.targetTrades} target trades are finished, with ${data.openCount} currently held.`,
        detail: data.pendingCount > 0
          ? `Queued to buy: ${data.pendingSymbols.join(", ")}. The committee wants at least ${data.targetTrades} completed trades by Friday, and there ${data.tradingDaysLeft === 1 ? "is 1 trading day" : `are ${data.tradingDaysLeft} trading days`} left.`
          : `We are on day ${data.dayNumber ?? "—"} of ${data.totalDays}, with ${data.tradingDaysLeft} trading day${data.tradingDaysLeft === 1 ? "" : "s"} left to reach the ${data.targetTrades}-trade goal.`,
        tone: data.closedCount >= data.targetTrades ? "pos" : data.pendingCount + data.openCount > 0 ? "info" : "warn",
      },
      {
        num: 4,
        category: "Winners & losers",
        headline: data.closedCount > 0
          ? `${data.winsCount} out of ${data.closedCount} finished trades made money (${pct(data.winRate !== null ? data.winRate * 100 : null, 0)} win rate), locking in ${signedMoney(realizedVal, Boolean(fam))}.`
          : "No trades have finished yet, so no profits or losses are locked in.",
        detail: data.bestTrade
          ? `The strongest trade so far was ${data.bestTrade.symbol}, which made ${signedMoney(data.bestTrade.pnl * scale, Boolean(fam))} (${signedPct(data.bestTrade.returnPct)}).`
          : `Once a stock is bought, the system automatically sets a safety net — selling early if it drops ${data.stopLossPct}% or hits its profit target, and never holding longer than ${data.maxHoldDays} trading days.`,
        tone: data.realizedPnl > 0 ? "pos" : data.realizedPnl < 0 ? "neg" : undefined,
      },
      {
        num: 5,
        category: "News the AI is reading",
        headline: `The system read ${data.news24h.toLocaleString()} news stories and filings in the last 24 hours (${data.newsTotal.toLocaleString()} total).`,
        detail: `It checks ${activeFeedCount} active sources around the clock — including Benzinga, Google News, official SEC filings, PR Newswire, and Business Wire — looking for clear company news like strong earnings, big deals, or stock buybacks.${data.quietSources.length ? ` Quiet today: ${data.quietSources.join(", ")}.` : ""}`,
        tone: "info",
      },
      {
        num: 6,
        category: "Testing new news sources",
        headline: data.probationSources.length
          ? `The system found ${data.probationSources.length} new news source${data.probationSources.length === 1 ? "" : "s"} and is testing ${data.probationSources.length === 1 ? "it" : "them"} quietly first.`
          : "The system automatically looks for new public news feeds and tests them before trusting them.",
        detail: data.probationSources.length
          ? `Currently on trial: ${data.probationSources.map(s => `${s.name} (${s.trials} test stories)`).join(", ")}. New sources are only allowed to trigger real trades after their stories prove right over a 7-day test.`
          : "Whenever a new regulatory or press feed is discovered (such as SEC or FDA releases), the AI tracks whether its stories actually move stocks before putting any money behind it.",
        tone: "info",
      },
      {
        num: 7,
        category: "Learning who to trust",
        headline: topSource
          ? `${topSource.name} is currently the top-ranked news source (trust score ${topSource.trust.toFixed(2)} out of 2).`
          : "Every news source starts on equal footing at 1.0 out of 2.",
        detail: data.trustMoves > 0
          ? `Trust scores have adjusted ${data.trustMoves} time${data.trustMoves === 1 ? "" : "s"} based on real trade results. Sources that lead to winning trades earn bigger investments; sources that miss count for less.`
          : "As soon as trades close, the system checks whether each stock beat the market. Reliable sources gradually earn larger investments, while unreliable ones lose influence.",
      },
      {
        num: 8,
        category: "How the money stays safe",
        headline: `${pct(data.cashPct, 1)} of the account (${money(cashVal, Boolean(fam))}) is safely in cash — well above the ${data.minCashPct}% minimum cushion.`,
        detail: data.largestSymbol && data.largestWeightPct !== null
          ? `The biggest single stock right now is ${data.largestSymbol} at ${pct(data.largestWeightPct, 1)} of the portfolio (never allowed above ${data.maxPositionPct}%). The system never borrows money and sells every stock within ${data.maxHoldDays} trading days.`
          : `No single stock can ever take up more than ${data.maxPositionPct}% of the portfolio, the account never borrows money, and every position is automatically sold within ${data.maxHoldDays} trading days.`,
        tone: "pos",
      },
      {
        num: 9,
        category: "Following Karthik's instructions",
        headline: `${data.ruleChangesCount} rule update${data.ruleChangesCount === 1 ? "" : "s"} logged so far, with ${data.emailsIn} email${data.emailsIn === 1 ? "" : "s"} received and ${data.emailsOut} report${data.emailsOut === 1 ? "" : "s"} sent.`,
        detail: data.latestRuleChange
          ? `Most recent update: "${data.latestRuleChange}". Karthik can email new instructions anytime, and the system checks its inbox every 10 minutes and applies them automatically.`
          : "The system checks its inbox every 10 minutes. Only verified emails from Karthik can change the trading rules — everyone else is politely ignored.",
      },
      {
        num: 10,
        category: "Cost of running the system",
        headline: `Running the AI has cost ${money(aiCostShare, true)}${fam ? ` for your family's share (${money(data.aiCostUsd, true)} total)` : " in total"} across ${data.aiCalls} AI readings.`,
        detail: `Today's AI cost so far is ${money(data.aiCostTodayUsd * scale, true)}. Everything else — the website, database, paper-trading broker, and email — runs completely free.`,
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
            <input
              type="search"
              className="ins-search"
              value={familyQuery}
              onChange={e => setFamilyQuery(e.target.value)}
              placeholder="Search family or contact…"
              aria-label="Search client family"
            />
            {familyQuery ? (
              <button type="button" className="btn sm" onClick={() => setFamilyQuery("")}>Clear</button>
            ) : null}
            <select
              id="family-filter"
              className="ins-select"
              value={selectedFamilyId === "all" ? "all" : String(selectedFamilyId)}
              onChange={e => setSelectedFamilyId(e.target.value === "all" ? "all" : Number(e.target.value))}
              aria-label="Filter by family"
            >
              <option value="all">Overall Portfolio (100% · $100,000)</option>
              {filteredFamilies.map(f => (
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
          {filteredFamilies.map(f => (
            <button
              key={f.id}
              type="button"
              className={`ins-pill${selectedFamilyId === f.id ? " on" : ""}`}
              onClick={() => setSelectedFamilyId(f.id)}
            >
              {f.name.replace(" Family", "")} <span>{f.share_pct}%</span>
            </button>
          ))}
          {familyQuery && !filteredFamilies.length ? (
            <span className="muted small" style={{ alignSelf: "center", paddingLeft: 4 }}>No families match “{familyQuery}”.</span>
          ) : null}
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

      {/* 10-Point Plain-English Summary */}
      <Panel
        title="10 Things to Know Right Now"
        sub="A plain-English summary of how the money is doing, what the AI is reading, and how it keeps risk in check"
      >
        <ol className="ins-ten-grid">
          {tenPoints.map(pt => (
            <li key={pt.num} className="ins-ten-card">
              <div className="ins-ten-top">
                <span className="ins-ten-num">{String(pt.num).padStart(2, "0")}</span>
                <span className="ins-ten-cat">{pt.category}</span>
                {pt.tone ? <Pill tone={pt.tone}>{pt.tone === "pos" ? "on track" : pt.tone === "warn" ? "heads up" : pt.tone === "neg" ? "down" : "active"}</Pill> : null}
              </div>
              <div className="ins-ten-head">{pt.headline}</div>
              <p className="ins-ten-detail">{pt.detail}</p>
            </li>
          ))}
        </ol>
      </Panel>

      {/* Family Breakdown Table */}
      <Panel
        flush
        title="Client Family Allocation Breakdown"
        sub="Search or click any family to see their share of the portfolio and summary above"
        action={
          <div className="ins-select-wrap">
            <input
              type="search"
              className="ins-search"
              value={familyQuery}
              onChange={e => setFamilyQuery(e.target.value)}
              placeholder="Search family…"
              aria-label="Search family table"
            />
            {familyQuery ? <button type="button" className="btn sm" onClick={() => setFamilyQuery("")}>Clear</button> : null}
          </div>
        }
      >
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
              {filteredFamilies.length ? filteredFamilies.map(f => {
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
              }) : (
                <tr>
                  <td colSpan={6} className="muted" style={{ padding: "14px 10px" }}>
                    No families match “{familyQuery}”.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
