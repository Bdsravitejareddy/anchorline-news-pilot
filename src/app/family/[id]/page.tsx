import Link from "next/link";
import { getEquitySeries, getFamily, getOverview, getRules, getTrades, safe, STARTING_CAPITAL, type Trade } from "../../../lib/metrics";
import EquityChart from "../../../components/EquityChart";
import RulesBox from "../../../components/RulesBox";
import { Empty, Notice, Section, Stat } from "../../../components/ui";
import { dayNY, exitLabel, money, signedMoney, signedPct, tone } from "../../../components/format";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function story(t: Trade, k: number) {
  const bought = t.entry_at ? `Bought ${t.symbol} on ${dayNY(t.entry_at)}` : `Placed an order to buy ${t.symbol}`;
  const why = t.catalyst ? ` after this news: ${t.catalyst}.` : ".";
  if (t.status === "closed") {
    const res = t.return_pct !== null ? ` The stock moved ${signedPct(t.return_pct)}` : "";
    const yours = t.pnl !== null ? `; your family's share of the result: ${signedMoney(t.pnl * k, true)}.` : ".";
    return `${bought}${why} Sold on ${dayNY(t.exit_at)} (${exitLabel(t.exit_reason)}).${res}${res ? yours : ""}`;
  }
  if (t.status === "open") return `${bought}${why} Still held; it will be sold within 3 trading days at the latest.`;
  if (t.status === "pending") return `${bought}${why} The order is waiting to be filled.`;
  return `An order to buy ${t.symbol} was cancelled before it was filled — no money changed hands.`;
}

export default async function FamilyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const fam = await safe(() => getFamily(Number(id)));
  const trades = await safe(() => getTrades(200));
  const [ov, series, rules] = await Promise.all([safe(() => getOverview(trades.data)), safe(() => getEquitySeries()), safe(() => getRules())]);

  const f = fam.data;
  if (!f) {
    return (
      <>
        <div className="page-head"><h1>Family view</h1></div>
        <Empty error={fam.error}>
          {fam.error ? "Family details are not available yet." : `No family with id ${id}.`} <Link href="/family">See all families</Link>.
        </Empty>
        <div style={{ height: 18 }} />
        <Section title="How the pilot works">
          <RulesBox rules={rules.data} />
        </Section>
      </>
    );
  }

  const k = f.share_pct / 100;
  const o = ov.data;
  const start = STARTING_CAPITAL * k;
  const value = o?.equity != null ? o.equity * k : null;
  const gain = value !== null ? value - start : null;
  const recent = (trades.data ?? []).filter(t => t.status !== "cancelled" || t.entry_at).slice(0, 15);

  return (
    <>
      <div className="page-head">
        <h1>{f.name}</h1>
        <p>{f.contact} · Your family holds {f.share_pct}% of the Anchorline news-driven pilot portfolio.</p>
      </div>

      {value === null ? <Notice kind="warn">Live portfolio values are not available yet. They will appear here once the pilot is running.</Notice> : null}

      <div className="grid stats">
        <Stat label="Your share today" value={money(value, true)} sub={`started at ${money(start, true)}`} />
        <Stat label="Gain / loss" value={signedMoney(gain, true)} tone={tone(gain)} />
        <Stat label="Return" value={signedPct(o?.totalReturnPct)} tone={tone(o?.totalReturnPct)} sub={o?.spyReturnPct != null ? `S&P 500 over the same days: ${signedPct(o.spyReturnPct)}` : undefined} />
      </div>

      <Section title="Value of your share over time">
        {series.data ? <EquityChart points={series.data.points} scale={k} baseline={STARTING_CAPITAL} /> : <Empty error={null}>History not available yet.</Empty>}
      </Section>

      <div className="grid two">
        <Section title="Recent trades">
          {!recent.length ? (
            <Empty>No trades yet. The pilot trades on US market days 14–18 December 2026.</Empty>
          ) : (
            recent.map(t => (
              <div key={t.id} className="trade-story">
                <div className="head">
                  <span>{t.symbol}</span>
                  {t.status === "closed" && t.return_pct !== null ? <span className={tone(t.return_pct)}>{signedPct(t.return_pct)}</span> : <span className="muted small">{t.status === "open" ? "held" : t.status}</span>}
                </div>
                <p className="small">{story(t, k)}</p>
              </div>
            ))
          )}
        </Section>
        <Section title="How the pilot works">
          <RulesBox rules={rules.data} />
          <p className="muted small" style={{ marginTop: 12 }}>This is a paper-trading test: the money is simulated and no family savings are at risk.</p>
        </Section>
      </div>
    </>
  );
}
