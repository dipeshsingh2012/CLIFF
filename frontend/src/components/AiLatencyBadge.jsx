import React from "react";
import { Timer } from "lucide-react";
import { formatDurationMs } from "../utils/formatDuration";

export default function AiLatencyBadge({ durationMs, prefix = "", className = "" }) {
  const formatted = formatDurationMs(durationMs);
  if (!formatted) return null;

  const exactMs = Math.round(Number(durationMs));
  return (
    <span
      title={`AI response time: ${exactMs}ms`}
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-stone-100 text-stone-600 border border-stone-200 font-mono text-[10px] ${className}`}
    >
      <Timer className="w-2.5 h-2.5 text-stone-500 shrink-0" />
      <span>{prefix ? `${prefix} ${formatted}` : formatted}</span>
    </span>
  );
}
