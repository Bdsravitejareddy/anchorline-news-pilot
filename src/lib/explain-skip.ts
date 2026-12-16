/**
 * Turns technical risk-gate skip reasons into clear, everyday English that any
 * non-finance reader (family member, owner, or evaluator) can immediately understand.
 */
export type PlainSkip = {
  title: string;
  explanation: string;
  raw: string;
};

export function explainSkipReason(rawInput: string | null | undefined): PlainSkip {
  const raw = (rawInput ?? "").trim();
  if (!raw) {
    return {
      title: "Skipped by the safety rules",
      explanation: "The system chose not to buy this stock, though no specific reason was saved.",
      raw: "no reason recorded",
    };
  }
  const s = raw.toLowerCase();

  if (s === "dry_run") {
    return {
      title: "Practice mode (no real order placed)",
      explanation: "This idea passed every safety check, but the pilot window hadn't started yet — so the system logged what it would have bought without placing an order.",
      raw,
    };
  }

  // Liquidity / thinly traded
  if (s.includes("thinly traded")) {
    const m = raw.match(/\$([\d.]+[MK]?)\s+a day\s+\(min\s+\$([\d.]+[MK]?)\)/i);
    const actual = m ? `$${m[1]}` : "very little";
    const min = m ? `$${m[2]}` : "$5M";
    return {
      title: "Not enough daily trading activity in this stock",
      explanation: `Only about ${actual} worth of shares change hands in this company on a typical day, which is below our ${min} safety minimum. When a stock is traded this lightly, prices can jump around unpredictably and it can be hard to sell quickly at a fair price when it is time to exit — so the system skipped it to protect the money.`,
      raw,
    };
  }

  // Score below threshold
  if (s.includes("minscore") || s.startsWith("score ")) {
    const m = raw.match(/score\s+([\d.]+)\s*<\s*minscore\s+([\d.]+)/i);
    return {
      title: "The news and source track record weren't strong enough",
      explanation: m
        ? `Combining the AI's confidence in the news with this source's track record gave a score of ${m[1]}, which fell short of our ${m[2]} minimum bar. Anchorline's rule is that a weak trade is worse than no trade, so the system passed.`
        : "The combined score from the news story and its source's track record fell below our minimum bar. A weak trade is worse than no trade, so the system passed.",
      raw,
    };
  }

  // Conviction too low
  if (s.includes("conviction")) {
    return {
      title: "The AI wasn't confident enough in the news",
      explanation: "The story looked mildly positive, but not clear or strong enough to justify putting money behind it for a short 1–3 day hold.",
      raw,
    };
  }

  // Volatility / ATR
  if (s.includes("too volatile") || s.includes("daily range")) {
    const m = raw.match(/for a ([\d.]+%)\s+stop.*range\s+([\d.]+%)/i);
    return {
      title: "This stock swings too wildly on an ordinary day",
      explanation: m
        ? `On a normal day, this stock moves up and down by about ${m[2]}, which is wider than our ${m[1]} automatic safety stop. Buying it would likely trigger an automatic loss from routine daily swings rather than real bad news, so the system sat it out.`
        : "This stock's normal day-to-day price swings are too wide for our safety stop-loss, meaning we could get sold out at a loss just from normal market noise.",
      raw,
    };
  }

  // Cooldown after stop-loss
  if (s.includes("cooling down") || s.includes("stopped out")) {
    return {
      title: "Taking a break after a recent loss on this stock",
      explanation: "The portfolio recently exited this same stock at a loss after its safety stop triggered. To avoid chasing a falling stock twice in a row, the system waits several days before considering it again.",
      raw,
    };
  }

  // Already held / pending
  if (s.includes("already held") || s.includes("order pending")) {
    return {
      title: "We already own (or are buying) this stock",
      explanation: "The portfolio already has an open or queued position in this company. To avoid doubling up on a single bet, the system passed on buying more.",
      raw,
    };
  }

  // Blocked symbol / sector
  if (s.includes("symbol blocked") || s.includes("sector blocked")) {
    return {
      title: "Off-limits under the current rules",
      explanation: "This company or industry is currently on the restricted list set by the investment head, so the system automatically skipped it.",
      raw,
    };
  }

  // Extra instructions compliance
  if (s.includes("investment-head instructions") || s.includes("compliance")) {
    return {
      title: "Didn't fit Karthik's standing instructions",
      explanation: `Our safety check found that buying this stock could conflict with one of the investment head's emailed instructions (${raw.replace(/^fails investment-head instructions:\s*/i, "")}). When in doubt, the system always passes.`,
      raw,
    };
  }

  // Cash / 10% cap / position sizing
  if (s.includes("insufficient free cash") || s.includes("cap") || s.includes("free cash") || s.includes("tranche")) {
    return {
      title: "Would cross our cash cushion or 10% single-stock limit",
      explanation: "The committee requires always keeping a cash reserve and never putting more than 10% of the portfolio into any one stock. Buying this stock right now would have crossed that safety line.",
      raw,
    };
  }

  // Source on probation or disabled
  if (s.includes("probation")) {
    return {
      title: "This news source is still being tested",
      explanation: "This is a newly discovered news source. Before letting it trigger real trades, the system quietly tracks its stories for a week to see if they actually lead to winning stocks.",
      raw,
    };
  }
  if (s.includes("source") && s.includes("disabled")) {
    return {
      title: "This news source has a weak track record",
      explanation: "Too many past trades from this news source lost money compared to the market, so the system stopped trusting it for new buys.",
      raw,
    };
  }

  // Price floor
  if (s.includes("minprice") || s.includes("price $")) {
    return {
      title: "Share price is too low (penny-stock safeguard)",
      explanation: "This stock trades below our minimum share price. Very low-priced stocks tend to be much riskier and more unpredictable, so the system skips them automatically.",
      raw,
    };
  }

  // Trading halted
  if (s.includes("trading halted")) {
    return {
      title: "Automatic safety pause is active",
      explanation: `The account hit one of its automatic loss limits (${raw.replace(/^trading halted:\s*/i, "")}), so the system paused new buys to protect the remaining money.`,
      raw,
    };
  }

  // Daily buy cap / max positions / max trades per run
  if (s.includes("daily buy cap")) {
    return {
      title: "Reached today's maximum of 20 buys",
      explanation: "The system is capped at a maximum of 20 new buys per trading day to keep activity disciplined. Today's limit has already been reached, so this idea was skipped.",
      raw,
    };
  }
  if (s.includes("maxopenpositions") || s.includes("maxnewtradesperrun")) {
    return {
      title: "Already at our limit for open stocks",
      explanation: "The portfolio already has as many stocks open or lined up as the rules allow right now, so the system passed on adding another.",
      raw,
    };
  }

  // Cited news / company mismatch / exchange / market closed
  if (s.includes("does not mention this company")) {
    return {
      title: "The linked news story wasn't clearly about this company",
      explanation: "Every trade must be backed by a specific news story about that exact company. Our check couldn't confirm this company was named in the article, so it passed.",
      raw,
    };
  }
  if (s.includes("exchange") || s.includes("not tradable") || s.includes("unknown asset")) {
    return {
      title: "Not a standard US-listed stock",
      explanation: "The pilot only buys liquid, actively traded shares on major US exchanges (like NYSE and NASDAQ). This ticker did not meet that requirement.",
      raw,
    };
  }
  if (s.includes("market_window") || s.includes("market closed")) {
    return {
      title: "US stock market was closed",
      explanation: "The order window was closed when this idea was reviewed, so no order was placed.",
      raw,
    };
  }

  return {
    title: "Skipped by the safety rules",
    explanation: `The system decided not to buy this stock because of a rule check: ${raw.replace(/_/g, " ")}.`,
    raw,
  };
}
