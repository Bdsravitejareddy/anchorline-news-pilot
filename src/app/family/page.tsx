import Link from "next/link";
import { getFamilies, getFamilyWithdrawals, getOverview, safe, STARTING_CAPITAL } from "../../lib/metrics";
import { Delta, Empty, PageHeader, Panel } from "../../components/ui";
import { money, pct, signedMoney, signedPct } from "../../components/format";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function FamiliesPage() {
  const [fams, ov, wdRes] = await Promise.all([safe(() => getFamilies()), safe(() => getOverview()), safe(() => getFamilyWithdrawals())]);
  const equity = ov.data?.equity ?? null;
  const ret = ov.data?.totalReturnPct ?? null;
  const total = (fams.data ?? []).reduce((s, f) => s + f.share_pct, 0);
  const withdrawnByFamily = new Map<number, number>();
  for (const w of wdRes.data ?? []) {
    withdrawnByFamily.set(w.family_id, (withdrawnByFamily.get(w.family_id) ?? 0) + w.amount);
  }
  return (
    <>
      <PageHeader title="Client families"
        sub={`Each of the ${fams.data?.length || 14} families owns a fixed share of the pilot portfolio, so every family's return is the same${ret !== null ? ` (${signedPct(ret)} so far)` : ""}. Open a family to see their point-of-contact view or withdraw funds.`} />
      <Panel flush title="Families in the pilot" sub={fams.data?.length ? `Shares add up to ${pct(total, 1)} of ${money(STARTING_CAPITAL)}` : undefined}>
        {!fams.data?.length ? (
          <div className="ov-pad"><Empty error={fams.error}>The family list is not available yet.</Empty></div>
        ) : (
          <div className="scroll-x">
            <table className="tbl">
              <thead>
                <tr><th>Family</th><th className="num">Share</th><th className="num">Started with</th><th className="num">Withdrawn</th><th className="num">Remaining</th><th className="num">Gain / loss</th><th></th></tr>
              </thead>
              <tbody>
                {fams.data.map(f => {
                  const k = f.share_pct / 100;
                  const withdrawn = withdrawnByFamily.get(f.id) ?? 0;
                  const remaining = equity !== null ? Math.max(0, equity * k - withdrawn) : null;
                  const gain = equity !== null ? (equity - STARTING_CAPITAL) * k : null;
                  return (
                    <tr key={f.id}>
                      <td>
                        <Link href={`/family/${f.id}`} className="sym">{f.name}</Link>
                        <span className="sub">{f.contact.replace(/^Point of contact:\s*/i, "")}</span>
                      </td>
                      <td className="num">
                        {pct(f.share_pct, 1)}
                        <div className="fam-bar"><span style={{ width: `${Math.min(100, (f.share_pct / 12) * 100)}%` }} /></div>
                      </td>
                      <td className="num">{money(STARTING_CAPITAL * k)}</td>
                      <td className="num">{withdrawn > 0 ? money(withdrawn, true) : "—"}</td>
                      <td className="num">{money(remaining, true)}</td>
                      <td className="num">{gain !== null ? <Delta n={gain}>{signedMoney(gain, true)}</Delta> : "—"}</td>
                      <td className="num" style={{ whiteSpace: "nowrap" }}>
                        <Link href={`/family/${f.id}#withdraw`} style={{ marginRight: 10 }}>Withdraw</Link>
                        <Link href={`/family/${f.id}`}>View →</Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}
