import Link from "next/link";
import { getFamilies, getOverview, safe, STARTING_CAPITAL } from "@/lib/metrics";
import { Empty, PageHeader } from "@/components/ui";
import FamilyBreakdownClient from "./FamilyBreakdownClient";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function FamilyBreakdownPage() {
  const [famsRes, ovRes] = await Promise.all([safe(() => getFamilies()), safe(() => getOverview())]);
  const families = famsRes.data ?? [];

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
          }))}
          startingCapital={STARTING_CAPITAL}
          equity={ovRes.data?.equity ?? null}
          totalReturnPct={ovRes.data?.totalReturnPct ?? null}
        />
      )}
    </>
  );
}
