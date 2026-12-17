/**
 * Translates a corporate/news catalyst into a short, plain-English explanation
 * of what the news actually means for the share price.
 */
export function explainShareImpact(catalyst: string, thesis?: string | null): string {
  const s = `${catalyst} ${thesis ?? ""}`.toLowerCase();

  const impacts: string[] = [];
  if (/\b(repurchase|buyback|buy back)\b/.test(s)) {
    impacts.push("Company buying back shares reduces supply and increases demand for the stock.");
  }
  if (/\b(first[- ]ever dividend|dividend increase|raises? .*dividend|quarterly .*dividend|dividend payment)\b/.test(s)) {
    impacts.push("Paying or raising cash dividends attracts buyers and signals strong cash flow.");
  }
  if (/\b(price target|upgrades?|analyst focus list|outperform|overweight|buy rating)\b/.test(s)) {
    impacts.push("Higher analyst targets signal more upside and often draw in new buyers.");
  }
  if (/\b(beat|record q[1-4]|record fy|raises? .*guidance|strong q[1-4]|eps up|net income|revenue projected to jump)\b/.test(s)) {
    impacts.push("Stronger profits and higher outlook make each share worth more.");
  }
  if (/\b(sell .*unit|sell .*business|divest|spin[- ]?off|acquisition|acquires?|acquired|merger|deal)\b/.test(s)) {
    impacts.push("Reshaping the business or unlocking cash is expected to lift future earnings per share.");
  }
  if (/\b(supply agreement|partnership|contract|launch|ai services)\b/.test(s)) {
    impacts.push("New customer deals and partnerships support stronger future revenue.");
  }
  if (/\b(phase [123]|clinical trial|fda|nccn|guidelines|reimbursement|approval)\b/.test(s)) {
    impacts.push("Clinical or regulatory progress expands patient demand and future sales.");
  }
  if (/\b(pullback|sell-the-news|oversold|dip)\b/.test(s)) {
    impacts.push("A sharp dip despite strong results creates a cheaper entry for a rebound.");
  }

  if (impacts.length) {
    // Keep it concise — at most 2 distinct points combined cleanly.
    return impacts.slice(0, 2).join(" ");
  }

  const clean = (thesis || catalyst || "").replace(/\s+/g, " ").trim();
  if (!clean) return "Positive company news expected to support higher share demand.";
  return clean.length > 130 ? `${clean.slice(0, 127).trimEnd()}…` : clean;
}

/** Shortens a catalyst into a crisp, scannable one-liner without jargon bloat. */
export function shortCatalyst(catalyst: string, max = 95): string {
  const clean = (catalyst || "").replace(/\s+/g, " ").trim().replace(/\.$/, "");
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const idx = cut.lastIndexOf(" ");
  return `${(idx > max - 18 ? cut.slice(0, idx) : cut).replace(/[,;:\s]+$/, "")}…`;
}
