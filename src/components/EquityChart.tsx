"use client";
import { Area, AreaChart, CartesianGrid, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export type ChartPoint = { t: number; equity: number; spy: number | null };

const ACCENT = "#14857f";
const BENCH = "#9ca3af";
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const dayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", day: "numeric", month: "short" });
const hourFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false });
const tipFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * Equity curve. `scale` multiplies every value (family share = share_pct/100).
 * If points carry a SPY price, a "same money in SPY" benchmark line is drawn, rebased to the first point's equity.
 * `compact` hides the legend and Y axis (owner summary).
 */
export default function EquityChart({ points, scale = 1, baseline, height = 280, showBenchmark = true, compact = false, label = "Portfolio" }: {
  points: ChartPoint[]; scale?: number; baseline?: number; height?: number; showBenchmark?: boolean; compact?: boolean; label?: string;
}) {
  if (!points.length) {
    return (
      <div className="empty" style={{ minHeight: Math.min(height, 200), display: "grid", placeItems: "center" }}>
        <p>No value history yet — the line appears once the system records its first snapshot.</p>
      </div>
    );
  }
  const firstSpy = points.find(p => p.spy && p.spy > 0)?.spy ?? null;
  const firstEq = points[0].equity;
  const data = points.map(p => ({
    t: p.t,
    equity: Math.round(p.equity * scale * 100) / 100,
    spy: showBenchmark && firstSpy && p.spy ? Math.round(firstEq * (p.spy / firstSpy) * scale * 100) / 100 : null,
  }));
  const hasSpy = data.some(d => d.spy !== null);
  const span = data[data.length - 1].t - data[0].t;
  const intraday = span < 2 * 864e5;
  const base = baseline ? baseline * scale : data[0].equity;
  const vals = data.flatMap(d => [d.equity, d.spy ?? d.equity, base]);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = Math.max((hi - lo) * 0.15, base * 0.004);
  // "Nice" round ticks (e.g. $99,500 / $100,000 / $100,500) instead of arbitrary values.
  const rawStep = (hi - lo + 2 * pad) / 4;
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const step = ([1, 2, 2.5, 5, 10].find(m => m * mag >= rawStep) ?? 10) * mag;
  const yMin = Math.floor((lo - pad) / step) * step, yMax = Math.ceil((hi + pad) / step) * step;
  const ticks: number[] = [];
  for (let v = yMin; v <= yMax + step / 2; v += step) ticks.push(Math.round(v * 100) / 100);
  const usdK = (v: number) => (step < 1000 || Math.abs(v) < 10_000 ? usd.format(v) : `$${(v / 1000).toFixed(step < 10_000 ? 1 : 0)}k`);
  const fmtTick = (v: number) => (intraday ? `${dayFmt.format(new Date(v))} ${hourFmt.format(new Date(v))}` : dayFmt.format(new Date(v)));
  const gid = `eqfill-${Math.round(scale * 1000)}-${compact ? "c" : "f"}`;

  return (
    <div className="chart" style={{ height }}>
      <ResponsiveContainer width="100%" height={compact ? "100%" : "88%"}>
        <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: compact ? 8 : 0 }}>
          <defs>
            <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={ACCENT} stopOpacity={0.18} />
              <stop offset="100%" stopColor={ACCENT} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke="#eef0f3" vertical={false} />
          <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={fmtTick}
            tick={{ fontSize: 11, fill: "#6b7280" }} stroke="#e5e7eb" tickLine={false} minTickGap={40} hide={compact} />
          <YAxis tickFormatter={v => usdK(Number(v))} tick={{ fontSize: 11, fill: "#6b7280" }} stroke="transparent" width={compact ? 0 : 76}
            domain={[yMin, yMax]} ticks={ticks} hide={compact} />
          <Tooltip
            contentStyle={{ borderRadius: 8, border: "1px solid #e5e7eb", fontSize: 12, boxShadow: "0 4px 12px rgba(16,24,40,.08)" }}
            labelFormatter={v => `${tipFmt.format(new Date(Number(v)))} NY`}
            formatter={(v, name) => {
              const n = Number(v);
              const chg = base ? ` (${n >= base ? "+" : "−"}${Math.abs((n / base - 1) * 100).toFixed(2)}%)` : "";
              return [`${usd.format(n)}${chg}`, name === "equity" ? label : "Same money in SPY"];
            }}
          />
          {baseline ? <ReferenceLine y={base} stroke="#cbd2da" strokeDasharray="4 4" /> : null}
          {hasSpy ? <Line type="monotone" dataKey="spy" stroke={BENCH} strokeWidth={1.5} strokeDasharray="5 4" dot={false} connectNulls isAnimationActive={false} /> : null}
          <Area type="monotone" dataKey="equity" stroke={ACCENT} strokeWidth={2.25} fill={`url(#${gid})`}
            dot={data.length < 12 ? { r: 2.5, fill: ACCENT, strokeWidth: 0 } : false} activeDot={{ r: 4 }} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
      {compact ? null : (
        <div className="chart-legend">
          <span><i style={{ background: ACCENT }} /> {label}</span>
          {hasSpy ? <span><i className="dashed" /> Same money in SPY</span> : null}
          {baseline ? <span><i style={{ background: "#cbd2da" }} /> Starting value</span> : null}
        </div>
      )}
    </div>
  );
}
