import { GoogleGenAI } from "@google/genai";
import { q } from "./db";

const model = () => process.env.GEMINI_MODEL || "gemini-2.5-flash";
let _ai: GoogleGenAI | null = null;
function ai() {
  if (!_ai) {
    if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY not set");
    _ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  }
  return _ai;
}

/** Ask Gemini for JSON. Records token usage + cost in ai_usage. Throws on unparsable output. */
export async function askJson<T>(opts: { purpose: string; runId?: number | null; system: string; prompt: string; temperature?: number }): Promise<T> {
  const res = await ai().models.generateContent({
    model: model(),
    contents: opts.prompt,
    config: { systemInstruction: opts.system, responseMimeType: "application/json", temperature: opts.temperature ?? 0.2 },
  });
  const u = res.usageMetadata || {};
  const inTok = u.promptTokenCount ?? 0;
  const outTok = (u.candidatesTokenCount ?? 0) + ((u as any).thoughtsTokenCount ?? 0);
  const cost = (inTok * Number(process.env.GEMINI_PRICE_IN_PER_M || 0.3) + outTok * Number(process.env.GEMINI_PRICE_OUT_PER_M || 2.5)) / 1e6;
  await q("INSERT INTO ai_usage (run_id, purpose, model, input_tokens, output_tokens, cost_usd) VALUES ($1,$2,$3,$4,$5,$6)",
    [opts.runId ?? null, opts.purpose, model(), inTok, outTok, cost]).catch(() => {});
  const text = (res.text || "").trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  return JSON.parse(text) as T;
}
