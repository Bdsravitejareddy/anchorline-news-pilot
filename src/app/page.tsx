import Link from "next/link";
import { q } from "../lib/db";
import { safe } from "../lib/metrics";
import { buildInsights, getDashboard, nextRuns, statusSentence, STARTING_CAPITAL, TARGET_TRADES, type Dashboard } from "../lib/insights";
import EquityChart from "../components/EquityChart";
import DailyRealizedChart from "../components/DailyRealizedChart";
import StockMovement from "../components/StockMovement";
import AutoRefresh from "../components/AutoRefresh";
import { Delta, Empty, Insight, Insights, Kpi, Kpis, PageHeader, Panel, Pill, tradeStatusTone } from "../components/ui";
import { money, pct, signedMoney, signedPct, timeIST, timeNY, tone, ymd } from "../components/format";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const nyShortDay = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", weekday: "short", day: "numeric", month: "short" });
const nyTime = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false });
const istTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });
const reportDayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", weekday: "long", day: "numeric", month: "long", year: "numeric" });

type LatestReport = {
  subject: string;
  body: string;
  received_at: string;
};

async function getLatestReport(): Promise<LatestReport | null> {
  const rows = await q<{ subject: string | null; body: string | null; received_at: unknown }>(
    "SELECT subject, body, received_at FROM emails WHERE direction = 'out' AND classification = 'report' ORDER BY received_at DESC LIMIT 1",
  );
  const r = rows[0];
  if (!r) return null;
  return {
    subject: String(r.subject ?? "Daily Report"),
    body: String(r.body ?? ""),
    received_at: r.received_at instanceof Date ? r.received_at.toISOString() : String(r.received_at ?? ""),
  };
}

export default async function Overview() {
  const [res, reportRes] = await Promise.all([
    safe(() => getDashboard()),
    safe(() => getLatestReport()),
  ]);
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
      <AutoRefresh intervalMs={60000} />
      <PageHeader
        title="Overview"
        sub={statusSentence(d)}
        actions={
          <div className="ov-head-actions">
            <Link href="/insights" className="btn sm primary">Insights &amp; 10-Point Summary →</Link>
            <Link href="/trades" className="btn sm">Open Positions &amp; Trades →</Link>
          </div>
        }
      />

      {/* Opens every day with Today's Report (full text collapsed by default) */}
      <TodaysReport d={d} report={reportRes.data} />

      {/* First screen: portfolio value, held/queued counts, and what needs attention */}
      <KpiRow d={d} />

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

      {/* Live water & floating stock animation */}
      <StockMovement />

      <div className="cols cols-21 ov-row">
        <Panel title="Portfolio vs the market" sub="Value of the $100k account against the same money held in SPY" action={<Link href="/insights">Filter by family →</Link>}>
          <EquityChart points={d.series?.points ?? []} baseline={STARTING_CAPITAL} height={290} />
          {d.series?.note && d.series.source !== "snapshots" ? <p className="muted small" style={{ marginTop: 8 }}>{d.series.note}</p> : null}
        </Panel>
        <NextUp d={d} />
      </div>

      <div className="ov-row">
        <Panel title="Daily net realised" sub="Closed-trade profit and loss grouped by New York trading day" action={<Link href="/trades?status=closed">Completed trades →</Link>}>
          <DailyRealizedChart data={d.dailyRealized} height={230} />
        </Panel>
      </div>
    </>
  );
}

function TodaysReport({ d, report }: { d: Dashboard; report: LatestReport | null }) {
  const o = d.overview;
  const s = o?.stats;
  const todayLabel = reportDayFmt.format(new Date(`${d.clock.today}T12:00:00Z`));
  const todayPending = d.trades.filter(t => t.status === "pending");
  const todayOpen = d.open.filter(r => r.status === "open");
  const todayClosed = d.trades.filter(t => t.status === "closed" && (t.exit_at ?? "").slice(0, 10) === d.clock.today);

  return (
    <section className="today-report">
      <div className="tr-head">
        <div>
          <div className="tr-kicker">
            <span className="tr-dot" aria-hidden />
            TODAY&apos;S REPORT · {todayLabel.toUpperCase()}
          </div>
          <h2 className="tr-title">{report ? report.subject : `Anchorline Capital — Daily Briefing (${todayLabel})`}</h2>
        </div>
        <div className="tr-meta">
          {report?.received_at ? <Pill tone="info">Sent {timeIST(report.received_at)}</Pill> : <Pill tone="muted">Scheduled 16:30 IST</Pill>}
          <Link href="/activity?tab=emails" className="btn sm">Email log →</Link>
        </div>
      </div>

      <div className="tr-metrics">
        <div className="tr-stat">
          <span className="tr-stat-l">Portfolio Equity</span>
          <strong className="tr-stat-v">{money(o?.equity)}</strong>
          <span className="tr-stat-s">
            {o?.pnl != null ? `${signedMoney(o.pnl)} (${signedPct(o.totalReturnPct)} total` : "Syncing"}
            {o?.returnOnInvestedPct != null ? ` · ${signedPct(o.returnOnInvestedPct)} on invested)` : o?.pnl != null ? ")" : ""}
          </span>
        </div>
        <div className="tr-stat">
          <span className="tr-stat-l">Orders &amp; Positions</span>
          <strong className="tr-stat-v">{todayPending.length} queued · {todayOpen.length} held · {s?.closed ?? 0} closed</strong>
          <span className="tr-stat-s">{todayPending.length ? `Queued for open: ${todayPending.map(t => t.symbol).join(", ")}` : "See Trades for full order history"}</span>
        </div>
        <div className="tr-stat">
          <span className="tr-stat-l">Trading Progress</span>
          <strong className="tr-stat-v">{s?.closed ?? 0} completed</strong>
          <span className="tr-stat-s">Trading day {d.clock.dayNumber ?? 1} · Continuous live mode</span>
        </div>
        <div className="tr-stat">
          <span className="tr-stat-l">Cash / AI Spend</span>
          <strong className="tr-stat-v">{pct(o?.cashPct, 1)} cash</strong>
          <span className="tr-stat-s">AI cost to date: {money(d.cost?.total ?? 0, true)} ({d.cost?.calls ?? 0} calls)</span>
        </div>
      </div>

      {report?.body ? (
        <details className="tr-body-wrap">
          <summary className="tr-summary-toggle">Expand full daily report email</summary>
          <pre className="tr-body">{report.body.trim().slice(0, 2200)}{report.body.length > 2200 ? "\n…" : ""}</pre>
        </details>
      ) : (
        <p className="muted small" style={{ margin: "12px 0 0" }}>
          No daily report email has been sent yet today. The automated morning briefing runs before US market open and will appear here immediately.
        </p>
      )}
    </section>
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
        foot={o?.pnl != null ? <><Delta n={o.pnl}>{signedMoney(o.pnl)}</Delta><span>({signedPct(o.totalReturnPct)}) on $100k total</span></> : "Broker not connected"} />
      <Kpi label="Daily gain" value={o?.dailyPnl != null ? signedMoney(o.dailyPnl, true) : "—"}
        tone={o?.dailyPnl != null ? (tone(o.dailyPnl) as "pos" | "neg" | "") : ""}
        foot={o?.todayClosedCount
          ? <><Delta n={o.todayRealizedPnl}>{signedMoney(o.todayRealizedPnl, true)}</Delta><span>realised ({o.todayClosedCount} closed today)</span></>
          : o?.dailyReturnPct != null ? <span>{signedPct(o.dailyReturnPct)} today</span> : "No change recorded today"}
        hint="Today's equity change (realised + unrealised) vs prior trading day's close" />
      <Kpi label="Gain on invested" value={o?.returnOnInvestedPct != null ? signedPct(o.returnOnInvestedPct) : "—"}
        tone={o?.returnOnInvestedPct != null ? (tone(o.returnOnInvestedPct) as "pos" | "neg" | "") : ""}
        foot={o?.investedCapital != null
          ? <><Delta n={o.pnl}>{signedMoney(o.pnl)}</Delta><span>on {money(o.investedCapital)} invested</span></>
          : "No capital deployed yet"}
        hint="Net gain or loss divided by capital actually invested in trades (excludes idle cash)" />
      <Kpi label="Return vs SPY" value={o?.alphaPct != null ? signedPct(o.alphaPct) : "—"} tone={o?.alphaPct != null ? (tone(o.alphaPct) as "pos" | "neg" | "") : ""}
        foot={o?.alphaPct != null ? <span>On invested: you {signedPct(o.comparePct)} · SPY {signedPct(o.spyReturnPct)}</span>
          : <span>{before ? `Starts ${ymd(d.clock.start)}` : o?.investedFrom == null ? "Not invested yet — no trades placed" : "SPY data unavailable"}</span>}
        hint="Alpha: return on invested capital minus S&P 500 (SPY) return over the same window (excludes idle cash)" />
      <Kpi label="Completed trades" value={closed}
        foot={`Trading day ${d.clock.dayNumber ?? 1} · Continuous mode`} />
      <Kpi label="Win rate" value={s?.winRate != null ? pct(s.winRate * 100, 0) : "—"}
        foot={s && s.closed ? `${s.wins} of ${s.closed} closed trades profitable` : "No closed trades yet"} />
      <Kpi label="Cash" value={pct(o?.cashPct, 1)} tone={cashLow ? "warn" : ""} meter={o?.cashPct ?? null} meterTone={cashLow ? "warn" : undefined}
        foot={p ? <span>Floor {p.minCashPct}% {cashLow ? <Pill tone="warn">below floor</Pill> : <Pill tone="pos">ok</Pill>}</span> : money(o?.cash)} />
      <Kpi label="Held / Queued" value={<>{s?.open ?? 0}<span className="ov-of"> held · {s?.pending ?? 0} queued</span></>}
        foot={`Max ${p?.maxOpenPositions ?? 30} open · ${p?.maxPositionPct ?? 10}% cap each`} />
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
