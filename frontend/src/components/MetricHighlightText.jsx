import React, { useState } from "react";
import { Check, X } from "lucide-react";
import { splitMetricPlaceholders } from "../types/resume";

export default function MetricHighlightText({ text, onReplaceBullet }) {
  const [activeIdx, setActiveIdx] = useState(null);
  const [replacement, setReplacement] = useState("");
  const segments = splitMetricPlaceholders(text);

  const handleApply = (seg) => {
    const val = replacement.trim();
    if (!val || !onReplaceBullet) {
      setActiveIdx(null);
      return;
    }
    const updated =
      text.slice(0, seg.index) + val + text.slice(seg.index + seg.value.length);
    onReplaceBullet(updated);
    setActiveIdx(null);
    setReplacement("");
  };

  return (
    <span>
      {segments.map((seg, i) => {
        if (!seg.isPlaceholder) {
          return <React.Fragment key={i}>{seg.value}</React.Fragment>;
        }
        const isEditing = activeIdx === i && Boolean(onReplaceBullet);
        if (isEditing) {
          return (
            <span
              key={i}
              className="inline-flex items-center gap-1 mx-0.5 px-1.5 py-0.5 rounded-md bg-amber-50 border border-amber-400 align-baseline"
            >
              <input
                type="text"
                autoFocus
                aria-label={`Replace metric placeholder ${seg.value}`}
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleApply(seg);
                  } else if (e.key === "Escape") {
                    setActiveIdx(null);
                    setReplacement("");
                  }
                }}
                placeholder={seg.value}
                className="w-16 text-[10.5px] bg-white border border-amber-300 rounded px-1 py-0 text-stone-900 focus:outline-none focus:border-[#C25E38]"
              />
              <button
                type="button"
                onClick={() => handleApply(seg)}
                aria-label="Apply metric value"
                className="text-[#2C6E49] hover:text-stone-900"
              >
                <Check className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveIdx(null);
                  setReplacement("");
                }}
                aria-label="Cancel metric edit"
                className="text-stone-400 hover:text-stone-700"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          );
        }

        return (
          <button
            key={i}
            type="button"
            disabled={!onReplaceBullet}
            onClick={() => {
              if (!onReplaceBullet) return;
              setActiveIdx(i);
              setReplacement("");
            }}
            title={
              onReplaceBullet
                ? `Click to fill in real metric for ${seg.value}`
                : `Unfilled metric placeholder: ${seg.value}`
            }
            className="inline-flex items-center mx-0.5 px-1.5 py-0 rounded bg-amber-100 text-amber-900 border border-amber-300 font-semibold text-[10px] hover:bg-amber-200 transition-colors cursor-pointer disabled:cursor-default"
          >
            {seg.value}
          </button>
        );
      })}
    </span>
  );
}
