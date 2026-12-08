import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import Nav from "../components/Nav";
import "./globals.css";

export const metadata: Metadata = {
  title: "Anchorline Capital — News-Driven Trading Pilot",
  description: "Autonomous news-driven paper-trading pilot for Anchorline Capital, 14–18 Dec 2026.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <div className="container topbar-inner">
            <Link href="/" className="brand">
              <span className="brand-mark" aria-hidden>⚓</span>
              <span>Anchorline Capital <span className="brand-sub">News-Driven Pilot</span></span>
            </Link>
            <Nav />
          </div>
        </header>
        <main className="container main">{children}</main>
        <footer className="footer">
          <div className="container">
            <strong>Paper trading — no real money. Not investment advice.</strong>
            <span> Pilot: US trading days 14–18 Dec 2026 · Alpaca paper account · Times shown in New York (NY) and India (IST).</span>
          </div>
        </footer>
      </body>
    </html>
  );
}
