import Link from "next/link";
import type { ReactNode } from "react";
import { PageHeader, Panel, Insight, Insights, Pill, Empty, tradeStatusTone } from "../../components/ui";
import { safe, getEmails, type EmailRow } from "../../lib/metrics";
import { getRunsDetailed, getChanges, runWarningNote, type RunDetail, type ChangeRow } from "../../lib/metrics-pages";
import { timeNY, timeIST, dayIST } from "../../components/format";

export const dynamic = "force-dynamic";

const TABS = [
  { key: "runs", label: "Automated runs" }, { key: "emails", label: "Emails" }, { key: "changes", label: "Rule changes" },
] as const;
type Tab = (typeof TABS)[number]["key"];

const KIND_LABEL: Record<string, string> = {
  morning: "Morning trading run", midday: "Midday trading run", afternoon: "Afternoon trading run", exit: "Exit check", inbox: "Inbox check", report: "Daily report",
  midday_report: "Midday update email", eod_report: "End-of-day report email",
};
const CLASS_TONE: Record<string, "pos" | "neg" | "warn" | "info" | "accent" | "muted" | ""> = {
  rule_change: "accent", question: "info", unauthorized: "neg", report: "pos", digest: "pos", ack: "muted", other: "",
};

export default async function ActivityPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const tab: Tab = (TABS.some(t => t.key === sp.tab) ? sp.tab : "runs") as Tab;

  const [runs, emails, changes] = await Promise.all([safe(() => getRunsDetailed(80)), safe(() => getEmails(100)), safe(() => getChanges(100))]);
  const r = runs.data ?? [], e = emails.data ?? [], c = changes.data?.rows ?? [];

  const ins: { tone: "pos" | "neg" | "warn" | "info" | ""; text: ReactNode }[] = [];
  const dayAgo = Date.now() - 864e5;
  const recent = r.filter(x => x.started_at && Date.parse(x.started_at) > dayAgo);
  const failed = recent.filter(x => x.status === "error" || x.status === "timeout").length;
  const withWarnings = recent.filter(x => x.status === "ok" && Boolean(runWarningNote(x.log))).length;
  const clean = Math.max(0, recent.length - failed - withWarnings);
  if (r.length) {
    const last = r[0];
    ins.push({ tone: last.status === "error" || last.status === "timeout" ? "neg" : last.status === "running" ? "warn" : "pos", text: <>Last run: <b>{KIND_LABEL[last.kind] ?? last.kind}</b> at {timeIST(last.started_at)} — {last.status === "ok" ? "completed fine" : last.status}{last.dry_run ? " (dry run)" : ""}.</> });
    ins.push({ tone: failed ? "neg" : withWarnings ? "warn" : "pos", text: <>Last 24h: <b>{clean}</b> completed cleanly, <b>{withWarnings}</b> completed with warnings/partial errors, <b>{failed}</b> failed.</> });
  } else {
    ins.push({ tone: "info", text: <>No automated runs recorded yet.</> });
  }
  const inbound = e.filter(x => x.direction === "in");
  const outbound = e.filter(x => x.direction === "out");
  ins.push({ tone: "", text: <><b>{inbound.length}</b> relevant email{inbound.length === 1 ? "" : "s"} received, <b>{outbound.length}</b> sent; <b>{c.length}</b> rule change{c.length === 1 ? "" : "s"} or intervention{c.length === 1 ? "" : "s"} logged.</> });

  const count: Record<Tab, number> = { runs: r.length, emails: e.length, changes: c.length };
  return (
    <>
      <PageHeader title="Activity" sub="Everything the system did on its own: scheduled runs, emails in and out, and every change to the trading rules." />
      <Insights>{ins.map((x, i) => <Insight key={i} tone={x.tone}>{x.text}</Insight>)}</Insights>
      <div className="toolbar">
        <nav className="seg" aria-label="Activity sections">
          {TABS.map(t => (
            <Link key={t.key} href={`/activity?tab=${t.key}`} className={tab === t.key ? "on" : ""} aria-current={tab === t.key ? "page" : undefined}>
              {t.label}<span className="seg-count">{count[t.key]}</span>
            </Link>
          ))}
        </nav>
      </div>
      {tab === "runs" ? <Runs runs={r} error={runs.error} /> : tab === "emails" ? <Emails emails={e} error={emails.error} /> : <Changes rows={c} error={changes.error} />}
    </>
  );
}

const dur = (s: number | null) => (s === null ? "—" : s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`);

function Runs({ runs, error }: { runs: RunDetail[]; error: string | null }) {
  if (error) return <Empty error={error}>Run history is not available right now.</Empty>;
  if (!runs.length) return <Panel><Empty>No runs yet — the scheduler starts runs each trading morning, midday and before the close.</Empty></Panel>;
  // group by IST day
  const groups: { day: string; runs: RunDetail[] }[] = [];
  for (const r of runs) {
    const d = dayIST(r.started_at);
    const g = groups[groups.length - 1];
    if (g && g.day === d) g.runs.push(r); else groups.push({ day: d, runs: [r] });
  }
  return (
    <>
      {groups.map(g => (
        <Panel key={g.day} title={g.day} sub={`${g.runs.length} run${g.runs.length === 1 ? "" : "s"} · India time`}>
          <ol className="timeline pa-runs">
            {g.runs.map(r => {
              const warn = r.status === "ok" ? runWarningNote(r.log) : null;
              return (
              <li key={r.id} className={`pa-run ${warn ? "warn" : r.status}`}>
                <div className="pa-run-head">
                  <b>{KIND_LABEL[r.kind] ?? r.kind}</b>
                  {warn ? <Pill tone="warn">Completed with warnings</Pill> : <Pill tone={tradeStatusTone(r.status)}>{r.status}</Pill>}
                  {warn ? <span className="small muted">{warn}</span> : null}
                  <Pill tone={r.dry_run ? "warn" : "accent"}>{r.dry_run ? "dry run" : "live"}</Pill>
                  <span className="muted small">#{r.id} · {dur(r.durationSec)}</span>
                </div>
                <div className="when">{timeIST(r.started_at)} · {timeNY(r.started_at)}</div>
                {r.outcomes.length ? (
                  <ul className="pa-outcomes">
                    {r.outcomes.map((o, i) => <li key={i} className={o.tone}>{o.text}</li>)}
                  </ul>
                ) : <div className="muted small">No notable events.</div>}
                {r.log.length ? (
                  <details className="pa-details">
                    <summary>Full log ({r.log.length} line{r.log.length === 1 ? "" : "s"})</summary>
                    <pre className="pa-pre">{r.log.map(l => `${l.t ? l.t.slice(11, 19) : ""}  ${l.msg ?? ""}${l.data !== undefined && l.data !== null && !(Array.isArray(l.data) && !l.data.length) ? `\n          ${JSON.stringify(l.data).slice(0, 600)}` : ""}`).join("\n")}{r.error ? `\n\nERROR: ${r.error}` : ""}</pre>
                  </details>
                ) : null}
              </li>
              );
            })}
          </ol>
        </Panel>
      ))}
    </>
  );
}

function Emails({ emails, error }: { emails: EmailRow[]; error: string | null }) {
  if (error) return <Empty error={error}>Email log is not available right now.</Empty>;
  if (!emails.length) return <Panel><Empty>No relevant emails yet. Unrelated mail in the inbox is ignored and not shown here.</Empty></Panel>;
  return (
    <Panel flush>
      <ul className="pa-mail">
        {emails.map(m => (
          <li key={m.id}>
            <div className="pa-mail-head">
              <Pill tone={m.direction === "in" ? "info" : "accent"}>{m.direction === "in" ? "↓ received" : "↑ sent"}</Pill>
              {m.classification ? <Pill tone={CLASS_TONE[m.classification] ?? ""}>{m.classification.replace(/_/g, " ")}</Pill> : null}
              {m.direction === "in" && m.authenticated !== null ? (
                <Pill tone={m.authenticated ? "pos" : "neg"} title="Authorised sender with DKIM/SPF pass">{m.authenticated ? "✓ verified sender" : "✗ not verified"}</Pill>
              ) : null}
              <span className="muted small pa-push">{timeIST(m.received_at)} · {timeNY(m.received_at)}</span>
            </div>
            <div className="pa-mail-subj">{m.subject || <span className="muted">(no subject)</span>}</div>
            <div className="muted small">{m.direction === "in" ? <>From {m.from_addr ?? "—"}</> : <>To {m.to_addr ?? "—"}</>}</div>
            {m.action_taken ? <div className="pa-action"><b>Action taken:</b> {m.action_taken}</div> : null}
            {m.body ? (
              <details className="pa-details">
                <summary>Show message</summary>
                <pre className="pa-pre pa-body">{m.body.slice(0, 8000)}</pre>
              </details>
            ) : null}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

const show = (v: unknown) => (v === undefined ? "—" : typeof v === "string" ? v : JSON.stringify(v));

function Changes({ rows, error }: { rows: ChangeRow[]; error: string | null }) {
  if (error) return <Empty error={error}>Change history is not available right now.</Empty>;
  if (!rows.length) return <Panel><Empty>No rule changes or interventions yet. Changes arrive by email from the investment head or from the Strategy page, and every one is logged here.</Empty></Panel>;
  return (
    <Panel>
      <ol className="timeline">
        {rows.map(c => (
          <li key={c.key}>
            <div className="pa-run-head">
              <Pill tone={c.kind === "rule_change" ? "accent" : "warn"}>{c.kind === "rule_change" ? "rule change" : "intervention"}</Pill>
              <b className="pa-cap">{c.title}</b>
            </div>
            <div className="when">{timeIST(c.at)} · {timeNY(c.at)}{c.actor ? ` · ${c.actor}` : ""}{c.emailId ? <> · <Link href="/activity?tab=emails">email #{c.emailId}</Link></> : null}</div>
            {c.diff.length ? (
              <table className="tbl pa-diff">
                <thead><tr><th>Setting</th><th>Before</th><th>After</th></tr></thead>
                <tbody>
                  {c.diff.map(d => (
                    <tr key={d.field}><td><code>{d.field}</code></td><td className="pa-before">{show(d.before)}</td><td className="pa-after">{show(d.after)}</td></tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            {c.detail !== null && c.detail !== undefined && !(typeof c.detail === "object" && !Object.keys(c.detail as object).length) ? (
              <details className="pa-details"><summary>Details</summary><pre className="pa-pre">{typeof c.detail === "string" ? c.detail : JSON.stringify(c.detail, null, 2)}</pre></details>
            ) : null}
          </li>
        ))}
      </ol>
    </Panel>
  );
}
