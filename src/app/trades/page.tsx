import type { ReactNode } from "react";
import Link from "next/link";
import { PageHeader, Panel, Kpi, Kpis, Insight, Insights, Pill, ScoreBar, Delta, Empty, tradeStatusTone } from "../../components/ui";
import AutoRefresh from "../../components/AutoRefresh";
import { safe, tradeStats, type Trade, type Decision } from "../../lib/metrics";
import { getTradesPage, getMinScore, ideaOutcome, ideaCatalyst, parseIdeaLevels } from "../../lib/metrics-pages";
import { getDashboard, shortText } from "../../lib/insights";
import { explainSkipReason } from "../../lib/explain-skip";
import { signedMoney, signedPct, price, dayNY, timeNY, ymd, exitLabel, pct } from "../../components/format";

export const dynamic = "force-dynamic";

const FILTERS = [
  { key: "all", label: "All trades" }, { key: "open", label: "Open" }, { key: "closed", label: "Completed" },
  { key: "pending", label: "Pending" }, { key: "ideas", label: "Ideas & skips" },
] as const;
type Filter = (typeof FILTERS)[number]["key"];

const skipText = (d: Decision) => {
  if (!d.skip_reason) return null;
  const ex = explainSkipReason(d.skip_reason);
  return `${ex.title} — ${ex.explanation}`;
};

export default async function TradesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const raw = typeof sp.status === "string" ? sp.status : "all";
  const status: Filter = (FILTERS.some(f => f.key === raw) ? raw : "all") as Filter;
  const query = (typeof sp.q === "string" ? sp.q : "").trim().toUpperCase().slice(0, 12);

  const [{ data, error }, minScore, dashRes] = await Promise.all([safe(getTradesPage), getMinScore(), safe(() => getDashboard())]);
  const openPositions = dashRes.data?.open ?? [];
  const todayNy = dashRes.data?.clock.today ?? "";
  const trades = data?.trades ?? [];
  const ideas = data?.ideas ?? [];
  const stats = tradeStats(trades);
  const closed = trades.filter(t => t.status === "closed");
  const rets = closed.map(t => t.return_pct).filter((n): n is number => n !== null);
  const avgRet = rets.length ? rets.reduce((s, n) => s + n, 0) / rets.length : null;
  const wouldBuys = ideas.filter(d => d.action === "skip" && d.skip_reason === "dry_run");
  const skipped = ideas.filter(d => d.action === "skip" && d.skip_reason !== "dry_run");

  const href = (s: Filter) => {
    const p = new URLSearchParams();
    if (s !== "all") p.set("status", s);
    if (query) p.set("q", query);
    const qs = p.toString();
    return `/trades${qs ? `?${qs}` : ""}`;
  };
  const pendingSymbols = new Set(trades.filter(t => t.status === "pending").map(t => t.symbol));
  const match = (sym: string) => !query || sym.toUpperCase().includes(query);
  const shownOpen = openPositions.filter(r => match(r.symbol));
  const shownTrades = trades.filter(t => match(t.symbol) && (status === "all" || t.status === status));
  const shownIdeas = ideas.filter(d => match(d.symbol));

  // ---- insights
  const ins: { tone: "pos" | "neg" | "warn" | "info" | ""; text: ReactNode }[] = [];
  if (!trades.length) {
    ins.push({ tone: "info", text: wouldBuys.length
      ? <>No real trades yet. In dry-run the system <b>would have bought {wouldBuys.length}</b> stock{wouldBuys.length === 1 ? "" : "s"} ({[...new Set(wouldBuys.map(d => d.symbol))].slice(0, 4).join(", ")}) — see <Link href="/trades?status=ideas">Ideas</Link>.</>
      : <>No trades yet — the system only buys when a news catalyst scores above the threshold{minScore !== null ? <> (<b>{minScore.toFixed(2)}</b>)</> : null}.</> });
    const top = [...ideas].filter(d => d.score !== null).sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0];
    if (top && top.score !== null) ins.push({ tone: "", text: <>Strongest idea so far: <Link href={`/trades/d${top.id}`}><b>{top.symbol}</b></Link> scored <b>{top.score.toFixed(2)}</b>{minScore !== null ? <> against a {minScore.toFixed(2)} bar</> : null} — source trust {top.source_trust?.toFixed(2) ?? "—"}, conviction {top.conviction?.toFixed(2) ?? "—"}.</> });
    ins.push({ tone: "", text: <>Real paper orders start on <b>Mon 14 Dec</b>; every position must be sold within 3 trading days.</> });
  } else {
    ins.push({ tone: stats.realizedPnl >= 0 ? "pos" : "neg", text: <><b>{stats.closed}</b> completed trade{stats.closed === 1 ? "" : "s"} have made <b>{signedMoney(stats.realizedPnl)}</b>{stats.winRate !== null ? <>, winning {Math.round(stats.winRate * 100)}% of the time</> : null}.</> });
    if (stats.avgAlpha !== null) ins.push({ tone: stats.avgAlpha >= 0 ? "pos" : "warn", text: <>On average each completed trade did <b>{signedPct(stats.avgAlpha)}</b> {stats.avgAlpha >= 0 ? "better" : "worse"} than simply holding SPY over the same days.</> });
    if (stats.best && stats.best.pnl !== null) ins.push({ tone: "", text: <>Best trade so far: <Link href={`/trades/${stats.best.id}`}><b>{stats.best.symbol}</b></Link> {signedMoney(stats.best.pnl)} ({signedPct(stats.best.return_pct)}) — {stats.best.catalyst}.</> });
  }
  if (stats.open) ins.push({ tone: "info", text: <><b>{stats.open}</b> position{stats.open === 1 ? " is" : "s are"} open now; each must be sold by its sell-by date (max 3 trading days).</> });
  if (skipped.length) ins.push({ tone: "", text: <>The system also passed on <b>{skipped.length}</b> idea{skipped.length === 1 ? "" : "s"} that failed a rule or the score threshold.</> });

  const exportHref = (fmt: "csv" | "excel") => {
    const p = new URLSearchParams({ format: fmt });
    if (status === "open" || status === "closed" || status === "pending") p.set("status", status);
    if (query) p.set("q", query);
    return `/api/trades/export?${p.toString()}`;
  };

  return (
    <>
      <AutoRefresh intervalMs={60000} />
      <PageHeader
        title="Trades"
        sub="Every position the system opened, why it bought, and how it turned out versus simply holding the S&P 500 (SPY)."
        actions={
          <div className="ov-head-actions">
            <a href={exportHref("csv")} download className="btn sm">Export CSV</a>
            <a href={exportHref("excel")} download className="btn sm primary">Export Excel (.xls)</a>
          </div>
        }
      />

      <Insights>
        {ins.slice(0, 3).map((x, i) => <Insight key={i} tone={x.tone}>{x.text}</Insight>)}
      </Insights>

      <div className="pa-kpis-dense">
      <Kpis>
        <Kpi label="Completed" value={stats.closed} foot={`${stats.cancelled} cancelled`} />
        <Kpi label="Open" value={stats.open} foot="held right now" />
        <Kpi label="Pending" value={stats.pending} foot="order placed, not filled" />
        <Kpi label="Win rate" value={stats.winRate !== null ? pct(stats.winRate * 100, 0) : "—"} foot={stats.closed ? `${stats.wins} of ${stats.closed} profitable` : "no completed trades"} />
        <Kpi label="Avg return" value={<Delta n={avgRet}>{signedPct(avgRet)}</Delta>} foot="per completed trade" />
        <Kpi label="Avg vs SPY" value={<Delta n={stats.avgAlpha}>{signedPct(stats.avgAlpha)}</Delta>} foot="alpha per trade" />
        <Kpi label="Realised P&L" value={<Delta n={stats.realizedPnl}>{signedMoney(stats.realizedPnl)}</Delta>} tone={stats.realizedPnl > 0 ? "pos" : stats.realizedPnl < 0 ? "neg" : ""} foot="from completed trades" />
      </Kpis>
      </div>

      <Panel flush title={`Open & queued positions${query ? ` (matching “${query}”: ${shownOpen.length})` : ""}`} sub="Each position is sold by its deadline, at its stop-loss, or at its take-profit — whichever comes first">
        {shownOpen.length ? (
          <div className="scroll-x">
            <table className="tbl">
              <thead>
                <tr><th>Stock</th><th>Why we bought</th><th className="num">Entry</th><th className="num">P&amp;L now</th><th className="num">Weight</th><th>Sell by</th><th className="num">Stop / target</th></tr>
              </thead>
              <tbody>
                {shownOpen.map(r => (
                  <tr key={r.symbol}>
                    <td>
                      {r.tradeId ? <Link href={`/trades/${r.tradeId}`} className="sym">{r.symbol}</Link> : <span className="sym">{r.symbol}</span>}
                      {r.status === "pending" ? <span className="sub"><Pill tone="warn">Queued</Pill></span> : <span className="sub"><Pill tone="info">Held</Pill></span>}
                    </td>
                    <td className="ov-why">{r.catalyst ? shortText(r.catalyst, 70) : <span className="muted">—</span>}</td>
                    <td className="num">{price(r.entry)}<span className="sub">{r.qty ?? "—"} sh</span></td>
                    <td className="num">
                      {r.pnl !== null ? <><Delta n={r.pnl}>{signedMoney(r.pnl, true)}</Delta><span className="sub">{signedPct(r.pnlPct)}</span></> : <span className="muted">—</span>}
                    </td>
                    <td className="num">{pct(r.weightPct, 1)}</td>
                    <td>{r.sellBy ? (todayNy && r.sellBy <= todayNy ? <Pill tone="warn">today</Pill> : ymd(r.sellBy)) : "—"}</td>
                    <td className="num">{price(r.stop)}<span className="sub">{price(r.target)}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="ov-pad"><Empty>{query ? `No open or queued positions match “${query}”.` : "No open or queued positions right now."}</Empty></div>
        )}
      </Panel>

      <div className="toolbar">
        <nav className="seg" aria-label="Filter trades">
          {FILTERS.map(f => (
            <Link key={f.key} href={href(f.key)} className={status === f.key ? "on" : ""} aria-current={status === f.key ? "page" : undefined}>
              {f.label}
              <span className="seg-count">{f.key === "all" ? trades.length : f.key === "ideas" ? ideas.length : trades.filter(t => t.status === f.key).length}</span>
            </Link>
          ))}
        </nav>
        <form className="pa-search" action="/trades" method="get" role="search">
          {status !== "all" ? <input type="hidden" name="status" value={status} /> : null}
          <input className="input" type="search" name="q" defaultValue={query} placeholder="Search symbol…" aria-label="Search symbol" />
          <button className="btn sm" type="submit">Search</button>
          {query ? <Link className="btn sm" href={href(status)}>Clear</Link> : null}
        </form>
      </div>

      {error ? <Empty error={error}>Trade log is not available right now.</Empty> : status === "ideas"
        ? <IdeasTable ideas={shownIdeas} pendingSymbols={pendingSymbols} minScore={minScore} query={query} />
        : <TradesTable trades={shownTrades} status={status} query={query} />}
    </>
  );
}

function TradesTable({ trades, status, query }: { trades: Trade[]; status: Filter; query: string }) {
  if (!trades.length) {
    return (
      <Panel>
        <Empty>
          {query ? <>No trades match “{query}”.</> : status === "all" ? <>No trades yet. Before 14 Dec the system runs in dry-run — see what it <Link href="/trades?status=ideas">would have bought</Link>.</> : <>No {status === "closed" ? "completed" : status} trades.</>}
        </Empty>
      </Panel>
    );
  }
  return (
    <Panel flush>
      <div className="scroll-x">
        <table className="tbl">
          <thead>
            <tr>
              <th>Stock &amp; catalyst</th><th>Status</th><th>Opened</th><th className="num">Entry → exit</th>
              <th className="num">P&amp;L / return</th><th className="num">vs SPY</th><th>Sell-by / exit</th>
            </tr>
          </thead>
          <tbody>
            {trades.map(t => (
              <tr key={t.id} className="row-link">
                <td className="pa-catalyst">
                  <Link href={`/trades/${t.id}`} className="sym pa-stretch">{t.symbol}</Link>
                  <span className="sub">{t.catalyst}</span>
                </td>
                <td><Pill tone={tradeStatusTone(t.status)}>{t.status === "closed" ? "Closed" : t.status === "open" ? "Held" : t.status === "pending" ? "Queued" : "Cancelled"}</Pill></td>
                <td className="pa-nowrap">{dayNY(t.entry_at ?? t.created_at)}<span className="sub">{timeNY(t.entry_at ?? t.created_at).split(", ")[1] ?? ""}</span></td>
                <td className="num">{price(t.entry_price)} → {t.exit_price !== null ? price(t.exit_price) : <span className="muted">…</span>}<span className="sub">{t.qty} sh</span></td>
                <td className="num"><Delta n={t.pnl}>{signedMoney(t.pnl, true)}</Delta><span className="sub"><Delta n={t.return_pct}>{signedPct(t.return_pct)}</Delta></span></td>
                <td className="num"><Delta n={t.alpha_pct}>{signedPct(t.alpha_pct)}</Delta>{t.spy_return_pct !== null ? <span className="sub">SPY {signedPct(t.spy_return_pct)}</span> : null}</td>
                <td>{t.status === "closed" || t.status === "cancelled" ? exitLabel(t.exit_reason) : <>by {ymd(t.deadline_date)}</>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

function IdeasTable({ ideas, pendingSymbols, minScore, query }: { ideas: Decision[]; pendingSymbols: Set<string>; minScore: number | null; query: string }) {
  if (!ideas.length) {
    return <Panel><Empty>{query ? <>No ideas match “{query}”.</> : "No ideas yet — every candidate the AI considers (bought or not) is listed here after each run."}</Empty></Panel>;
  }
  return (
    <Panel flush title="Every idea the system considered" sub={<>One row per stock per run. Score = 50% source trust + 50% AI conviction; it must clear {minScore !== null ? minScore.toFixed(2) : "the threshold"} to buy.</>}>
      <div className="scroll-x">
        <table className="tbl">
          <thead>
            <tr><th>Stock &amp; idea</th><th>Outcome</th><th>When</th><th>Score</th><th className="num">Planned entry</th><th>Why not bought</th></tr>
          </thead>
          <tbody>
            {ideas.map(d => {
              const o = d.action === "buy" && pendingSymbols.has(d.symbol)
                ? { label: "Queued", tone: "warn" as const }
                : ideaOutcome(d);
              const lv = parseIdeaLevels(d.reason);
              const catalyst = ideaCatalyst(d.reason) ?? d.news[0]?.headline ?? "";
              return (
                <tr key={d.id} className="row-link">
                  <td className="pa-catalyst">
                    <Link href={`/trades/d${d.id}`} className="sym pa-stretch">{d.symbol}</Link>
                    <span className="sub">{catalyst}</span>
                  </td>
                  <td><Pill tone={o.tone}>{o.label}</Pill></td>
                  <td className="pa-nowrap">{dayNY(d.created_at)}<span className="sub">{timeNY(d.created_at).split(", ")[1] ?? ""}</span></td>
                  <td><ScoreBar value={d.score} threshold={minScore ?? undefined} /></td>
                  <td className="num">{lv.entry !== null ? price(lv.entry) : "—"}{lv.qty ? <span className="sub">{lv.qty} sh</span> : null}</td>
                  <td>{d.action === "buy" ? <span className="muted">—</span> : skipText(d) ?? <span className="muted">—</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
