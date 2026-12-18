import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import Script from "next/script";
import { AllPages, PrimaryNav } from "../components/Nav";
import ThemeToggle from "../components/ThemeToggle";
import TutorialDeck from "../components/TutorialDeck";
import { tradingLive, env, nyDate } from "../lib/config";
import "./globals.css";

export const metadata: Metadata = {
  title: "Anchorline Capital — News-Driven Trading Pilot",
  description: "Autonomous news-driven paper-trading pilot for Anchorline Capital, 14–18 Dec 2026.",
};
export const dynamic = "force-dynamic";

const TAILWIND_CONFIG = `tailwind.config = { darkMode: 'class', theme: { extend: { fontFamily: {
  serif: ['"Instrument Serif"', 'Georgia', 'serif'], sans: ['Inter', 'system-ui', 'sans-serif'], mono: ['"JetBrains Mono"', 'monospace'] } } } }`;

export default function RootLayout({ children }: { children: ReactNode }) {
  const live = tradingLive();
  const footDate = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", day: "numeric", month: "short", year: "numeric" }).format(new Date(`${nyDate()}T12:00:00Z`));
  return (
    <html lang="en" className="dark">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=Inter:wght@300;400;500;600;700&family=JetBrains+Mono:wght@400;500;600;700&display=swap" rel="stylesheet" />
        {/* The preview's utility classes come from the same Tailwind setup it was designed with. */}
        <script src="https://cdn.tailwindcss.com" />
        <script dangerouslySetInnerHTML={{ __html: TAILWIND_CONFIG }} />
      </head>
      <body className="antialiased">
        <div className="astro-beam-backdrop" aria-hidden="true">
          <div className="astro-stars" />
          <div className="astro-beam-halo" />
          <div className="astro-beam-core" />
          <div className="astro-beam-flare" />
        </div>
        <div className="border-b border-hair surface-panel overflow-hidden py-1.5 font-mono text-[11px] tabular-nums select-none relative z-10" aria-label="Simulated Holdings Ticker">
          <div className="macro-marquee" id="macro-marquee-track" />
        </div>
        <header className="pilot-top">
          <Link href="/" className="pilot-brand">Anchorline<small>PAPER TRADING</small></Link>
          <PrimaryNav />
          <div className="pilot-actions">
            <TutorialDeck />
            <ThemeToggle />
            <AllPages />
          </div>
        </header>
        <div className={`mode-banner${live ? " live" : ""}`}>
          <span className="dot" aria-hidden />
          {live
            ? <span><b>Live paper trading</b> — the system is placing orders on its own on the Alpaca paper account.</span>
            : <span><b>Dry run</b> — the system runs every step but places no orders until the pilot starts on {env.pilotStart()}.</span>}
        </div>
        <main className="content-inner">{children}</main>
        <footer className="pilot-foot">Paper trading — no real money · Not investment advice · Pilot: US trading days 14–18 Dec 2026 · {footDate} · Stock prices in the animation are simulated.</footer>
        <Script src="/pilot-live.js" strategy="afterInteractive" />
      </body>
    </html>
  );
}
