import type { Rules } from "../lib/config";

/** Plain-language summary of the committee rules, for non-specialists. */
export default function RulesBox({ rules }: { rules: Rules | null }) {
  const p = rules?.params;
  return (
    <ul className="plain">
      <li>The AI reads company news, official filings and press releases, and buys a US stock only when it has a specific, written reason linked to that news.</li>
      <li>No single stock may be more than <strong>{p?.maxPositionPct ?? 10}%</strong> of the portfolio, and at least <strong>{p?.minCashPct ?? 10}%</strong> is kept in cash.</li>
      <li>Every position is sold within <strong>{p?.maxHoldTradingDays ?? 3} trading days</strong>. Each one has an automatic safety exit if it falls about <strong>{p?.stopLossPct ?? 4}%</strong>, and takes profit around <strong>+{p?.takeProfitPct ?? 8}%</strong>.</li>
      <li>Only buying (no short selling{p?.allowShort ? " — currently enabled by the investment head" : ""}); no leverage.</li>
      <li>Results are compared with simply holding the S&amp;P 500 (SPY) over the same days.</li>
      <li>The investment head reviews a daily report and can change these rules at any time.</li>
      {p?.tradingPaused ? <li><strong>New trading is currently paused.</strong></li> : null}
    </ul>
  );
}
