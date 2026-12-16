import Link from "next/link";
import { safe } from "../lib/metrics";
import { buildInsights, getDashboard, nextRuns, shortText, statusSentence, STARTING_CAPITAL, TARGET_TRADES, type Dashboard } from "../lib/insights";
import EquityChart from "../components/EquityChart";
import StockMovement from "../components/StockMovement";
import { Delta, Empty, Insight, Insights, Kpi, Kpis, PageHeader, Panel, Pill, tradeStatusTone } from "../components/ui";
import { money, pct, price, signedMoney, signedPct, timeIST, timeNY, tone, ymd } from "../components/format";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const nyShortDay = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", weekday: "short", day: "numeric", month: "short" });
const nyTime = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false });
const istTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });

export default async function Overview() {
  const res = await safe(() => getDashboard());
  const d = res.data;
  if (!d) {
    return (
      <>
        <PageHeader title="Overview" sub="Live data isn't available right now." />
        <Empty error={res.error}>The dashboard couldn&apos;t load its data. It will fill in once the database and broker are reachable.</Empty>
      </>
    );
  }
  const insights = buildInsights(d, 5);
  return (
    <>
      <PageHeader title="Overview" sub={statusSentence(d)} />
      <StockMovement />

      <div className="ov-insights">
        <Insights>
          {insights.map(i => (
            <Insight key={i.key} tone={i.tone} icon={i.icon}>
              {i.lead ? <b>{i.lead}</b> : null} {i.text}
              {i.href ? <> <Link href={i.href} className="ov-cta">{i.cta ?? "Open"} →</Link></> : null}
            </Insight>
          ))}
        </Insights>
      </div>

      <KpiRow d={d} />

      <div className="cols cols-21 ov-row">
        <Panel title="Portfolio vs the market" sub={`Value of the $100k account against the same money held in SPY`} action={<Link href="/trades">All trades →</Link>}>
          <EquityChart points={d.series?.points ?? []} baseline={STARTING_CAPITAL} height={290} />
          {d.series?.note && d.series.source !== "snapshots" ? <p className="muted small" style={{ marginTop: 8 }}>{d.series.note}</p> : null}
        </Panel>
        <NextUp d={d} />
      </div>

      <OpenPositions d={d} />
      <LatestTrades d={d} />
    </>
  );
}

function KpiRow({ d }: { d: Dashboard }) {
  const o = d.overview, s = o?.stats, p = o?.rules?.params;
  const before = d.clock.phase === "before";
  const closed = s?.closed ?? 0;
  const cashLow = o?.cashPct != null && p ? o.cashPct < p.minCashPct : false;
  return (
    <Kpis>
      <Kpi label="Portfolio value" value={money(o?.equity)}
        foot={o?.pnl != null ? <><Delta n={o.pnl}>{signedMoney(o.pnl)}</Delta><span>({signedPct(o.totalReturnPct)}) since start</span></> : "Broker not connected"} />
      <Kpi label="Return vs SPY" value={o?.alphaPct != null ? signedPct(o.alphaPct) : "—"} tone={o?.alphaPct != null ? (tone(o.alphaPct) as "pos" | "neg" | "") : ""}
        foot={o?.alphaPct != null ? <span>Since first trade: you {signedPct(o.comparePct)} · SPY {signedPct(o.spyReturnPct)}</span>
          : <span>{before ? `Starts ${ymd(d.clock.start)}` : o?.investedFrom == null ? "Not invested yet — no trades placed" : "SPY data unavailable"}</span>}
        hint="Alpha: portfolio return minus SPY return over the pilot" />
      <Kpi label="Completed trades" value={<>{closed}<span className="ov-of"> / {TARGET_TRADES}</span></>} meter={(closed / TARGET_TRADES) * 100}
        foot={d.clock.phase === "after" ? "Pilot finished" : `${d.clock.tradingDaysLeft} trading day${d.clock.tradingDaysLeft === 1 ? "" : "s"} left`} />
      <Kpi label="Win rate" value={s?.winRate != null ? pct(s.winRate * 100, 0) : "—"}
        foot={s && s.closed ? `${s.wins} of ${s.closed} closed trades profitable` : "No closed trades yet"} />
      <Kpi label="Cash" value={pct(o?.cashPct, 1)} tone={cashLow ? "warn" : ""} meter={o?.cashPct ?? null} meterTone={cashLow ? "warn" : undefined}
        foot={p ? <span>Floor {p.minCashPct}% {cashLow ? <Pill tone="warn">below floor</Pill> : <Pill tone="pos">ok</Pill>}</span> : money(o?.cash)} />
      <Kpi label="Open positions" value={<>{o?.openPositions ?? "—"}<span className="ov-of"> / {p?.maxOpenPositions ?? "—"}</span></>}
        foot={s?.pending ? `${s.pending} order${s.pending === 1 ? "" : "s"} pending` : `Max ${p?.maxPositionPct ?? 10}% each`} />
    </Kpis>
  );
}

function NextUp({ d }: { d: Dashboard }) {
  const deadlines = d.open.filter(r => r.sellBy).slice(0, 4);
  const runs = nextRuns(3);
  return (
    <Panel title="Next up">
      <div className="ov-sub-h">Sell-by deadlines</div>
      {deadlines.length ? (
        <ul className="ov-list">
          {deadlines.map(r => {
            const due = r.sellBy! <= d.clock.today;
            return (
              <li key={r.symbol}>
                <span>{r.tradeId ? <Link href={`/trades/${r.tradeId}`} className="ov-sym">{r.symbol}</Link> : <span className="ov-sym">{r.symbol}</span>}</span>
                <span>{due ? <Pill tone="warn">today</Pill> : <span className="muted">{ymd(r.sellBy)}</span>}</span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted small ov-none">Nothing to sell — no open positions.</p>
      )}

      <div className="ov-sub-h" style={{ marginTop: 18 }}>Scheduled runs</div>
      <ul className="timeline ov-tl">
        {runs.map(r => (
          <li key={r.at}>
            <div><b>{r.label}</b> <span className="muted small">· {r.what}</span></div>
            <div className="when">
              {nyShortDay.format(new Date(r.at))}, {nyTime.format(new Date(r.at))} NY · {istTime.format(new Date(r.at))} IST
            </div>
          </li>
        ))}
      </ul>
      {d.lastRun ? (
        <p className="muted small" style={{ margin: 0 }}>
          Last run: {d.lastRun.kind} · {timeNY(d.lastRun.started_at)} / {timeIST(d.lastRun.started_at)}{" "}
          <Pill tone={tradeStatusTone(d.lastRun.status)}>{d.lastRun.status}{d.lastRun.dry_run ? " · dry" : ""}</Pill>
        </p>
      ) : null}
    </Panel>
  );
}

function OpenPositions({ d }: { d: Dashboard }) {
  return (
    <Panel flush title="Open positions" sub="Each is sold by its deadline, at its stop, or at its target — whichever comes first" action={<Link href="/trades">Trades →</Link>}>
      {d.open.length ? (
        <div className="scroll-x">
          <table className="tbl">
            <thead>
              <tr><th>Stock</th><th>Why we bought</th><th className="num">Entry</th><th className="num">P&amp;L now</th><th className="num">Weight</th><th>Sell by</th><th className="num">Stop / target</th></tr>
            </thead>
            <tbody>
              {d.open.map(r => (
                <tr key={r.symbol}>
                  <td>
                    {r.tradeId ? <Link href={`/trades/${r.tradeId}`} className="sym">{r.symbol}</Link> : <span className="sym">{r.symbol}</span>}
                    {r.status === "pending" ? <span className="sub"><Pill tone="warn">pending</Pill></span> : null}
                  </td>
                  <td className="ov-why">{r.catalyst ? shortText(r.catalyst, 70) : <span className="muted">—</span>}</td>
                  <td className="num">{price(r.entry)}<span className="sub">{r.qty ?? "—"} sh</span></td>
                  <td className="num">
                    {r.pnl !== null ? <><Delta n={r.pnl}>{signedMoney(r.pnl, true)}</Delta><span className="sub">{signedPct(r.pnlPct)}</span></> : <span className="muted">—</span>}
                  </td>
                  <td className="num">{pct(r.weightPct, 1)}</td>
                  <td>{r.sellBy ? (r.sellBy <= d.clock.today ? <Pill tone="warn">today</Pill> : ymd(r.sellBy)) : "—"}</td>
                  <td className="num">{price(r.stop)}<span className="sub">{price(r.target)}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="ov-pad"><Empty>No open positions right now.{d.clock.phase === "before" ? ` Trading starts ${ymd(d.clock.start)}.` : ""}</Empty></div>
      )}
    </Panel>
  );
}

function LatestTrades({ d }: { d: Dashboard }) {
  const rows = d.trades.slice(0, 5);
  const ideas = d.cycle?.ideas ?? [];
  return (
    <Panel flush title="Latest trades" action={<Link href={rows.length || !ideas.length ? "/trades" : "/trades?status=ideas"}>See all →</Link>}>
      {rows.length ? (
        <div className="scroll-x">
          <table className="tbl">
            <thead><tr><th>Stock</th><th>Catalyst</th><th>Status</th><th className="num">Result</th><th className="num">vs SPY</th><th>When</th></tr></thead>
            <tbody>
              {rows.map(t => (
                <tr key={t.id}>
                  <td><Link href={`/trades/${t.id}`} className="sym">{t.symbol}</Link></td>
                  <td className="ov-why"><Link href={`/trades/${t.id}`} className="ov-plain">{shortText(t.catalyst, 80)}</Link></td>
                  <td><Pill tone={tradeStatusTone(t.status)}>{t.status}</Pill></td>
                  <td className="num">{t.pnl !== null ? <><Delta n={t.pnl}>{signedMoney(t.pnl, true)}</Delta><span className="sub">{signedPct(t.return_pct)}</span></> : <span className="muted">—</span>}</td>
                  <td className="num">{t.alpha_pct !== null ? <Delta n={t.alpha_pct}>{signedPct(t.alpha_pct)}</Delta> : <span className="muted">—</span>}</td>
                  <td className="muted small">{timeNY(t.exit_at ?? t.entry_at ?? t.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : ideas.length ? (
        <>
          <p className="muted small ov-pad" style={{ paddingBottom: 0 }}>No real trades yet. Latest dry-run ideas (would have bought — no orders placed):</p>
          <div className="scroll-x">
            <table className="tbl">
              <thead><tr><th>Stock</th><th>Catalyst</th><th>Status</th><th className="num">Size</th><th>Sell by</th></tr></thead>
              <tbody>
                {ideas.slice(0, 5).map(i => (
                  <tr key={i.id}>
                    <td><span className="sym">{i.symbol}</span>{i.company ? <span className="sub">{i.company}</span> : null}</td>
                    <td className="ov-why">{shortText(i.catalyst, 90)}</td>
                    <td><Pill tone="info">would have bought</Pill></td>
                    <td className="num">{money(i.amount)}<span className="sub">{i.qty ?? "—"} sh @ {price(i.price)}</span></td>
                    <td>{ymd(i.sellBy)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <div className="ov-pad"><Empty error={d.tradesError}>No trades yet.</Empty></div>
      )}
    </Panel>
  );
}
