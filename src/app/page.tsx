import Link from "next/link";
import { getOverview, safe, STARTING_CAPITAL } from "../lib/metrics";
import { money, signedPct, tone } from "../components/format";
import { statusLine } from "../components/status";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function Home() {
  const { data: o } = await safe(() => getOverview());
  return (
    <>
      <div className="page-head">
        <h1>An AI that trades on the news — with $100,000 of paper money</h1>
        <p>
          Anchorline Capital, a Coimbatore family office that manages the savings of 14 families, is testing whether an AI can
          trade US stocks responsibly on company news. For five US trading days (14–18 Dec 2026) it runs on an Alpaca{" "}
          <strong>paper</strong> account: no real money is at risk.
        </p>
        <div className="status-line">{statusLine(o)}</div>
      </div>

      {o?.equity != null ? (
        <div className="grid stats">
          <div className="stat"><div className="stat-label">Portfolio value</div><div className="stat-value">{money(o.equity)}</div><div className="stat-sub">started at {money(STARTING_CAPITAL)}</div></div>
          <div className="stat"><div className="stat-label">Return so far</div><div className={`stat-value ${tone(o.totalReturnPct)}`}>{signedPct(o.totalReturnPct)}</div><div className="stat-sub">S&amp;P 500 (SPY): {signedPct(o.spyReturnPct)}</div></div>
        </div>
      ) : null}

      <section className="card">
        <h2>How it works</h2>
        <ol className="plain">
          <li><strong>Read the news.</strong> Several times a day it collects company news, SEC 8-K filings, press releases and Fed announcements.</li>
          <li><strong>Decide.</strong> An AI model scores each story for how likely it is to move the stock, weighted by how trustworthy that source has proven to be. Every candidate — bought or skipped — is logged with a written reason.</li>
          <li><strong>Trade within the committee&apos;s rules.</strong> At most 10% of the portfolio per stock, cash always kept in reserve, every position sold within 3 trading days, with an automatic stop-loss and profit target.</li>
          <li><strong>Learn.</strong> After each trade closes, the AI writes a lesson and the source&apos;s trust score is updated by how the stock did versus the market (SPY).</li>
          <li><strong>Report and listen.</strong> A daily email goes to the investment head, who can change the rules by replying.</li>
        </ol>
      </section>

      <h2>Three views</h2>
      <div className="grid three">
        <Link className="view-card" href="/karthik">
          <h3>Investment head (Karthik) →</h3>
          <p>Everything: every trade with its news and reasoning, skipped ideas, source trust, rules, email and run logs, and daily running cost.</p>
        </Link>
        <Link className="view-card" href="/family/1">
          <h3>A client family →</h3>
          <p>What one family sees: their share of the portfolio, their gain or loss, and plain-language trade notes.</p>
        </Link>
        <Link className="view-card" href="/anand">
          <h3>Owner summary (Mr Anand) →</h3>
          <p>The one-page answer: are we up, are we beating the market, how many trades, how is the risk.</p>
        </Link>
      </div>
      <p className="muted small" style={{ marginTop: 12 }}>
        Family 1 is shown as the representative client view. <Link href="/family">See all 14 families</Link>.
      </p>
    </>
  );
}
