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

// Upper-case words that are also tickers (or look like acronyms) and would give false matches in headlines.
const NOT_TICKERS = new Set(
  "AI AN AND ANY AS AT BE BIG BY CAN CARE CASH CEO CFO COO CORE CPI CTO DATA DEAL DO EPS ESG ETF EU FDA FED FOMC FOR FREE FUND GAIN GDP GO GROW HEAD HIGH HOLD IF IN IPO IS IT ITS KEY LAST LIFE LOW MORE MOVE NEW NEXT NO NOT NOW NYSE NASDAQ OF OFF ON ONE OPEN OR OUT OVER PAY PLAN PRO REAL RISE SEC SO TO TOP TWO UK UP US USA WELL WILL BEST BOOK BANK BUY SELL WITH".split(" "),
);

/** Wider matching: any bare upper-case token that is a listed US ticker (SEC universe) in the text. */
export function extractUniverseTickers(text: string, universe: Set<string>): string[] {
  const out = new Set<string>();
  if (!text || !universe.size) return [];
  for (const m of text.matchAll(/(?<![A-Za-z0-9])\$?([A-Z]{1,5})(?![A-Za-z0-9])/g)) {
    const t = m[1];
    if (t.length >= 2 && universe.has(t) && !NOT_TICKERS.has(t)) out.add(t);
  }
  return [...out];
}
