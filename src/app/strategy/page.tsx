import type { ReactNode } from "react";
import { PageHeader, Panel, Insight, Insights, Pill, ScoreBar, Empty, Notice } from "@/components/ui";
import { score, timeBoth, ymd, price, pct, signedPct } from "@/components/format";
import { tradingLive, env } from "@/lib/config";
import { isAdmin, adminConfigured } from "@/lib/admin-auth";
import { getStrategyData, EDITABLE_PARAMS, PARAM_LABEL, paramBounds, paramStep, type DecisionView, type StrategyData, type InterventionView } from "@/lib/strategy";
import { explainSkipReason } from "@/lib/explain-skip";
import { ActionForm, WeightControl, RunNowForm } from "./forms";
import {
  unlockAction, lockAction, setPausedAction, setSourceWeightAction, setParamsAction, blockSymbolAction,
  addInstructionAction, removeInstructionAction, closePositionAction, runAnalysisAction,
} from "./actions";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const VERDICT: Record<DecisionView["verdict"], { label: string; tone: "pos" | "info" | "muted" }> = {
  bought: { label: "Bought", tone: "pos" },
  would_buy: { label: "Would buy (dry run)", tone: "info" },
  rejected: { label: "Rejected", tone: "muted" },
};

const ACTION_LABEL: Record<string, string> = {
  pause: "Paused", resume: "Resumed", source_weight: "Source weight", params: "Parameters", block: "Blocked", unblock: "Unblocked",
  add_instruction: "Instruction +", remove_instruction: "Instruction −", close_position: "Closed position", run_analysis: "Run now",
};

const NoteField = () => <input className="input" name="note" placeholder="Why? (optional, shown in the public log)" maxLength={300} />;

export default async function StrategyPage() {
  const [admin, data] = await Promise.all([
    isAdmin(),
    getStrategyData().catch((e: Error) => e),
  ]);
  const live = tradingLive();

  return (
    <>
      <PageHeader
        title="Strategy"
        sub="What the AI recommends right now, why, and the controls to steer it."
        actions={<Pill tone="pos">Controls open</Pill>}
      />
      <Notice kind="info">
        The pilot is designed to run <b>autonomously</b>: the AI reads the news, picks trades and exits them under fixed rules without a human in the loop.
        Manual changes are possible below for oversight, but every one is <b>logged publicly</b> on this page and <b>included in the evening report</b> email.
      </Notice>
      {data instanceof Error
        ? <Empty error={data.message}>Strategy data isn&apos;t available right now.</Empty>
        : <Body d={data} admin={admin} live={live} />}
    </>
  );
}

function Body({ d, admin, live }: { d: StrategyData; admin: boolean; live: boolean }) {
  const p = d.params;
  const srcName = (k: string | null) => (k ? d.sources.find(s => s.key === k)?.name ?? k : "—");
  const pendingSyms = new Set(d.positions.filter(x => x.status === "pending").map(x => x.symbol));
  const accepted = d.decisions.filter(x => x.verdict !== "rejected");
  const rejected = d.decisions.filter(x => x.verdict === "rejected");

  return (
    <>
      <Insights>{insights(d, live, srcName)}</Insights>
      {d.errors.length ? <Notice kind="warn">Some data failed to load: {d.errors.join("; ")}</Notice> : null}

      {/* ---------------- Recommended now ---------------- */}
      <Panel
        title="Recommended now"
        sub={d.run
          ? <>Latest trading run #{d.run.id} ({d.run.kind}{d.run.dry_run ? ", dry run" : ", live"}) · {timeBoth(d.run.started_at)}{d.run.newsCount !== null ? ` · ${d.run.newsCount} news items read` : ""}</>
          : "No trading run has analysed news yet."}
      >
        {d.run?.macroNote ? <p className="sx-note"><b>Macro backdrop:</b> {d.run.macroNote}</p> : null}
        {d.run?.noTradeReason ? <p className="sx-note"><b>Model&apos;s no-trade reason:</b> {d.run.noTradeReason}</p> : null}
        {d.run && !d.decisions.length && !d.run.noTradeReason ? <Empty>This run produced no candidates.</Empty> : null}
        {!d.run ? <Empty>Once the morning or midday run has analysed the news, its ideas appear here.</Empty> : null}
        {accepted.length ? <h3 className="sx-h3">Approved unique stocks ({accepted.length})</h3> : null}
        <div className="sx-cards">{accepted.map(x => <DecisionCard key={x.id} x={x} minScore={p.minScore} trustWeight={p.trustWeight} queued={pendingSyms.has(x.symbol)} srcName={srcName} />)}</div>
        {rejected.length ? <h3 className="sx-h3">Considered and rejected ({rejected.length})</h3> : null}
        <div className="sx-cards">{rejected.map(x => <DecisionCard key={x.id} x={x} minScore={p.minScore} trustWeight={p.trustWeight} queued={false} srcName={srcName} />)}</div>
        {d.earlier ? (
          <>
            <h3 className="sx-h3">Most recent ideas — earlier run #{d.earlier.run.id} ({d.earlier.run.kind}{d.earlier.run.dry_run ? ", dry run" : ""}) · {timeBoth(d.earlier.run.started_at)}</h3>
            {d.earlier.run.macroNote ? <p className="sx-note"><b>Macro backdrop then:</b> {d.earlier.run.macroNote}</p> : null}
            <div className="sx-cards">{d.earlier.decisions.map(x => <DecisionCard key={x.id} x={x} minScore={p.minScore} trustWeight={p.trustWeight} queued={pendingSyms.has(x.symbol)} srcName={srcName} />)}</div>
          </>
        ) : null}
      </Panel>

      <Panel title="Open positions & exits" sub={`Every position must be sold by its deadline (max ${p.maxHoldTradingDays} trading days), or earlier on stop-loss / take-profit.`} flush>
        {d.positions.length ? (
          <div className="scroll-x">
            <table className="tbl">
              <thead><tr><th>Stock</th><th>Status</th><th className="num">Qty</th><th className="num">Entry</th><th className="num">Stop / target</th><th>Sell by</th><th>Catalyst</th>{admin ? <th>Intervene</th> : null}</tr></thead>
              <tbody>
                {d.positions.map(t => (
                  <tr key={t.id}>
                    <td className="sym">{t.symbol}{p.blockedSymbols.includes(t.symbol) ? <span className="sub">blocked — sells at next exit run</span> : null}</td>
                    <td><Pill tone={t.status === "open" ? "info" : "warn"}>{t.status === "pending" ? "queued" : t.status}</Pill></td>
                    <td className="num">{t.qty}</td>
                    <td className="num">{price(t.entry_price)}</td>
                    <td className="num">{price(t.stop_price)} / {price(t.take_profit_price)}</td>
                    <td>{ymd(t.deadline_date)}</td>
                    <td className="sx-catalyst">{t.catalyst}<span className="sub">source: {srcName(t.source_key)}</span></td>
                    {admin ? (
                      <td>
                        {t.status === "open" ? (
                          <ActionForm action={closePositionAction} label="Close now" tone="danger" small pendingLabel="Selling…"
                            confirm={`Market-sell the whole ${t.symbol} position now? This cancels its stop/target orders and is logged publicly.`}>
                            <input type="hidden" name="tradeId" value={t.id} />
                          </ActionForm>
                        ) : <span className="muted small">entry not filled yet</span>}
                        {!live ? <span className="sub">dry run: close is disabled — block instead</span> : null}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <div className="sx-pad"><Empty>No open or queued positions.</Empty></div>}
      </Panel>

      {/* ---------------- How the strategy decides ---------------- */}
      <Panel title="How the strategy decides" sub="Live parameter values — these change only by email instruction from the investment head or a logged manual intervention.">
        <div className="cols cols-2">
          <ol className="sx-steps">
            <li><b>Read the news.</b> Every run pulls fresh items from {d.sources.filter(s => s.weight > 0).length} sources (SEC 8-Ks, newswires, Fed, Google Alerts){d.sources.some(s => s.weight === 0) ? `; muted: ${d.sources.filter(s => s.weight === 0).map(s => s.key).join(", ")}` : ""}.</li>
            <li><b>AI proposes ideas.</b> Gemini looks for specific company events likely to lift a stock within the holding window, cites the news, and gives a calibrated conviction (0–1).</li>
            <li><b>Decide on the news.</b> score = {Math.round(p.trustWeight * 100)}% source trust (0–2, rises as the source proves right) +{Math.round((1 - p.trustWeight) * 100)}% AI conviction (trust = learned trust × manual weight, 0–2, every source starts at 1). Ideas need <b>score of at least {p.minScore}</b>, so the news itself must convince; a source that has led us wrong needs stronger news.</li>
            <li><b>Hard checks.</b> Long-only, listed US stocks ≥ ${p.minPrice}, the cited news must name the company, not already held, not blocked, and must pass the standing instructions (compliance check fails closed).</li>
            <li><b>Size by score (tranches).</b> Best scores first: 0.75–0.84 buys one share, 0.85–0.99 buys $500, 1.00–1.14 buys $1,000, 1.15 and above buys 10% of the portfolio. Whole shares, never above {p.maxPositionPct}% per stock, keeping {p.minCashPct}% cash. At most {p.maxNewTradesPerRun} new trades per run and {p.maxOpenPositions} open.</li>
            <li><b>Protect &amp; exit.</b> Bracket order with stop-loss −{p.stopLossPct}% and take-profit +{p.takeProfitPct}%; sold by trading day {p.maxHoldTradingDays} at the latest.</li>
            <li><b>Learn.</b> After each exit, the cited source&apos;s learned trust moves with the trade&apos;s alpha vs SPY.</li>
          </ol>
          <dl className="dl sx-dl">
            <dt>Trading</dt><dd>{p.tradingPaused ? <Pill tone="warn">Paused</Pill> : <Pill tone="pos">Active</Pill>} {live ? "live paper orders" : `dry run until ${env.pilotStart()}`}</dd>
            <dt>Buy bar</dt><dd>at least {p.minScore} (trust {Math.round(p.trustWeight * 100)}% + conviction {Math.round((1 - p.trustWeight) * 100)}%)</dd>
            <dt>Tranches / max size</dt><dd>score 0.75+ one share · 0.85+ $500 · 1.00+ $1,000 · 1.15+ 10% of funds / {pct(p.maxPositionPct, 1)} of equity per stock</dd>
            <dt>Cash floor</dt><dd>{pct(p.minCashPct, 0)}</dd>
            <dt>New trades per run</dt><dd>{p.maxNewTradesPerRun}</dd>
            <dt>Max open positions</dt><dd>{p.maxOpenPositions}</dd>
            <dt>Stop / target</dt><dd>{signedPct(-p.stopLossPct, 1)} / {signedPct(p.takeProfitPct, 1)}</dd>
            <dt>Holding limit</dt><dd>{p.maxHoldTradingDays} trading days</dd>
            <dt>Blocked symbols</dt><dd>{p.blockedSymbols.join(", ") || "none"}</dd>
            <dt>Blocked sectors</dt><dd>{p.blockedSectors.join(", ") || "none"}</dd>
            <dt>Standing instructions</dt><dd>{d.rules.extra_instructions?.length ?? 0}</dd>
          </dl>
        </div>
      </Panel>

      {/* ---------------- Source weights ---------------- */}
      <Panel title="Source weights" sub="Learned trust comes from realised alpha. The manual weight (0–2) scales it; 0 mutes a source. Effective trust is what the score uses." flush>
        <div className="scroll-x">
          <table className="tbl">
            <thead><tr><th>Source</th><th className="num">Learned trust</th><th>Manual weight</th><th className="num">Effective trust</th><th className="num">Record</th></tr></thead>
            <tbody>
              {d.sources.map(s => (
                <tr key={s.key}>
                  <td><b>{s.name}</b><span className="sub">{s.key} · {s.kind}</span></td>
                  <td className="num">{score(s.learned)}</td>
                  <td>
                    {admin
                      ? <WeightControl action={setSourceWeightAction} sourceKey={s.key} weight={s.weight} learned={s.learned} />
                      : <span>{s.weight.toFixed(1)}{s.weight === 0 ? <> <Pill tone="warn">muted</Pill></> : s.weight !== 1 ? <> <Pill tone="accent">manual</Pill></> : null}</span>}
                  </td>
                  <td className="num"><ScoreBar value={s.effective} threshold={undefined} /></td>
                  <td className="num">{s.trades ? `${s.wins}/${s.trades} beat SPY` : "no trades yet"}{s.trades ? <span className="sub">cum. alpha {signedPct(s.cum_alpha)}</span> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      {/* ---------------- Interventions ---------------- */}
      <div id="interventions" />
      {admin ? <Controls d={d} live={live} /> : <Locked d={d} />}

      {/* ---------------- Intervention log ---------------- */}
      <Panel title="Intervention log" sub="Latest 20 manual changes made from this page. Each one is also listed in the next evening report." flush>
        {d.interventions.length ? (
          <div className="scroll-x">
            <table className="tbl">
              <thead><tr><th>When</th><th>Action</th><th>What changed</th></tr></thead>
              <tbody>{d.interventions.map(i => <LogRow key={i.id} i={i} />)}</tbody>
            </table>
          </div>
        ) : <div className="sx-pad"><Empty>No manual interventions so far — the pilot has run fully autonomously.</Empty></div>}
      </Panel>
    </>
  );
}

function insights(d: StrategyData, live: boolean, srcName: (k: string | null) => string): ReactNode[] {
  const out: ReactNode[] = [];
  const p = d.params;
  if (d.run) {
    const acc = d.decisions.filter(x => x.verdict !== "rejected").length;
    const rej = d.decisions.length - acc;
    out.push(
      <Insight key="run" icon="◎">
        The latest run read <b>{d.run.newsCount ?? "?"} news items</b>{d.decisions.length
          ? <> and the AI proposed <b>{d.decisions.length} idea{d.decisions.length === 1 ? "" : "s"}</b>: <b>{acc}</b> passed every check{d.run.dry_run && acc ? " (would buy — dry run)" : ""}, {rej} rejected.</>
          : <> and the AI proposed <b>no trades</b> — it judged nothing material enough (its reason is below).</>}
      </Insight>,
    );
  } else {
    out.push(<Insight key="run" icon="◎">No trading run has analysed news yet; recommendations appear after the next morning or midday run.</Insight>);
  }
  const nt = d.newsToday;
  out.push(
    <Insight key="news" icon="▤">
      News today: <b>{nt.fetched}</b> items fetched{nt.bySource.length ? <> ({nt.bySource.map(([k, c]) => `${srcName(k)} ${c}`).join(", ")})</> : null}; <b>{nt.unread}</b> not yet read by the AI.
    </Insight>,
  );
  if (d.run?.batches?.length) {
    out.push(
      <Insight key="batches" icon="▤">
        The latest run read its items in {d.run.batches.length} batch{d.run.batches.length === 1 ? "" : "es"}:{" "}
        {d.run.batches.map((b, i) => `batch ${i + 1} ${b.status === "read" ? `${b.candidates} idea${b.candidates === 1 ? "" : "s"}` : b.status}`).join("; ")}.
      </Insight>,
    );
  }
  const top = d.recent.buckets[0];
  if (top) {
    const total = d.recent.buckets.reduce((s, b) => s + b[1], 0);
    out.push(
      <Insight key="bind" tone="warn" icon="⛓">
        Binding constraint: most rejected ideas in the last {d.recent.runs} run{d.recent.runs === 1 ? "" : "s"} fail on the <b>{top[0]}</b>
        {top[0] === "score threshold" ? <> ({p.minScore})</> : null} — {top[1]} of {total} rejections.
      </Insight>,
    );
  } else if (d.recent.considered) {
    out.push(
      <Insight key="bind" icon="⛓">
        No idea was rejected by the risk rules in the last {d.recent.runs} run{d.recent.runs === 1 ? "" : "s"}; the binding constraint is the AI&apos;s own quality bar (it proposes few ideas).
      </Insight>,
    );
  }
  if (d.recent.topSource) {
    const s = d.sources.find(x => x.key === d.recent.topSource!.key);
    out.push(
      <Insight key="src" tone="info" icon="◉">
        <b>{srcName(d.recent.topSource.key)}</b> drives most recommendations ({d.recent.topSource.n} of {d.recent.topSource.of} recent ideas)
        {s ? <>, effective trust {score(s.effective)}{s.weight !== 1 ? ` (manual weight ${s.weight.toFixed(1)})` : ""}</> : null}.
      </Insight>,
    );
  }
  out.push(p.tradingPaused
    ? <Insight key="pause" tone="neg" icon="⏸"><b>Trading is paused.</b> No new positions are opened; exits (deadlines, stops, blocks) still run.</Insight>
    : <Insight key="pause" tone="pos" icon="▶">Trading is <b>active</b> {live ? "and placing live paper orders" : `in dry run until ${env.pilotStart()}`}{d.interventions.length ? `; ${d.interventions.length} manual intervention${d.interventions.length === 1 ? "" : "s"} logged` : "; no manual interventions so far"}.</Insight>);
  return out;
}

function DecisionCard({ x, minScore, trustWeight, queued, srcName }: { x: DecisionView; minScore: number; trustWeight: number; queued: boolean; srcName: (k: string | null) => string }) {
  const v = x.verdict === "bought" && queued ? { label: "Queued", tone: "warn" as const } : VERDICT[x.verdict];
  const reason = x.reason ?? "";
  const twPct = Math.round(trustWeight * 100);
  const cwPct = Math.round((1 - trustWeight) * 100);
  return (
    <article className={`sx-card ${x.verdict}`}>
      <div className="sx-card-head">
        <span className="sx-sym">{x.symbol}</span>
        <Pill tone={v.tone}>{v.label}</Pill>
        {x.verdict === "rejected" && x.bucket ? <Pill tone="warn" title={x.skip_reason ?? ""}>{x.bucket}</Pill> : null}
        <span className="sx-spacer" />
        <ScoreBar value={x.score} threshold={minScore} />
      </div>
      <div className="sx-break">
        {x.conviction !== null && x.source_trust !== null ? (
          <>{twPct}% trust {score(x.source_trust)}
            {x.learned !== null && x.weight !== null ? <> (learned {score(x.learned)} × weight {x.weight.toFixed(1)})</> : null}
            {" "}+ {cwPct}% conviction {score(x.conviction)}
            {" "}= <b>{score(x.score ?? x.source_trust * trustWeight + x.conviction * (1 - trustWeight))}</b> vs threshold {minScore}
            {x.source_key ? <> · source: {srcName(x.source_key)}</> : null}</>
        ) : <>conviction {score(x.conviction)} · not scored (failed an earlier check)</>}
      </div>
      {x.verdict === "rejected" && x.skip_reason ? (() => {
        const ex = explainSkipReason(x.skip_reason);
        return (
          <div className="sx-why">
            <b>Why the system passed — {ex.title}:</b> {ex.explanation}{" "}
            <span className="muted">({ex.raw})</span>
          </div>
        );
      })() : null}
      {reason.length > 420
        ? <details className="sx-reason"><summary>{reason.slice(0, 400)}… <span className="muted">(more)</span></summary>{reason}</details>
        : <p className="sx-reason">{reason}</p>}
      {x.news.length ? (
        <ul className="sx-news">
          {x.news.map(n => <li key={n.id}><a href={n.url} target="_blank" rel="noreferrer">{n.headline}</a> <span className="muted">· {n.source_key}</span></li>)}
        </ul>
      ) : null}
    </article>
  );
}

function Locked({ d }: { d: StrategyData }) {
  return (
    <Panel title="Interventions" sub="Anyone with this page can make these changes. Each one is logged publicly.">
      <div className="cols cols-2">
        <div>
          {adminConfigured() ? (
            <ActionForm action={unlockAction} label="Unlock controls" tone="primary" pendingLabel="Checking…">
              <div className="field">
                <label htmlFor="sx-pw">Admin password</label>
                <input id="sx-pw" className="input" type="password" name="password" autoComplete="current-password" required />
                <span className="hint">Unlocks this browser for 12 hours. Every change is logged and reported.</span>
              </div>
            </ActionForm>
          ) : <Notice kind="warn">No admin password is configured on the server, so controls are disabled.</Notice>}
        </div>
        <div>
          <h3 className="sx-h3">Standing instructions in force</h3>
          {d.rules.extra_instructions?.length
            ? <ul className="sx-list">{d.rules.extra_instructions.map((s, i) => <li key={i}>{s}</li>)}</ul>
            : <p className="muted small">None.</p>}
          <h3 className="sx-h3">Blocked symbols</h3>
          <p className="small">{d.params.blockedSymbols.join(", ") || <span className="muted">None.</span>}</p>
        </div>
      </div>
    </Panel>
  );
}

function Controls({ d, live }: { d: StrategyData; live: boolean }) {
  const p = d.params;
  return (
    <>
      <div className="cols cols-2 sx-gap">
        <Panel title="Trading switch" sub="Pausing stops new buys; exits keep running.">
          <p className="small">Trading is currently {p.tradingPaused ? <Pill tone="warn">paused</Pill> : <Pill tone="pos">active</Pill>}</p>
          <ActionForm action={setPausedAction} label={p.tradingPaused ? "Resume trading" : "Pause trading"} tone={p.tradingPaused ? "primary" : "danger"}
            confirm={p.tradingPaused ? "Resume autonomous trading?" : "Pause all new buys? This is logged publicly and reported tonight."}>
            <input type="hidden" name="paused" value={p.tradingPaused ? "0" : "1"} />
            <div className="field"><NoteField /></div>
          </ActionForm>
        </Panel>
        <Panel title="Run analysis now" sub={`Runs the full pipeline immediately (${live ? "LIVE — may place paper orders" : "dry run — no orders"}). Respects pause and all rules.`}>
          <RunNowForm action={runAnalysisAction} live={live} />
        </Panel>
      </div>

      <Panel title="Key parameters" sub="Bounded by the committee limits (max 10% per stock, max 3-day hold). Values outside the range are clamped.">
        <ActionForm action={setParamsAction} label="Save parameters" tone="primary" confirm="Save these parameter changes? They apply from the next run and are logged publicly.">
          <div className="sx-grid">
            {EDITABLE_PARAMS.map(k => {
              const [lo, hi] = paramBounds(k);
              return (
                <div className="field" key={k}>
                  <label htmlFor={`sx-${k}`}>{PARAM_LABEL[k]}</label>
                  <input id={`sx-${k}`} className="input" type="number" name={k} defaultValue={p[k]} min={lo} max={hi} step={paramStep(k)} />
                  <span className="hint">{k} · allowed {lo}–{hi}</span>
                </div>
              );
            })}
          </div>
          <div className="field"><NoteField /></div>
        </ActionForm>
      </Panel>

      <div className="cols cols-2 sx-gap">
        <Panel title="Blocked symbols" sub="The AI won't buy a blocked stock; if held, the exit routine sells it at its next run.">
          {p.blockedSymbols.length ? (
            <div className="sx-chips">
              {p.blockedSymbols.map(s => (
                <ActionForm key={s} action={blockSymbolAction} label={`Unblock ${s}`} small inline>
                  <input type="hidden" name="symbol" value={s} /><input type="hidden" name="mode" value="unblock" />
                </ActionForm>
              ))}
            </div>
          ) : <p className="muted small">No symbols blocked.</p>}
          <ActionForm action={blockSymbolAction} label="Block symbol" tone="danger">
            <input type="hidden" name="mode" value="block" />
            <div className="field"><label htmlFor="sx-sym">Ticker</label><input id="sx-sym" className="input" name="symbol" placeholder="e.g. TSLA" maxLength={8} required /></div>
            <div className="field"><NoteField /></div>
          </ActionForm>
        </Panel>

        <Panel title="Standing instructions" sub="Binding instructions fed to the analyst and the compliance check on every run.">
          {d.rules.extra_instructions?.length ? (
            <ul className="sx-list">
              {d.rules.extra_instructions.map((s, i) => (
                <li key={i}>
                  <span>{s}</span>
                  <ActionForm action={removeInstructionAction} label="Remove" small inline confirm="Remove this standing instruction?">
                    <input type="hidden" name="instruction" value={s} />
                  </ActionForm>
                </li>
              ))}
            </ul>
          ) : <p className="muted small">No standing instructions.</p>}
          <ActionForm action={addInstructionAction} label="Add instruction" tone="primary">
            <div className="field">
              <label htmlFor="sx-ins">New instruction</label>
              <textarea id="sx-ins" className="input" name="instruction" rows={3} maxLength={600} placeholder="e.g. Avoid biotech names awaiting FDA decisions this week." required />
              <span className="hint">Stamped “[manual, date]”. Max 600 characters.</span>
            </div>
            <div className="field"><NoteField /></div>
          </ActionForm>
        </Panel>
      </div>
    </>
  );
}

function LogRow({ i }: { i: InterventionView }) {
  const det = (i.detail || {}) as Record<string, any>;
  const lines: string[] = [
    ...(Array.isArray(det.applied) ? det.applied : []),
    ...(Array.isArray(det.added_instructions) ? det.added_instructions.map((x: string) => `Added: ${x}`) : []),
    ...(Array.isArray(det.removed_instructions) ? det.removed_instructions.map((x: string) => `Removed: ${x}`) : []),
    ...(Array.isArray(det.notes) ? det.notes : []),
  ];
  return (
    <tr>
      <td className="sx-when">{timeBoth(i.created_at)}<span className="sub">by {i.actor}</span></td>
      <td><Pill tone={i.action === "pause" || i.action === "close_position" || i.action === "block" ? "warn" : "accent"}>{ACTION_LABEL[i.action] ?? i.action}</Pill></td>
      <td>{det.summary ? <b>{String(det.summary)}</b> : null}{lines.map((l, k) => <span className="sub" key={k}>{l}</span>)}</td>
    </tr>
  );
}
