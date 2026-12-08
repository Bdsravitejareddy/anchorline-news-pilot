import type { ReactNode } from "react";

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
