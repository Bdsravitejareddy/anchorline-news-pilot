"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Quietly refreshes Server Component data on a fixed interval while the tab is visible,
 * so live KPIs and positions update automatically without requiring a manual page reload.
 */
export default function AutoRefresh({ intervalMs = 15000 }: { intervalMs?: number }) {
  const router = useRouter();

  useEffect(() => {
    const id = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        router.refresh();
      }
    }, intervalMs);
    return () => clearInterval(id);
  }, [router, intervalMs]);

  return null;
}
