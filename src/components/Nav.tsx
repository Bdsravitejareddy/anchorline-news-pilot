"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const GROUPS = [
  { label: "Pilot", links: [
    { href: "/overview", label: "Overview", ico: "◎" },
    { href: "/strategy", label: "Strategy", ico: "◈" },
    { href: "/trades", label: "Trades", ico: "⇄" },
    { href: "/sources", label: "Sources", ico: "◉" },
    { href: "/activity", label: "Activity", ico: "≡" },
    { href: "/costs", label: "Costs", ico: "$" },
    { href: "/health", label: "System health", ico: "✚" },
  ] },
  { label: "Stakeholder views", links: [
    { href: "/family", label: "Families (all 14)", ico: "⌂" },
    { href: "/anand", label: "Owner summary", ico: "★" },
  ] },
];

export default function Nav() {
  const path = usePathname() || "/";
  const isActive = (href: string) =>
    href === "/overview" ? path === "/overview" : href === "/family" ? path.startsWith("/family") : path.startsWith(href);
  return (
    <>
      {GROUPS.map(g => (
        <nav className="side-group" key={g.label} aria-label={g.label}>
          <div className="side-label">{g.label}</div>
          {g.links.map(l => {
            const active = isActive(l.href);
            return (
              <Link key={l.href} href={l.href} className={`side-link${active ? " active" : ""}`} aria-current={active ? "page" : undefined}>
                <span className="ico" aria-hidden>{l.ico}</span>{l.label}
              </Link>
            );
          })}
        </nav>
      ))}
    </>
  );
}
