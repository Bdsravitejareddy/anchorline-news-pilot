"use client";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { SOURCE_COLORS } from "./colors";

export type TrustSeriesSource = { key: string; name: string; current: number };
export type TrustSeriesPoint = { source_key: string; t: number; old: number | null; trust: number };


const dayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", day: "numeric", month: "short" });
const tipFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });

/** Learned trust per source over time (step line; carried forward between updates). */
export default function TrustChart({ sources, points, height = 260 }: { sources: TrustSeriesSource[]; points: TrustSeriesPoint[]; height?: number }) {
  if (!points.length) {
    return <div className="empty"><p>No trust updates yet — each source&apos;s line starts moving after its first closed trade.</p></div>;
  }
  const active = sources.filter(s => points.some(p => p.source_key === s.key));
  const times = [...new Set(points.map(p => p.t))].sort((a, b) => a - b);
  const t0 = times[0] - 60_000, tEnd = Math.max(Date.now(), times[times.length - 1]);
  // Start each line at its pre-first-update trust.
  const last: Record<string, number> = {};
  for (const s of active) {
    const first = points.find(p => p.source_key === s.key);
    last[s.key] = first?.old ?? first?.trust ?? s.current;
  }
  const rows: Record<string, number>[] = [{ t: t0, ...last }];
  for (const t of times) {
    for (const p of points.filter(x => x.t === t)) last[p.source_key] = p.trust;
    rows.push({ t, ...last });
  }
  rows.push({ t: tEnd, ...last });
  const name = (k: string) => sources.find(s => s.key === k)?.name ?? k;
  return (
    <div className="chart" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={rows} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
          <CartesianGrid stroke="#e7ebf0" vertical={false} />
          <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={v => dayFmt.format(new Date(v))} tick={{ fontSize: 12, fill: "#6b7280" }} stroke="#d1d5db" minTickGap={28} />
          <YAxis domain={[0, 1]} ticks={[0, 0.25, 0.5, 0.75, 1]} tick={{ fontSize: 12, fill: "#6b7280" }} stroke="#d1d5db" width={36} />
          <ReferenceLine y={0.5} stroke="#d1d5db" strokeDasharray="4 4" />
          <Tooltip labelFormatter={v => `${tipFmt.format(new Date(Number(v)))} NY`} formatter={(v, k) => [Number(v).toFixed(3), name(String(k))]} />
          {active.map(s => (
            <Line key={s.key} type="stepAfter" dataKey={s.key} stroke={SOURCE_COLORS[sources.indexOf(s) % SOURCE_COLORS.length]} strokeWidth={2} dot={false} isAnimationActive={false} />
          ))}
        </LineChart>
      </ResponsiveContainer>
      <div className="chart-legend">
        {active.map(s => (
          <span key={s.key}><i style={{ background: SOURCE_COLORS[sources.indexOf(s) % SOURCE_COLORS.length] }} />{s.name}</span>
        ))}
      </div>
    </div>
  );
}
