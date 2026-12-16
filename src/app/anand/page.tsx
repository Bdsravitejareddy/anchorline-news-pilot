import { safe } from "../../lib/metrics";
import { buildInsights, getDashboard, largestPosition, verdict, STARTING_CAPITAL, TARGET_TRADES } from "../../lib/insights";
import EquityChart from "../../components/EquityChart";
import { Delta, Empty, Kpi, Kpis, PageHeader, Panel } from "../../components/ui";
import { money, pct, signedMoney, signedPct, tone } from "../../components/format";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function OwnerSummary() {
  const res = await safe(() => getDashboard());
  const d = res.data;
  if (!d) {
    return (
      <>
        <PageHeader title="Owner summary" sub="The $100,000 paper pilot at a glance." />
        <Empty error={res.error}>Numbers aren&apos;t available right now. They appear once the system is connected.</Empty>
      </>
    );
  }
  const o = d.overview, s = o?.stats;
  const v = verdict(d);
  const big = largestPosition(d);
  const highlights = buildInsights(d, 6).filter(i => i.key !== "cost" && i.key !== "empty").slice(0, 3);

  const queuedCount = d.trades.filter(t => t.status === "pending").length;
  const queuedSymbols = d.trades.filter(t => t.status === "pending").map(t => t.symbol);

  return (
    <>
      <PageHeader title="Owner summary" sub="The $100,000 paper pilot at a glance — for Mr Anand." />

      <section className="panel ow-hero">
        <div>
          <div className="ow-label">Portfolio value</div>
          <div className="ow-big">{money(o?.equity)}</div>
          <div className="ow-ret">
            {o?.pnl != null ? <><Delta n={o.pnl}>{signedMoney(o.pnl)} ({signedPct(o.totalReturnPct)})</Delta> <span className="muted">since the {money(STARTING_CAPITAL)} start</span></> : <span className="muted">Live value not available yet</span>}
          </div>
        </div>
        <div className={`ow-verdict ${v.tone}`}>{v.text}</div>
      </section>

      <Kpis>
        <Kpi label="vs the market (SPY)" value={o?.alphaPct != null ? signedPct(o.alphaPct) : "—"} tone={(tone(o?.alphaPct) as "pos" | "neg" | "") || ""}
          foot={o?.spyReturnPct != null ? `SPY ${signedPct(o.spyReturnPct)} since our first fill` : o?.investedFrom == null ? "Starts once the first queued buy fills" : "Compared from the first trading day"} />
        <Kpi label="Completed trades" value={`${s?.closed ?? 0} / ${TARGET_TRADES}`} meter={((s?.closed ?? 0) / TARGET_TRADES) * 100}
          foot={`${s?.open ?? 0} held · ${queuedCount} queued · ${d.clock.tradingDaysLeft} trading day${d.clock.tradingDaysLeft === 1 ? "" : "s"} left`} />
        <Kpi label="Win rate" value={s?.winRate != null ? pct(s.winRate * 100, 0) : "—"} foot={s?.closed ? `${s.wins} of ${s.closed} made money` : "No closed trades yet"} />
        <Kpi label="Biggest risk today" value={big ? pct(big.weightPct, 1) : queuedCount ? `${queuedCount} queued` : "None"}
          foot={big ? `${big.symbol} — cap is ${o?.rules?.params.maxPositionPct ?? 10}% per stock` : queuedCount ? `Waiting for market open (${queuedSymbols.slice(0, 4).join(", ")}${queuedSymbols.length > 4 ? "…" : ""}) — not filled yet` : "No open or queued stock exposure"} />
      </Kpis>

      <div className="cols cols-21">
        <Panel title="Value over time" sub="Solid: our portfolio · dashed: same money in the S&P 500">
          <EquityChart points={d.series?.points ?? []} baseline={STARTING_CAPITAL} height={200} compact />
        </Panel>
        <Panel title="Highlights">
          <ul className="ow-bullets">
            {highlights.map(h => <li key={h.key} className={h.tone}>{h.lead ? <b>{h.lead}</b> : null} {h.text}</li>)}
          </ul>
        </Panel>
      </div>
      <p className="muted small">Paper trading: simulated money, no family savings at risk. Not investment advice.</p>
    </>
  );
}
