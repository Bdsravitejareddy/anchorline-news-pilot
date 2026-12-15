import json
B = json.load(open("bars.json"))
EQ0, STOP, TP, HOLD, GAP, MAXN = 100000.0, 0.04, 0.08, 3, -0.04, 4
dates = sorted({r["date"] for s in B if s != "SPY" for r in B[s]})
window = [d for d in dates if d >= "2026-12-01"]
idx = {s: {r["date"]: i for i, r in enumerate(B[s])} for s in B}
def row(s, d): return B[s][idx[s][d]] if d in idx[s] else None
def prev(s, d):
    i = idx[s][d]; return B[s][i-1] if i > 0 else None
trades, cash, equity_log = [], EQ0, []
open_pos = []  # dict with exit_day
for d in window:
    # exits first: positions whose exit day is today
    for p in [p for p in open_pos if p["exit_day"] <= d]:
        pass
    # signals: gap-downs at today's open
    cands = []
    for s in B:
        if s == "SPY": continue
        r, pr = row(s, d), prev(s, d)
        if not r or not pr: continue
        gap = r["o"] / pr["c"] - 1
        if gap <= GAP: cands.append((gap, s, r, pr))
    cands.sort()
    n = 0
    for gap, s, r, pr in cands:
        if n >= MAXN: break
        if any(p["sym"] == s for p in open_pos): continue
        equity = cash + sum(p["qty"] * p["entry"] for p in open_pos)
        size = min(equity * 0.07, equity * 0.05)
        qty = int(size // (r["o"] * 1.02))
        if qty < 1 or qty * r["o"] > cash - equity * 0.10: continue
        entry, stop, tp = r["o"], r["o"] * (1 - STOP), r["o"] * (1 + TP)
        di = dates.index(d); exit_day = dates[min(di + HOLD - 1, len(dates) - 1)]
        exit_px, exit_reason, exit_date = None, None, None
        for k in range(di, min(di + HOLD, len(dates))):
            day = dates[k]; rr = row(s, day)
            if not rr: continue
            if rr["l"] <= stop: exit_px, exit_reason, exit_date = min(rr["o"], stop), "stop_loss", day; break
            if rr["h"] >= tp: exit_px, exit_reason, exit_date = max(rr["o"], tp) if rr["o"] >= tp else tp, "take_profit", day; break
        if exit_px is None:
            last = row(s, exit_day); exit_px, exit_reason, exit_date = last["c"], "deadline", exit_day
        pnl = (exit_px - entry) * qty
        cash -= qty * entry
        trades.append({"symbol": s, "entry_date": d, "entry": round(entry, 2), "qty": qty, "gap_pct": round(gap*100, 2),
                       "stop": round(stop, 2), "tp": round(tp, 2), "exit_date": exit_date, "exit": round(exit_px, 2),
                       "exit_reason": exit_reason, "pnl": round(pnl, 2), "ret_pct": round((exit_px/entry-1)*100, 2),
                       "size_pct": round(qty*entry/equity*100, 2), "prev_close": round(pr["c"], 2)})
        cash += qty * exit_px  # settled at exit (simplification: no overlap across the same symbol)
        n += 1
        open_pos.append({"sym": s, "qty": qty, "entry": entry, "exit_day": exit_date})
    open_pos = [p for p in open_pos if p["exit_day"] > d]
for t in trades: print(t)
tot = sum(t["pnl"] for t in trades)
wins = [t for t in trades if t["pnl"] > 0]
spy = [r for r in B["SPY"] if "2026-12-01" <= r["date"] <= "2026-12-14"]
spy_ret = (spy[-1]["c"]/spy[0]["o"]-1)*100
print(f"\ntrades={len(trades)} wins={len(wins)} pnl=${tot:.2f} ret={tot/EQ0*100:.2f}% SPY Dec1-14 buy&hold={spy_ret:.2f}%")
json.dump({"trades": trades, "spy_ret": spy_ret}, open("mock_trades.json","w"), indent=1)
