import Link from "next/link";
import { getFamilies, getOverview, safe, STARTING_CAPITAL } from "../../lib/metrics";
import { Empty, Section, TableWrap } from "../../components/ui";
import { money, pct, signedMoney, tone } from "../../components/format";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function FamiliesPage() {
  const [fams, ov] = await Promise.all([safe(() => getFamilies()), safe(() => getOverview())]);
  const equity = ov.data?.equity ?? null;
  return (
    <>
      <div className="page-head">
        <h1>Client families</h1>
        <p>Each of the 14 families owns a fixed share of the pilot portfolio. Open a family to see the view their point of contact receives.</p>
      </div>
      <Section title="Families in the pilot">
        {!fams.data?.length ? (
          <Empty error={fams.error}>The family list is not available yet.</Empty>
        ) : (
          <TableWrap>
            <table>
              <thead><tr><th>Family</th><th>Point of contact</th><th className="num">Share</th><th className="num">Starting value</th><th className="num">Current value</th><th className="num">Gain / loss</th></tr></thead>
              <tbody>
                {fams.data.map(f => {
                  const k = f.share_pct / 100;
                  const gain = equity !== null ? (equity - STARTING_CAPITAL) * k : null;
                  return (
                    <tr key={f.id}>
                      <td><Link href={`/family/${f.id}`}>{f.name}</Link></td>
                      <td>{f.contact.replace(/^Point of contact:\s*/i, "")}</td>
                      <td className="num">{pct(f.share_pct, 1)}</td>
                      <td className="num">{money(STARTING_CAPITAL * k)}</td>
                      <td className="num">{money(equity !== null ? equity * k : null)}</td>
                      <td className={`num ${tone(gain)}`}>{signedMoney(gain, true)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>
    </>
  );
}
