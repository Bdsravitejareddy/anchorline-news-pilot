"use client";
import { useEffect, useState, useCallback } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";

const STORAGE_KEY = "anchorline_tutorial_seen_v1";

type Slide = {
  id: number;
  kicker: string;
  title: string;
  subtitle: string;
  image: string;
  imageAlt: string;
  bullets: { label: string; text: string }[];
};

const SLIDES: Slide[] = [
  {
    id: 1,
    kicker: "01 / 05 · WELCOME",
    title: "How Anchorline Capital Works",
    subtitle: "An autonomous news-driven paper-trading portfolio running continuously on Alpaca ($100,000 paper account).",
    image: "/tutorial/slide-1-pipeline.jpg",
    imageAlt: "Four-step news-to-trade pipeline diagram",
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
    subtitle: "Shapes show order status. Height and color show live profit or loss relative to the 0.00% waterline.",
    image: "/tutorial/slide-2-stocks.jpg",
    imageAlt: "Visual guide to squares (held), circles (sold), and green/red waterline",
    bullets: [
      { label: "Squares (□) = Held / Queued", text: "Active positions currently held in the portfolio (or queued for market open)." },
      { label: "Circles (○) = Sold Today", text: "Positions closed today via take-profit, stop-loss, or holding limit — locked-in final return." },
      { label: "Green above / Red below", text: "Above 0.00% is profit (green); below is loss (red). Click any stock to inspect it, or filter by sector." },
    ],
  },
  {
    id: 3,
    kicker: "03 / 05 · KEY METRICS",
    title: "Understanding Your Portfolio Numbers",
    subtitle: "We separate total account value from capital actually invested, plus track daily gains and daily net realised P&L.",
    image: "/tutorial/slide-3-metrics.jpg",
    imageAlt: "Dashboard KPI cards and daily net realised bar chart guide",
    bullets: [
      { label: "Portfolio value & Daily gain", text: "Total $100k account equity alongside today's dollar gain and realised P&L." },
      { label: "Gain on invested & Return vs SPY", text: "True % return on dollars actually deployed into trades, compared apples-to-apples against SPY." },
      { label: "Daily net realised bar chart", text: "Green bars for profit days and red bars for loss days, with running total net realised." },
    ],
  },
  {
    id: 4,
    kicker: "04 / 05 · NAVIGATION",
    title: "Navigating the Core Pages",
    subtitle: "Use the top bar to jump between daily views, deep trade logs, and live strategy controls.",
    image: "/tutorial/slide-4-navigation.jpg",
    imageAlt: "Navigation map of Overview, Insights, Trades, and Strategy pages",
    bullets: [
      { label: "Overview", text: "Today's Report (expandable), live KPIs, floating stocks, equity curve, and daily net realised chart." },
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
    image: "/tutorial/slide-5-families.jpg",
    imageAlt: "Client family withdrawals, news source trust, and system health guide",
    bullets: [
      { label: "Family breakdown & withdrawals", text: "See all 14 client families' shares and remaining balances, or open any family page to withdraw funds." },
      { label: "News sources & costs", text: "Track each news feed's learned trust score (0–2) and total Gemini AI spend ($0 infrastructure)." },
      { label: "Activity & System health", text: "Inspect every scheduled run and email log; recovered alerts automatically show a green ✓ Resolved badge." },
    ],
  },
];

export default function TutorialDeck() {
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [idx, setIdx] = useState(0);
  const [autoPlay, setAutoPlay] = useState(false);

  useEffect(() => {
    setMounted(true);
    // Eagerly preload and decode all tutorial slides into browser cache for 0ms switching.
    for (const s of SLIDES) {
      const img = new Image();
      img.src = s.image;
      if (typeof img.decode === "function") img.decode().catch(() => {});
    }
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

  // Prevent background page scroll while modal is open & support keyboard nav.
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      else if (e.key === "ArrowRight") setIdx(i => Math.min(SLIDES.length - 1, i + 1));
      else if (e.key === "ArrowLeft") setIdx(i => Math.max(0, i - 1));
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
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

  const modal = open && mounted
    ? createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Anchorline Dashboard Tutorial"
          onClick={close}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 2147483647,
            background: "rgba(0, 0, 0, 0.86)",
            backdropFilter: "blur(6px)",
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
              maxWidth: 720,
              maxHeight: "92vh",
              overflowY: "auto",
              background: "#080808",
              border: "1px solid #404040",
              color: "#FFFFFF",
              padding: "22px 24px",
              boxShadow: "0 32px 80px rgba(0, 0, 0, 0.9)",
            }}
          >
            {/* Top bar */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 10 }}>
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
                fontSize: 30,
                lineHeight: 1.1,
                fontWeight: 400,
                margin: "0 0 6px",
                color: "#FFFFFF",
              }}
            >
              {slide.title}
            </h2>
            <p style={{ margin: "0 0 14px", fontSize: 13, lineHeight: 1.45, color: "#A3A3A3" }}>{slide.subtitle}</p>

            {/* Illustrated visual slide — all 5 stay mounted for 0ms instant switching */}
            <div
              style={{
                border: "1px solid #242424",
                background: "#000000",
                marginBottom: 14,
                overflow: "hidden",
                aspectRatio: "16 / 9",
              }}
            >
              {SLIDES.map((s, i) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={s.id}
                  src={s.image}
                  alt={s.imageAlt}
                  loading="eager"
                  decoding="sync"
                  style={{
                    display: i === idx ? "block" : "none",
                    width: "100%",
                    height: "100%",
                    objectFit: "cover",
                  }}
                />
              ))}
            </div>

            {/* Plain-English key points */}
            <ul style={{ listStyle: "none", padding: 0, margin: "0 0 18px", display: "flex", flexDirection: "column", gap: 8 }}>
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
                paddingTop: 12,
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
        </div>,
        document.body,
      )
    : null;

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
      {modal}
    </>
  );
}
