"use client";
import { useEffect, useRef, useState } from "react";

/**
 * Shows a preview page (public/*.html in embed mode) inside the app's page. The preview reports its height,
 * so the frame grows to fit it and the app's sidebar and page structure stay in place.
 */
export default function PreviewFrame({ src, title, minHeight = 720 }: { src: string; title: string; minHeight?: number }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(minHeight);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== ref.current?.contentWindow) return;
      const h = Number((e.data as { pilotHeight?: unknown })?.pilotHeight);
      if (Number.isFinite(h) && h > 0) setHeight(Math.max(minHeight, Math.ceil(h)));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [minHeight]);
  return (
    <iframe ref={ref} src={src} title={title} style={{ width: "100%", height, border: 0, display: "block" }} />
  );
}
