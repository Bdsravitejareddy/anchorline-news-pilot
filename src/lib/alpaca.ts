// Alpaca REST client. PAPER ONLY: the trading base URL is hard-wired and cannot be overridden.
const TRADE = "https://paper-api.alpaca.markets";
const DATA = "https://data.alpaca.markets";

function headers() {
  const k = process.env.ALPACA_KEY_ID, s = process.env.ALPACA_SECRET_KEY;
  if (!k || !s) throw new Error("ALPACA_KEY_ID / ALPACA_SECRET_KEY not set");
  return { "APCA-API-KEY-ID": k, "APCA-API-SECRET-KEY": s, "Content-Type": "application/json" };
}
async function call<T>(base: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(base + path, { ...init, headers: { ...headers(), ...(init.headers || {}) }, cache: "no-store" });
  const text = await res.text();
  if (!res.ok) throw new Error(`Alpaca ${init.method || "GET"} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : null) as T;
}

export type Account = { equity: string; cash: string; buying_power: string; last_equity: string; portfolio_value: string; status: string };
export type Position = { symbol: string; qty: string; avg_entry_price: string; current_price: string; market_value: string; unrealized_pl: string; unrealized_plpc: string };
export type Order = {
  id: string; client_order_id: string; symbol: string; side: "buy" | "sell"; qty: string; filled_qty: string; filled_avg_price: string | null;
  status: string; type: string; order_class: string; submitted_at: string; filled_at: string | null; legs?: Order[] | null;
};
export type Clock = { is_open: boolean; next_open: string; next_close: string; timestamp: string };
export type CalendarDay = { date: string; open: string; close: string };
export type Asset = { symbol: string; tradable: boolean; shortable: boolean; status: string; exchange: string; name: string };
export type Bar = { t: string; o: number; h: number; l: number; c: number; v: number };
export type Snapshot = { latestTrade?: { p: number; t: string } | null; dailyBar?: Bar | null; prevDailyBar?: Bar | null; minuteBar?: Bar | null };
export type NewsArticle = { id: number; headline: string; summary: string; url: string; symbols: string[]; source: string; created_at: string; updated_at: string };

export const alpaca = {
  account: () => call<Account>(TRADE, "/v2/account"),
  clock: () => call<Clock>(TRADE, "/v2/clock"),
  calendar: (start: string, end: string) => call<CalendarDay[]>(TRADE, `/v2/calendar?start=${start}&end=${end}`),
  positions: () => call<Position[]>(TRADE, "/v2/positions"),
  asset: (symbol: string) => call<Asset>(TRADE, `/v2/assets/${encodeURIComponent(symbol)}`).catch(() => null),
  orders: (status: "open" | "closed" | "all" = "all", after?: string, limit = 500) =>
    call<Order[]>(TRADE, `/v2/orders?status=${status}&limit=${limit}&nested=true&direction=desc${after ? `&after=${after}` : ""}`),
  order: (id: string) => call<Order>(TRADE, `/v2/orders/${id}?nested=true`),
  cancelOrder: (id: string) => call<null>(TRADE, `/v2/orders/${id}`, { method: "DELETE" }),
  /** Bracket buy: market entry + stop-loss + take-profit, whole shares. */
  bracketBuy: (p: { symbol: string; qty: number; stop: number; takeProfit: number; clientOrderId: string }) =>
    call<Order>(TRADE, "/v2/orders", {
      method: "POST",
      body: JSON.stringify({
        symbol: p.symbol, qty: String(p.qty), side: "buy", type: "market", time_in_force: "gtc", order_class: "bracket",
        client_order_id: p.clientOrderId,
        take_profit: { limit_price: p.takeProfit.toFixed(2) }, stop_loss: { stop_price: p.stop.toFixed(2) },
      }),
    }),
  /** Plain market buy (no attached legs). Used before the open, when the pre-market quote is too stale to set a stop from. */
  marketBuy: (symbol: string, qty: number, clientOrderId: string) =>
    call<Order>(TRADE, "/v2/orders", {
      method: "POST",
      body: JSON.stringify({ symbol, qty: String(qty), side: "buy", type: "market", time_in_force: "day", client_order_id: clientOrderId }),
    }),
  /** One-cancels-other sell protecting an existing position: take-profit limit + stop-loss. */
  ocoSell: (p: { symbol: string; qty: number; stop: number; takeProfit: number; clientOrderId: string }) =>
    call<Order>(TRADE, "/v2/orders", {
      method: "POST",
      body: JSON.stringify({
        symbol: p.symbol, qty: String(p.qty), side: "sell", type: "limit", time_in_force: "gtc", order_class: "oco",
        client_order_id: p.clientOrderId,
        take_profit: { limit_price: p.takeProfit.toFixed(2) }, stop_loss: { stop_price: p.stop.toFixed(2) },
      }),
    }),
  marketSell: (symbol: string, qty: number, clientOrderId: string) =>
    call<Order>(TRADE, "/v2/orders", {
      method: "POST",
      body: JSON.stringify({ symbol, qty: String(qty), side: "sell", type: "market", time_in_force: "day", client_order_id: clientOrderId }),
    }),
  portfolioHistory: (period = "1M", timeframe = "1D") =>
    call<{ timestamp: number[]; equity: number[]; profit_loss: number[]; profit_loss_pct: number[]; base_value: number }>(
      TRADE, `/v2/account/portfolio/history?period=${period}&timeframe=${timeframe}&intraday_reporting=market_hours`),
  latestTrade: async (symbol: string) =>
    (await call<{ trade: { p: number } }>(DATA, `/v2/stocks/${encodeURIComponent(symbol)}/trades/latest?feed=iex`)).trade.p,
  latestTrades: async (symbols: string[]) => {
    if (!symbols.length) return {} as Record<string, number>;
    const r = await call<{ trades: Record<string, { p: number }> }>(DATA, `/v2/stocks/trades/latest?feed=iex&symbols=${symbols.map(encodeURIComponent).join(",")}`);
    return Object.fromEntries(Object.entries(r.trades).map(([k, v]) => [k, v.p]));
  },
  /** Snapshots (latest trade, today's and previous daily bar) for many symbols; unknown symbols are simply absent. */
  snapshots: async (symbols: string[]) => {
    const out: Record<string, Snapshot> = {};
    for (let i = 0; i < symbols.length; i += 100) {
      const chunk = symbols.slice(i, i + 100);
      const r = await call<Record<string, Snapshot | null>>(DATA, `/v2/stocks/snapshots?feed=iex&symbols=${chunk.map(encodeURIComponent).join(",")}`);
      for (const [k, v] of Object.entries(r || {})) if (v) out[k] = v;
    }
    return out;
  },
  dailyBars: (symbol: string, start: string, end?: string) =>
    call<{ bars: { t: string; o: number; c: number; h: number; l: number; v: number }[] | null }>(
      DATA, `/v2/stocks/${encodeURIComponent(symbol)}/bars?timeframe=1Day&feed=iex&start=${start}${end ? `&end=${end}` : ""}&limit=50`),
  news: (startIso: string, limit = 50, pageToken?: string) =>
    call<{ news: NewsArticle[]; next_page_token: string | null }>(
      DATA, `/v1beta1/news?start=${encodeURIComponent(startIso)}&limit=${limit}&sort=desc&include_content=false${pageToken ? `&page_token=${pageToken}` : ""}`),
};
