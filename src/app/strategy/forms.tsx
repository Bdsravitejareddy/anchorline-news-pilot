"use client";
import { useActionState, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import type { ActionState } from "./actions";

type Act = (prev: ActionState, fd: FormData) => Promise<ActionState>;

function Submit({ label, pendingLabel, tone, small, disabled }: { label: string; pendingLabel?: string; tone?: "primary" | "danger"; small?: boolean; disabled?: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={`btn ${tone ?? ""} ${small ? "sm" : ""}`} disabled={pending || disabled}>
      {pending ? pendingLabel ?? "Saving…" : label}
    </button>
  );
}

export function Msg({ state }: { state: ActionState }) {
  if (!state) return null;
  return <div className={`sx-msg ${state.ok ? "ok" : "err"}`} role="status">{state.msg}</div>;
}

/** Generic form bound to a server action, with optional browser confirm and a result message. */
export function ActionForm({ action, children, label, pendingLabel, tone, small, confirm, inline, className }: {
  action: Act; children?: ReactNode; label: string; pendingLabel?: string; tone?: "primary" | "danger"; small?: boolean;
  confirm?: string; inline?: boolean; className?: string;
}) {
  const [state, formAction] = useActionState(action, null);
  return (
    <form
      action={formAction}
      className={`${inline ? "sx-inline" : ""} ${className ?? ""}`}
      onSubmit={e => { if (confirm && !window.confirm(confirm)) e.preventDefault(); }}
    >
      {children}
      <Submit label={label} pendingLabel={pendingLabel} tone={tone} small={small} />
      <Msg state={state} />
    </form>
  );
}

/** Range + number input kept in sync, for a source's manual weight (0–2, step 0.1). */
export function WeightControl({ action, sourceKey, weight, learned }: { action: Act; sourceKey: string; weight: number; learned: number }) {
  const [w, setW] = useState(weight);
  const [state, formAction] = useActionState(action, null);
  const eff = Math.min(2, Math.max(0, learned * w));
  return (
    <form action={formAction} className="sx-weight">
      <input type="hidden" name="key" value={sourceKey} />
      <input type="range" min={0} max={2} step={0.1} value={w} onChange={e => setW(Number(e.target.value))} aria-label={`Manual weight for ${sourceKey}`} />
      <input className="input sx-num" type="number" name="weight" min={0} max={2} step={0.1} value={w}
        onChange={e => setW(Number(e.target.value))} />
      <span className="sx-eff" title="effective trust if saved">→ {eff.toFixed(2)}{w === 0 ? " (muted)" : ""}</span>
      <Submit label="Save" small disabled={Math.abs(w - weight) < 1e-9} />
      <Msg state={state} />
    </form>
  );
}

/** "Run analysis now": requires ticking a box and a browser confirm. */
export function RunNowForm({ action, live }: { action: Act; live: boolean }) {
  const [state, formAction] = useActionState(action, null);
  const [ok, setOk] = useState(false);
  return (
    <form
      action={formAction}
      onSubmit={e => {
        if (!window.confirm(live
          ? "Run a full trading cycle NOW? This calls Gemini and may place real paper orders on Alpaca."
          : "Run a full trading cycle now in DRY RUN? This calls Gemini (costs a little) but places no orders.")) e.preventDefault();
      }}
    >
      <label className="sx-check">
        <input type="checkbox" name="confirm" value="yes" checked={ok} onChange={e => setOk(e.target.checked)} />
        <span>I understand this runs the full pipeline now ({live ? "LIVE: may place paper orders" : "dry run: no orders"}), calls Gemini, and is logged publicly.</span>
      </label>
      <div className="field"><input className="input" name="note" placeholder="Why? (optional, shown in the log)" maxLength={300} /></div>
      <RunSubmit disabled={!ok} />
      <Msg state={state} />
    </form>
  );
}
function RunSubmit({ disabled }: { disabled: boolean }) {
  const { pending } = useFormStatus();
  return (
    <>
      <button type="submit" className="btn primary" disabled={pending || disabled}>{pending ? "Running… (can take 1–3 min)" : "Run analysis now"}</button>
    </>
  );
}
