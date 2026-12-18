import type { ReactNode } from "react";
import { PageHeader, Panel, Kpi, Kpis, Insight, Insights, Pill, Empty } from "../../components/ui";
import { q } from "../../lib/db";
import { safe } from "../../lib/metrics";
import { getCostsPage } from "../../lib/metrics-pages";
import { DAILY_AI_BUDGET_USD } from "../../lib/gemini";
import { moneyPrecise, integer, ymd } from "../../components/format";
import DailyCostChart from "../../components/charts/DailyCostChart";

export const dynamic = "force-dynamic";

const PURPOSE_LABEL: Record<string, string> = {
  analysis: "News analysis (pick trades)", lesson: "Post-trade lesson", email_classify: "Read incoming email",
  email_answer: "Answer questions by email", rule_check: "Check custom rules",
};
const purposeLabel = (p: string) => PURPOSE_LABEL[p] ?? p.replace(/_/g, " ");
const tok = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : integer(n));

const FREE = [
  ["Hosting", "Vercel Hobby"], ["Database", "Neon Postgres free tier"], ["Broker", "Alpaca paper account"],
  ["Email", "Gmail (SMTP/IMAP)"], ["News feeds", "Alpaca news, SEC EDGAR, newswires, Fed RSS, Google Alerts"],
];

export default async function CostsPage() {
  const [{ data, error }, funnelRes] = await Promise.all([
    safe(getCostsPage),
    safe(() => q<{ fetched: number; analyzed: number; passed: number; orders: number; filled: number }>(
      `SELECT
        (SELECT count(*)::int FROM news_items) AS fetched,
        (SELECT count(*)::int FROM news_items WHERE analyzed = true) AS analyzed,
        (SELECT count(DISTINCT (run_id, symbol))::int FROM decisions WHERE action = 'buy') AS passed,
        (SELECT count(*)::int FROM trades WHERE status <> 'cancelled') AS orders,
        (SELECT count(*)::int FROM trades WHERE status IN ('open','closed')) AS filled`,
    )),
  ]);
  const funnel = funnelRes.data?.[0] ?? null;
  if (error || !data) {
    return (<><PageHeader title="Running costs" sub="What the pilot costs to operate." /><Empty error={error}>Cost data is not available right now.</Empty></>);
  }
  const d = data;
  const perDay = d.tradingDays ? d.total / d.tradingDays : null;
  const perTrade = d.completedTrades ? d.total / d.completedTrades : null;
  const top = d.purposes[0];

  const ins: { tone: "pos" | "neg" | "warn" | "info" | ""; text: ReactNode }[] = [];
  ins.push({ tone: "pos", text: <>The whole pilot has cost <b>{moneyPrecise(d.total)}</b> in AI calls so far; everything else runs on <b>free tiers ($0)</b>.</> });
  if (top) ins.push({ tone: "", text: <><b>{purposeLabel(top.purpose)}</b> is the biggest item: {moneyPrecise(top.cost)} ({d.total ? Math.round((top.cost / d.total) * 100) : 0}% of spend, {top.calls} call{top.calls === 1 ? "" : "s"}).</> });
  if (perDay !== null) ins.push({ tone: "info", text: <>At about <b>{moneyPrecise(perDay)}</b> per weekday, a full 5-day pilot week costs roughly <b>{moneyPrecise(perDay * 5)}</b>.</> });

  return (
    <>
      <PageHeader title="Running costs" sub="What the pilot costs to operate. The only paid item is the AI model; hosting, database, broker, email and news are free tiers." />
      <Insights>{ins.map((x, i) => <Insight key={i} tone={x.tone}>{x.text}</Insight>)}</Insights>

      <Kpis>
        <Kpi label="Total AI cost" value={moneyPrecise(d.total)} foot={`${integer(d.calls)} calls`} />
        <Kpi
          label="Cost today"
          value={moneyPrecise(d.today)}
          meter={Math.min(100, (d.today / DAILY_AI_BUDGET_USD) * 100)}
          tone={d.today >= DAILY_AI_BUDGET_USD ? "warn" : ""}
          foot={`Hard cap $${DAILY_AI_BUDGET_USD.toFixed(2)} / day (NY)`}
        />
        <Kpi label="Avg per weekday" value={perDay !== null ? moneyPrecise(perDay) : "—"} foot={`${d.tradingDays} weekday${d.tradingDays === 1 ? "" : "s"} with activity`} />
        <Kpi label="Per completed trade" value={perTrade !== null ? moneyPrecise(perTrade) : "—"} foot={d.completedTrades ? `${d.completedTrades} completed` : "no completed trades yet"} />
        <Kpi label="Tokens used" value={tok(d.tokens)} foot={d.models.join(", ") || "—"} />
      </Kpis>

      {funnel ? (
        <Panel title="Work completed for that spend (pilot to date)" sub="News fetched → analyzed by AI → unique ideas approved → orders placed / filled">
          <Kpis>
            <Kpi label="News fetched" value={integer(funnel.fetched)} foot="Across all feeds" />
            <Kpi label="Analyzed by AI" value={integer(funnel.analyzed)} foot={funnel.fetched ? `${Math.round((funnel.analyzed / funnel.fetched) * 100)}% of fetched` : "—"} />
            <Kpi label="Ideas approved" value={integer(funnel.passed)} foot="Cleared score & risk checks" />
            <Kpi label="Orders placed" value={integer(funnel.orders)} foot={`${integer(funnel.filled)} filled so far`} />
          </Kpis>
        </Panel>
      ) : null}

      <div className="cols cols-21">
        <Panel title="AI cost per day" sub="New York calendar days">
          <DailyCostChart data={d.days.map(x => ({ date: x.date, cost: Math.round(x.cost * 1e5) / 1e5, calls: x.calls }))} />
        </Panel>
        <Panel title="Everything else" sub="Free tiers — $0">
          <ul className="pa-free">
            {FREE.map(([k, v]) => <li key={k}><span><b>{k}</b><span className="muted small">{v}</span></span><Pill tone="pos">$0</Pill></li>)}
          </ul>
        </Panel>
      </div>

      <Panel title="By purpose" flush>
        {d.purposes.length ? (
          <div className="scroll-x">
            <table className="tbl">
              <thead><tr><th>Purpose</th><th className="num">Calls</th><th className="num">Tokens</th><th className="num">Cost</th><th>Share</th></tr></thead>
              <tbody>
                {d.purposes.map(p => (
                  <tr key={p.purpose}>
                    <td>{purposeLabel(p.purpose)}<span className="sub"><code>{p.purpose}</code></span></td>
                    <td className="num">{integer(p.calls)}</td><td className="num">{tok(p.tokens)}</td><td className="num">{moneyPrecise(p.cost)}</td>
                    <td><span className="meter pa-share"><span style={{ width: `${d.total ? (p.cost / d.total) * 100 : 0}%` }} /></span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>No AI calls recorded yet.</Empty>}
      </Panel>

      <Panel title="By day and purpose" flush>
        {d.rows.length ? (
          <div className="scroll-x">
            <table className="tbl">
              <thead><tr><th>Day (NY)</th><th>Purpose</th><th className="num">Calls</th><th className="num">Input tokens</th><th className="num">Output tokens</th><th className="num">Cost</th></tr></thead>
              <tbody>
                {d.rows.map(r => (
                  <tr key={`${r.date}-${r.purpose}`}>
                    <td>{ymd(r.date)}</td><td>{purposeLabel(r.purpose)}</td><td className="num">{integer(r.calls)}</td>
                    <td className="num">{integer(r.input_tokens)}</td><td className="num">{integer(r.output_tokens)}</td><td className="num">{moneyPrecise(r.cost_usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>No AI calls recorded yet.</Empty>}
      </Panel>
    </>
  );
}
