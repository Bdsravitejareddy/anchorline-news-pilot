import { q } from "../../lib/db";
import { safe } from "../../lib/metrics";
import { runWarningNote } from "../../lib/metrics-pages";
import { explainError, recentIncidentsWithStatus, type ResolvedIncident } from "../../lib/incidents";
import { Empty, PageHeader, Panel, Pill } from "../../components/ui";
import { timeBoth } from "../../components/format";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// What the system needs to run, checked without revealing any values.
const CHECKS: { label: string; ok: () => boolean; fix: string }[] = [
  { label: "Database (DATABASE_URL)", ok: () => !!process.env.DATABASE_URL, fix: "Add the Neon connection string as DATABASE_URL in Vercel and redeploy." },
  { label: "Alpaca paper keys", ok: () => !!(process.env.ALPACA_KEY_ID && process.env.ALPACA_SECRET_KEY), fix: "Add ALPACA_KEY_ID and ALPACA_SECRET_KEY (paper account) in Vercel and redeploy." },
  { label: "AI key (Gemini)", ok: () => !!(process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEYS), fix: "Add GEMINI_API_KEY in Vercel and redeploy." },
  { label: "Email (Gmail address + app password)", ok: () => !!(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD), fix: "Add GMAIL_USER and GMAIL_APP_PASSWORD in Vercel and redeploy." },
  { label: "Report recipients (REPORT_TO)", ok: () => !!process.env.REPORT_TO, fix: "Set REPORT_TO (comma-separated) in Vercel; without it reports go to the default course address only." },
  { label: "Scheduler secret (CRON_SECRET)", ok: () => !!process.env.CRON_SECRET, fix: "Set CRON_SECRET in Vercel so only the scheduler can start runs." },
];

type LastRun = { id: number; kind: string; status: string; started_at: string; error: string | null; log: unknown };

function Incident({ i }: { i: ResolvedIncident }) {
  return (
    <li style={{ marginBottom: 18, opacity: i.resolved ? 0.88 : 1 }}>
      <div style={{ marginBottom: 4 }}>
        {i.resolved
          ? <Pill tone="pos">✓ Resolved</Pill>
          : <Pill tone={i.severity === "critical" ? "neg" : "warn"}>{i.severity === "critical" ? "Needs attention" : "Warning"}</Pill>}{" "}
        <b>{i.title}</b>{i.count > 1 ? <span className="muted"> · {i.count} times</span> : null}
        <span className="muted small">
          {" "}· last {timeBoth(i.last_seen)}
          {i.resolved && i.resolvedAt ? ` · ✓ recovered ${timeBoth(i.resolvedAt)}` : ""}
          {i.notified_at ? " · alert emailed" : ""}
        </span>
      </div>
      {i.resolved ? (
        <div className="small" style={{ color: "var(--pos)", marginBottom: 4 }}>
          ✓ {i.resolvedNote ?? "Recovered automatically."}
        </div>
      ) : (
        <>
          <div className="small"><b>What happened.</b> {i.what}</div>
          <div className="small"><b>Why (root cause).</b> {i.root_cause}</div>
          <div className="small"><b>What to do.</b></div>
          <ol className="small" style={{ margin: "2px 0 4px 18px", padding: 0 }}>{i.next_steps.map((s, k) => <li key={k}>{s}</li>)}</ol>
        </>
      )}
      <details className="small muted"><summary>Technical detail · {i.where_}{i.run_id ? ` · run #${i.run_id}` : ""}</summary><code style={{ whiteSpace: "pre-wrap" }}>{i.detail}</code></details>
    </li>
  );
}

export default async function HealthPage() {
  const [inc, runs, backlog] = await Promise.all([
    safe(() => recentIncidentsWithStatus(72, 50)),
    safe(() => q<LastRun>(`SELECT DISTINCT ON (kind) id, kind, status, started_at, error, log FROM runs ORDER BY kind, started_at DESC`)),
    safe(() => q<{ unread: number; total24h: number }>(
      `SELECT count(*) FILTER (WHERE NOT analyzed)::int AS unread, count(*)::int AS total24h
         FROM news_items WHERE fetched_at > now() - interval '24 hours'`,
    )),
  ]);
  const checks = CHECKS.map(c => ({ ...c, pass: c.ok() }));
  const allIncidents = inc.data ?? [];
  const unresolvedCritical = allIncidents.filter(i => !i.resolved && i.severity === "critical");
  const unresolvedWarn = allIncidents.filter(i => !i.resolved && i.severity !== "critical");
  const resolvedCount = allIncidents.filter(i => i.resolved).length;
  const lastErr = (runs.data ?? []).filter(r => r.status === "error" || r.status === "timeout");
  const unreadNews = Number(backlog.data?.[0]?.unread ?? 0);
  const totalNews24h = Number(backlog.data?.[0]?.total24h ?? 0);
  const lastAnalysis = (runs.data ?? [])
    .filter(r => ["morning", "midday", "afternoon"].includes(r.kind) && r.status === "ok")
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at))[0] ?? null;
  return (
    <>
      <PageHeader title="System health"
        sub="Every error the system hits is recorded here in plain language: what happened, why, and what to do. Resolved alerts are automatically marked with ✓ Resolved." />
      <Panel title="Status">
        <p style={{ marginTop: 0 }}>
          {unresolvedCritical.length || checks.some(c => !c.pass)
            ? <><Pill tone="neg">Needs attention</Pill> {unresolvedCritical.length ? `${unresolvedCritical.length} active critical problem${unresolvedCritical.length > 1 ? "s" : ""}.` : ""} {checks.some(c => !c.pass) ? "Some configuration is missing." : ""}</>
            : unresolvedWarn.length
              ? <><Pill tone="warn">Working, with warnings</Pill> {unresolvedWarn.length} active warning{unresolvedWarn.length > 1 ? "s" : ""} below; none stop the pilot.</>
              : resolvedCount > 0
                ? <><Pill tone="pos">✓ Healthy</Pill> All {resolvedCount} recent alert{resolvedCount > 1 ? "s have" : " has"} been resolved.</>
                : <><Pill tone="pos">✓ Healthy</Pill> No errors in the last 72 hours.</>}
        </p>
        <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
          {checks.map(c => <li key={c.label}>{c.pass ? "✓" : "✗"} {c.label}{c.pass ? "" : <span className="muted"> — {c.fix}</span>}</li>)}
          <li>News backlog (last 24h): <b>{unreadNews}</b> unread of {totalNews24h} fetched {unreadNews > 100 ? <Pill tone="warn">waiting for next run</Pill> : <Pill tone="pos">caught up</Pill>}</li>
          <li>Last successful analysis run: {lastAnalysis ? <><b>{lastAnalysis.kind}</b> · {timeBoth(lastAnalysis.started_at)}</> : <span className="muted">none yet</span>}</li>
        </ul>
      </Panel>
      <div style={{ height: 16 }} />
      <Panel title="Last run of each kind">
        {!runs.data?.length ? <Empty error={runs.error}>No runs yet.</Empty> : (
          <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
            {runs.data.map(r => {
              const e = r.error ? explainError(r.error, `${r.kind} run`) : null;
              const warn = r.status === "ok" ? runWarningNote(r.log) : null;
              return (
                <li key={r.kind}>
                  <b>{r.kind}</b> (run #{r.id}):{" "}
                  {r.status === "error" || r.status === "timeout"
                    ? <Pill tone="neg">{r.status}</Pill>
                    : warn
                      ? <Pill tone="warn">Completed with warnings</Pill>
                      : <Pill tone="pos">{r.status}</Pill>}{" "}
                  {timeBoth(r.started_at)}
                  {warn ? <> — <b>{warn}</b>.</> : null}
                  {e ? <> — {e.title}. {e.rootCause}</> : null}
                </li>
              );
            })}
          </ul>
        )}
        {lastErr.length ? <p className="small muted" style={{ marginBottom: 0 }}>A run marked error had at least one failed step; the other steps still ran. Details are in the problems below and on the Activity page.</p> : null}
      </Panel>
      <div style={{ height: 16 }} />
      <Panel title="Problems in the last 72 hours">
        {!inc.data?.length ? <Empty error={inc.error}>No problems recorded. Errors will appear here with an explanation and suggested steps.</Empty>
          : <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>{inc.data.map(i => <Incident key={i.id} i={i} />)}</ul>}
      </Panel>
    </>
  );
}
