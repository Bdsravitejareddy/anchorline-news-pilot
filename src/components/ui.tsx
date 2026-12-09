import type { ReactNode } from "react";

/* ---------- v2 primitives (use these in new pages) ---------- */

export function PageHeader({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="ph">
      <div>
        <h1>{title}</h1>
        {sub ? <div className="ph-sub">{sub}</div> : null}
      </div>
      {actions ? <div className="ph-actions">{actions}</div> : null}
    </div>
  );
}

export function Panel({ title, sub, action, flush, children, id }: { title?: string; sub?: ReactNode; action?: ReactNode; flush?: boolean; children: ReactNode; id?: string }) {
  return (
    <section className={`panel${flush ? " flush" : ""}`} id={id}>
      {title || action ? (
        <div className="panel-head">
          <div>
            {title ? <h2>{title}</h2> : null}
            {sub ? <div className="panel-sub">{sub}</div> : null}
          </div>
          {action}
        </div>
      ) : null}
      {children}
    </section>
  );
}

type Tone = "pos" | "neg" | "warn" | "info" | "accent" | "muted" | "";

/** Headline number. `meter` (0..100) draws a progress bar, e.g. trades completed vs target. */
export function Kpi({ label, value, foot, tone, meter, meterTone, hint }: {
  label: string; value: ReactNode; foot?: ReactNode; tone?: Tone; meter?: number | null; meterTone?: "warn" | "neg"; hint?: string;
}) {
  return (
    <div className="kpi" title={hint}>
      <div className="kpi-label"><span>{label}</span></div>
      <div className={`kpi-value ${tone ?? ""}`}>{value}</div>
      {typeof meter === "number" ? (
        <div className={`meter ${meterTone ?? ""}`}><span style={{ width: `${Math.max(0, Math.min(100, meter))}%` }} /></div>
      ) : null}
      {foot ? <div className="kpi-foot">{foot}</div> : null}
    </div>
  );
}
export function Kpis({ children }: { children: ReactNode }) {
  return <div className="kpis">{children}</div>;
}

/** Signed delta text coloured by sign; pass the already-formatted string and the raw number. */
export function Delta({ n, children }: { n: number | null | undefined; children: ReactNode }) {
  const t = typeof n === "number" ? (n > 0 ? "pos" : n < 0 ? "neg" : "") : "";
  return <span className={`delta ${t}`}>{children}</span>;
}

/** One plain-language insight sentence. */
export function Insight({ tone = "", icon, children }: { tone?: Tone; icon?: string; children: ReactNode }) {
  return (
    <div className={`insight ${tone}`}>
      {icon ? <span className="ins-ico" aria-hidden>{icon}</span> : null}
      <div>{children}</div>
    </div>
  );
}
export function Insights({ children }: { children: ReactNode }) {
  return <div className="insights">{children}</div>;
}

export function Pill({ tone = "", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return <span className={`pill ${tone}`} title={title}>{children}</span>;
}

/** Score bar: value 0..1 with an optional threshold marker (e.g. minScore). */
export function ScoreBar({ value, threshold }: { value: number | null | undefined; threshold?: number }) {
  const v = typeof value === "number" ? Math.max(0, Math.min(1, value)) : null;
  return (
    <span className="scorebar">
      <span className="track">
        {v !== null ? <span className="fill" style={{ width: `${v * 100}%` }} /> : null}
        {typeof threshold === "number" ? <span className="mark" style={{ left: `${threshold * 100}%` }} title={`threshold ${threshold}`} /> : null}
      </span>
      {v !== null ? v.toFixed(2) : "—"}
    </span>
  );
}

export const tradeStatusTone = (s: string): Tone =>
  (({ open: "info", closed: "muted", pending: "warn", cancelled: "muted", ok: "pos", error: "neg", running: "warn", buy: "pos", skip: "muted" } as Record<string, Tone>)[s] ?? "");

/* ---------- v1 primitives (kept for compatibility) ---------- */

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: string }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className={`stat-value ${tone ?? ""}`}>{value}</div>
      {sub ? <div className="stat-sub">{sub}</div> : null}
    </div>
  );
}
export function Section({ title, id, intro, children }: { title: string; id?: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <section className="card" id={id}>
      <h2>{title}</h2>
      {intro ? <p className="muted intro">{intro}</p> : null}
      {children}
    </section>
  );
}
/** Friendly placeholder when data isn't there yet (no DB, no broker creds, pilot not started). */
export function Empty({ children, error }: { children?: ReactNode; error?: string | null }) {
  return (
    <div className="empty">
      <p>{children ?? "Data not available yet."}</p>
      {error ? <p className="empty-detail">Details: {error}</p> : null}
    </div>
  );
}
export function Notice({ children, kind = "info" }: { children: ReactNode; kind?: "info" | "warn" }) {
  return <div className={`notice ${kind}`}>{children}</div>;
}
export function Badge({ children, kind }: { children: ReactNode; kind?: string }) {
  return <span className={`badge ${kind ?? ""}`}>{children}</span>;
}
export function TableWrap({ children }: { children: ReactNode }) {
  return <div className="table-wrap">{children}</div>;
}
export const statusKind = (s: string) =>
  ({ open: "blue", closed: "gray", pending: "amber", cancelled: "muted", ok: "green", error: "red", running: "amber", buy: "green", skip: "gray" } as Record<string, string>)[s] ?? "";
