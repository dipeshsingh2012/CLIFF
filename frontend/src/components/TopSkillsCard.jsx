import React, { useEffect, useRef, useState } from "react";
import { Check, CheckCircle, Copy, Star } from "lucide-react";

export default function TopSkillsCard({ topSkills = [], matchedSkills = [], source = "" }) {
  const [hasCopied, setHasCopied] = useState(false);
  const timeoutRef = useRef(null);

  useEffect(() => () => { if (timeoutRef.current) clearTimeout(timeoutRef.current); }, []);

  if (!Array.isArray(topSkills) || topSkills.length === 0) return null;

  const matchedSet = new Set((matchedSkills || []).map((s) => String(s).toLowerCase().trim()));
  const skillsText = topSkills.join(", ");

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(skillsText);
      setHasCopied(true);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      timeoutRef.current = setTimeout(() => setHasCopied(false), 1500);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <div className="bg-white border border-stone-200 rounded-xl p-3.5 space-y-2 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-bold uppercase tracking-wider text-stone-500 flex items-center gap-1.5">
          <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500" />
          <span>Top Skills {source ? `(${source})` : ""}</span>
        </span>
        <button
          type="button"
          onClick={handleCopy}
          title={hasCopied ? "Copied!" : "Copy top skills"}
          aria-label="Copy top skills"
          className={`p-1 rounded-md transition-colors ${
            hasCopied ? "text-[#2C6E49] bg-[#EFF6F1]" : "text-stone-400 hover:text-stone-700 hover:bg-stone-200/60"
          }`}
        >
          {hasCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
        </button>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {topSkills.map((skill, idx) => {
          const isMatched = matchedSet.has(String(skill).toLowerCase().trim());
          return (
            <span
              key={`${skill}-${idx}`}
              className={`inline-flex items-center gap-1 text-xs px-2.5 py-0.5 rounded-full border font-medium ${
                isMatched
                  ? "bg-[#EFF6F1] text-[#2C6E49] border-[#D4E8DC]"
                  : "bg-[#FAF8F5] text-stone-700 border-stone-200"
              }`}
            >
              {isMatched ? (
                <CheckCircle className="w-3 h-3 text-[#2C6E49]" />
              ) : (
                <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-500" />
              )}
              <span>{skill}</span>
            </span>
          );
        })}
      </div>
    </div>
  );
}
