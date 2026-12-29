import React, { useState } from "react";
import { CheckCircle2, AlertTriangle, Sparkles, X, ChevronDown, ChevronUp } from "lucide-react";

const BADGE_STYLES = {
  Typo: "bg-rose-100 text-rose-800 border-rose-200",
  Grammar: "bg-amber-100 text-amber-900 border-amber-200",
  "Missing Metric": "bg-amber-100 text-amber-900 border-amber-200",
  "Unbacked Skills": "bg-rose-100 text-rose-800 border-rose-200",
  "Role Framing": "bg-amber-100 text-amber-900 border-amber-200",
  "Timeline Overlap": "bg-rose-100 text-rose-800 border-rose-200",
  Length: "bg-stone-100 text-stone-700 border-stone-200",
  Education: "bg-sky-100 text-sky-800 border-sky-200",
  Skills: "bg-stone-100 text-stone-700 border-stone-200",
};

export default function PreExportQualityChecks({
  warnings = [],
  onApplyFix,
  onFixWithCopilot = null,
}) {
  const [dismissedIds, setDismissedIds] = useState([]);
  const [inlineInputs, setInlineInputs] = useState({});
  const [isExpanded, setIsExpanded] = useState(true);

  const dismissedSet = new Set(dismissedIds);
  const activeIssues = (warnings || []).filter((w) => w?.id && !dismissedSet.has(w.id));

  if (activeIssues.length === 0) {
    return (
      <div
        role="status"
        className="bg-[#F0F5F2] border border-[#C3D9CB] rounded-xl px-3.5 py-2 flex items-center justify-between gap-2 text-xs text-[#2C6E49]"
      >
        <span className="font-semibold inline-flex items-center gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          All quality checks passed
        </span>
        {dismissedIds.length > 0 && (
          <button
            type="button"
            onClick={() => setDismissedIds([])}
            className="text-[11px] underline text-[#2C6E49] hover:text-stone-900"
          >
            Restore {dismissedIds.length} dismissed
          </button>
        )}
      </div>
    );
  }

  const handleDismiss = (id) => {
    setDismissedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  };

  return (
    <div
      role="status"
      className="bg-white border border-stone-200 rounded-2xl p-3.5 space-y-2.5 shadow-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setIsExpanded((v) => !v)}
          className="flex-1 flex items-center gap-1.5 text-left text-xs font-bold text-stone-800"
        >
          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
          <span>Pre-Export Quality Checks ({activeIssues.length})</span>
          {isExpanded ? (
            <ChevronUp className="w-3.5 h-3.5 text-stone-500 shrink-0 ml-1" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 text-stone-500 shrink-0 ml-1" />
          )}
        </button>
        {onFixWithCopilot && (
          <button
            type="button"
            onClick={() => onFixWithCopilot(activeIssues)}
            className="shrink-0 inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-[#C25E38] hover:bg-[#B34B22] text-white transition-colors"
          >
            <Sparkles className="w-3 h-3" />
            <span>Fix All with Co-Pilot</span>
          </button>
        )}
      </div>

      {isExpanded && (
        <div className="space-y-1.5">
          {activeIssues.slice(0, 8).map((issue) => {
            const badgeLabel = issue.category_label || "Suggestion";
            const badgeStyle = BADGE_STYLES[badgeLabel] || "bg-stone-100 text-stone-700 border-stone-200";
            const inputVal = inlineInputs[issue.id] ?? "";

            return (
              <div
                key={issue.id}
                className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-[#FAF8F5] border border-stone-200 text-[11px]"
              >
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${badgeStyle}`}>
                    {badgeLabel}
                  </span>
                  <span className="text-stone-700 leading-snug">{issue.message}</span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {issue.fix_type === "auto_replace" && issue.suggested_value && onApplyFix && (
                    <button
                      type="button"
                      onClick={() => {
                        onApplyFix(issue);
                        handleDismiss(issue.id);
                      }}
                      className="text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-[#0F5C6E] hover:bg-[#0B4654] text-white transition-colors"
                    >
                      Fix &rarr; &ldquo;{issue.suggested_value}&rdquo;
                    </button>
                  )}

                  {issue.fix_type === "inline_input" && onApplyFix && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!inputVal.trim()) return;
                        onApplyFix(issue, inputVal.trim());
                        setInlineInputs((prev) => ({ ...prev, [issue.id]: "" }));
                        handleDismiss(issue.id);
                      }}
                      className="flex items-center gap-1"
                    >
                      <input
                        type="text"
                        aria-label={`Enter value for ${badgeLabel}`}
                        value={inputVal}
                        onChange={(e) =>
                          setInlineInputs((prev) => ({ ...prev, [issue.id]: e.target.value }))
                        }
                        placeholder="Year"
                        className="w-16 text-[11px] bg-white border border-stone-300 rounded-md px-2 py-0.5 text-stone-900 focus:outline-none focus:border-[#0F5C6E]"
                      />
                      <button
                        type="submit"
                        disabled={!inputVal.trim()}
                        className="text-[11px] font-semibold px-2 py-0.5 rounded-md bg-stone-900 text-white hover:bg-stone-800 disabled:opacity-40"
                      >
                        Save
                      </button>
                    </form>
                  )}

                  {issue.fix_type === "llm_condense" && onApplyFix && (
                    <button
                      type="button"
                      onClick={() => {
                        onApplyFix(issue);
                        handleDismiss(issue.id);
                      }}
                      className="text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-white border border-stone-300 text-stone-800 hover:border-[#0F5C6E] hover:text-[#0F5C6E] inline-flex items-center gap-1"
                    >
                      <Sparkles className="w-3 h-3" />
                      <span>Condense Role</span>
                    </button>
                  )}

                  {onFixWithCopilot && (
                    <button
                      type="button"
                      onClick={() => onFixWithCopilot([issue])}
                      aria-label={`Fix ${badgeLabel} with Co-Pilot`}
                      title="Fix this check with Co-Pilot"
                      className="p-1.5 rounded-lg bg-[#FDF4EF] hover:bg-[#F7E5DA] text-[#B34B22] border border-[#F2D7C9] transition-colors"
                    >
                      <Sparkles className="w-3 h-3" />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => handleDismiss(issue.id)}
                    aria-label={`Dismiss ${badgeLabel} warning`}
                    title="Dismiss"
                    className="p-1 rounded-md text-stone-400 hover:text-stone-700 hover:bg-stone-200/70"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
