"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

/** The preview's header navigation: the three main pages, then "All pages" in a pop-up. */
export const PAGES = [
  { href: "/", label: "Overview" },
  { href: "/insights", label: "Insights" },
  { href: "/trades", label: "Trades" },
  { href: "/strategy", label: "Strategy" },
  { href: "/sources", label: "News sources" },
  { href: "/activity", label: "Activity" },
  { href: "/costs", label: "Running costs" },
  { href: "/health", label: "System health" },
];
export const STAKEHOLDER_PAGES = [
  { href: "/family-breakdown", label: "Family breakdown" },
  { href: "/family", label: "Client families" },
  { href: "/anand", label: "Owner summary" },
];

function useActive() {
  const path = usePathname() || "/";
  return (href: string) => (href === "/" ? path === "/" : href === "/family" ? path.startsWith("/family") : path.startsWith(href));
}

export function PrimaryNav() {
  const active = useActive();
  return (
    <nav className="pilot-nav" aria-label="Main pages">
      {PAGES.slice(0, 4).map(p => (
        <Link key={p.href} href={p.href} aria-current={active(p.href) ? "page" : undefined}>{p.label}</Link>
      ))}
    </nav>
  );
}

export function AllPages() {
  const active = useActive();
  const link = (p: { href: string; label: string }) => (
    <Link key={p.href} href={p.href} aria-current={active(p.href) ? "page" : undefined}>{p.label}</Link>
  );
  return (
    <details className="pilot-menu">
      <summary>All pages</summary>
      <nav className="pilot-links" aria-label="All pages">
        {PAGES.map(link)}
        {STAKEHOLDER_PAGES.map(link)}
      </nav>
    </details>
  );
}
