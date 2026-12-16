"use client";
import { useEffect } from "react";
import { STOCK_MOVEMENT_HTML } from "./stock-movement";

/** The preview's stock animation: the pilot's recommended stocks float in grey (live data from /api/pilot/holdings). */
export default function StockMovement() {
  useEffect(() => {
    const w = window as unknown as { __anchorlineMountStockMovement?: () => void };
    w.__anchorlineMountStockMovement?.();
  }, []);
  return <div className="stock-movement" dangerouslySetInnerHTML={{ __html: STOCK_MOVEMENT_HTML }} />;
}
