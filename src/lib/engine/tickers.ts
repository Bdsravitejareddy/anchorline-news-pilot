// Ticker extraction from press-release text (pure, unit-testable).
// Matches the conventions newswires use: "(NASDAQ: ABC)", "(NYSE: XYZ)", "(Nasdaq: ABC, NYSE: DEF)",
// "NYSE American: XYZ", "(NasdaqGS: ABC)", "Cboe BZX: ABC". OTC / TSX / foreign listings are deliberately ignored.

const EXCHANGE = String.raw`(?:NYSE\s+American|NYSE\s+Arca|NYSE\s+MKT|NYSE|NASDAQ(?:\s*(?:GS|GM|CM|Global\s+Select(?:\s+Market)?|Global\s+Market|Capital\s+Market))?|Nasdaq(?:\s*(?:GS|GM|CM|Global\s+Select(?:\s+Market)?|Global\s+Market|Capital\s+Market))?|Cboe\s+BZX|CBOE\s+BZX|AMEX)`;
const TICKER_RE = new RegExp(String.raw`\b${EXCHANGE}\s*:\s*["']?([A-Z]{1,5}(?:[.\-][A-Z])?)\b`, "g");

export function extractTickers(text: string): string[] {
  const out = new Set<string>();
  if (!text) return [];
  for (const m of text.matchAll(TICKER_RE)) {
    const t = m[1].replace("-", ".").toUpperCase();
    out.add(t);
  }
  return [...out];
}
