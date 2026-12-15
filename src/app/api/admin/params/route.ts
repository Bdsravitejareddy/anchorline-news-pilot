// Operator parameter change (CRON_SECRET), same validation and public logging as the Strategy page.
// POST /api/admin/params?key=...  body: {"params": {"minScore": 0.33}, "note": "why"}
import { NextResponse } from "next/server";
import { authorized } from "@/lib/runs";
import { getRules, saveRules } from "@/lib/config";
import { EDITABLE_PARAMS, cleanParam, logIntervention, type EditableParam } from "@/lib/strategy";
import { effectiveParams } from "@/lib/engine/util";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { params?: Record<string, unknown>; note?: string };
  const before = await getRules();
  const cur = effectiveParams(before);
  const next = { ...before.params } as Record<string, unknown>;
  const applied: string[] = [], notes: string[] = [];
  for (const k of EDITABLE_PARAMS) {
    if (!body.params || !(k in body.params)) continue;
    const { value, note } = cleanParam(k, body.params[k]);
    if (note) notes.push(note);
    if (value === null) continue;
    const old = Number(cur[k as EditableParam]);
    if (value !== old) { next[k] = value; applied.push(`${k}: ${old} → ${value}`); }
  }
  if (!applied.length) return NextResponse.json({ ok: true, applied, notes, msg: "nothing changed" });
  await saveRules(next as typeof before.params, before.extra_instructions);
  const reason = String(body.note || "").slice(0, 300);
  await logIntervention({
    action: "params", before, detail: { changed: applied },
    summary: `parameters changed by the operator (${applied.map(a => a.split(":")[0]).join(", ")})`,
    changes: { applied, notes: [...(reason ? [`Reason given: ${reason}`] : []), ...notes] },
  });
  return NextResponse.json({ ok: true, applied, notes });
}
