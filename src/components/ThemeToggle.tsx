"use client";
import { useEffect, useState } from "react";

/** Switches the preview's dark and light palettes (html.light-polarity), remembered in this browser. */
export default function ThemeToggle() {
  const [light, setLight] = useState(false);
  useEffect(() => {
    const saved = localStorage.getItem("pilot-theme") === "light";
    setLight(saved);
    document.documentElement.classList.toggle("light-polarity", saved);
  }, []);
  return (
    <button type="button" className="button" onClick={() => {
      const next = !light;
      setLight(next);
      document.documentElement.classList.toggle("light-polarity", next);
      localStorage.setItem("pilot-theme", next ? "light" : "dark");
    }}>
      {light ? "Dark theme" : "Light theme"}
    </button>
  );
}
