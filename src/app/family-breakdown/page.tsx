import Link from "next/link";
import { getFamilies, getFamilyWithdrawals, getOverview, safe, STARTING_CAPITAL } from "@/lib/metrics";
import { Empty, PageHeader } from "@/components/ui";
import FamilyBreakdownClient from "./FamilyBreakdownClient";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function FamilyBreakdownPage() {
  const [famsRes, ovRes, wdRes] = await Promise.all([
    safe(() => getFamilies()),
    safe(() => getOverview()),
    safe(() => getFamilyWithdrawals()),
  ]);
  const families = famsRes.data ?? [];
  const withdrawnByFamily = new Map<number, number>();
  for (const w of wdRes.data ?? []) {
    withdrawnByFamily.set(w.family_id, (withdrawnByFamily.get(w.family_id) ?? 0) + w.amount);
  }

  return (
    <>
      <PageHeader
        title="Family Breakdown"
        sub="Each of the 14 client families holds a fixed share of the $100,000 paper-trading portfolio."
        actions={
          <div className="ov-head-actions">
            <Link href="/insights" className="btn sm">← Back to Insights</Link>
          </div>
        }
      />
      {!families.length ? (
        <Empty error={famsRes.error}>The family list is not available right now.</Empty>
      ) : (
        <FamilyBreakdownClient
          families={families.map(f => ({
            id: f.id,
            name: f.name,
            contact: f.contact,
            share_pct: f.share_pct,
            withdrawn: withdrawnByFamily.get(f.id) ?? 0,
          }))}
          startingCapital={STARTING_CAPITAL}
          equity={ovRes.data?.equity ?? null}
          totalReturnPct={ovRes.data?.totalReturnPct ?? null}
        />
      )}
    </>
  );
}
