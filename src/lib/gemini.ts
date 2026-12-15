import { GoogleGenAI } from "@google/genai";
import { q } from "./db";

const model = () => process.env.GEMINI_MODEL || "gemini-2.5-flash";
// GEMINI_API_KEYS (comma-separated) lets us fall back to another key on rate limits / quota errors.
const keys = () => (process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY || "").split(",").map(k => k.trim()).filter(Boolean);
const clients = new Map<string, GoogleGenAI>();
function ai(key: string) {
  if (!clients.has(key)) clients.set(key, new GoogleGenAI({ apiKey: key }));
  return clients.get(key)!;
}
/** How many keys we can use in parallel (each parallel call starts on the next key, round-robin). */
export const keyCount = () => Math.max(1, keys().length);
let nextKey = 0;

type GenParams = Parameters<GoogleGenAI["models"]["generateContent"]>[0];
export const DEFAULT_AI_TIMEOUT_MS = 90_000;

/** One call with a hard time limit: a hung request is aborted instead of holding the whole run until the host kills it. */
async function callWithTimeout(key: string, params: GenParams, ms: number) {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctl.abort();
      reject(new Error(`Gemini call timed out after ${Math.round(ms / 1000)}s`));
    }, ms);
  });
  try {
    return await Promise.race([ai(key).models.generateContent({ ...params, config: { ...params.config, abortSignal: ctl.signal } }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function generate(params: GenParams, timeoutMs = DEFAULT_AI_TIMEOUT_MS) {
  const ks = keys();
  if (!ks.length) throw new Error("GEMINI_API_KEY not set");
  // Round-robin start so parallel calls spread over all keys; on a quota error, outage or timeout we try the others,
  // all within one overall time limit.
  const start = nextKey++ % ks.length;
  const order = [...ks.slice(start), ...ks.slice(0, start)];
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  for (const k of order) {
    const left = deadline - Date.now();
    if (left < 5_000) break;
    try { return await callWithTimeout(k, params, left); }
    catch (e) {
      last = e;
      const msg = String((e as Error)?.message || e);
      if (!/429|quota|RESOURCE_EXHAUSTED|503|UNAVAILABLE|overloaded|500|INTERNAL|timed out|abort/i.test(msg)) throw e;
    }
  }
  throw last ?? new Error(`Gemini call timed out after ${Math.round(timeoutMs / 1000)}s`);
}

/** Ask Gemini for JSON. Records token usage + cost in ai_usage. Throws on unparsable output or after `timeoutMs` (default 90s). */
export async function askJson<T>(opts: { purpose: string; runId?: number | null; system: string; prompt: string; temperature?: number; timeoutMs?: number }): Promise<T> {
  const res = await generate({
    model: model(),
    contents: opts.prompt,
    config: { systemInstruction: opts.system, responseMimeType: "application/json", temperature: opts.temperature ?? 0.2 },
  }, opts.timeoutMs);
  const u = res.usageMetadata || {};
  const inTok = u.promptTokenCount ?? 0;
  const outTok = (u.candidatesTokenCount ?? 0) + ((u as any).thoughtsTokenCount ?? 0);
  const cost = (inTok * Number(process.env.GEMINI_PRICE_IN_PER_M || 0.3) + outTok * Number(process.env.GEMINI_PRICE_OUT_PER_M || 2.5)) / 1e6;
  await q("INSERT INTO ai_usage (run_id, purpose, model, input_tokens, output_tokens, cost_usd) VALUES ($1,$2,$3,$4,$5,$6)",
    [opts.runId ?? null, opts.purpose, model(), inTok, outTok, cost]).catch(() => {});
  const text = (res.text || "").trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  return JSON.parse(text) as T;
}
