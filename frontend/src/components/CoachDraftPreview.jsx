import React from "react";
import { Sparkles, Check, MessageSquare } from "lucide-react";

function normText(val) {
  return String(val || "").replace(/\s+/g, " ").trim();
}

function findMatchingRole(existingList, target, fallbackIdx) {
  if (!Array.isArray(existingList) || existingList.length === 0) return null;
  const targetCompany = normText(target?.company).toLowerCase();
  const targetRole = normText(target?.role).toLowerCase();
  const exact = existingList.find(
    (e) =>
      normText(e?.company).toLowerCase() === targetCompany &&
      normText(e?.role).toLowerCase() === targetRole
  );
  if (exact) return exact;
  if (targetCompany) {
    const byCompany = existingList.find(
      (e) => normText(e?.company).toLowerCase() === targetCompany
    );
    if (byCompany) return byCompany;
  }
  return existingList[fallbackIdx] || null;
}

function computeExperienceDiff(existingExperience, suggestedExperience) {
  const hasBaseline = Array.isArray(existingExperience) && existingExperience.length > 0;
  const changedRoles = [];
  let unchangedCount = 0;

  (suggestedExperience || []).forEach((exp, idx) => {
    const nextBullets = (exp.bullets || []).map(normText).filter(Boolean);
    if (!hasBaseline) {
      changedRoles.push({ exp, added: nextBullets, removed: [], unchanged: 0 });
      return;
    }
    const prev = findMatchingRole(existingExperience, exp, idx);
    const prevBullets = (prev?.bullets || []).map(normText).filter(Boolean);
    const prevSet = new Set(prevBullets.map((b) => b.toLowerCase()));
    const nextSet = new Set(nextBullets.map((b) => b.toLowerCase()));

    const added = nextBullets.filter((b) => !prevSet.has(b.toLowerCase()));
    const removed = prevBullets.filter((b) => !nextSet.has(b.toLowerCase()));
    const unchanged = nextBullets.length - added.length;

    if (added.length > 0 || removed.length > 0) {
      changedRoles.push({ exp, added, removed, unchanged });
    } else {
      unchangedCount += 1;
    }
  });

  return { changedRoles, unchangedCount, hasBaseline };
}

export default function CoachDraftPreview({
  draftSummary = "",
  existingSummary = "",
  liveDraft = null,
  suggestedExperience = [],
  existingExperience = [],
  suggestedSkills = [],
  skillsToRemove = [],
  existingSkills = [],
  acceptLabel = "Merge into Master",
  matchedRoleLabel = "",
  onAccept,
  onDiscussChange = null,
}) {
  const summaryChanged = Boolean(
    draftSummary && normText(draftSummary) !== normText(existingSummary)
  );
  const hasBlock = Boolean(
    liveDraft && (liveDraft.role || liveDraft.name || (liveDraft.bullets || []).length > 0)
  );
  const hasExperience = Array.isArray(suggestedExperience) && suggestedExperience.length > 0;
  const { changedRoles, unchangedCount, hasBaseline } = hasExperience
    ? computeExperienceDiff(existingExperience, suggestedExperience)
    : { changedRoles: [], unchangedCount: 0, hasBaseline: false };

  const existingSkillSet = new Set((existingSkills || []).map((s) => normText(s).toLowerCase()));
  const newSkills = (suggestedSkills || []).filter(
    (s) => s && !existingSkillSet.has(normText(s).toLowerCase())
  );
  const displaySkills = existingSkillSet.size > 0 ? newSkills : suggestedSkills || [];
  const removedSkills = (skillsToRemove || []).filter(
    (s) => s && (existingSkillSet.size === 0 || existingSkillSet.has(normText(s).toLowerCase()))
  );
  const hasSkills = displaySkills.length > 0 || removedSkills.length > 0;

  if (!summaryChanged && !hasBlock && changedRoles.length === 0 && !hasSkills) return null;

  const resolvedAcceptLabel = matchedRoleLabel
    ? `Assimilate into ${matchedRoleLabel}`
    : acceptLabel;

  const roleCountLabel = hasExperience
    ? hasBaseline
      ? ` (${changedRoles.length} ${changedRoles.length === 1 ? "role" : "roles"} changed)`
      : ` (${suggestedExperience.length} roles)`
    : "";

  return (
    <div className="bg-white border border-[#C3D9CB] rounded-xl p-3.5 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#2C6E49] flex items-center gap-1">
            <Sparkles className="w-3.5 h-3.5" />
            Suggested Draft Update{roleCountLabel}
          </span>
          {hasBaseline && unchangedCount > 0 && (
            <span className="text-[10px] font-medium text-stone-500">
              • {unchangedCount} unchanged {unchangedCount === 1 ? "role" : "roles"} untouched
            </span>
          )}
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

      {summaryChanged && (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <div className="text-[10px] font-bold uppercase tracking-wider text-stone-500">
              Executive Summary Diff
            </div>
            {onDiscussChange && (
              <button
                type="button"
                onClick={() =>
                  onDiscussChange(
                    `Regarding the updated Executive Summary:\n"${draftSummary}"\nPlease adjust it: `
                  )
                }
                className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#C25E38] hover:text-[#B34B22] hover:underline"
              >
                <MessageSquare className="w-3 h-3" />
                <span>Discuss</span>
              </button>
            )}
          </div>
          {existingSummary && (
            <p className="text-[11px] text-rose-800 bg-rose-50 border-l-2 border-rose-400 px-2 py-1 rounded-r line-through leading-relaxed">
              - {existingSummary}
            </p>
          )}
          <p className="text-[11px] text-emerald-900 bg-emerald-50 border-l-2 border-emerald-500 px-2 py-1 rounded-r leading-relaxed">
            + {draftSummary}
          </p>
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

      {changedRoles.length > 0 && (
        <div className="space-y-2 max-h-64 overflow-y-auto border-t border-stone-100 pt-2">
          <div className="text-[10px] font-bold uppercase tracking-wider text-stone-500">
            Experience Diff ({changedRoles.length} {changedRoles.length === 1 ? "role" : "roles"})
          </div>
          {changedRoles.map(({ exp, added, removed, unchanged }, idx) => (
            <div key={idx} className="space-y-1 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-bold text-stone-900">
                  {exp.role}
                  {exp.company ? ` @ ${exp.company}` : ""}
                </span>
                {unchanged > 0 && (
                  <span className="text-[10px] text-stone-400">
                    ({unchanged} unchanged {unchanged === 1 ? "bullet" : "bullets"})
                  </span>
                )}
              </div>
              <div className="space-y-1">
                {removed.map((b, bIdx) => (
                  <div
                    key={`rem-${bIdx}`}
                    className="flex items-start justify-between gap-2 text-[11px] text-rose-800 bg-rose-50 border-l-2 border-rose-400 px-2 py-1 rounded-r leading-relaxed"
                  >
                    <span className="line-through">- {b}</span>
                    {onDiscussChange && (
                      <button
                        type="button"
                        onClick={() =>
                          onDiscussChange(
                            `Regarding this removed bullet under ${exp.role}${exp.company ? ` @ ${exp.company}` : ""}:\n"${b}"\nPlease keep/revise it: `
                          )
                        }
                        title="Quote this removed bullet into the AI chat box"
                        className="shrink-0 inline-flex items-center gap-0.5 text-[10px] font-semibold text-rose-700 hover:text-rose-900 hover:underline mt-0.5"
                      >
                        <MessageSquare className="w-3 h-3" />
                        <span>Discuss</span>
                      </button>
                    )}
                  </div>
                ))}
                {added.map((b, bIdx) => (
                  <div
                    key={`add-${bIdx}`}
                    className="flex items-start justify-between gap-2 text-[11px] text-emerald-900 bg-emerald-50 border-l-2 border-emerald-500 px-2 py-1 rounded-r leading-relaxed"
                  >
                    <span>+ {b}</span>
                    {onDiscussChange && (
                      <button
                        type="button"
                        onClick={() =>
                          onDiscussChange(
                            `Regarding this added bullet under ${exp.role}${exp.company ? ` @ ${exp.company}` : ""}:\n"${b}"\nPlease adjust it: `
                          )
                        }
                        title="Quote this added bullet into the AI chat box"
                        className="shrink-0 inline-flex items-center gap-0.5 text-[10px] font-semibold text-[#C25E38] hover:text-[#B34B22] hover:underline mt-0.5"
                      >
                        <MessageSquare className="w-3 h-3" />
                        <span>Discuss</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {hasSkills && (
        <div className="flex flex-wrap gap-1 pt-1">
          {removedSkills.map((s, i) =>
            onDiscussChange ? (
              <button
                key={`rem-${i}`}
                type="button"
                onClick={() => onDiscussChange(`Please DO NOT remove the skill "${s}": `)}
                title={`Click to discuss "-${s}" in the AI chat box`}
                className="text-[10px] font-semibold bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-300 px-2 py-0.5 rounded-md line-through transition-colors"
              >
                -{s}
              </button>
            ) : (
              <span key={`rem-${i}`} className="text-[10px] font-semibold bg-rose-50 text-rose-800 border border-rose-300 px-2 py-0.5 rounded-md line-through">
                -{s}
              </span>
            )
          )}
          {displaySkills.map((s, i) =>
            onDiscussChange ? (
              <button
                key={i}
                type="button"
                onClick={() => onDiscussChange(`Regarding the suggested skill "${s}": `)}
                title={`Click to discuss "+${s}" in the AI chat box`}
                className="text-[10px] font-semibold bg-[#EFF6F1] hover:bg-[#D4E8DC] text-[#2C6E49] border border-[#C3D9CB] px-2 py-0.5 rounded-md transition-colors"
              >
                +{s}
              </button>
            ) : (
              <span key={i} className="text-[10px] font-semibold bg-[#EFF6F1] text-[#2C6E49] border border-[#C3D9CB] px-2 py-0.5 rounded-md">
                +{s}
              </span>
            )
          )}
        </div>
      )}
    </div>
  );
}
