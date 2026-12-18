"use client";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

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
  const pad = Math.ceil(maxAbs * 1.32);

  return (
    <div className="chart" style={{ height }}>
      <ResponsiveContainer width="100%" height="86%">
        <BarChart data={rows} margin={{ top: 22, right: 12, bottom: 0, left: 0 }}>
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
            cursor={{ fill: "rgba(255,255,255,0.05)", stroke: "none" }}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const p = payload[0]?.payload as { label?: string; pnl?: number; trades?: number; wins?: number } | undefined;
              if (!p || p.pnl === undefined) return null;
              const color = p.pnl >= 0 ? UP : DOWN;
              return (
                <div
                  style={{
                    background: "#080808",
                    border: "1px solid #404040",
                    padding: "8px 12px",
                    fontFamily: '"JetBrains Mono", monospace',
                    fontSize: 12,
                    color: "#FFFFFF",
                  }}
                >
                  <div style={{ color: "#A3A3A3", fontSize: 11, marginBottom: 4 }}>{p.label}</div>
                  <div style={{ color, fontWeight: 700, fontSize: 13 }}>
                    Net realised: {signedUsd(p.pnl, true)}
                  </div>
                  {p.trades ? (
                    <div style={{ color: "#D4D4D4", fontSize: 11, marginTop: 2 }}>
                      {p.trades} trade{p.trades === 1 ? "" : "s"} · {p.wins ?? 0} won
                    </div>
                  ) : null}
                </div>
              );
            }}
          />
          <Bar dataKey="pnl" maxBarSize={48} isAnimationActive={false}>
            {rows.map(r => (
              <Cell key={r.date} fill={r.pnl >= 0 ? UP : DOWN} />
            ))}
            <LabelList
              dataKey="pnl"
              position="top"
              formatter={(v: unknown) => signedUsd(Number(v), true)}
              style={{
                fill: "#FFFFFF",
                fontSize: 11,
                fontWeight: 600,
                fontFamily: '"JetBrains Mono", monospace',
              }}
            />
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
