"use client";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export type ChartPoint = { t: number; equity: number; spy: number | null };

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const dayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", day: "numeric", month: "short" });
const tipFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * Equity curve. `scale` multiplies every value (family share = share_pct/100).
 * If points carry a SPY price, a "same money in SPY" benchmark line is drawn, rebased to the first point's equity.
 */
export default function EquityChart({ points, scale = 1, baseline, height = 280, showBenchmark = true }: {
  points: ChartPoint[]; scale?: number; baseline?: number; height?: number; showBenchmark?: boolean;
}) {
  if (!points.length) return <div className="empty"><p>No equity history yet — the curve appears once the system records its first snapshot.</p></div>;
  const firstSpy = points.find(p => p.spy && p.spy > 0)?.spy ?? null;
  const firstEq = points[0].equity;
  const data = points.map(p => ({
    t: p.t,
    equity: Math.round(p.equity * scale * 100) / 100,
    spy: showBenchmark && firstSpy && p.spy ? Math.round(firstEq * (p.spy / firstSpy) * scale * 100) / 100 : null,
  }));
  const hasSpy = data.some(d => d.spy !== null);
  return (
    <div className="chart" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 12, bottom: 4, left: 8 }}>
          <CartesianGrid stroke="#e7ebf0" vertical={false} />
          <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={v => dayFmt.format(new Date(v))} tick={{ fontSize: 12, fill: "#5b6676" }} stroke="#cfd6df" minTickGap={24} />
          <YAxis tickFormatter={v => usd.format(v)} tick={{ fontSize: 12, fill: "#5b6676" }} stroke="#cfd6df" width={84} domain={["auto", "auto"]} />
          <Tooltip
            labelFormatter={v => `${tipFmt.format(new Date(Number(v)))} NY`}
            formatter={(v, name) => [usd.format(Number(v)), name === "equity" ? "Portfolio" : "Same money in SPY"]}
          />
          {baseline ? <ReferenceLine y={baseline * scale} stroke="#9aa5b4" strokeDasharray="4 4" /> : null}
          {hasSpy ? <Line type="monotone" dataKey="spy" stroke="#9aa5b4" strokeWidth={1.5} dot={false} connectNulls isAnimationActive={false} /> : null}
          <Line type="monotone" dataKey="equity" stroke="#0f6e6e" strokeWidth={2.25} dot={data.length < 20} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
      <div className="chart-legend">
        <span><i style={{ background: "#0f6e6e" }} /> Portfolio{scale !== 1 ? " (your share)" : ""}</span>
        {hasSpy ? <span><i style={{ background: "#9aa5b4" }} /> Same money in SPY</span> : null}
        {baseline ? <span><i className="dashed" /> Starting value</span> : null}
      </div>
    </div>
  );
}
