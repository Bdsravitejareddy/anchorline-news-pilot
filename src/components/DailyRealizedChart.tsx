"use client";
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export type DailyRealizedPoint = { date: string; pnl: number; trades: number; wins: number };

const UP = "#34D399";
const DOWN = "#F87171";
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd0 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const dayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });

function signedUsd(v: number, cents = true): string {
  const f = cents ? usd : usd0;
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${f.format(Math.abs(v))}`;
}

export default function DailyRealizedChart({
  data,
  scale = 1,
  height = 240,
}: {
  data: DailyRealizedPoint[];
  scale?: number;
  height?: number;
}) {
  if (!data.length) {
    return (
      <div className="empty" style={{ minHeight: Math.min(height, 180), display: "grid", placeItems: "center" }}>
        <p>No closed trades yet — daily net realised bars will appear once trades close.</p>
      </div>
    );
  }

  const rows = data.map(d => ({
    date: d.date,
    label: dayFmt.format(new Date(`${d.date}T12:00:00Z`)),
    pnl: Math.round(d.pnl * scale * 100) / 100,
    trades: d.trades,
    wins: d.wins,
  }));

  const netTotal = rows.reduce((s, r) => s + r.pnl, 0);
  const maxAbs = Math.max(...rows.map(r => Math.abs(r.pnl)), 10);
  const pad = Math.ceil(maxAbs * 1.2);

  return (
    <div className="chart" style={{ height }}>
      <ResponsiveContainer width="100%" height="86%">
        <BarChart data={rows} margin={{ top: 10, right: 12, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="#242424" vertical={false} />
          <XAxis
            dataKey="label"
            tick={{ fontSize: 11, fill: "#A3A3A3" }}
            stroke="#242424"
            tickLine={false}
          />
          <YAxis
            tickFormatter={v => signedUsd(Number(v), Math.abs(Number(v)) < 10)}
            tick={{ fontSize: 11, fill: "#A3A3A3" }}
            stroke="transparent"
            width={68}
            domain={[-pad, pad]}
          />
          <ReferenceLine y={0} stroke="#6B6B6B" strokeDasharray="3 3" />
          <Tooltip
            cursor={{ fill: "rgba(255,255,255,0.04)" }}
            contentStyle={{
              background: "#080808",
              border: "1px solid #404040",
              borderRadius: 0,
              fontSize: 12,
              color: "#FFFFFF",
              fontFamily: '"JetBrains Mono", monospace',
            }}
            labelStyle={{ color: "#A3A3A3", marginBottom: 4 }}
            formatter={(v, _name, item) => {
              const p = item?.payload as { trades?: number; wins?: number } | undefined;
              const n = Number(v);
              const detail = p?.trades ? ` · ${p.trades} trade${p.trades === 1 ? "" : "s"} (${p.wins ?? 0} won)` : "";
              return [`${signedUsd(n, true)}${detail}`, "Net realised"];
            }}
          />
          <Bar dataKey="pnl" maxBarSize={48} isAnimationActive={false}>
            {rows.map(r => (
              <Cell key={r.date} fill={r.pnl >= 0 ? UP : DOWN} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
      <div className="chart-legend" style={{ justifyContent: "space-between" }}>
        <div style={{ display: "flex", gap: 14 }}>
          <span><i style={{ background: UP }} /> Profit day</span>
          <span><i style={{ background: DOWN }} /> Loss day</span>
        </div>
        <span style={{ fontFamily: '"JetBrains Mono", monospace', color: netTotal >= 0 ? UP : DOWN, fontWeight: 600 }}>
          Total net realised: {signedUsd(netTotal, true)}
        </span>
      </div>
    </div>
  );
}
