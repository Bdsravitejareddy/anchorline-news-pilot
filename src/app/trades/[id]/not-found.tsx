import Link from "next/link";
import { PageHeader, Panel, Empty } from "../../../components/ui";

export default function TradeNotFound() {
  return (
    <>
      <PageHeader title="Trade not found" sub="There is no trade or idea with that number." actions={<Link className="btn sm" href="/trades">← All trades</Link>} />
      <Panel>
        <Empty>
          It may not exist yet, or the link is wrong. Browse the <Link href="/trades">trade log</Link> or the <Link href="/trades?status=ideas">ideas the system considered</Link>.
        </Empty>
      </Panel>
    </>
  );
}
