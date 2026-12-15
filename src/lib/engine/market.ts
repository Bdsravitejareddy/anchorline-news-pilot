// Market reaction context for the analyst prompt: how each news stock has already traded.
// Our US event study (S&P 1500, 2021–2026) found the price reaction matters more than the headline:
// good news is mostly priced in at the open, big gap-ups fade, and news-driven gap-downs rebound.
import { alpaca, type Snapshot } from "../alpaca";
import { nyDate } from "../config";

export type Reaction = {
  symbol: string;
  last: number | null;          // latest trade (may be pre-market)
  lastIsToday: boolean;         // latest trade printed today (NY)
  prevClose: number | null;     // last completed session's close
  open: number | null;          // today's open, once the session has started
  gapPct: number | null;        // today's open vs prevClose
  movePct: number | null;       // last vs prevClose
  sinceOpenPct: number | null;  // last vs today's open
  priorDayPct: number | null;   // last completed session's return (close→close when known, else open→close)
};

const pct = (a: number | null | undefined, b: number | null | undefined) =>
  a && b && b > 0 ? (a / b - 1) * 100 : null;

/** Pure: derive the reaction from an Alpaca snapshot. `today` is the NY date. */
export function reactionFromSnapshot(symbol: string, s: Snapshot, today: string): Reaction {
  const d = s.dailyBar ?? null, p = s.prevDailyBar ?? null;
  const dDay = d?.t ? nyDate(new Date(d.t)) : null;
  const sessionToday = dDay === today;
  // If today's bar exists, the previous close is prevDailyBar; before the open, the latest daily bar IS the previous session.
  const prevBar = sessionToday ? p : d;
  const beforeBar = sessionToday ? null : p;
  const prevClose = prevBar?.c ?? null;
  const open = sessionToday ? d!.o : null;
  const lt = s.latestTrade ?? null;
  const lastIsToday = !!lt?.t && nyDate(new Date(lt.t)) === today;
  const last = lt?.p ?? (sessionToday ? d!.c : prevClose);
  return {
    symbol, last, lastIsToday, prevClose, open,
    gapPct: pct(open, prevClose),
    movePct: lastIsToday ? pct(last, prevClose) : null,
    sinceOpenPct: open && lastIsToday ? pct(last, open) : null,
    priorDayPct: beforeBar ? pct(prevBar?.c, beforeBar.c) : pct(prevBar?.c, prevBar?.o),
  };
}

const f = (x: number | null, digits = 1) => (x === null ? null : `${x >= 0 ? "+" : ""}${x.toFixed(digits)}%`);

/** Pure: one compact line, e.g. "ABC $41.20 today −6.3% (gap −7.1%, since open +0.9%); prior day −4.8%". */
export function formatReaction(r: Reaction, marketOpen: boolean): string {
  const parts: string[] = [];
  const price = r.last ? `$${r.last.toFixed(2)}` : "no price";
  if (r.open !== null) {
    parts.push(`today ${f(r.movePct) ?? "n/a"} (gap ${f(r.gapPct) ?? "n/a"}${r.sinceOpenPct !== null ? `, since open ${f(r.sinceOpenPct)}` : ""})`);
  } else if (r.lastIsToday && r.movePct !== null) {
    parts.push(`${marketOpen ? "today" : "pre-market"} ${f(r.movePct)}`);
  } else {
    parts.push(marketOpen ? "no trade yet today" : "no pre-market trade yet");
  }
  if (r.priorDayPct !== null) parts.push(`prior day ${f(r.priorDayPct)}`);
  return `${r.symbol} ${price} ${parts.join("; ")}`;
}

/** Reactions for the given symbols (plus SPY). Failures return an empty map: the analysis still runs on news alone. */
export async function marketReactions(symbols: string[], today = nyDate()): Promise<Map<string, Reaction>> {
  const uniq = [...new Set([...symbols, "SPY"])].filter(s => /^[A-Z]{1,5}(\.[A-Z])?$/.test(s)).slice(0, 300);
  const snaps = await alpaca.snapshots(uniq).catch(() => ({} as Record<string, Snapshot>));
  return new Map(Object.entries(snaps).map(([sym, s]) => [sym, reactionFromSnapshot(sym, s, today)]));
}
