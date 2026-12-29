import React from "react";
import { Sparkles, Check } from "lucide-react";

export default function CoachDraftPreview({
  draftSummary = "",
  liveDraft = null,
  suggestedExperience = [],
  suggestedSkills = [],
  acceptLabel = "Merge into Master",
  matchedRoleLabel = "",
  onAccept,
}) {
  const hasSummary = Boolean(draftSummary);
  const hasBlock = Boolean(
    liveDraft && (liveDraft.role || liveDraft.name || (liveDraft.bullets || []).length > 0)
  );
  const hasExperience = Array.isArray(suggestedExperience) && suggestedExperience.length > 0;
  const hasSkills = suggestedSkills.length > 0;
  if (!hasSummary && !hasBlock && !hasExperience && !hasSkills) return null;

  const resolvedAcceptLabel = matchedRoleLabel
    ? `Assimilate into ${matchedRoleLabel}`
    : acceptLabel;

  return (
    <div className="bg-white border border-[#C3D9CB] rounded-xl p-3.5 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#2C6E49] flex items-center gap-1">
            <Sparkles className="w-3.5 h-3.5" />
            Suggested Draft Update
            {hasExperience ? ` (${suggestedExperience.length} roles)` : ""}
          </span>
          {matchedRoleLabel && (
            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-[#F0F5F2] text-[#2C6E49] border border-[#C3D9CB]">
              Appends to existing role — won&apos;t overwrite
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onAccept}
          className="inline-flex items-center gap-1 text-[11px] font-bold px-3 py-1 rounded-lg bg-[#2C6E49] text-white hover:bg-[#23583a]"
        >
          <Check className="w-3.5 h-3.5" />
          <span>{resolvedAcceptLabel}</span>
        </button>
      </div>
      {hasSummary && (
        <div className="space-y-1">
          <div className="text-[10px] font-bold uppercase tracking-wider text-stone-500">Executive Summary</div>
          <p className="text-xs text-stone-800 leading-relaxed">{draftSummary}</p>
        </div>
      )}
      {hasBlock && (
        <div className="space-y-1.5 text-xs">
          <div className="font-bold text-stone-900">
            {liveDraft.role || liveDraft.name}
            {liveDraft.company ? ` @ ${liveDraft.company}` : ""}
            {liveDraft.start_date || liveDraft.end_date
              ? ` (${[liveDraft.start_date, liveDraft.end_date].filter(Boolean).join(" – ")})`
              : ""}
          </div>
          <ul className="space-y-1 pl-4 list-disc text-[11px] text-stone-700 leading-relaxed">
            {(liveDraft.bullets || []).map((b, i) => (
              <li key={i}>{b}</li>
            ))}
          </ul>
        </div>
      )}
      {hasExperience && (
        <div className="space-y-2 max-h-56 overflow-y-auto border-t border-stone-100 pt-2">
          <div className="text-[10px] font-bold uppercase tracking-wider text-stone-500">
            Updated Experience Bullets
          </div>
          {suggestedExperience.map((exp, idx) => (
            <div key={idx} className="space-y-1 text-xs">
              <div className="font-bold text-stone-900">
                {exp.role}
                {exp.company ? ` @ ${exp.company}` : ""}
              </div>
              <ul className="space-y-0.5 pl-4 list-disc text-[11px] text-stone-700 leading-relaxed">
                {(exp.bullets || []).map((b, bIdx) => (
                  <li key={bIdx}>{b}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      {hasSkills && (
        <div className="flex flex-wrap gap-1 pt-1">
          {suggestedSkills.map((s, i) => (
            <span key={i} className="text-[10px] bg-[#F0F5F2] text-[#2C6E49] border border-[#C3D9CB] px-2 py-0.5 rounded-md">
              +{s}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
