"use client";
import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

/**
 * Quietly refreshes Server Component data once per minute while the tab is visible,
 * without causing scroll jitter: skips if the user just scrolled and preserves scrollY.
 */
export default function AutoRefresh({ intervalMs = 60000 }: { intervalMs?: number }) {
  const router = useRouter();
  const lastScrollAt = useRef(0);

  useEffect(() => {
    const onScroll = () => {
      lastScrollAt.current = Date.now();
    };
    window.addEventListener("scroll", onScroll, { passive: true });

    const id = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState !== "visible") return;
      // Don't interrupt active reading/scrolling.
      if (Date.now() - lastScrollAt.current < 3000) return;

      const y = window.scrollY;
      router.refresh();
      // Guard against browser scroll-anchoring jumps during RSC reconciliation.
      requestAnimationFrame(() => {
        if (Date.now() - lastScrollAt.current > 2500 && Math.abs(window.scrollY - y) > 2) {
          window.scrollTo({ top: y, behavior: "instant" as ScrollBehavior });
        }
      });
    }, intervalMs);

    return () => {
      window.removeEventListener("scroll", onScroll);
      clearInterval(id);
    };
  }, [router, intervalMs]);

  return null;
}
