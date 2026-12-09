"use client";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export type DailyCostPoint = { date: string; cost: number; calls: number };

const day = (s: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${s}T12:00:00Z`));
const usd = (n: number) => `$${n < 1 ? n.toFixed(3) : n.toFixed(2)}`;

/** AI spend per New-York calendar day. */
export default function DailyCostChart({ data, height = 240 }: { data: DailyCostPoint[]; height?: number }) {
  if (!data.length) return <div className="empty"><p>No AI calls recorded yet.</p></div>;
  return (
    <div className="chart" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
          <CartesianGrid stroke="#e7ebf0" vertical={false} />
          <XAxis dataKey="date" tickFormatter={day} tick={{ fontSize: 12, fill: "#6b7280" }} stroke="#d1d5db" minTickGap={8} />
          <YAxis tickFormatter={v => usd(Number(v))} tick={{ fontSize: 12, fill: "#6b7280" }} stroke="#d1d5db" width={56} />
          <Tooltip
            cursor={{ fill: "rgba(15,95,92,.06)" }}
            labelFormatter={v => day(String(v))}
            formatter={(v, _n, item) => [`${usd(Number(v))} · ${(item?.payload as DailyCostPoint | undefined)?.calls ?? 0} calls`, "AI cost"]}
          />
          <Bar dataKey="cost" fill="#14857f" radius={[4, 4, 0, 0]} maxBarSize={48} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
