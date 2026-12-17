import { NextResponse } from "next/server";
import { q, one } from "@/lib/db";
import { clearCache } from "@/lib/cache";
import { getFamily, getFamilyWithdrawals, getOverview, STARTING_CAPITAL } from "@/lib/metrics";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => null)) as { familyId?: unknown; amount?: unknown; note?: unknown } | null;
    const familyId = Number(body?.familyId);
    const amount = Math.round(Number(body?.amount) * 100) / 100;
    const note = typeof body?.note === "string" ? body.note.trim().slice(0, 200) : "";

    if (!Number.isInteger(familyId) || familyId < 1) {
      return NextResponse.json({ error: "Invalid family ID." }, { status: 400 });
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      return NextResponse.json({ error: "Please enter a withdrawal amount greater than $0." }, { status: 400 });
    }

    const family = await getFamily(familyId);
    if (!family) {
      return NextResponse.json({ error: `Family #${familyId} not found.` }, { status: 404 });
    }

    const [ov, existing] = await Promise.all([
      getOverview().catch(() => null),
      getFamilyWithdrawals(familyId),
    ]);
    const equity = ov?.equity ?? STARTING_CAPITAL;
    const grossShare = equity * (family.share_pct / 100);
    const alreadyWithdrawn = existing.reduce((s, w) => s + w.amount, 0);
    const available = Math.max(0, Math.round((grossShare - alreadyWithdrawn) * 100) / 100);

    if (amount > available + 0.01) {
      return NextResponse.json(
        { error: `Amount exceeds available balance ($${available.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}).` },
        { status: 400 },
      );
    }

    const cappedAmount = Math.min(amount, available);
    const inserted = await one<{ id: number; family_id: number; amount: number; note: string; equity_at_request: number; created_at: string }>(
      `INSERT INTO family_withdrawals (family_id, amount, note, equity_at_request)
       VALUES ($1, $2, $3, $4)
       RETURNING id, family_id, amount, note, equity_at_request, created_at`,
      [familyId, cappedAmount, note, equity],
    );

    await q(
      `INSERT INTO interventions (action, detail, actor) VALUES ('family_withdrawal', $1::jsonb, $2)`,
      [
        JSON.stringify({
          familyId,
          familyName: family.name,
          amount: cappedAmount,
          note: note || null,
          remainingBalance: Math.max(0, Math.round((available - cappedAmount) * 100) / 100),
        }),
        family.name,
      ],
    ).catch(() => {});

    clearCache();

    return NextResponse.json({
      ok: true,
      withdrawal: inserted,
      withdrawnTotal: Math.round((alreadyWithdrawn + cappedAmount) * 100) / 100,
      remainingBalance: Math.max(0, Math.round((available - cappedAmount) * 100) / 100),
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Withdrawal failed" }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const id = Number(searchParams.get("id"));
    if (!Number.isInteger(id) || id < 1) {
      return NextResponse.json({ error: "Invalid withdrawal ID." }, { status: 400 });
    }
    const deleted = await one<{ id: number; family_id: number; amount: number }>(
      "DELETE FROM family_withdrawals WHERE id = $1 RETURNING id, family_id, amount",
      [id],
    );
    if (!deleted) {
      return NextResponse.json({ error: "Withdrawal record not found." }, { status: 404 });
    }
    await q(
      `INSERT INTO interventions (action, detail, actor) VALUES ('family_withdrawal_cancelled', $1::jsonb, 'dashboard')`,
      [JSON.stringify({ withdrawalId: deleted.id, familyId: deleted.family_id, amount: deleted.amount })],
    ).catch(() => {});

    clearCache();
    return NextResponse.json({ ok: true, id: deleted.id });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not cancel withdrawal" }, { status: 500 });
  }
}
