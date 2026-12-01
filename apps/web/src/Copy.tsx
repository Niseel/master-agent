/** Copy button used across the app (feedback 2026-12-01: copy to pass information on). Shows "Đã chép" for a moment. */
import { useState } from "react";

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // No clipboard API (plain http on another host): select a hidden textarea and use the old command.
    const t = document.createElement("textarea");
    t.value = text;
    t.style.position = "fixed";
    t.style.opacity = "0";
    document.body.append(t);
    t.select();
    document.execCommand("copy");
    t.remove();
  }
}

export function Copy({ text, label = "Sao chép" }: { text: string | (() => string); label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={`copy${done ? " done" : ""}`}
      title={label}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        void copyText(typeof text === "function" ? text() : text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        });
      }}
    >
      {done ? "✓ Đã chép" : "⧉"}
    </button>
  );
}
