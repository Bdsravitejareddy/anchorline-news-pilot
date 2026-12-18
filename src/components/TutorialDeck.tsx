"use client";
import { useEffect, useState, useCallback } from "react";
import Link from "next/link";

const STORAGE_KEY = "anchorline_tutorial_seen_v1";

type Slide = {
  id: number;
  kicker: string;
  title: string;
  subtitle: string;
  visual: "overview" | "stocks" | "metrics" | "nav" | "families";
  bullets: { label: string; text: string }[];
};

const SLIDES: Slide[] = [
  {
    id: 1,
    kicker: "01 / 05 · WELCOME",
    title: "How Anchorline Capital Works",
    subtitle: "An autonomous news-driven paper-trading portfolio running continuously on Alpaca ($100,000 paper account).",
    visual: "overview",
    bullets: [
      { label: "Reads live news", text: "Scans SEC 8-K filings, press releases, Benzinga, and Google News on every scheduled run." },
      { label: "Buys strong catalysts", text: "Only buys stocks with clear positive events (earnings beats, buybacks, upgrades, deals) — up to 20 buys/day." },
      { label: "Built-in protection", text: "Every position carries a −4% stop-loss, +8% take-profit, and 3-trading-day maximum hold." },
    ],
  },
  {
    id: 2,
    kicker: "02 / 05 · READING THE STOCKS",
    title: "Interpreting the Floating Stock Animation",
    subtitle: "Shapes tell you the order status. Height and color tell you live profit or loss relative to the 0.00% waterline.",
    visual: "stocks",
    bullets: [
      { label: "Squares (□) = Held / Queued", text: "Active positions currently held in the portfolio (or queued for market open)." },
      { label: "Circles (○) = Sold Today", text: "Positions closed today via take-profit, stop-loss, or holding limit — locked-in final return." },
      { label: "Green above / Red below", text: "Stocks above the 0.00% waterline are in profit (green); stocks below are in loss (red). Click any stock to inspect it, or filter by sector." },
    ],
  },
  {
    id: 3,
    kicker: "03 / 05 · KEY METRICS",
    title: "Understanding Your Portfolio Numbers",
    subtitle: "We separate total account value from the money actually invested so idle cash never hides your real return.",
    visual: "metrics",
    bullets: [
      { label: "Portfolio value", text: "Total $100,000 account equity (cash + open stocks) and overall dollar profit or loss." },
      { label: "Gain on invested", text: "Your true % return on capital actually put into trades — excluding idle cash sitting on the sidelines." },
      { label: "Return vs SPY", text: "Apples-to-apples comparison of your invested return against the S&P 500 (SPY) over the same period." },
    ],
  },
  {
    id: 4,
    kicker: "04 / 05 · NAVIGATION",
    title: "Navigating the Core Pages",
    subtitle: "Use the top bar to jump between daily views, deep trade logs, and live strategy controls.",
    visual: "nav",
    bullets: [
      { label: "Overview", text: "Starts with Today's Report (expandable), live KPIs, floating stocks, and the equity curve." },
      { label: "Insights", text: "Plain-English 10-point summary + searchable family filter to view any family's scaled performance." },
      { label: "Trades", text: "Every open, closed, queued, and skipped idea with plain-English reasons + Export CSV & Excel (.xls)." },
      { label: "Strategy", text: "View or adjust live trading rules, pause/resume buying, or trigger 'Run analysis now'." },
    ],
  },
  {
    id: 5,
    kicker: "05 / 05 · FAMILIES & HEALTH",
    title: "Client Families, Withdrawals & System Health",
    subtitle: "Open 'All pages' in the top-right menu for stakeholder views, costs, and automated monitoring.",
    visual: "families",
    bullets: [
      { label: "Family breakdown & withdrawals", text: "See all 14 client families' shares and remaining balances, or open any family page to withdraw funds." },
      { label: "News sources & costs", text: "Track each news feed's learned trust score (0–2) and total Gemini AI spend ($0 infrastructure)." },
      { label: "Activity & System health", text: "Inspect every scheduled run and email log; recovered alerts automatically show a green ✓ Resolved badge." },
    ],
  },
];

function SlideVisual({ kind }: { kind: Slide["visual"] }) {
  if (kind === "stocks") {
    return (
      <div
        style={{
          border: "1px solid var(--border-hairline)",
          background: "#000000",
          padding: "14px 16px",
          marginBottom: 16,
        }}
      >
        <svg viewBox="0 0 560 156" width="100%" height="148" role="img" aria-label="Floating stocks visual guide">
          {/* Waterline */}
          <line x1="0" y1="84" x2="560" y2="84" stroke="#FFFFFF" strokeWidth="1.5" strokeDasharray="4 3" opacity="0.7" />
          <text x="552" y="79" textAnchor="end" fill="#A3A3A3" fontSize="9" fontFamily="JetBrains Mono, monospace">0.00% WATERLINE</text>

          {/* Above waterline: Held Square (Green) */}
          <line x1="95" y1="84" x2="95" y2="42" stroke="#34D399" strokeWidth="1" strokeDasharray="2 2" opacity="0.6" />
          <rect x="67" y="28" width="56" height="24" fill="rgba(52,211,153,0.16)" stroke="#34D399" strokeWidth="1.5" />
          <text x="95" y="44" textAnchor="middle" fill="#FFFFFF" fontSize="10" fontWeight="bold" fontFamily="JetBrains Mono, monospace">MSFT</text>
          <text x="95" y="20" textAnchor="middle" fill="#34D399" fontSize="9" fontWeight="bold" fontFamily="JetBrains Mono, monospace">+3.9% · HELD</text>

          {/* Above waterline: Sold Circle (Green) */}
          <line x1="235" y1="84" x2="235" y2="40" stroke="#34D399" strokeWidth="1" strokeDasharray="2 2" opacity="0.6" />
          <circle cx="235" cy="40" r="21" fill="rgba(52,211,153,0.16)" stroke="#34D399" strokeWidth="1.5" />
          <text x="235" y="43" textAnchor="middle" fill="#FFFFFF" fontSize="10" fontWeight="bold" fontFamily="JetBrains Mono, monospace">JBL</text>
          <text x="235" y="13" textAnchor="middle" fill="#34D399" fontSize="9" fontWeight="bold" fontFamily="JetBrains Mono, monospace">+8.4% · SOLD</text>

          {/* Below waterline: Held Square (Red) */}
          <line x1="365" y1="84" x2="365" y2="118" stroke="#F87171" strokeWidth="1" strokeDasharray="2 2" opacity="0.6" />
          <rect x="337" y="106" width="56" height="24" fill="rgba(248,113,113,0.16)" stroke="#F87171" strokeWidth="1.5" />
          <text x="365" y="122" textAnchor="middle" fill="#FFFFFF" fontSize="10" fontWeight="bold" fontFamily="JetBrains Mono, monospace">GILD</text>
          <text x="365" y="145" textAnchor="middle" fill="#F87171" fontSize="9" fontWeight="bold" fontFamily="JetBrains Mono, monospace">-1.1% · HELD</text>

          {/* Below waterline: Sold Circle (Red) */}
          <line x1="485" y1="84" x2="485" y2="118" stroke="#F87171" strokeWidth="1" strokeDasharray="2 2" opacity="0.6" />
          <circle cx="485" cy="118" r="21" fill="rgba(248,113,113,0.16)" stroke="#F87171" strokeWidth="1.5" />
          <text x="485" y="121" textAnchor="middle" fill="#FFFFFF" fontSize="10" fontWeight="bold" fontFamily="JetBrains Mono, monospace">NDSN</text>
          <text x="485" y="152" textAnchor="middle" fill="#F87171" fontSize="9" fontWeight="bold" fontFamily="JetBrains Mono, monospace">-4.2% · SOLD</text>
        </svg>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
            marginTop: 6,
            paddingTop: 8,
            borderTop: "1px solid #242424",
            fontFamily: '"JetBrains Mono", monospace',
            fontSize: 10,
            color: "#A3A3A3",
          }}
        >
          <span>□ SQUARE = HELD / QUEUED</span>
          <span>○ CIRCLE = SOLD TODAY</span>
          <span style={{ color: "#34D399" }}>▲ GREEN = PROFIT</span>
          <span style={{ color: "#F87171" }}>▼ RED = LOSS</span>
        </div>
      </div>
    );
  }

  if (kind === "metrics") {
    return (
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8, marginBottom: 16 }}>
        {[
          { l: "PORTFOLIO VALUE", v: "$100,229", s: "+$229 on $100k total", c: "#FFFFFF" },
          { l: "GAIN ON INVESTED", v: "+1.66%", s: "+$229 on $13.8k deployed", c: "#34D399" },
          { l: "WIN RATE", v: "81%", s: "Profitable closed trades", c: "#FFFFFF" },
        ].map(m => (
          <div key={m.l} style={{ border: "1px solid #242424", background: "#000000", padding: "10px 12px" }}>
            <div style={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 9, color: "#A3A3A3", letterSpacing: "0.06em" }}>{m.l}</div>
            <div style={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 18, fontWeight: 700, color: m.c, margin: "4px 0 2px" }}>{m.v}</div>
            <div style={{ fontSize: 11, color: "#A3A3A3" }}>{m.s}</div>
          </div>
        ))}
      </div>
    );
  }

  if (kind === "nav") {
    return (
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8, marginBottom: 16 }}>
        {[
          { href: "/", name: "Overview", desc: "Daily report, KPIs & floating stocks" },
          { href: "/insights", name: "Insights", desc: "10-point summary & family filter" },
          { href: "/trades", name: "Trades", desc: "Full ledger + CSV / Excel export" },
          { href: "/strategy", name: "Strategy", desc: "Rules, pause/resume & manual run" },
        ].map(p => (
          <div key={p.href} style={{ border: "1px solid #242424", background: "#000000", padding: "10px 12px" }}>
            <div style={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 11, fontWeight: 700, color: "#FFFFFF" }}>{p.name} →</div>
            <div style={{ fontSize: 11, color: "#A3A3A3", marginTop: 2 }}>{p.desc}</div>
          </div>
        ))}
      </div>
    );
  }

  if (kind === "families") {
    return (
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8, marginBottom: 16 }}>
        {[
          { k: "FAMILIES", v: "14", s: "Withdraw anytime" },
          { k: "AI COST", v: "< $1", s: "$0 infra hosting" },
          { k: "HEALTH", v: "✓ Auto", s: "Auto-resolved alerts" },
        ].map(m => (
          <div key={m.k} style={{ border: "1px solid #242424", background: "#000000", padding: "10px 12px" }}>
            <div style={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 9, color: "#A3A3A3", letterSpacing: "0.06em" }}>{m.k}</div>
            <div style={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 16, fontWeight: 700, color: "#FFFFFF", margin: "4px 0 2px" }}>{m.v}</div>
            <div style={{ fontSize: 11, color: "#A3A3A3" }}>{m.s}</div>
          </div>
        ))}
      </div>
    );
  }

  // overview flow diagram
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
        gap: 6,
        marginBottom: 16,
      }}
    >
      {[
        { step: "1. NEWS", sub: "SEC + Wires" },
        { step: "2. SCORE", sub: "Trust + AI" },
        { step: "3. BUY", sub: "Risk-capped" },
        { step: "4. PROTECT", sub: "−4% / +8% / 3d" },
      ].map(s => (
        <div key={s.step} style={{ border: "1px solid #242424", background: "#000000", padding: "10px 8px", textAlign: "center" }}>
          <div style={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 10, fontWeight: 700, color: "#FFFFFF" }}>{s.step}</div>
          <div style={{ fontSize: 10, color: "#A3A3A3", marginTop: 3 }}>{s.sub}</div>
        </div>
      ))}
    </div>
  );
}

export default function TutorialDeck() {
  const [open, setOpen] = useState(false);
  const [idx, setIdx] = useState(0);
  const [autoPlay, setAutoPlay] = useState(false);

  // Auto-open once for first-time visitors only.
  useEffect(() => {
    try {
      if (!localStorage.getItem(STORAGE_KEY)) {
        setOpen(true);
        localStorage.setItem(STORAGE_KEY, "1");
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    setAutoPlay(false);
    try {
      localStorage.setItem(STORAGE_KEY, "1");
    } catch {
      // ignore
    }
  }, []);

  const openReplay = () => {
    setIdx(0);
    setAutoPlay(false);
    setOpen(true);
  };

  // Keyboard navigation while open.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      else if (e.key === "ArrowRight") setIdx(i => Math.min(SLIDES.length - 1, i + 1));
      else if (e.key === "ArrowLeft") setIdx(i => Math.max(0, i - 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);

  // Optional auto-play walkthrough (advances every 6s).
  useEffect(() => {
    if (!open || !autoPlay) return;
    const t = setInterval(() => {
      setIdx(i => {
        if (i >= SLIDES.length - 1) {
          setAutoPlay(false);
          return i;
        }
        return i + 1;
      });
    }, 6000);
    return () => clearInterval(t);
  }, [open, autoPlay]);

  const slide = SLIDES[idx];

  return (
    <>
      <button
        type="button"
        onClick={openReplay}
        className="btn sm"
        title="Open interactive walkthrough tutorial"
        aria-label="Open tutorial walkthrough"
        style={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 11, letterSpacing: "0.04em" }}
      >
        ? Tutorial
      </button>

      {open ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Anchorline Dashboard Tutorial"
          onClick={close}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 9999,
            background: "rgba(0, 0, 0, 0.82)",
            backdropFilter: "blur(4px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: 660,
              maxHeight: "90vh",
              overflowY: "auto",
              background: "#080808",
              border: "1px solid #404040",
              color: "#FFFFFF",
              padding: "24px 26px",
              boxShadow: "0 24px 64px rgba(0, 0, 0, 0.75)",
            }}
          >
            {/* Top bar */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 12 }}>
              <span style={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 11, color: "#A3A3A3", letterSpacing: "0.08em" }}>
                {slide.kicker}
              </span>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => setAutoPlay(a => !a)}
                  style={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 10 }}
                >
                  {autoPlay ? "❚❚ Pause" : "▶ Auto-play"}
                </button>
                <button
                  type="button"
                  className="btn sm"
                  onClick={close}
                  aria-label="Close tutorial"
                  style={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 11 }}
                >
                  ✕ Close
                </button>
              </div>
            </div>

            {/* Heading */}
            <h2
              style={{
                fontFamily: '"Instrument Serif", Georgia, serif',
                fontSize: 32,
                lineHeight: 1.1,
                fontWeight: 400,
                margin: "0 0 6px",
                color: "#FFFFFF",
              }}
            >
              {slide.title}
            </h2>
            <p style={{ margin: "0 0 16px", fontSize: 13, lineHeight: 1.5, color: "#A3A3A3" }}>{slide.subtitle}</p>

            {/* Visual diagram */}
            <SlideVisual kind={slide.visual} />

            {/* Plain-English key points */}
            <ul style={{ listStyle: "none", padding: 0, margin: "0 0 20px", display: "flex", flexDirection: "column", gap: 10 }}>
              {slide.bullets.map(b => (
                <li
                  key={b.label}
                  style={{
                    borderLeft: "2px solid #FFFFFF",
                    paddingLeft: 12,
                    fontSize: 13,
                    lineHeight: 1.45,
                  }}
                >
                  <b style={{ color: "#FFFFFF" }}>{b.label}:</b>{" "}
                  <span style={{ color: "#D4D4D4" }}>{b.text}</span>
                </li>
              ))}
            </ul>

            {/* Footer controls */}
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 12,
                paddingTop: 14,
                borderTop: "1px solid #242424",
                flexWrap: "wrap",
              }}
            >
              {/* Slide dots */}
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                {SLIDES.map((s, i) => (
                  <button
                    key={s.id}
                    type="button"
                    aria-label={`Go to slide ${i + 1}`}
                    onClick={() => {
                      setAutoPlay(false);
                      setIdx(i);
                    }}
                    style={{
                      width: i === idx ? 22 : 8,
                      height: 8,
                      border: "1px solid #FFFFFF",
                      background: i === idx ? "#FFFFFF" : "transparent",
                      cursor: "pointer",
                      padding: 0,
                      transition: "width 0.15s ease",
                    }}
                  />
                ))}
              </div>

              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                {idx > 0 ? (
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => {
                      setAutoPlay(false);
                      setIdx(i => Math.max(0, i - 1));
                    }}
                  >
                    ← Back
                  </button>
                ) : (
                  <button type="button" className="btn sm" onClick={close}>
                    Skip
                  </button>
                )}

                {idx < SLIDES.length - 1 ? (
                  <button
                    type="button"
                    className="btn sm primary"
                    onClick={() => {
                      setAutoPlay(false);
                      setIdx(i => Math.min(SLIDES.length - 1, i + 1));
                    }}
                  >
                    Next →
                  </button>
                ) : (
                  <div style={{ display: "flex", gap: 8 }}>
                    <Link href="/trades" onClick={close} className="btn sm">
                      View Trades
                    </Link>
                    <button type="button" className="btn sm primary" onClick={close}>
                      Got it — Start exploring
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
