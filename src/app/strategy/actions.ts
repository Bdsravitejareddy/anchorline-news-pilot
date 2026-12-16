"use server";
// Manual interventions from the Strategy page. Every mutating action re-checks the admin cookie server-side,
// and every change is logged publicly (interventions + rule_changes → evening report).
import { revalidatePath } from "next/cache";
import { clearCache } from "@/lib/cache";
import { q, one } from "@/lib/db";
import { getRules, saveRules, nyDate, tradingLive } from "@/lib/config";
import { checkPassword, adminConfigured, isAdmin, setAdminCookie, clearAdminCookie } from "@/lib/admin-auth";
import { EDITABLE_PARAMS, cleanParam, logIntervention, type EditableParam } from "@/lib/strategy";
import { effectiveParams } from "@/lib/engine/util";
import { Run } from "@/lib/runs";
import { tradingCycle, closeTrade, reconcile } from "@/lib/engine";

export type ActionState = { ok: boolean; msg: string; at?: number } | null;

const MAX_INSTRUCTIONS = 25;
const MAX_INSTRUCTION_LEN = 600;
const SYMBOL_RE = /^[A-Z]{1,5}(\.[A-Z])?$/;

const done = (ok: boolean, msg: string): ActionState => {
  if (ok) clearCache();
  return { ok, msg, at: Date.now() };
};
const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
/** Optional free-text "why" the operator gives; included in the log. */
const why = (fd: FormData) => { const w = str(fd, "note").slice(0, 300); return w ? [`Reason given: ${w}`] : []; };

async function guard(): Promise<ActionState | null> {
  if (!(await isAdmin())) return done(false, "Controls are locked (or your 12-hour session expired). Unlock again to make changes.");
  return null;
}
function fail(e: unknown): ActionState {
  return done(false, `Failed: ${String((e as Error)?.message || e).slice(0, 300)}`);
}

/* ---------- auth ---------- */

export async function unlockAction(_: ActionState, fd: FormData): Promise<ActionState> {
  if (!adminConfigured()) return done(false, "No ADMIN_PASSWORD (or CRON_SECRET) is configured on the server, so controls can't be unlocked.");
  if (!checkPassword(String(fd.get("password") ?? ""))) {
    await new Promise(r => setTimeout(r, 1000)); // slow down guessing
    return done(false, "Wrong password.");
  }
  await setAdminCookie();
  revalidatePath("/strategy");
  return done(true, "Unlocked for 12 hours on this browser.");
}

export async function lockAction(): Promise<void> {
  await clearAdminCookie();
  revalidatePath("/strategy");
}

/* ---------- 1. pause / resume ---------- */

export async function setPausedAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const g = await guard(); if (g) return g;
  try {
    const paused = str(fd, "paused") === "1";
    const before = await getRules();
    const was = effectiveParams(before).tradingPaused;
    if (was === paused) return done(true, `Trading is already ${paused ? "paused" : "running"} — nothing changed.`);
    await saveRules({ ...before.params, tradingPaused: paused }, before.extra_instructions);
    await logIntervention({
      action: paused ? "pause" : "resume", before,
      summary: paused ? "trading paused from the dashboard" : "trading resumed from the dashboard",
      changes: { applied: [`tradingPaused: ${was} → ${paused}`], notes: [...why(fd), ...(paused ? ["No new buys until resumed; exits (deadline, stop, target, blocks) keep running."] : [])] },
    });
    revalidatePath("/strategy");
    return done(true, paused ? "Trading paused. No new positions will be opened; exits still run." : "Trading resumed.");
  } catch (e) { return fail(e); }
}

/* ---------- 2. source weight ---------- */

export async function setSourceWeightAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const g = await guard(); if (g) return g;
  try {
    const key = str(fd, "key");
    const raw = Number(str(fd, "weight"));
    if (!Number.isFinite(raw)) return done(false, "Weight must be a number between 0 and 2.");
    const weight = Math.round(Math.min(2, Math.max(0, raw)) * 10) / 10;
    const src = await one<{ name: string; trust: number; manual_weight: number }>("SELECT name, trust, manual_weight FROM sources WHERE key = $1", [key]);
    if (!src) return done(false, `Unknown source "${key}".`);
    const old = Number(src.manual_weight), learned = Number(src.trust);
    const eff = (w: number) => Math.min(2, Math.max(0, learned * w)).toFixed(2);
    const before = await getRules();
    await q("UPDATE sources SET manual_weight = $2 WHERE key = $1", [key, weight]);
    const muted = weight === 0 ? " (muted: its news is excluded from analysis)" : "";
    await logIntervention({
      action: "source_weight", before, after: before, detail: { key, from: old, to: weight, learned },
      summary: `source weight for ${src.name} set ${old.toFixed(1)} → ${weight.toFixed(1)}${muted}`,
      changes: {
        applied: [`Source weight ${key}: ${old.toFixed(1)} → ${weight.toFixed(1)} (effective trust ${eff(old)} → ${eff(weight)}; learned trust ${learned.toFixed(2)} unchanged)`],
        notes: [...why(fd), ...(raw !== weight ? [`Requested ${raw}; rounded/clamped to ${weight}.`] : [])],
      },
    });
    revalidatePath("/strategy");
    return done(true, `${src.name}: weight ${weight.toFixed(1)} → effective trust ${eff(weight)}${muted}.`);
  } catch (e) { return fail(e); }
}

/* ---------- 3. key parameters ---------- */

export async function setParamsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const g = await guard(); if (g) return g;
  try {
    const before = await getRules();
    const cur = effectiveParams(before);
    const next = { ...before.params } as Record<string, unknown>;
    const applied: string[] = [], notes: string[] = [];
    for (const k of EDITABLE_PARAMS) {
      const { value, note } = cleanParam(k, fd.get(k));
      if (note) notes.push(note);
      if (value === null) continue;
      const old = Number(cur[k as EditableParam]);
      if (value !== old) { next[k] = value; applied.push(`${k}: ${old} → ${value}`); }
    }
    // Keep the target size within the per-stock cap.
    const maxPos = Number(next.maxPositionPct ?? cur.maxPositionPct), target = Number(next.targetPositionPct ?? cur.targetPositionPct);
    if (target > maxPos) {
      next.targetPositionPct = maxPos;
      notes.push(`targetPositionPct lowered to ${maxPos} so it does not exceed maxPositionPct.`);
      const i = applied.findIndex(a => a.startsWith("targetPositionPct:"));
      const line = `targetPositionPct: ${cur.targetPositionPct} → ${maxPos}`;
      if (i >= 0) applied[i] = line; else if (cur.targetPositionPct !== maxPos) applied.push(line);
    }
    if (!applied.length) return done(true, notes.length ? `Nothing changed. ${notes.join(" ")}` : "No parameter changed.");
    await saveRules(next as typeof before.params, before.extra_instructions);
    await logIntervention({
      action: "params", before, detail: { changed: applied },
      summary: `parameters changed (${applied.map(a => a.split(":")[0]).join(", ")})`,
      changes: { applied, notes: [...why(fd), ...notes] },
    });
    revalidatePath("/strategy");
    return done(true, `Saved: ${applied.join("; ")}.${notes.length ? " " + notes.join(" ") : ""}`);
  } catch (e) { return fail(e); }
}

/* ---------- 4. block / unblock symbol ---------- */

export async function blockSymbolAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const g = await guard(); if (g) return g;
  try {
    const symbol = str(fd, "symbol").toUpperCase().replace(/^\$/, "");
    const mode = str(fd, "mode") === "unblock" ? "unblock" : "block";
    if (!SYMBOL_RE.test(symbol)) return done(false, `"${symbol}" doesn't look like a US ticker (1–5 letters, optional .X class).`);
    const before = await getRules();
    const list = effectiveParams(before).blockedSymbols;
    const has = list.includes(symbol);
    if (mode === "block" && has) return done(true, `${symbol} is already blocked.`);
    if (mode === "unblock" && !has) return done(true, `${symbol} isn't blocked.`);
    const nextList = mode === "block" ? [...list, symbol] : list.filter(s => s !== symbol);
    await saveRules({ ...before.params, blockedSymbols: nextList }, before.extra_instructions);
    const held = mode === "block" ? await one("SELECT id FROM trades WHERE symbol = $1 AND status = 'open'", [symbol]) : null;
    await logIntervention({
      action: mode, before, detail: { symbol },
      summary: `${symbol} ${mode === "block" ? "blocked" : "unblocked"} from the dashboard`,
      changes: {
        applied: [`blockedSymbols: ${mode === "block" ? "+" : "−"}${symbol}`],
        close_symbols: held ? [symbol] : [],
        notes: [...why(fd), ...(held ? [`${symbol} is currently held; the exit routine sells it at its next run.`] : [])],
      },
    });
    revalidatePath("/strategy");
    return done(true, mode === "block"
      ? `${symbol} blocked: the AI won't buy it${held ? ", and the held position will be sold at the next exit run" : ""}.`
      : `${symbol} unblocked.`);
  } catch (e) { return fail(e); }
}

/* ---------- 5. standing instructions ---------- */

export async function addInstructionAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const g = await guard(); if (g) return g;
  try {
    let text = str(fd, "instruction").replace(/\s+/g, " ");
    if (text.length < 5) return done(false, "Write the instruction in a sentence (at least 5 characters).");
    const notes: string[] = [];
    if (text.length > MAX_INSTRUCTION_LEN) { text = text.slice(0, MAX_INSTRUCTION_LEN); notes.push(`Truncated to ${MAX_INSTRUCTION_LEN} characters.`); }
    const before = await getRules();
    const extra = [...(before.extra_instructions || [])];
    if (extra.length >= MAX_INSTRUCTIONS) return done(false, `There are already ${MAX_INSTRUCTIONS} standing instructions; remove one first.`);
    if (extra.some(x => x.toLowerCase().endsWith(text.toLowerCase()))) return done(true, "That instruction is already in force.");
    extra.push(`[manual, ${nyDate()}] ${text}`);
    await saveRules(before.params, extra);
    await logIntervention({
      action: "add_instruction", before, detail: { instruction: text },
      summary: "standing instruction added from the dashboard",
      changes: { added_instructions: [text], notes: [...why(fd), ...notes] },
    });
    revalidatePath("/strategy");
    return done(true, "Instruction added. The analyst and the compliance check apply it from the next run.");
  } catch (e) { return fail(e); }
}

export async function removeInstructionAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const g = await guard(); if (g) return g;
  try {
    const target = String(fd.get("instruction") ?? "");
    const before = await getRules();
    const extra = [...(before.extra_instructions || [])];
    const idx = extra.findIndex(x => x === target);
    if (idx < 0) return done(false, "That instruction is no longer in force (the page may be stale — reload).");
    const [removed] = extra.splice(idx, 1);
    await saveRules(before.params, extra);
    await logIntervention({
      action: "remove_instruction", before, detail: { instruction: removed },
      summary: "standing instruction removed from the dashboard",
      changes: { removed_instructions: [removed], notes: why(fd) },
    });
    revalidatePath("/strategy");
    return done(true, "Instruction removed.");
  } catch (e) { return fail(e); }
}

/* ---------- 6. close a position now ---------- */

export async function closePositionAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const g = await guard(); if (g) return g;
  try {
    const id = Number(str(fd, "tradeId"));
    if (!Number.isInteger(id)) return done(false, "Bad trade id.");
    const t = await one<{ symbol: string; status: string }>("SELECT symbol, status FROM trades WHERE id = $1", [id]);
    if (!t) return done(false, `Trade #${id} not found.`);
    if (!tradingLive()) return done(false, `Can't close ${t.symbol} now: trading isn't live (dry run). Block ${t.symbol} instead and the exit routine will sell it once trading is live.`);
    const run = await Run.start("manual_exit", false);
    let res: Awaited<ReturnType<typeof closeTrade>>;
    try {
      res = await closeTrade(run, id, "manual");
      if (res.ok) {
        await new Promise(r => setTimeout(r, 3000));
        await reconcile(run).catch(e => run.note("reconcile failed", String(e)));
      }
      await run.finish();
    } catch (e) { await run.finish(e); throw e; }
    if (!res.ok) return done(false, `Can't close ${t.symbol} now: ${res.message} You can block ${t.symbol} instead — the exit routine sells blocked holdings at its next run.`);
    const before = await getRules();
    await logIntervention({
      action: "close_position", before, after: before, detail: { tradeId: id, symbol: t.symbol, run: run.id, orderId: res.action?.orderId },
      summary: `${t.symbol} position closed now from the dashboard`,
      changes: { close_symbols: [t.symbol], applied: [`Market sell of ${res.action?.qty} ${t.symbol} (exit reason: manual)`], notes: why(fd) },
    });
    revalidatePath("/strategy");
    return done(true, res.message);
  } catch (e) { return fail(e); }
}

/* ---------- 7. run analysis now ---------- */

export async function runAnalysisAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const g = await guard(); if (g) return g;
  if (fd.get("confirm") !== "yes") return done(false, "Tick the confirmation box first.");
  try {
    const live = tradingLive();
    const run = await Run.start("manual", !live);
    let out: Awaited<ReturnType<typeof tradingCycle>>;
    try { out = await tradingCycle(run); await run.finish(); }
    catch (e) { await run.finish(e); throw e; }
    const summary = [
      `${out.ingested} new news items`, `${out.candidates} candidate(s)`,
      out.bought.length ? `bought ${out.bought.map(b => `${b.qty} ${b.symbol}`).join(", ")}` : null,
      out.skipped.length ? `skipped ${out.skipped.map(s => `${s.symbol} (${s.why})`).join("; ")}` : null,
      out.noTradeReason ? `note: ${out.noTradeReason}` : null,
    ].filter(Boolean).join(" · ");
    const before = await getRules();
    await logIntervention({
      action: "run_analysis", before, after: before, detail: { run: run.id, dryRun: !live, result: summary },
      summary: `analysis run triggered manually (run #${run.id}, ${live ? "live" : "dry run"})`,
      changes: { notes: [...why(fd), `Result: ${summary}`] },
    });
    revalidatePath("/strategy");
    return done(true, `Run #${run.id} (${live ? "live" : "dry run"}) finished: ${summary}`);
  } catch (e) { return fail(e); }
}
