import Link from "next/link";
import type { ReactNode } from "react";
import { PageHeader, Panel, Insight, Insights, Pill, ScoreBar, Delta, Empty } from "../../components/ui";
import { safe } from "../../lib/metrics";
import { getSourcesPage, type SourceRow } from "../../lib/metrics-pages";
import { signedPct, pct, integer, timeNY } from "../../components/format";
import TrustChart from "../../components/charts/TrustChart";
import { SOURCE_COLORS } from "../../components/charts/colors";

export const dynamic = "force-dynamic";

const KIND_LABEL: Record<string, string> = { filing: "Regulatory filing", press_release: "Press release", newswire: "Newswire", macro: "Macro / central bank" };

export default async function SourcesPage() {
  const { data, error } = await safe(getSourcesPage);
  const sources = data?.sources ?? [];
  const history = data?.history ?? [];

  const ins: { tone: "pos" | "neg" | "warn" | "info" | ""; text: ReactNode }[] = [];
  if (sources.length) {
    const top = [...sources].sort((a, b) => b.effectiveTrust - a.effectiveTrust)[0];
    ins.push({ tone: "", text: <>Most trusted right now: <b>{top.name}</b> at <b>{top.effectiveTrust.toFixed(2)}</b> — {top.effectiveTrust > 1.0001 ? "it has been right more often than not, so its trades get bigger positions" : "every source starts at 1.0, so all trades are at the starting stake"}.</> });
    const traded = sources.filter(s => s.trades > 0);
    if (traded.length) {
      const best = [...traded].sort((a, b) => b.cumAlpha - a.cumAlpha)[0];
      ins.push({ tone: best.cumAlpha >= 0 ? "pos" : "warn", text: <><b>{best.name}</b> has the best track record: {best.trades} trade{best.trades === 1 ? "" : "s"}, cumulative <b>{signedPct(best.cumAlpha)}</b> vs SPY.</> });
    } else {
      ins.push({ tone: "info", text: <>No source has a closed trade yet, so trust is still at its <b>starting values</b>. It begins learning after the first completed trade.</> });
    }
    const n24 = sources.reduce((s, x) => s + x.news24h, 0);
    const quiet = sources.filter(s => s.news24h === 0).map(s => s.name);
    ins.push({ tone: quiet.length > sources.length / 2 ? "warn" : "", text: <><b>{integer(n24)}</b> news items ingested in the last 24h{quiet.length ? <>; nothing new from {quiet.slice(0, 3).join(", ")}{quiet.length > 3 ? ` +${quiet.length - 3}` : ""}</> : " from every source"}.</> });
  }

  return (
    <>
      <PageHeader
        title="News sources"
        sub="Where the system reads its news, how much it trusts each source, and how that trust is earned from real trade results."
        actions={<Link className="btn sm" href="/strategy">Adjust weights on Strategy →</Link>}
      />
      {error ? <Empty error={error}>Source data is not available right now.</Empty> : (
        <>
          <Insights>{ins.map((x, i) => <Insight key={i} tone={x.tone}>{x.text}</Insight>)}</Insights>

          <div className="pa-cards">
            {sources.map((s, i) => <SourceCard key={s.key} s={s} color={SOURCE_COLORS[i % SOURCE_COLORS.length]} hasWeight={data?.hasManualWeight ?? false} />)}
          </div>

          <div className="cols cols-21 pa-start">
            <Panel title="Trust over time" sub="Learned trust per source after each closed trade (0 = ignore, 1 = starting point, 2 = proven right)">
              <TrustChart sources={sources.map(s => ({ key: s.key, name: s.name, current: s.trust }))} points={history} />
            </Panel>
            <Panel title="How trust is learned">
              <ol className="pa-steps">
                <li>Every buy cites the news that triggered it; the <b>lead source</b> gets the credit or blame.</li>
                <li>When the trade closes, its return is compared with SPY over the same days (<b>alpha</b>).</li>
                <li>Trust nudges up after beating SPY and down after lagging it, then is blended toward the source&apos;s <b>win rate</b> — the more trades, the more the win rate counts.</li>
                <li>Every source starts at <b>1.0</b> and trust stays between 0 and 2.</li>
                <li><b>Whether to buy uses a blended score:</b> 50% effective trust + 50% AI conviction must clear the buy threshold (0.75), so a source that keeps leading us wrong needs stronger news.</li>
                <li><b>How much to buy follows score tranches:</b> 0.75–0.84 buys one share, 0.85–0.99 buys $500, 1.00–1.14 buys $1,000, and 1.15+ buys 10% of the portfolio (or 1 share if the share price exceeds the tranche, within the 10% cap).</li>
              </ol>
              <p className="muted small">Effective trust = learned trust × manual weight set by the investment head on <Link href="/strategy">Strategy</Link>.</p>
            </Panel>
          </div>
        </>
      )}
    </>
  );
}

function SourceCard({ s, color, hasWeight }: { s: SourceRow; color: string; hasWeight: boolean }) {
  const weighted = Math.abs(s.manualWeight - 1) > 1e-6;
  return (
    <section className="panel pa-src">
      <div className="pa-src-head">
        <span className="pa-dot" style={{ background: color }} aria-hidden />
        <div>
          <h2>{s.name}</h2>
          <div className="muted small">{KIND_LABEL[s.kind] ?? s.kind} · <code>{s.key}</code></div>
        </div>
        {s.news24h > 0 ? <Pill tone="pos" title="items fetched in the last 24h">{s.news24h} new · 24h</Pill> : <Pill tone="muted">quiet · 24h</Pill>}
      </div>
      <div className="pa-trust">
        <div><span className="pa-k">{s.trades > 0 ? "Learned trust" : "Starting score (0 trades)"}</span><ScoreBar value={s.trust} /></div>
        <div>
          <span className="pa-k">Manual weight</span>
          <span className="pa-v">×{s.manualWeight.toFixed(2)}{weighted ? <Pill tone={s.manualWeight > 1 ? "info" : s.manualWeight === 0 ? "neg" : "warn"}>{s.manualWeight > 1 ? "boosted" : s.manualWeight === 0 ? "muted" : "dampened"}</Pill> : null}</span>
        </div>
        <div><span className="pa-k">Effective trust</span><ScoreBar value={s.effectiveTrust} /></div>
      </div>
      <dl className="pa-stats">
        <div><dt>Trades</dt><dd>{s.trades}</dd></div>
        <div><dt>Win rate</dt><dd>{s.winRate !== null ? pct(s.winRate * 100, 0) : "—"}</dd></div>
        <div><dt>Cum. alpha</dt><dd><Delta n={s.trades ? s.cumAlpha : null}>{s.trades ? signedPct(s.cumAlpha) : "—"}</Delta></dd></div>
        <div><dt>News total</dt><dd>{integer(s.newsTotal)}</dd></div>
      </dl>
      <div className="muted small">Last item: {s.lastItemAt ? timeNY(s.lastItemAt) : "none yet"}</div>
    </section>
  );
}
