import React, { useState } from "react";
import { ShieldAlert, CheckCircle2, Sparkles, Wand2, X } from "lucide-react";
import AiLatencyBadge from "./AiLatencyBadge";

const SEVERITY_STYLES = {
  high: "bg-rose-50 text-rose-700 border-rose-200",
  medium: "bg-amber-50 text-amber-800 border-amber-200",
  low: "bg-stone-100 text-stone-700 border-stone-200",
};

export default function MasterResumeReviewPanel({
  review,
  appliedIds = [],
  onApplyFix,
  onApplyAllFixes,
  onDismiss,
}) {
  const [promptValues, setPromptValues] = useState({});

  if (!review) return null;
  const issues = review.issues || [];
  const appliedSet = new Set(appliedIds);
  const remainingAutoFixable = issues.filter(
    (i) => i.auto_fix && i.auto_fix.type !== "prompt_experience_field" && !appliedSet.has(i.id)
  );

  const handlePromptApply = (issue) => {
    const val = (promptValues[issue.id] || "").trim();
    if (!val) return;
    onApplyFix({
      ...issue,
      auto_fix: {
        type: "update_experience_field",
        exp_index: issue.auto_fix.exp_index,
        field: issue.auto_fix.field,
        value: val,
      },
    });
  };

  return (
    <section className="bg-white border-2 border-[#F2D7C9] rounded-2xl p-5 space-y-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-[#C25E38]" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-stone-900">
              AI Master Resume Audit
            </h3>
            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#FDF4EF] text-[#B34B22] border border-[#F2D7C9]">
              Score: {review.overall_score}/100
            </span>
            <AiLatencyBadge durationMs={review.duration_ms} prefix="Reviewed in" />
          </div>
          <p className="text-xs text-stone-600 mt-1">{review.executive_verdict}</p>
        </div>

        <div className="flex items-center gap-2">
          {remainingAutoFixable.length > 0 && (
            <button
              type="button"
              onClick={() => onApplyAllFixes(remainingAutoFixable)}
              className="inline-flex items-center gap-1.5 text-xs font-bold px-3.5 py-1.5 rounded-xl bg-[#2C6E49] hover:bg-[#23583a] text-white shadow-xs"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Apply All Auto-Fixes ({remainingAutoFixable.length})</span>
            </button>
          )}
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Close resume review"
            className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {issues.length === 0 ? (
        <div className="bg-[#F0F5F2] border border-[#C3D9CB] rounded-xl p-3.5 flex items-center gap-2 text-xs text-[#2C6E49]">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>No timeline, summary, skills, or formatting issues detected. Your master resume looks solid!</span>
        </div>
      ) : (
        <div className="space-y-2.5">
          {issues.map((issue) => {
            const isApplied = appliedSet.has(issue.id);
            const badgeClass = SEVERITY_STYLES[issue.severity] || SEVERITY_STYLES.low;
            const isPromptFix = issue.auto_fix?.type === "prompt_experience_field";
            return (
              <div
                key={issue.id}
                className={`rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-3 transition-colors ${
                  isApplied ? "bg-[#F0F5F2]/60 border-[#C3D9CB]" : "bg-[#FAF8F5] border-stone-200"
                }`}
              >
                <div className="space-y-1 flex-1 min-w-[220px]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-md border ${badgeClass}`}>
                      {issue.severity}
                    </span>
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-stone-400">
                      {issue.category}
                    </span>
                    <span className="text-xs font-bold text-stone-900">{issue.title}</span>
                  </div>
                  <p className="text-[11px] text-stone-600 leading-relaxed">{issue.detail}</p>
                </div>

                {isPromptFix && !isApplied && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <input
                      type="text"
                      aria-label={issue.auto_fix.placeholder || "Enter value"}
                      value={promptValues[issue.id] || ""}
                      onChange={(e) => setPromptValues((p) => ({ ...p, [issue.id]: e.target.value }))}
                      onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), handlePromptApply(issue))}
                      placeholder={issue.auto_fix.placeholder || "Enter value..."}
                      className="w-36 text-xs bg-white border border-stone-300 rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#C25E38]"
                    />
                    <button
                      type="button"
                      disabled={!(promptValues[issue.id] || "").trim()}
                      onClick={() => handlePromptApply(issue)}
                      className="inline-flex items-center gap-1 text-[11px] font-bold px-3 py-1.5 rounded-lg bg-[#C25E38] text-white hover:bg-[#B34B22] disabled:opacity-40"
                    >
                      <Wand2 className="w-3.5 h-3.5" />
                      <span>Apply Fix</span>
                    </button>
                  </div>
                )}

                {((issue.auto_fix && !isPromptFix) || isApplied) && (
                  <button
                    type="button"
                    disabled={isApplied}
                    onClick={() => onApplyFix(issue)}
                    className={`inline-flex items-center gap-1 text-[11px] font-bold px-3 py-1.5 rounded-lg border shrink-0 transition-colors ${
                      isApplied
                        ? "bg-[#F0F5F2] text-[#2C6E49] border-[#C3D9CB]"
                        : "bg-white text-[#C25E38] border-[#F2D7C9] hover:bg-[#C25E38] hover:text-white"
                    }`}
                  >
                    {isApplied ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Wand2 className="w-3.5 h-3.5" />}
                    <span>{isApplied ? "Applied" : "Apply Fix"}</span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
