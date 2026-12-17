"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { Delta, Kpi, Kpis, Panel } from "@/components/ui";
import { money, pct, signedMoney, signedPct } from "@/components/format";

export type BreakdownFamily = {
  id: number;
  name: string;
  contact: string;
  share_pct: number;
  withdrawn: number;
};

export default function FamilyBreakdownClient({
  families,
  startingCapital,
  equity,
  totalReturnPct,
}: {
  families: BreakdownFamily[];
  startingCapital: number;
  equity: number | null;
  totalReturnPct: number | null;
}) {
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return families;
    return families.filter(
      f =>
        f.name.toLowerCase().includes(q) ||
        f.contact.toLowerCase().includes(q) ||
        String(f.share_pct).includes(q),
    );
  }, [query, families]);

  const totalShare = families.reduce((s, f) => s + f.share_pct, 0);
  const pnl = equity !== null ? equity - startingCapital : null;

  return (
    <div className="ins-wrap">
      <Kpis>
        <Kpi label="Total families" value={families.length} foot={`${pct(totalShare, 1)} allocated`} />
        <Kpi label="Starting capital" value={money(startingCapital)} foot="Paper-trading pilot" />
        <Kpi
          label="Portfolio value"
          value={money(equity)}
          foot={pnl !== null ? <><Delta n={pnl}>{signedMoney(pnl)}</Delta><span>({signedPct(totalReturnPct)})</span></> : "Syncing"}
        />
        <Kpi label="Showing" value={`${filtered.length} / ${families.length}`} foot={query ? `Matching “${query}”` : "All client families"} />
      </Kpis>

      <Panel
        flush
        title="Client Family Allocation Breakdown"
        sub="Search by family name, point of contact, or share — open any family for their dedicated dashboard"
        action={
          <div className="ins-select-wrap">
            <input
              type="search"
              className="ins-search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Search family or contact…"
              aria-label="Search client family"
            />
            {query ? (
              <button type="button" className="btn sm" onClick={() => setQuery("")}>
                Clear
              </button>
            ) : null}
          </div>
        }
      >
        <div className="scroll-x">
          <table className="tbl">
            <thead>
              <tr>
                <th>Family</th>
                <th className="num">Share</th>
                <th className="num">Starting</th>
                <th className="num">Withdrawn</th>
                <th className="num">Remaining</th>
                <th className="num">Gain / loss</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {filtered.length ? (
                filtered.map(f => {
                  const k = f.share_pct / 100;
                  const gross = equity !== null ? equity * k : null;
                  const remaining = gross !== null ? Math.max(0, gross - f.withdrawn) : null;
                  const g = pnl !== null ? pnl * k : null;
                  return (
                    <tr key={f.id}>
                      <td>
                        <Link href={`/family/${f.id}`} className="sym">
                          {f.name}
                        </Link>
                        <span className="sub">{f.contact.replace(/^Point of contact:\s*/i, "")}</span>
                      </td>
                      <td className="num">{pct(f.share_pct, 1)}</td>
                      <td className="num">{money(startingCapital * k)}</td>
                      <td className="num">{f.withdrawn > 0 ? money(f.withdrawn, true) : "—"}</td>
                      <td className="num">{money(remaining, true)}</td>
                      <td className="num">
                        {g !== null ? <Delta n={g}>{signedMoney(g, true)}</Delta> : "—"}
                      </td>
                      <td className="num" style={{ whiteSpace: "nowrap" }}>
                        <Link href={`/family/${f.id}#withdraw`} className="btn sm" style={{ marginRight: 6 }}>
                          Withdraw
                        </Link>
                        <Link href={`/family/${f.id}`} className="btn sm">
                          View →
                        </Link>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={7} className="muted" style={{ padding: "14px 10px" }}>
                    No families match “{query}”.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
