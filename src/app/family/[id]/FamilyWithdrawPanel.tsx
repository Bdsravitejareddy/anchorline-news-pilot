"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Panel, Pill } from "@/components/ui";
import { money } from "@/components/format";
import type { FamilyWithdrawal } from "@/lib/metrics";

export default function FamilyWithdrawPanel({
  familyId,
  familyName,
  grossShare,
  initialWithdrawals,
}: {
  familyId: number;
  familyName: string;
  grossShare: number;
  initialWithdrawals: FamilyWithdrawal[];
}) {
  const router = useRouter();
  const [withdrawals, setWithdrawals] = useState<FamilyWithdrawal[]>(initialWithdrawals);
  const [amountInput, setAmountInput] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const withdrawnTotal = withdrawals.reduce((s, w) => s + w.amount, 0);
  const available = Math.max(0, Math.round((grossShare - withdrawnTotal) * 100) / 100);

  function setPercent(pctOfAvail: number) {
    const val = Math.round(available * pctOfAvail * 100) / 100;
    setAmountInput(val > 0 ? val.toFixed(2) : "");
    setError(null);
    setSuccess(null);
  }

  async function handleWithdraw(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    const amt = Number(amountInput);
    if (!Number.isFinite(amt) || amt <= 0) {
      setError("Enter a valid dollar amount greater than $0.");
      return;
    }
    if (amt > available + 0.01) {
      setError(`You can withdraw up to ${money(available, true)}.`);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/family/withdraw", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ familyId, amount: amt, note }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Withdrawal request failed.");
      } else {
        if (data.withdrawal) {
          setWithdrawals(prev => [
            {
              id: Number(data.withdrawal.id),
              family_id: Number(data.withdrawal.family_id),
              amount: Number(data.withdrawal.amount),
              note: String(data.withdrawal.note ?? ""),
              equity_at_request: data.withdrawal.equity_at_request != null ? Number(data.withdrawal.equity_at_request) : null,
              created_at: data.withdrawal.created_at ?? new Date().toISOString(),
            },
            ...prev,
          ]);
        }
        setAmountInput("");
        setNote("");
        setSuccess(`Withdrew ${money(amt, true)} from ${familyName}'s fund.`);
        router.refresh();
      }
    } catch {
      setError("Network error while submitting withdrawal.");
    } finally {
      setBusy(false);
    }
  }

  async function handleUndo(id: number, amt: number) {
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/family/withdraw?id=${id}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not undo withdrawal.");
      } else {
        setWithdrawals(prev => prev.filter(w => w.id !== id));
        setSuccess(`Cancelled ${money(amt, true)} withdrawal and restored balance.`);
        router.refresh();
      }
    } catch {
      setError("Network error while cancelling withdrawal.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div id="withdraw">
      <Panel
        title="Withdraw from fund"
        sub={`Available balance: ${money(available, true)}${withdrawnTotal > 0 ? ` · Withdrawn so far: ${money(withdrawnTotal, true)}` : ""}`}
      >
        <form onSubmit={handleWithdraw} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button type="button" className="btn sm" disabled={busy || available <= 0} onClick={() => setPercent(0.25)}>25%</button>
            <button type="button" className="btn sm" disabled={busy || available <= 0} onClick={() => setPercent(0.5)}>50%</button>
            <button type="button" className="btn sm" disabled={busy || available <= 0} onClick={() => setPercent(1)}>100% (Full)</button>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="withdraw-amount" className="muted small">Amount (USD)</label>
            <input
              id="withdraw-amount"
              type="number"
              step="0.01"
              min="0.01"
              max={available}
              placeholder={available > 0 ? `Up to ${available.toFixed(2)}` : "0.00"}
              value={amountInput}
              onChange={e => setAmountInput(e.target.value)}
              disabled={busy || available <= 0}
              className="ins-search"
              style={{ width: "100%" }}
            />
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="withdraw-note" className="muted small">Note (optional)</label>
            <input
              id="withdraw-note"
              type="text"
              maxLength={200}
              placeholder="e.g. Quarterly family distribution"
              value={note}
              onChange={e => setNote(e.target.value)}
              disabled={busy || available <= 0}
              className="ins-search"
              style={{ width: "100%" }}
            />
          </div>

          {error ? <p className="small" style={{ color: "var(--neg)", margin: 0 }}>{error}</p> : null}
          {success ? <p className="small" style={{ color: "var(--pos)", margin: 0 }}>{success}</p> : null}

          <button type="submit" className="btn primary" disabled={busy || available <= 0 || !amountInput}>
            {busy ? "Processing…" : available <= 0 ? "Fund fully withdrawn" : "Withdraw funds"}
          </button>
        </form>

        {withdrawals.length > 0 ? (
          <div style={{ marginTop: 16, borderTop: "1px solid var(--border)", paddingTop: 12 }}>
            <div className="muted small" style={{ marginBottom: 8, textTransform: "uppercase", letterSpacing: "0.06em" }}>
              Withdrawal history ({withdrawals.length})
            </div>
            <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: 8 }}>
              {withdrawals.map(w => (
                <li
                  key={w.id}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    padding: "8px 10px",
                    border: "1px solid var(--border)",
                  }}
                >
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <b>{money(w.amount, true)}</b>
                      <Pill tone="muted">Withdrawn</Pill>
                    </div>
                    <div className="muted small">
                      {w.created_at ? new Date(w.created_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : ""}
                      {w.note ? ` · ${w.note}` : ""}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={busy}
                    onClick={() => handleUndo(w.id, w.amount)}
                  >
                    Undo
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Panel>
    </div>
  );
}
