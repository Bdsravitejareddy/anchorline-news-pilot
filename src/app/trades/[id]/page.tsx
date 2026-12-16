import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { PageHeader, Panel, Kpi, Kpis, Insight, Insights, Pill, ScoreBar, Delta, Empty, tradeStatusTone } from "../../../components/ui";
import { safe } from "../../../lib/metrics";
import { getTradeDetail, getIdeaDetail, ideaOutcome, ideaCatalyst, type Evidence, type RunInfo } from "../../../lib/metrics-pages";
import { explainSkipReason } from "../../../lib/explain-skip";
import { money, signedMoney, signedPct, price, timeBoth, timeNY, ymd, exitLabel, score as fmtScore } from "../../../components/format";

export const dynamic = "force-dynamic";

export default async function TradeDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: raw } = await params;
  const isIdea = /^d\d+$/i.test(raw);
  const id = Number(isIdea ? raw.slice(1) : raw);
  if (!Number.isInteger(id) || id < 1) notFound();
  return isIdea ? <IdeaView id={id} /> : <TradeView id={id} />;
}

const Back = () => <Link className="btn sm" href="/trades">← All trades</Link>;

/* ------------------------------------------------------------------ real trade */
async function TradeView({ id }: { id: number }) {
  const { data, error } = await safe(() => getTradeDetail(id));
  if (error) return <><PageHeader title={`Trade #${id}`} actions={<Back />} /><Empty error={error}>This trade could not be loaded right now.</Empty></>;
  if (!data) notFound();
  const { trade: t, evidence, run, minScore, sourceName } = data;
  const sc = t.conviction !== null && t.source_trust !== null ? t.source_trust * 0.5 + t.conviction * 0.5 : null;
  const done = t.status === "closed";

  const ins: { tone: "pos" | "neg" | "warn" | "info" | ""; text: ReactNode }[] = [];
  if (done && t.pnl !== null) {
    ins.push({ tone: t.pnl >= 0 ? "pos" : "neg", text: <>This trade {t.pnl >= 0 ? "made" : "lost"} <b>{signedMoney(t.pnl, true)}</b> ({signedPct(t.return_pct)}) and was sold because the <b>{exitLabel(t.exit_reason)}</b>.</> });
    if (t.alpha_pct !== null) ins.push({ tone: t.alpha_pct >= 0 ? "pos" : "warn", text: <>Versus holding SPY over the same period it did <b>{signedPct(t.alpha_pct)}</b> {t.alpha_pct >= 0 ? "better" : "worse"} (SPY {signedPct(t.spy_return_pct)}).</> });
  } else if (t.status === "open") {
    ins.push({ tone: "info", text: <>Position is <b>open</b>. It will be sold automatically at {price(t.take_profit_price)} (target), {price(t.stop_price)} (stop), or by <b>{ymd(t.deadline_date)}</b> at the latest.</> });
  } else if (t.status === "pending") {
    ins.push({ tone: "warn", text: <>This buy order is <b>queued for the US market open</b> and has <b>not filled yet</b>; unfilled orders are cancelled automatically.</> });
  } else if (t.status === "cancelled") {
    ins.push({ tone: "", text: <>This order was <b>cancelled</b> before it filled — no money was at risk.</> });
  }
  if (sc !== null) ins.push({ tone: "", text: <>Model confidence <b>{fmtScore(t.conviction)}</b> + source trust <b>{fmtScore(t.source_trust)}</b> ({sourceName ?? t.source_key ?? "lead source"}) → blended score <b>{sc.toFixed(2)}</b>{minScore !== null ? <> (passing bar {minScore.toFixed(2)})</> : null}.</> });

  const statusLabel = t.status === "closed" ? "Closed" : t.status === "open" ? "Held" : t.status === "pending" ? "Queued" : "Cancelled";
  const statusPill = <Pill tone={tradeStatusTone(t.status)}>{statusLabel}</Pill>;
  return (
    <>
      <PageHeader
        title={`${t.symbol} — ${t.catalyst}`}
        sub={<span className="pa-inline">{statusPill} Trade #{t.id} · {t.qty} shares · {done ? <>P&amp;L <Delta n={t.pnl}>{signedMoney(t.pnl, true)}</Delta></> : <>opened {timeNY(t.entry_at ?? t.created_at)}</>}</span>}
        actions={<Back />}
      />
      <Insights>{ins.slice(0, 3).map((x, i) => <Insight key={i} tone={x.tone}>{x.text}</Insight>)}</Insights>

      <Kpis>
        <Kpi label="P&L" value={<Delta n={t.pnl}>{signedMoney(t.pnl, true)}</Delta>} foot={done ? "realised" : "when closed"} />
        <Kpi label="Return" value={<Delta n={t.return_pct}>{signedPct(t.return_pct)}</Delta>} foot={`entry ${price(t.entry_price)}`} />
        <Kpi label="SPY same period" value={signedPct(t.spy_return_pct)} foot="benchmark" />
        <Kpi label="Alpha vs SPY" value={<Delta n={t.alpha_pct}>{signedPct(t.alpha_pct)}</Delta>} foot="return − SPY" />
      </Kpis>

      <div className="cols cols-21">
        <div className="stack">
          <Panel title="Why the system bought" sub={t.source_key ? <>Lead source: {sourceName ?? t.source_key}</> : undefined}>
            <p className="pa-catalyst-lg"><b>Catalyst:</b> {t.catalyst}</p>
            <blockquote className="quote pa-reason">{paragraphs(t.reason) || "No written reason recorded."}</blockquote>
          </Panel>
          <EvidencePanel evidence={evidence} />
          <Panel title="Price levels" sub="Where the system planned to take profit or cut the loss">
            <Levels entry={t.entry_price} stop={t.stop_price} target={t.take_profit_price} exit={t.exit_price} />
          </Panel>
          <Panel title="Outcome">
            {done ? (
              <>
                <dl className="dl">
                  <dt>Return</dt><dd><Delta n={t.return_pct}>{signedPct(t.return_pct)}</Delta> ({signedMoney(t.pnl, true)})</dd>
                  <dt>SPY over same period</dt><dd>{signedPct(t.spy_return_pct)}</dd>
                  <dt>Alpha</dt><dd><Delta n={t.alpha_pct}>{signedPct(t.alpha_pct)}</Delta></dd>
                  <dt>Exit reason</dt><dd>{exitLabel(t.exit_reason)}</dd>
                  <dt>Held</dt><dd>{timeNY(t.entry_at)} → {timeNY(t.exit_at)}</dd>
                </dl>
                {t.lesson ? <><h3>Lesson the system drew</h3><blockquote className="quote">{t.lesson}</blockquote></> : <p className="muted small">Post-mortem lesson not written yet.</p>}
              </>
            ) : <p className="muted">Outcome appears once the position is closed{t.deadline_date ? <> — at the latest by <b>{ymd(t.deadline_date)}</b></> : null}.</p>}
          </Panel>
        </div>
        <div className="stack">
          <ScorePanel conviction={t.conviction} trust={t.source_trust} score={sc} minScore={minScore} sourceName={sourceName ?? t.source_key} />
          <Panel title="Timeline">
            <ol className="timeline">
              <TL when={run?.started_at ?? t.created_at} what={<>Decided in {run ? <>{run.kind} run #{run.id}</> : "an automated run"}</>} />
              <TL when={t.created_at} what="Bracket order placed (buy + stop + target)" />
              <TL when={t.entry_at} what={<>Filled at {price(t.entry_price)}</>} pending="Waiting for fill" />
              <TL when={t.exit_at} what={<>Sold at {price(t.exit_price)} — {exitLabel(t.exit_reason)}</>} pending={t.status === "cancelled" ? "Cancelled before fill" : `Must be sold by ${ymd(t.deadline_date)}`} />
            </ol>
          </Panel>
          <Panel title="Details">
            <dl className="dl">
              <dt>Shares</dt><dd>{t.qty}</dd>
              <dt>Position size</dt><dd>{t.entry_price !== null ? money(t.qty * t.entry_price) : "—"}</dd>
              <dt>Sell-by</dt><dd>{ymd(t.deadline_date)}</dd>
              <dt>Run</dt><dd>{run ? <Link href="/activity?tab=runs">#{run.id} {run.kind}</Link> : "—"}</dd>
            </dl>
          </Panel>
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ idea / decision */
async function IdeaView({ id }: { id: number }) {
  const { data, error } = await safe(() => getIdeaDetail(id));
  if (error) return <><PageHeader title={`Idea #${id}`} actions={<Back />} /><Empty error={error}>This idea could not be loaded right now.</Empty></>;
  if (!data) notFound();
  const { idea: d, evidence, run, minScore, levels } = data;
  const o = ideaOutcome(d);
  const catalyst = ideaCatalyst(d.reason) ?? evidence[0]?.headline ?? "Idea";
  const sc = d.score ?? (d.conviction !== null && d.source_trust !== null ? d.source_trust * 0.5 + d.conviction * 0.5 : null);
  const reason = (d.reason ?? "").replace(/^Bought /, d.action === "buy" ? "Bought " : "Would buy ");
  const skipInfo = d.action === "skip" ? explainSkipReason(d.skip_reason) : null;
  const ins: { tone: "pos" | "neg" | "warn" | "info" | ""; text: ReactNode }[] = [];
  if (d.skip_reason === "dry_run") ins.push({ tone: "info", text: <><b>{skipInfo!.title}:</b> {skipInfo!.explanation}</> });
  else if (skipInfo) ins.push({ tone: "warn", text: <><b>Why the system passed — {skipInfo.title}:</b> {skipInfo.explanation}</> });
  else ins.push({ tone: "pos", text: <>This idea was <b>bought</b> — see the trade log for its result.</> });
  if (sc !== null && minScore !== null) ins.push({ tone: sc >= minScore ? "pos" : "warn", text: <>Score <b>{sc.toFixed(2)}</b> {sc >= minScore ? "cleared" : "fell short of"} the {minScore.toFixed(2)} threshold (50% source trust {fmtScore(d.source_trust)} + 50% conviction {fmtScore(d.conviction)}).</> });
  if (levels.deadline) ins.push({ tone: "", text: <>Plan: buy near {price(levels.entry)}, stop {price(levels.stop)}, target {price(levels.target)}, sell by <b>{ymd(levels.deadline)}</b>.</> });

  return (
    <>
      <PageHeader
        title={`${d.symbol} — ${catalyst}`}
        sub={<span className="pa-inline"><Pill tone={o.tone}>{o.label}</Pill> Idea #{d.id} · considered {timeNY(d.created_at)}</span>}
        actions={<><Link className="btn sm" href="/trades?status=ideas">← All ideas</Link></>}
      />
      <Insights>{ins.slice(0, 3).map((x, i) => <Insight key={i} tone={x.tone}>{x.text}</Insight>)}</Insights>
      <div className="cols cols-21">
        <div className="stack">
          {skipInfo ? (
            <Panel title="Why the system passed" sub={skipInfo.title}>
              <p style={{ marginTop: 0 }}>{skipInfo.explanation}</p>
              <p className="muted small" style={{ marginBottom: 0 }}>Rule check detail: <code>{skipInfo.raw}</code></p>
            </Panel>
          ) : null}
          <Panel title={d.action === "buy" ? "Why the system bought" : "Why the AI liked this news"}>
            <p className="pa-catalyst-lg"><b>Catalyst:</b> {catalyst}</p>
            <blockquote className="quote pa-reason">{paragraphs(reason) || "No written reason recorded."}</blockquote>
          </Panel>
          <EvidencePanel evidence={evidence} />
          {levels.entry !== null || levels.stop !== null ? (
            <Panel title="Planned price levels" sub="What the bracket order would have been">
              <Levels entry={levels.entry} stop={levels.stop} target={levels.target} exit={null} />
            </Panel>
          ) : null}
        </div>
        <div className="stack">
          <ScorePanel conviction={d.conviction} trust={d.source_trust} score={sc} minScore={minScore} sourceName={evidence[0]?.source_name ?? null} />
          <Panel title="Timeline">
            <ol className="timeline">
              <TL when={run?.started_at ?? null} what={<>{run ? <>{run.kind[0].toUpperCase() + run.kind.slice(1)} run #{run.id} started{run.dry_run ? " (dry run)" : ""}</> : "Run started"}</>} />
              <TL when={d.created_at} what={<>Decision recorded: {o.label.toLowerCase()}</>} />
              {levels.deadline ? <TL when={null} what={<>Would have had to sell by {ymd(levels.deadline)}</>} pending={`Sell-by ${ymd(levels.deadline)}`} /> : null}
            </ol>
          </Panel>
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ shared pieces */
/** Break the AI's one-paragraph rationale into readable lines at its section markers. */
const paragraphs = (s: string | null) => (s ?? "").replace(/\s+(?=(?:Thesis|Evidence|Score [\d.]+ =|Expected move|Risks|Stop \$)\b)/g, "\n\n").trim();

function TL({ when, what, pending }: { when: string | null; what: ReactNode; pending?: string }) {
  return (
    <li className={when ? "" : "pa-tl-pending"}>
      <div>{when || !pending ? what : <span className="muted">{pending}</span>}</div>
      <div className="when">{when ? timeBoth(when) : "—"}</div>
    </li>
  );
}

function EvidencePanel({ evidence }: { evidence: Evidence[] }) {
  return (
    <Panel title="Evidence" sub="News items the AI cited">
      {evidence.length ? (
        <ul className="pa-evidence">
          {evidence.map(n => (
            <li key={n.id}>
              <a href={n.url} target="_blank" rel="noopener noreferrer">{n.headline}</a>
              <div className="pa-meta">
                <span>{n.source_name}</span>
                <span>{timeNY(n.published_at ?? n.fetched_at)}</span>
                {n.source_trust !== null ? <span>source trust now {n.source_trust.toFixed(2)}</span> : null}
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="muted">No linked news items were stored for this decision.</p>}
    </Panel>
  );
}

function ScorePanel({ conviction, trust, score, minScore, sourceName }: { conviction: number | null; trust: number | null; score: number | null; minScore: number | null; sourceName: string | null }) {
  return (
    <Panel title="Score breakdown" sub="Blended score (50% source trust + 50% AI conviction) must clear the threshold">
      <div className="pa-score">
        <div><span className="pa-score-n">{fmtScore(trust)}</span><span className="pa-score-l">50% source trust</span></div>
        <span className="pa-op">+</span>
        <div><span className="pa-score-n">{fmtScore(conviction)}</span><span className="pa-score-l">50% AI conviction</span></div>
        <span className="pa-op">=</span>
        <div><span className="pa-score-n">{fmtScore(score)}</span><span className="pa-score-l">score</span></div>
      </div>
      <div className="pa-score-bar"><ScoreBar value={score} threshold={minScore ?? undefined} /></div>
      <p className="muted small">{minScore !== null ? <>Threshold to buy: <b>{minScore.toFixed(2)}</b> (marker on the bar). </> : null}Source trust{sourceName ? <> ({sourceName})</> : null} is the value at decision time.</p>
    </Panel>
  );
}

/** Horizontal price scale with stop / entry / target / exit markers. */
function Levels({ entry, stop, target, exit }: { entry: number | null; stop: number | null; target: number | null; exit: number | null }) {
  const pts = [
    { k: "stop", label: "Stop", v: stop }, { k: "entry", label: "Entry", v: entry },
    { k: "target", label: "Target", v: target }, { k: "exit", label: "Exit", v: exit },
  ].filter((p): p is { k: string; label: string; v: number } => typeof p.v === "number" && Number.isFinite(p.v));
  if (pts.length < 2) return <p className="muted">Price levels not available.</p>;
  const lo = Math.min(...pts.map(p => p.v)), hi = Math.max(...pts.map(p => p.v));
  const pad = (hi - lo) * 0.08 || 1;
  const pos = (v: number) => ((v - (lo - pad)) / (hi - lo + 2 * pad)) * 100;
  const pctFrom = (v: number) => (entry ? ((v / entry - 1) * 100) : null);
  return (
    <div className="pa-levels">
      <div className="pa-track">
        {stop !== null && entry !== null ? <span className="pa-zone neg" style={{ left: `${pos(stop)}%`, width: `${pos(entry) - pos(stop)}%` }} /> : null}
        {target !== null && entry !== null ? <span className="pa-zone pos" style={{ left: `${pos(entry)}%`, width: `${pos(target) - pos(entry)}%` }} /> : null}
        {pts.map((p, i) => (
          <span key={p.k} className={`pa-mark ${p.k} ${i % 2 ? "below" : ""}`} style={{ left: `${pos(p.v)}%` }}>
            <span className="pa-mark-lbl"><b>{p.label}</b> {price(p.v)}{p.k !== "entry" && pctFrom(p.v) !== null ? <em> {signedPct(pctFrom(p.v), 1)}</em> : null}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
