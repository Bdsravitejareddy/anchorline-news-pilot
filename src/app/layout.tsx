import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import Nav from "../components/Nav";
import { tradingLive, env } from "../lib/config";
import "./globals.css";

export const metadata: Metadata = {
  title: "Anchorline Capital — News-Driven Trading Pilot",
  description: "Autonomous news-driven paper-trading pilot for Anchorline Capital, 14–18 Dec 2026.",
};
export const dynamic = "force-dynamic";

export default function RootLayout({ children }: { children: ReactNode }) {
  const live = tradingLive();
  return (
    <html lang="en">
      <body>
        <div className="shell">
          <aside className="sidebar">
            <Link href="/" className="brand">
              <span className="brand-mark" aria-hidden>⚓</span>
              <span>Anchorline <span className="brand-sub">Pilot</span></span>
            </Link>
            <Nav />
            <div className="side-foot">Paper trading — no real money. Not investment advice.<br />Pilot: US trading days 14–18 Dec 2026.</div>
          </aside>
          <div className="content">
            <div className={`mode-banner${live ? " live" : ""}`}>
              <span className="dot" aria-hidden />
              {live
                ? <span><b>Live paper trading</b> — the system is placing orders on its own on the Alpaca paper account.</span>
                : <span><b>Dry run</b> — the system runs every step but places no orders until the pilot starts on {env.pilotStart()}.</span>}
            </div>
            <main className="content-inner">{children}</main>
          </div>
        </div>
      </body>
    </html>
  );
}
