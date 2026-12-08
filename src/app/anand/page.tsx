import { getEquitySeries, getOverview, getTrades, safe, STARTING_CAPITAL, TARGET_TRADES } from "../../lib/metrics";
import EquityChart from "../../components/EquityChart";
import { Empty, Notice, Section, Stat } from "../../components/ui";
import { money, pct, signedMoney, signedPct, tone } from "../../components/format";
import { statusLine } from "../../components/status";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function AnandPage() {
  const trades = await safe(() => getTrades());
  const [ov, series] = await Promise.all([safe(() => getOverview(trades.data)), safe(() => getEquitySeries())]);
  const o = ov.data, s = o?.stats ?? null;

  return (
    <>
      <div className="page-head">
        <h1>Owner summary</h1>
        <p>For Mr Anand: how the $100,000 paper pilot is doing, at a glance.</p>
        <div className="status-line">{statusLine(o)}</div>
      </div>

      {!o || o.equity === null ? (
        <Notice kind="warn">Live portfolio numbers are not available yet. They appear once the broker connection and database are configured.</Notice>
      ) : null}

      <div className="grid stats">
        <Stat label="Total equity" value={money(o?.equity)} sub={`started at ${money(STARTING_CAPITAL)}`} />
        <Stat label="Total return" value={signedPct(o?.totalReturnPct)} tone={tone(o?.totalReturnPct)} sub={signedMoney(o?.pnl)} />
        <Stat label="vs S&P 500 (SPY)" value={signedPct(o?.alphaPct)} tone={tone(o?.alphaPct)} sub={`SPY over the pilot: ${signedPct(o?.spyReturnPct)}`} />
        <Stat label="Completed trades" value={s ? `${s.closed} / ${TARGET_TRADES}` : "—"} sub="target: 20 over the week" />
        <Stat label="Win rate" value={s?.winRate != null ? pct(s.winRate * 100, 0) : "—"} sub={s ? `${s.wins} of ${s.closed} closed trades profitable` : undefined} />
        <Stat label="Open positions" value={o?.openPositions ?? "—"} sub={s?.pending ? `${s.pending} order(s) pending` : undefined} />
        <Stat label="Cash" value={pct(o?.cashPct, 1)} sub={money(o?.cash)} />
        <Stat label="Realised P&L" value={signedMoney(s?.realizedPnl)} tone={tone(s?.realizedPnl)} sub="from closed trades" />
      </div>

      <div className="grid two">
        <Stat label="Best trade" value={s?.best ? `${s.best.symbol} ${signedMoney(s.best.pnl)}` : "—"} tone={tone(s?.best?.pnl)} sub={s?.best ? `${signedPct(s.best.return_pct)} · ${s.best.catalyst}` : "no closed trades yet"} />
        <Stat label="Worst trade" value={s?.worst ? `${s.worst.symbol} ${signedMoney(s.worst.pnl)}` : "—"} tone={tone(s?.worst?.pnl)} sub={s?.worst ? `${signedPct(s.worst.return_pct)} · ${s.worst.catalyst}` : "no closed trades yet"} />
      </div>
      <div style={{ height: 18 }} />

      <Section title="Portfolio value over time">
        {series.data ? <EquityChart points={series.data.points} baseline={STARTING_CAPITAL} /> : <Empty error={series.error}>Equity history not available yet.</Empty>}
      </Section>
    </>
  );
}
