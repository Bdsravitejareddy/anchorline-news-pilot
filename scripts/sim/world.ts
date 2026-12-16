// Simulated world for end-to-end tests: a controllable clock, a fake Alpaca paper broker + market data,
// fake news feeds and a scripted Gemini. Every outside HTTP call the app makes goes through `fetch`, which is
// replaced here, so the real application code runs unmodified against mock data. Nothing reaches the internet.

/* ------------------------------------------------------------------ clock */
const RealDate = Date;
let SIM_NOW = RealDate.now();
class FakeDate extends RealDate {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(...args: any[]) {
    // @ts-expect-error -- forwarding Date's overloaded constructor
    if (args.length === 0) super(SIM_NOW); else super(...args);
  }
  static now() { return SIM_NOW; }
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).Date = FakeDate;

/** Sim week is in January (EST = UTC−5). */
const NY_OFFSET_H = 5;
export const atNY = (day: string, hhmm: string) => RealDate.parse(`${day}T${hhmm}:00Z`) + NY_OFFSET_H * 3600_000;
export const nowMs = () => SIM_NOW;
const nyParts = (ms = SIM_NOW) => {
  const d = new RealDate(ms - NY_OFFSET_H * 3600_000);
  return { day: d.toISOString().slice(0, 10), mins: d.getUTCHours() * 60 + d.getUTCMinutes(), dow: d.getUTCDay() };
};
const iso = (ms: number) => new RealDate(ms).toISOString();

/* ------------------------------------------------------------------ market */
export type Asset = { symbol: string; name: string; exchange: string; tradable?: boolean };
/** Intraday path per NY day: [["09:30", 47.1], ["11:00", 49.9], ...]; a point before 09:30 is a pre-market print. */
export type Path = Record<string, [string, number][]>;
export type SymbolSpec = { asset: Asset; prevClose: number; dayBefore?: number; path: Path };

export const world = {
  days: [] as string[],
  symbols: new Map<string, SymbolSpec>(),
  benzinga: [] as { id: number; headline: string; summary: string; url: string; symbols: string[]; created_at: string }[],
  businesswire: [] as { title: string; link: string; description: string; pubMs: number }[],
  fail: {
    geminiKeys: new Set<string>(),      // keys that answer 429
    geminiMalformedOnce: false,         // next analysis call returns broken JSON
    geminiHang: 0,                      // the next N Gemini calls never answer (to test the per-call time limit)
    alpacaOrder500: new Set<string>(),  // symbols whose order POST returns 500
    prnewswire403: true,
  },
  ai: {
    /** Candidates the scripted analyst proposes in the next analysis call. */
    plan: [] as PlanItem[],
    /** Scripted classifications by email subject. */
    emails: new Map<string, object>(),
    lastAnalysisPrompt: "",
    calls: [] as { purpose: string; key: string; status: number }[],
  },
  unmocked: [] as string[],
};
export type PlanItem = { symbol: string; conviction: number; move?: number; cite?: "auto" | "bogus" | { symbolOf: string }; catalyst?: string };

function minsOf(hhmm: string) { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; }
const dayIdx = (day: string) => world.days.indexOf(day);

/** Price of a symbol at sim time (linear between path points; previous close outside the day). */
export function priceAt(sym: string, ms = SIM_NOW): { p: number; t: number } | null {
  const s = world.symbols.get(sym); if (!s) return null;
  const { day, mins } = nyParts(ms);
  // walk back to the most recent day with a path at/before now
  for (let i = Math.max(dayIdx(day), -1); i >= -1; i--) {
    const d = i >= 0 ? world.days[i] : null;
    if (d && d !== day && d > day) continue;
    const pts = d ? s.path[d] : undefined;
    if (!d || !pts?.length) { if (i === -1 || !d) return { p: s.prevClose, t: atNY(world.days[0], "16:00") - 86400_000 * 3 }; continue; }
    if (d < day || mins >= minsOf(pts[pts.length - 1][0])) {
      const last = pts[pts.length - 1];
      return { p: last[1], t: atNY(d, last[0]) };
    }
    const before = pts.filter(([t]) => minsOf(t) <= mins);
    if (!before.length) continue; // nothing printed yet today → previous day
    const a = before[before.length - 1], b = pts.find(([t]) => minsOf(t) > mins)!;
    const f = (mins - minsOf(a[0])) / (minsOf(b[0]) - minsOf(a[0]));
    return { p: +(a[1] + (b[1] - a[1]) * f).toFixed(2), t: SIM_NOW };
  }
  return { p: s.prevClose, t: SIM_NOW };
}
function sessionPts(sym: string, day: string) { return (world.symbols.get(sym)?.path[day] || []).filter(([t]) => minsOf(t) >= minsOf("09:30")); }
function dailyBar(sym: string, day: string, uptoMs = SIM_NOW) {
  const pts = sessionPts(sym, day).filter(([t]) => atNY(day, t) <= uptoMs);
  if (!pts.length) return null;
  const ps = pts.map(p => p[1]);
  return { t: `${day}T05:00:00Z`, o: ps[0], h: Math.max(...ps), l: Math.min(...ps), c: priceAt(sym, uptoMs)!.p, v: 100000 };
}
function closeOf(sym: string, day: string) { const p = sessionPts(sym, day); return p.length ? p[p.length - 1][1] : null; }

export function marketOpen(ms = SIM_NOW) {
  const { day, mins, dow } = nyParts(ms);
  return dow >= 1 && dow <= 5 && world.days.includes(day) && mins >= 570 && mins < 960;
}

/* ------------------------------------------------------------------ broker */
type Ord = {
  id: string; client_order_id: string; symbol: string; side: "buy" | "sell"; qty: string; filled_qty: string; filled_avg_price: string | null;
  status: string; type: string; order_class: string; submitted_at: string; filled_at: string | null; time_in_force: string;
  limit_price?: string | null; stop_price?: string | null; legs?: Ord[] | null; parent?: string;
};
export const broker = {
  cash: 100000,
  pos: new Map<string, { qty: number; cost: number }>(),
  orders: [] as Ord[],
  seq: 1,
  equityLog: [] as { t: number; equity: number }[],
};
const LIVE = new Set(["new", "accepted", "held", "pending_new"]);

function equity(ms = SIM_NOW) {
  let v = broker.cash;
  for (const [s, p] of broker.pos) v += p.qty * (priceAt(s, ms)?.p ?? 0);
  return v;
}
function fill(o: Ord, px: number) {
  const qty = Number(o.qty);
  o.status = "filled"; o.filled_qty = String(qty); o.filled_avg_price = px.toFixed(2); o.filled_at = iso(SIM_NOW);
  const p = broker.pos.get(o.symbol) || { qty: 0, cost: 0 };
  if (o.side === "buy") { broker.cash -= qty * px; p.qty += qty; p.cost += qty * px; }
  else { broker.cash += qty * px; const avg = p.qty ? p.cost / p.qty : 0; p.qty -= qty; p.cost -= qty * avg; }
  if (p.qty > 0) broker.pos.set(o.symbol, p); else broker.pos.delete(o.symbol);
  if (o.legs && o.order_class === "bracket" && o.side === "buy") for (const l of o.legs) l.status = l.type === "limit" ? "new" : "held";
}
/** Advance broker state to SIM_NOW: fill market orders when open, trigger bracket legs, expire day orders at the close. */
export function tick() {
  if (!marketOpen()) {
    const { mins } = nyParts();
    if (mins >= 960) for (const o of broker.orders) if (o.time_in_force === "day" && LIVE.has(o.status)) o.status = "expired";
    return;
  }
  for (const o of broker.orders) {
    const px = priceAt(o.symbol)?.p; if (!px) continue;
    if (o.type === "market" && LIVE.has(o.status)) fill(o, px);
    if (o.order_class === "oco") {
      const sl = o.legs?.[0];
      if (LIVE.has(o.status) && px >= Number(o.limit_price)) { fill(o, Number(o.limit_price)); if (sl) sl.status = "canceled"; }
      else if (sl && LIVE.has(sl.status) && px <= Number(sl.stop_price)) { fill(sl, px); o.status = "canceled"; }
      continue;
    }
    if (o.status === "filled" && o.legs) {
      const tp = o.legs.find(l => l.type === "limit"), sl = o.legs.find(l => l.type === "stop");
      if (tp && LIVE.has(tp.status) && px >= Number(tp.limit_price)) { fill(tp, Number(tp.limit_price)); if (sl) sl.status = "canceled"; }
      else if (sl && LIVE.has(sl.status) && px <= Number(sl.stop_price)) { fill(sl, Math.min(px, Number(sl.stop_price))); if (tp) tp.status = "canceled"; }
    }
  }
}
/** Move the clock forward in 5-minute steps so stops/targets trigger along the price path. */
export function advanceTo(ms: number) {
  while (SIM_NOW < ms) {
    SIM_NOW = Math.min(ms, SIM_NOW + 5 * 60_000);
    tick();
    const { mins } = nyParts();
    if (mins === 960) broker.equityLog.push({ t: SIM_NOW, equity: equity() });
  }
}
export function setClock(ms: number) { SIM_NOW = ms; }

const findOrder = (id: string): Ord | null => {
  for (const o of broker.orders) { if (o.id === id) return o; for (const l of o.legs || []) if (l.id === id) return l; }
  return null;
};
const newId = () => `sim-${String(broker.seq++).padStart(4, "0")}`;

function json(body: unknown, status = 200) {
  return new Response(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function brokerApi(method: string, url: URL, body: unknown): Response {
  tick();
  const p = url.pathname;
  const { day, mins } = nyParts();
  if (p === "/v2/account") {
    const eq = equity();
    return json({ id: "sim", status: "ACTIVE", currency: "USD", cash: broker.cash.toFixed(2), equity: eq.toFixed(2), portfolio_value: eq.toFixed(2),
      buying_power: broker.cash.toFixed(2), last_equity: (broker.equityLog.at(-1)?.equity ?? 100000).toFixed(2) });
  }
  if (p === "/v2/clock") {
    const open = marketOpen();
    let nextOpenDay = world.days.find(d => d > day || (d === day && mins < 570)) ?? world.days[world.days.length - 1];
    if (open) nextOpenDay = world.days.find(d => d > day) ?? day;
    const closeDay = world.days.find(d => d > day || (d === day && mins < 960)) ?? day;
    return json({ is_open: open, timestamp: iso(SIM_NOW), next_open: iso(atNY(nextOpenDay, "09:30")).replace("Z", "-05:00").replace(/(\d\d:\d\d:\d\d)\.\d+/, "$1"),
      next_close: iso(atNY(closeDay, "16:00")) });
  }
  if (p === "/v2/calendar") {
    const s = url.searchParams.get("start")!, e = url.searchParams.get("end")!;
    return json(world.days.filter(d => d >= s && d <= e).map(date => ({ date, open: "09:30", close: "16:00" })));
  }
  if (p === "/v2/positions") {
    return json([...broker.pos].map(([symbol, x]) => {
      const cp = priceAt(symbol)!.p, mv = x.qty * cp, avg = x.cost / x.qty;
      return { symbol, qty: String(x.qty), avg_entry_price: avg.toFixed(2), current_price: cp.toFixed(2), market_value: mv.toFixed(2),
        unrealized_pl: (mv - x.cost).toFixed(2), unrealized_plpc: ((mv / x.cost) - 1).toFixed(4) };
    }));
  }
  if (p.startsWith("/v2/assets/")) {
    const sym = decodeURIComponent(p.split("/").pop()!);
    const s = world.symbols.get(sym);
    if (!s) return json({ code: 40410000, message: "asset not found" }, 404);
    return json({ symbol: sym, name: s.asset.name, exchange: s.asset.exchange, status: "active", tradable: s.asset.tradable ?? true, shortable: true });
  }
  if (p === "/v2/orders" && method === "POST") {
    const b = body as { symbol: string; qty: string; side: "buy" | "sell"; type: string; time_in_force: string; order_class?: string; client_order_id: string;
      take_profit?: { limit_price: string }; stop_loss?: { stop_price: string } };
    if (world.fail.alpacaOrder500.has(b.symbol)) return json({ message: "internal server error" }, 500);
    const px = priceAt(b.symbol)?.p ?? 0;
    if (b.side === "buy" && Number(b.qty) * px > broker.cash) return json({ code: 40310000, message: "insufficient buying power" }, 403);
    // Like Alpaca: shares held for a live protective sell (bracket take-profit leg, OCO parent) are not available.
    const reserved = broker.orders.filter(o => o.symbol === b.symbol).flatMap(o => [o, ...(o.legs || [])])
      .filter(o => o.side === "sell" && LIVE.has(o.status) && (o.type === "limit" || o.order_class === "simple")).reduce((n, o) => n + Number(o.qty), 0);
    if (b.side === "sell" && (broker.pos.get(b.symbol)?.qty ?? 0) - reserved < Number(b.qty)) return json({ code: 40310000, message: "insufficient qty available for order" }, 403);
    const base = { client_order_id: b.client_order_id, symbol: b.symbol, filled_qty: "0", filled_avg_price: null, submitted_at: iso(SIM_NOW), filled_at: null };
    const o: Ord = { ...base, id: newId(), side: b.side, qty: b.qty, status: "accepted", type: b.type, order_class: b.order_class || "simple", time_in_force: b.time_in_force, legs: null };
    if (b.order_class === "oco") {
      o.limit_price = b.take_profit!.limit_price; o.status = "new";
      o.legs = [{ ...base, id: newId(), client_order_id: `${b.client_order_id}-sl`, side: "sell", qty: b.qty, status: "new", type: "stop", order_class: "oco", time_in_force: b.time_in_force, stop_price: b.stop_loss!.stop_price, parent: o.id }];
    }
    if (b.order_class === "bracket") {
      o.legs = [
        { ...base, id: newId(), client_order_id: `${b.client_order_id}-tp`, side: "sell", qty: b.qty, status: "held", type: "limit", order_class: "bracket", time_in_force: b.time_in_force, limit_price: b.take_profit!.limit_price, parent: o.id },
        { ...base, id: newId(), client_order_id: `${b.client_order_id}-sl`, side: "sell", qty: b.qty, status: "held", type: "stop", order_class: "bracket", time_in_force: b.time_in_force, stop_price: b.stop_loss!.stop_price, parent: o.id },
      ];
    }
    broker.orders.push(o);
    tick();
    return json(o);
  }
  if (p === "/v2/orders" && method === "GET") {
    const st = url.searchParams.get("status") || "all", after = url.searchParams.get("after");
    let list = broker.orders.slice().reverse();
    if (st === "open") list = [...list.filter(o => LIVE.has(o.status)), ...broker.orders.flatMap(o => o.legs || []).filter(l => LIVE.has(l.status))];
    if (st === "closed") list = list.filter(o => !LIVE.has(o.status));
    if (after) list = list.filter(o => o.submitted_at > after);
    // Alpaca lists filled leg orders as their own entries too when nested=false; with nested=true they sit inside the parent.
    const legsAsOrders = st === "closed" ? broker.orders.flatMap(o => o.legs || []).filter(l => !LIVE.has(l.status) && (!after || (l.filled_at ?? l.submitted_at) > after)) : [];
    return json([...list, ...legsAsOrders]);
  }
  const m = p.match(/^\/v2\/orders\/(.+)$/);
  if (m) {
    const o = findOrder(m[1]);
    if (!o) return json({ message: "order not found" }, 404);
    if (method === "DELETE") { if (LIVE.has(o.status)) o.status = "canceled"; return new Response(null, { status: 204 }); }
    return json(o);
  }
  if (p === "/v2/account/portfolio/history") {
    const log = [{ t: atNY(world.days[0], "09:30") - 86400_000, equity: 100000 }, ...broker.equityLog, { t: SIM_NOW, equity: equity() }];
    return json({ timestamp: log.map(x => Math.floor(x.t / 1000)), equity: log.map(x => +x.equity.toFixed(2)),
      profit_loss: log.map(x => +(x.equity - 100000).toFixed(2)), profit_loss_pct: log.map(x => +((x.equity / 100000) - 1).toFixed(5)), base_value: 100000 });
  }
  world.unmocked.push(`${method} paper-api ${p}`);
  return json({ message: "not mocked" }, 404);
}

function snapshot(sym: string) {
  const { day } = nyParts();
  const lt = priceAt(sym); if (!lt) return null;
  const i = dayIdx(day);
  const today = dailyBar(sym, day);
  const prevDays = world.days.slice(0, i >= 0 ? i : world.days.length).filter(d => d < day);
  const s = world.symbols.get(sym)!;
  const barOf = (d: string | undefined, fallback: number) => d ? dailyBar(sym, d, atNY(d, "16:00")) : { t: "prev", o: fallback, h: fallback, l: fallback, c: fallback, v: 0 };
  const latestDone = prevDays.at(-1), beforeThat = prevDays.at(-2);
  const lastBar = latestDone ? barOf(latestDone, s.prevClose) : { t: `${world.days[0]}T05:00:00Z`.replace(world.days[0], "2027-01-08"), o: s.dayBefore ?? s.prevClose, h: s.prevClose, l: s.prevClose, c: s.prevClose, v: 1 };
  const bar2 = beforeThat ? barOf(beforeThat, s.prevClose) : latestDone ? { t: "2027-01-08T05:00:00Z", o: s.dayBefore ?? s.prevClose, h: s.prevClose, l: s.prevClose, c: s.prevClose, v: 1 } : { t: "2027-01-07T05:00:00Z", o: s.dayBefore ?? s.prevClose, h: s.dayBefore ?? s.prevClose, l: s.dayBefore ?? s.prevClose, c: s.dayBefore ?? s.prevClose, v: 1 };
  return today
    ? { latestTrade: { p: lt.p, t: iso(lt.t) }, dailyBar: today, prevDailyBar: lastBar }
    : { latestTrade: { p: lt.p, t: iso(lt.t) }, dailyBar: lastBar, prevDailyBar: bar2 };
}

function dataApi(url: URL): Response {
  tick();
  const p = url.pathname;
  let m = p.match(/^\/v2\/stocks\/([^/]+)\/trades\/latest$/);
  if (m) { const x = priceAt(decodeURIComponent(m[1])); return x ? json({ trade: { p: x.p, t: iso(x.t) } }) : json({ message: "not found" }, 404); }
  if (p === "/v2/stocks/trades/latest") {
    const out: Record<string, { p: number; t: string }> = {};
    for (const s of (url.searchParams.get("symbols") || "").split(",")) { const x = priceAt(s); if (x) out[s] = { p: x.p, t: iso(x.t) }; }
    return json({ trades: out });
  }
  if (p === "/v2/stocks/snapshots") {
    const out: Record<string, unknown> = {};
    for (const s of (url.searchParams.get("symbols") || "").split(",")) { const x = world.symbols.has(s) ? snapshot(s) : null; if (x) out[s] = x; }
    return json(out);
  }
  m = p.match(/^\/v2\/stocks\/([^/]+)\/bars$/);
  if (m) {
    const sym = decodeURIComponent(m[1]); const s = url.searchParams.get("start")!, e = url.searchParams.get("end") || "9999";
    return json({ bars: world.days.filter(d => d >= s && d <= e).map(d => dailyBar(sym, d, Math.min(SIM_NOW, atNY(d, "16:00")))).filter(Boolean) });
  }
  if (p === "/v1beta1/news") {
    const start = RealDate.parse(url.searchParams.get("start")!);
    const items = world.benzinga.filter(n => RealDate.parse(n.created_at) >= start && RealDate.parse(n.created_at) <= SIM_NOW)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    return json({ news: items.map(n => ({ ...n, source: "benzinga", updated_at: n.created_at })), next_page_token: null });
  }
  world.unmocked.push(`data ${p}`);
  return json({ message: "not mocked" }, 404);
}

/* ------------------------------------------------------------------ Gemini (scripted) */
function geminiReply(obj: unknown) {
  return json({ candidates: [{ content: { role: "model", parts: [{ text: typeof obj === "string" ? obj : JSON.stringify(obj) }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 3000, candidatesTokenCount: 400, totalTokenCount: 3400 } });
}
function gemini(req: { body: string; key: string }): Response {
  const all = req.body;
  const purpose = /event-driven equity analyst/.test(all) ? "analysis" : /compliance officer/.test(all) ? "rule_check"
    : /You process emails/.test(all) ? "email_classify" : /answer the investment head's questions/.test(all) ? "email_answer"
    : /post-mortems/.test(all) ? "lesson" : "unknown";
  if (world.fail.geminiKeys.has(req.key)) {
    world.ai.calls.push({ purpose, key: req.key, status: 429 });
    return json({ error: { code: 429, message: "You exceeded your current quota, please check your plan and billing details.", status: "RESOURCE_EXHAUSTED" } }, 429);
  }
  world.ai.calls.push({ purpose, key: req.key, status: 200 });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const body = JSON.parse(all) as any;
  const prompt: string = body?.contents?.[0]?.parts?.map((x: { text?: string }) => x.text || "").join("\n") ?? "";

  if (purpose === "analysis") {
    world.ai.lastAnalysisPrompt = prompt;
    if (world.fail.geminiMalformedOnce) { world.fail.geminiMalformedOnce = false; return geminiReply("{\"candidates\": [ {\"symbol\": \"NOVA\", "); }
    const lines = [...prompt.matchAll(/^\[(\d+)\] \(([a-z_0-9]+), [^)]*\) ([A-Z0-9.,-]+) \| (.*)$/gm)].map(x => ({ id: Number(x[1]), syms: x[3].split(","), text: x[4] }));
    const idFor = (sym: string) => lines.find(l => l.syms.includes(sym))?.id;
    const candidates = world.ai.plan.map(c => {
      const id = c.cite === "bogus" ? 999999 : typeof c.cite === "object" ? idFor(c.cite.symbolOf) : idFor(c.symbol);
      return { symbol: c.symbol, news_ids: id ? [id] : [], catalyst: c.catalyst ?? `Scripted catalyst for ${c.symbol}`,
        thesis: `Scripted thesis: ${c.symbol} should outperform SPY over the holding window.`, conviction: c.conviction,
        expected_move_pct: c.move ?? 4, horizon_days: 2, risks: "Scripted risk.", sector: world.symbols.get(c.symbol)?.asset.exchange === "OTC" ? "Other" : "Information Technology" };
    }).filter(c => c.news_ids.length || c.symbol === "NOCITE");
    world.ai.plan = [];
    return geminiReply({ candidates, macro_note: "Scripted macro note.", no_trade_reason: candidates.length ? null : "Scripted: nothing qualifies." });
  }
  if (purpose === "rule_check") {
    const symbols = [...prompt.matchAll(/^- ([A-Z.]+) \(/gm)].map(x => x[1]);
    const noTech = /technology/i.test(prompt);
    return geminiReply({ verdicts: symbols.map(s => ({ symbol: s, allowed: !(noTech && s === "NOVA2"), why: "scripted compliance verdict" })) });
  }
  if (purpose === "email_classify") {
    const subj = /Email subject: (.*)/.exec(prompt)?.[1]?.trim() ?? "";
    return geminiReply(world.ai.emails.get(subj) ?? { classification: "other", summary: "" });
  }
  if (purpose === "email_answer") return geminiReply({ answer: "Scripted answer: completed trades and returns are listed on the dashboard; numbers come from the trades table." });
  if (purpose === "lesson") return geminiReply({ lesson: "Scripted lesson: the catalyst played out as expected." });
  return geminiReply({});
}

/* ------------------------------------------------------------------ news feeds */
const rss = (items: { title: string; link: string; description: string; pubMs: number }[]) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>sim</title>${items.filter(i => i.pubMs <= SIM_NOW).map(i =>
    `<item><title><![CDATA[${i.title}]]></title><link>${i.link}</link><guid>${i.link}</guid><description><![CDATA[${i.description}]]></description><pubDate>${new RealDate(i.pubMs).toUTCString()}</pubDate></item>`).join("")}</channel></rss>`;

/* ------------------------------------------------------------------ fetch router */
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  const method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
  const rawBody = init?.body ?? (input instanceof Request ? await input.clone().text() : undefined);
  const bodyText = typeof rawBody === "string" ? rawBody : rawBody ? String(rawBody) : "";
  const h = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
  switch (url.hostname) {
    case "paper-api.alpaca.markets": return brokerApi(method, url, bodyText ? JSON.parse(bodyText) : null);
    case "data.alpaca.markets": return dataApi(url);
    case "generativelanguage.googleapis.com":
      if (world.fail.geminiHang > 0) { // a request that never answers
        world.fail.geminiHang--;
        world.ai.calls.push({ purpose: "hang", key: h.get("x-goog-api-key") || "", status: 0 });
        return new Promise<Response>(() => {});
      }
      return gemini({ body: bodyText, key: h.get("x-goog-api-key") || url.searchParams.get("key") || "" });
    case "www.prnewswire.com": return world.fail.prnewswire403 ? new Response("Access denied", { status: 403 }) : new Response(rss([]), { status: 200 });
    case "feed.businesswire.com": return new Response(rss(world.businesswire), { status: 200 });
    case "www.federalreserve.gov": return new Response(rss([]), { status: 200 });
    case "www.fda.gov": return new Response(rss([]), { status: 200 }); // discovery candidate: no items, so it is not admitted
    case "news.google.com": return new Response(rss([]), { status: 200 }); // broad Google News queries (empty in the sim)
    case "www.sec.gov":
      return url.pathname.endsWith("company_tickers.json") ? json({}) : new Response(`<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"></feed>`, { status: 200 });
    case "localhost": case "127.0.0.1": return realFetch(input, init);
  }
  world.unmocked.push(`${method} ${url.hostname}${url.pathname}`);
  throw new TypeError(`fetch failed (sim: ${url.hostname} is not mocked)`);
}) as typeof fetch;
