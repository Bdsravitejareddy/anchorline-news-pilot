import json, urllib.request, datetime as dt
SYMS = ["SPY","NVDA","AMD","AAPL","MSFT","META","AMZN","GOOGL","TSLA","NFLX","INTC","ORCL","CRM","PFE","MRK","JNJ","UNH","BA","CAT","XOM"]
p1 = int(dt.datetime(2026,11,27,tzinfo=dt.timezone.utc).timestamp()); p2 = int(dt.datetime(2026,12,16,tzinfo=dt.timezone.utc).timestamp())
out = {}
for s in SYMS:
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{s}?period1={p1}&period2={p2}&interval=1d"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    r = json.load(urllib.request.urlopen(req, timeout=30))["chart"]["result"][0]
    q = r["indicators"]["quote"][0]; ts = r["timestamp"]
    rows = []
    for i, t in enumerate(ts):
        if q["open"][i] is None: continue
        rows.append({"date": dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%Y-%m-%d"), "o": q["open"][i], "h": q["high"][i], "l": q["low"][i], "c": q["close"][i], "v": q["volume"][i]})
    out[s] = rows
    print(s, len(rows), rows[0]["date"], rows[-1]["date"])
json.dump(out, open("bars.json","w"))
