import {
  getDailyCosts, getDecisions, getEmails, getEquitySeries, getOverview, getRuleChanges, getRules, getRuns, getSources,
  getTrades, getTrustHistory, safe, STARTING_CAPITAL, TARGET_TRADES,
} from "../../lib/metrics";
import EquityChart from "../../components/EquityChart";
import NewsLinks from "../../components/NewsLinks";
import { Badge, Empty, Notice, Section, Stat, TableWrap, statusKind } from "../../components/ui";
import {
  decimal, exitLabel, integer, money, moneyPrecise, pct, price, score, signedMoney, signedPct, timeBoth, timeIST, timeNY, tone, ymd,
} from "../../components/format";
import { statusLine } from "../../components/status";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const RULE_LABELS: Record<string, string> = {
  maxPositionPct: "Max position (% of equity)", targetPositionPct: "Target position (% of equity)", minCashPct: "Minimum cash (%)",
  maxOpenPositions: "Max open positions", maxHoldTradingDays: "Max holding period (trading days)", stopLossPct: "Stop-loss (%)",
  takeProfitPct: "Take-profit (%)", minScore: "Min score (conviction × trust)", maxNewTradesPerRun: "Max new trades per run",
  allowShort: "Short selling allowed", minPrice: "Min share price ($)", blockedSymbols: "Blocked symbols", blockedSectors: "Blocked sectors",
  tradingPaused: "Trading paused",
};
const ruleValue = (v: unknown) =>
  Array.isArray(v) ? (v.length ? v.join(", ") : "none") : typeof v === "boolean" ? (v ? "yes" : "no") : String(v);

export default async function KarthikPage() {
  const trades = await safe(() => getTrades());
  const [ov, series, decisions, sources, trust, rules, changes, emails, runs, costs] = await Promise.all([
    safe(() => getOverview(trades.data)), safe(() => getEquitySeries()), safe(() => getDecisions()), safe(() => getSources()),
    safe(() => getTrustHistory()), safe(() => getRules()), safe(() => getRuleChanges()), safe(() => getEmails()), safe(() => getRuns()),
    safe(() => getDailyCosts()),
  ]);
  const o = ov.data, s = o?.stats ?? null;
  const skipped = (decisions.data ?? []).filter(d => d.action !== "buy");
  const totalCost = (costs.data ?? []).reduce((a, c) => a + c.cost_usd, 0);
  const totalTokens = (costs.data ?? []).reduce((a, c) => a + c.input_tokens + c.output_tokens, 0);

  return (
    <>
      <div className="page-head">
        <h1>Investment head — full picture</h1>
        <p>For Karthik: every trade and its evidence, what the AI considered and passed on, how it rates its sources, the rules in force, and what the system costs to run.</p>
        <div className="status-line">{statusLine(o)}</div>
      </div>

      <nav className="toc" aria-label="Sections">
        {[["trades", "Trades"], ["skipped", "Skipped ideas"], ["sources", "Source trust"], ["rules", "Rules"], ["email", "Email log"], ["runs", "Run log"], ["costs", "Running cost"]].map(([id, l]) => (
          <a key={id} href={`#${id}`}>{l}</a>
        ))}
      </nav>

      {o?.warnings.length ? <Notice kind="warn">{o.warnings.join(" · ")}</Notice> : null}

      <div className="grid stats">
        <Stat label="Equity" value={money(o?.equity)} sub={o?.equitySource === "snapshot" ? "from last snapshot" : o?.equitySource === "alpaca" ? "live from Alpaca" : undefined} />
        <Stat label="Total return" value={signedPct(o?.totalReturnPct)} tone={tone(o?.totalReturnPct)} sub={signedMoney(o?.pnl)} />
        <Stat label="Alpha vs SPY" value={signedPct(o?.alphaPct)} tone={tone(o?.alphaPct)} sub={`SPY ${signedPct(o?.spyReturnPct)}`} />
        <Stat label="Closed / target" value={s ? `${s.closed} / ${TARGET_TRADES}` : "—"} sub={s ? `${s.open} open · ${s.pending} pending · ${s.cancelled} cancelled` : undefined} />
        <Stat label="Win rate" value={s?.winRate != null ? pct(s.winRate * 100, 0) : "—"} sub={s?.avgAlpha != null ? `avg alpha/trade ${signedPct(s.avgAlpha)}` : undefined} />
        <Stat label="Cash" value={pct(o?.cashPct, 1)} sub={money(o?.cash)} />
      </div>

      <Section title="Equity curve" intro="Portfolio value vs the same starting money held in SPY (when SPY prices are recorded).">
        {series.data ? (
          <>
            <EquityChart points={series.data.points} baseline={STARTING_CAPITAL} />
            {series.data.note ? <p className="muted small">{series.data.note}</p> : null}
          </>
        ) : <Empty error={series.error} />}
      </Section>

      <Section id="trades" title="Trades" intro="Every order the system placed: catalyst, written reason, source news, entry/exit, P&L, alpha vs SPY over the same holding period, exit reason, and the AI's post-trade lesson.">
        {!trades.data?.length ? (
          <Empty error={trades.error}>{trades.error ? "Trade log not available yet." : "No trades yet."}</Empty>
        ) : (
          <TableWrap>
            <table>
              <thead><tr>
                <th>#</th><th>Symbol</th><th>Status</th><th>Catalyst · reason · news</th><th className="num">Qty</th><th className="num">Entry</th><th className="num">Exit</th>
                <th className="num">P&amp;L</th><th className="num">Return</th><th className="num">SPY</th><th className="num">Alpha</th><th>Exit reason</th><th>Signal</th><th>Lesson</th>
              </tr></thead>
              <tbody>
                {trades.data.map(t => (
                  <tr key={t.id}>
                    <td className="nowrap muted">{t.id}</td>
                    <td className="nowrap"><strong>{t.symbol}</strong></td>
                    <td><Badge kind={statusKind(t.status)}>{t.status}</Badge></td>
                    <td className="wide">
                      <strong>{t.catalyst}</strong>
                      <span className="sub">{t.reason}</span>
                      <NewsLinks news={t.news} />
                    </td>
                    <td className="num">{integer(t.qty)}</td>
                    <td className="num">{price(t.entry_price)}<span className="sub">{timeNY(t.entry_at ?? t.created_at)}</span><span className="sub">{timeIST(t.entry_at ?? t.created_at)}</span></td>
                    <td className="num">{price(t.exit_price)}<span className="sub">{t.exit_at ? timeNY(t.exit_at) : t.deadline_date ? `by ${ymd(t.deadline_date)}` : ""}</span><span className="sub">{t.exit_at ? timeIST(t.exit_at) : `SL ${price(t.stop_price)} · TP ${price(t.take_profit_price)}`}</span></td>
                    <td className={`num ${tone(t.pnl)}`}>{signedMoney(t.pnl, true)}</td>
                    <td className={`num ${tone(t.return_pct)}`}>{signedPct(t.return_pct)}</td>
                    <td className="num">{signedPct(t.spy_return_pct)}</td>
                    <td className={`num ${tone(t.alpha_pct)}`}>{signedPct(t.alpha_pct)}</td>
                    <td>{t.exit_reason ? exitLabel(t.exit_reason) : "—"}</td>
                    <td className="nowrap small">conv {score(t.conviction)}<span className="sub">trust {score(t.source_trust)}</span><span className="sub">{t.source_key ?? ""}</span></td>
                    <td className="wide small">{t.lesson ?? <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section id="skipped" title="Ideas considered and skipped" intro="Candidates the AI evaluated but did not buy, with the reason. Score = conviction × source trust.">
        {!skipped.length ? (
          <Empty error={decisions.error}>{decisions.error ? "Decision log not available yet." : "No skipped candidates recorded yet."}</Empty>
        ) : (
          <TableWrap>
            <table>
              <thead><tr><th>When</th><th>Symbol</th><th className="num">Conviction</th><th className="num">Trust</th><th className="num">Score</th><th>Why skipped</th><th>AI reasoning · news</th><th>Run</th></tr></thead>
              <tbody>
                {skipped.map(d => (
                  <tr key={d.id}>
                    <td className="nowrap small">{timeNY(d.created_at)}<span className="sub">{timeIST(d.created_at)}</span></td>
                    <td><strong>{d.symbol}</strong></td>
                    <td className="num">{score(d.conviction)}</td>
                    <td className="num">{score(d.source_trust)}</td>
                    <td className="num">{score(d.score)}</td>
                    <td className="wide">{d.skip_reason ?? "—"}</td>
                    <td className="wide small">{d.reason ?? ""}<NewsLinks news={d.news} /></td>
                    <td className="muted">{d.run_id ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section id="sources" title="Source trust" intro="Trust (0–1) is learned: after each closed trade it moves up or down with the trade's alpha vs SPY.">
        {!sources.data?.length ? <Empty error={sources.error} /> : (
          <TableWrap>
            <table>
              <thead><tr><th>Source</th><th>Kind</th><th className="num">Trust</th><th className="num">Trades</th><th className="num">Wins</th><th className="num">Cum. alpha</th><th>Updated</th></tr></thead>
              <tbody>
                {sources.data.map(src => (
                  <tr key={src.key}>
                    <td>{src.name}<span className="sub mono">{src.key}</span></td>
                    <td>{src.kind.replace(/_/g, " ")}</td>
                    <td className="num"><strong>{score(src.trust)}</strong></td>
                    <td className="num">{integer(src.trades)}</td>
                    <td className="num">{integer(src.wins)}</td>
                    <td className={`num ${tone(src.cum_alpha)}`}>{signedPct(src.cum_alpha)}</td>
                    <td className="nowrap small">{timeBoth(src.updated_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        <h3>Trust history</h3>
        {!trust.data?.length ? <Empty error={trust.error}>No trust updates yet — they happen as trades close.</Empty> : (
          <TableWrap>
            <table>
              <thead><tr><th>When</th><th>Source</th><th>Trade</th><th className="num">Old</th><th className="num">New</th><th className="num">Change</th><th className="num">Trade alpha</th></tr></thead>
              <tbody>
                {trust.data.map(h => {
                  const d = h.old_trust !== null && h.new_trust !== null ? h.new_trust - h.old_trust : null;
                  return (
                    <tr key={h.id}>
                      <td className="nowrap small">{timeBoth(h.created_at)}</td>
                      <td className="mono">{h.source_key}</td>
                      <td>{h.trade_id ? `#${h.trade_id}` : "—"}</td>
                      <td className="num">{score(h.old_trust)}</td>
                      <td className="num">{score(h.new_trust)}</td>
                      <td className={`num ${tone(d)}`}>{d !== null ? `${d >= 0 ? "+" : "−"}${Math.abs(d).toFixed(3)}` : "—"}</td>
                      <td className={`num ${tone(h.alpha)}`}>{signedPct(h.alpha)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section id="rules" title="Rules in force" intro="Change them by emailing the system from an authorised address; every change is logged below.">
        {!rules.data ? <Empty error={rules.error}>Rules not available yet.</Empty> : (
          <div className="grid two">
            <div>
              <dl className="kv">
                {Object.entries(rules.data.params).map(([k, v]) => (
                  <div key={k} style={{ display: "contents" }}><dt>{RULE_LABELS[k] ?? k}</dt><dd>{ruleValue(v)}</dd></div>
                ))}
              </dl>
              <p className="muted small">Last updated {timeBoth(String(rules.data.updated_at))}</p>
            </div>
            <div>
              <h3 style={{ marginTop: 0 }}>Extra instructions to the AI</h3>
              {rules.data.extra_instructions.length ? (
                <ul className="plain">{rules.data.extra_instructions.map((x, i) => <li key={i}>{x}</li>)}</ul>
              ) : <p className="muted">None.</p>}
            </div>
          </div>
        )}
        <h3>Rule change log</h3>
        {!changes.data?.length ? <Empty error={changes.error}>No rule changes yet.</Empty> : (
          <TableWrap>
            <table>
              <thead><tr><th>When</th><th>Summary</th><th>From email</th><th>Before → after</th></tr></thead>
              <tbody>
                {changes.data.map(c => (
                  <tr key={c.id}>
                    <td className="nowrap small">{timeBoth(c.created_at)}</td>
                    <td className="wide">{c.summary}</td>
                    <td>{c.email_id ? `#${c.email_id}` : "—"}</td>
                    <td>
                      <details><summary>show diff</summary>
                        <pre className="json">{JSON.stringify(c.before, null, 1)}</pre>
                        <pre className="json">{JSON.stringify(c.after, null, 1)}</pre>
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section id="email" title="Email log" intro="Inbound instructions (checked for an authorised sender and DKIM/SPF) and outbound reports/acknowledgements.">
        {!emails.data?.length ? <Empty error={emails.error}>No emails yet.</Empty> : (
          <TableWrap>
            <table>
              <thead><tr><th>When</th><th>Dir</th><th>From → To</th><th>Subject</th><th>Auth</th><th>Class</th><th>Action taken</th></tr></thead>
              <tbody>
                {emails.data.map(e => (
                  <tr key={e.id}>
                    <td className="nowrap small">{timeNY(e.received_at)}<span className="sub">{timeIST(e.received_at)}</span></td>
                    <td><Badge kind={e.direction === "in" ? "blue" : "gray"}>{e.direction}</Badge></td>
                    <td className="small">{e.from_addr ?? "—"}<span className="sub">→ {e.to_addr ?? "—"}</span></td>
                    <td className="wide">
                      {e.subject ?? "(no subject)"}
                      {e.body ? <details><summary>body</summary><pre className="json">{e.body.slice(0, 4000)}</pre></details> : null}
                    </td>
                    <td>{e.direction === "in" ? (e.authenticated ? <Badge kind="green">yes</Badge> : e.authenticated === false ? <Badge kind="red">no</Badge> : "—") : ""}</td>
                    <td>{e.classification ?? "—"}</td>
                    <td className="small">{e.action_taken ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section id="runs" title="Run log" intro="Each scheduled job: morning / midday / exit trading runs, inbox checks and the daily report.">
        {!runs.data?.length ? <Empty error={runs.error}>No runs yet.</Empty> : (
          <TableWrap>
            <table>
              <thead><tr><th>#</th><th>Kind</th><th>Started</th><th className="num">Duration</th><th>Status</th><th>Mode</th><th>Last log line / error</th></tr></thead>
              <tbody>
                {runs.data.map(r => {
                  const dur = r.started_at && r.finished_at ? (new Date(r.finished_at).getTime() - new Date(r.started_at).getTime()) / 1000 : null;
                  return (
                    <tr key={r.id}>
                      <td className="muted">{r.id}</td>
                      <td>{r.kind}</td>
                      <td className="nowrap small">{timeNY(r.started_at)}<span className="sub">{timeIST(r.started_at)}</span></td>
                      <td className="num">{dur !== null ? `${decimal(dur)}s` : "—"}</td>
                      <td><Badge kind={statusKind(r.status)}>{r.status}</Badge></td>
                      <td>{r.dry_run ? <Badge kind="amber">dry run</Badge> : <Badge kind="blue">live</Badge>}</td>
                      <td className="wide small">
                        {r.error ? <span className="neg">{r.error.split("\n")[0].slice(0, 300)}</span> : r.last_msg ?? ""}
                        <span className="sub">{r.log_count} log entries</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section id="costs" title="Cost of running the system" intro="AI model usage per New York calendar day. Hosting (Vercel) and database (Neon) run on free tiers: $0. Alpaca paper trading and the news/filing feeds are free.">
        {!costs.data?.length ? <Empty error={costs.error}>No AI usage recorded yet.</Empty> : (
          <TableWrap>
            <table>
              <thead><tr><th>Date (NY)</th><th className="num">AI calls</th><th className="num">Input tokens</th><th className="num">Output tokens</th><th className="num">AI cost</th><th className="num">Hosting + DB</th><th className="num">Total</th><th>Models</th></tr></thead>
              <tbody>
                {costs.data.map(c => (
                  <tr key={c.date}>
                    <td className="nowrap">{ymd(c.date)}</td>
                    <td className="num">{integer(c.calls)}</td>
                    <td className="num">{integer(c.input_tokens)}</td>
                    <td className="num">{integer(c.output_tokens)}</td>
                    <td className="num">{moneyPrecise(c.cost_usd)}</td>
                    <td className="num">{money(0, true)}</td>
                    <td className="num"><strong>{moneyPrecise(c.cost_usd)}</strong></td>
                    <td className="small mono">{c.models}</td>
                  </tr>
                ))}
                <tr>
                  <td><strong>All days</strong></td><td /><td className="num" colSpan={2}>{integer(totalTokens)} tokens</td>
                  <td className="num"><strong>{moneyPrecise(totalCost)}</strong></td><td className="num">{money(0, true)}</td>
                  <td className="num"><strong>{moneyPrecise(totalCost)}</strong></td><td />
                </tr>
              </tbody>
            </table>
          </TableWrap>
        )}
        <p className="muted small">Vercel (Hobby) and Neon (Free) are on free tiers = $0/day.</p>
      </Section>
    </>
  );
}
