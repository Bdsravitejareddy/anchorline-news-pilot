import Link from "next/link";
import { getFamily, getFamilyWithdrawals, safe } from "../../../lib/metrics";
import { familyStories, getDashboard, getRecentDryIdeas, STARTING_CAPITAL } from "../../../lib/insights";
import EquityChart from "../../../components/EquityChart";
import { Delta, Empty, Kpi, Kpis, PageHeader, Panel, Pill } from "../../../components/ui";
import { money, signedMoney, signedPct, tone, ymd } from "../../../components/format";
import type { Rules } from "../../../lib/config";
import FamilyWithdrawPanel from "./FamilyWithdrawPanel";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function Protections({ rules }: { rules: Rules | null | undefined }) {
  const p = rules?.params;
  const items = [
    { ico: "▣", title: `No more than ${p?.maxPositionPct ?? 10}% in any one stock`, body: "So a single bad surprise can only touch a small slice of the portfolio." },
    { ico: "◍", title: `At least ${p?.minCashPct ?? 10}% always kept in cash`, body: "The system never puts all of the money to work at once." },
    { ico: "⛉", title: `Automatic safety exit at about −${p?.stopLossPct ?? 4}%`, body: "If a stock falls that far after we buy it, it is sold on its own — no waiting." },
    { ico: "◷", title: `Every stock sold within ${p?.maxHoldTradingDays ?? 3} trading days`, body: "Short, news-driven holds only. Nothing is left sitting in the portfolio." },
  ];
  return (
    <Panel title="How this pilot protects your money">
      <ul className="fam-protect">
        {items.map(i => (
          <li key={i.title}><span className="fam-ico" aria-hidden>{i.ico}</span><div><b>{i.title}</b><div className="muted small">{i.body}</div></div></li>
        ))}
      </ul>
      {p?.tradingPaused ? <p className="small" style={{ marginBottom: 0 }}><Pill tone="warn">New buying is paused</Pill> by the investment head for now.</p> : null}
      <p className="muted small" style={{ marginBottom: 0 }}>This is a paper-trading test: the money is simulated and no family savings are at risk.</p>
    </Panel>
  );
}

export default async function FamilyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const famId = Number(id);
  const [fam, dash, ideas, wdRes] = await Promise.all([
    safe(() => getFamily(famId)),
    safe(() => getDashboard()),
    safe(() => getRecentDryIdeas(7)),
    safe(() => getFamilyWithdrawals(famId)),
  ]);
  const f = fam.data, d = dash.data;
  const withdrawals = wdRes.data ?? [];

  if (!f) {
    return (
      <>
        <PageHeader title="Family view" />
        <Empty error={fam.error}>
          {fam.error ? "Family details are not available yet." : `We couldn't find family #${id}.`} <Link href="/family">See all families</Link>.
        </Empty>
        <div style={{ height: 20 }} />
        <Protections rules={d?.overview?.rules} />
      </>
    );
  }

  const k = f.share_pct / 100;
  const o = d?.overview ?? null;
  const start = STARTING_CAPITAL * k;
  const grossValue = o?.equity != null ? o.equity * k : null;
  const withdrawnTotal = withdrawals.reduce((s, w) => s + w.amount, 0);
  const value = grossValue !== null ? Math.max(0, grossValue - withdrawnTotal) : null;
  const gain = grossValue !== null ? grossValue - start : null;
  const investedShare = o?.investedCapital != null ? o.investedCapital * k : null;
  const stories = familyStories(d?.trades ?? [], ideas.data ?? [], k, 7);
  const contact = f.contact.replace(/^Point of contact:\s*/i, "");
  const before = d?.clock.phase === "before";

  return (
    <>
      <PageHeader title={f.name}
        sub={<>Prepared for {contact}. Your family holds <b>{f.share_pct}%</b> of Anchorline&apos;s news-driven pilot portfolio.</>}
        actions={
          <div className="ov-head-actions">
            <a href="#withdraw" className="btn sm primary">Withdraw funds</a>
            <Link href="/family-breakdown" className="btn sm">Family breakdown</Link>
            <Link href="/family" className="btn sm">All families</Link>
          </div>
        } />

      <section className="panel ow-hero fam-hero">
        <div>
          <div className="ow-label">{withdrawnTotal > 0 ? "Remaining in fund today" : "Your family\u2019s share today"}</div>
          <div className="ow-big">{money(value, true)}</div>
          <div className="ow-ret">
            {gain !== null
              ? <>
                  <Delta n={gain}>{signedMoney(gain, true)}</Delta>{" "}
                  <span className="muted">
                    since your starting {money(start)}
                    {withdrawnTotal > 0 ? ` · ${money(withdrawnTotal, true)} withdrawn` : ""}
                  </span>
                </>
              : <span className="muted">Your starting amount: {money(start)}. Today&apos;s value will appear once the system is connected.</span>}
          </div>
        </div>
        <div className="fam-note">
          {before
            ? <>The pilot starts on <b>{ymd(d?.clock.start)}</b>. Until then the system is practising — no money is being used.</>
            : o?.alphaPct != null
              ? <>On invested capital since our first trade, the S&amp;P 500 returned <b>{signedPct(o.spyReturnPct)}</b> and your invested share returned <b className={tone(o.comparePct)}>{signedPct(o.comparePct)}</b>.</>
              : <>Results are compared with simply holding the S&amp;P 500 over the same days.</>}
        </div>
      </section>

      <Kpis>
        <Kpi label="Started with" value={money(start)} foot={`${f.share_pct}% of $100,000`} />
        <Kpi label="Gain / loss" value={signedMoney(gain, true)} tone={(tone(gain) as "pos" | "neg" | "") || ""} foot={o?.totalReturnPct != null ? `${signedPct(o.totalReturnPct)} on total fund` : "—"} />
        <Kpi label="Gain on invested" value={o?.returnOnInvestedPct != null ? signedPct(o.returnOnInvestedPct) : "—"} tone={(tone(o?.returnOnInvestedPct) as "pos" | "neg" | "") || ""}
          foot={investedShare != null ? `${signedMoney(gain, true)} on ${money(investedShare, true)} invested` : "No capital deployed yet"}
          hint="Return on the portion of your family's fund actually invested in stocks, excluding idle cash" />
        <Kpi label="Compared with the market" value={o?.alphaPct != null ? signedPct(o.alphaPct) : "—"} tone={(tone(o?.alphaPct) as "pos" | "neg" | "") || ""}
          foot={o?.alphaPct != null ? (o.alphaPct >= 0 ? "ahead of the S&P 500 since our first trade" : "behind the S&P 500 since our first trade") : before ? "from the first trading day" : o?.investedFrom == null ? "nothing invested yet" : "not available yet"} />
      </Kpis>

      <div className="cols cols-21">
        <div className="stack">
          <Panel title="Your share over time" sub="Solid line: your family's share · dashed: the same money in the S&P 500">
            <EquityChart points={d?.series?.points ?? []} scale={k} baseline={STARTING_CAPITAL} height={240} label="Your share" />
          </Panel>
          <Panel title="What the system did for you this week">
            {stories.length ? (
              <ul className="fam-stories">
                {stories.map(s => (
                  <li key={s.key} className={s.tone}>
                    <div className="fam-story-head"><b>{s.title}</b>{s.when ? <span className="muted small">{s.when}</span> : null}</div>
                    <p>{s.body}</p>
                    {s.result ? <div className={`fam-result ${s.tone}`}>{s.result}</div> : null}
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>{before ? `Nothing yet — trading begins ${ymd(d?.clock.start)}. We'll describe every trade here in plain words.` : "No trades this week yet."}</Empty>
            )}
          </Panel>
        </div>
        <div className="stack">
          <FamilyWithdrawPanel
            familyId={f.id}
            familyName={f.name}
            grossShare={grossValue ?? start}
            initialWithdrawals={withdrawals}
          />
          <Protections rules={o?.rules} />
        </div>
      </div>
    </>
  );
}
