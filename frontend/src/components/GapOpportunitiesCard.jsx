import React, { useState, useEffect, useMemo } from "react";
import { Sparkles, RefreshCw, ArrowRight, GraduationCap, ShieldCheck, AlertCircle, CheckCircle2, Plus, Check, MessageSquare, Bookmark } from "lucide-react";
import { getCachedGapOpportunities, prefetchJobGapOpportunities, saveSkillToBacklog } from "../api";
import {
  buildResumeSkillIndex,
  isSkillBackedInExperience,
  isSkillCoveredInResume,
} from "../utils/tailoredResumeActions";
import AiLatencyBadge from "./AiLatencyBadge";

export default function GapOpportunitiesCard({
  job,
  missingSkills = [],
  tailoredResume = null,
  inProgressSkills = [],
  onApplyInteractive,
  onDiscussOpportunity = null,
  activeDiscussSkill = null,
  discussedSkills = [],
  renderInlineCopilot = null,
  onAddGenuineGaps = null,
  onOpenRoadmap = null,
  onOpenResume = null,
  hasDraft = true,
}) {
  const cached = getCachedGapOpportunities(job?.id);
  const [result, setResult] = useState(cached);
  const [selectedSkills, setSelectedSkills] = useState(
    () => (cached?.opportunities || []).map((o) => o.skill)
  );
  const [selectedGenuineGaps, setSelectedGenuineGaps] = useState([]);
  const [savedBacklogSkills, setSavedBacklogSkills] = useState([]);
  const [isScanning, setIsScanning] = useState(!cached && missingSkills.length > 0);
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    if (!job?.id || missingSkills.length === 0) return undefined;
    if (getCachedGapOpportunities(job.id)) return undefined;
    let cancelled = false;
    prefetchJobGapOpportunities(job.id)
      .then((data) => {
        if (cancelled || !data) return;
        setResult(data);
        setSelectedSkills((data.opportunities || []).map((o) => o.skill));
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(err.message || "Failed to scan Master Resume for gap opportunities.");
        }
      })
      .finally(() => {
        if (!cancelled) setIsScanning(false);
      });
    return () => {
      cancelled = true;
    };
  }, [job?.id, missingSkills.length]);

  const resumeIndex = useMemo(() => buildResumeSkillIndex(tailoredResume), [tailoredResume]);

  if (!missingSkills || missingSkills.length === 0) return null;

  const handleRescan = async () => {
    setIsScanning(true);
    setErrorMsg("");
    try {
      const data = await prefetchJobGapOpportunities(job.id, { force: true });
      setResult(data);
      setSelectedSkills((data?.opportunities || []).map((o) => o.skill));
    } catch (err) {
      setErrorMsg(err.message || "Failed to scan Master Resume for gap opportunities.");
    } finally {
      setIsScanning(false);
    }
  };

  const toggleSkill = (skill) => {
    setSelectedSkills((prev) =>
      prev.includes(skill) ? prev.filter((s) => s !== skill) : [...prev, skill]
    );
  };

  const toggleGenuineGap = (skill) => {
    setSelectedGenuineGaps((prev) =>
      prev.includes(skill) ? prev.filter((s) => s !== skill) : [...prev, skill]
    );
  };

  const handleBookmarkGenuineGap = async (gap) => {
    try {
      await saveSkillToBacklog({
        skill: gap.skill,
        drop_reason: gap.reason ? `Genuine gap: ${gap.reason}` : "Genuine gap from Keywords scan",
        source_job: job ? { job_id: job.id, title: job.title, company: job.company, url: job.url } : null,
      });
      setSavedBacklogSkills((prev) => (prev.includes(gap.skill) ? prev : [...prev, gap.skill]));
    } catch (err) {
      setErrorMsg(err.message || `Failed to save "${gap.skill}" to Reading List.`);
    }
  };

  const opportunities = result?.opportunities || [];
  const genuineGaps = result?.genuine_gaps || [];
  const insertedSet = new Set(
    [...opportunities, ...genuineGaps]
      .filter((o) => isSkillCoveredInResume(o.skill, resumeIndex))
      .map((o) => o.skill)
  );
  const backedSet = new Set(
    opportunities
      .filter((o) => isSkillBackedInExperience(o.skill, resumeIndex))
      .map((o) => o.skill)
  );
  const remainingOpportunities = opportunities.filter((o) => !backedSet.has(o.skill));
  const chosenOpportunities = remainingOpportunities.filter((o) => selectedSkills.includes(o.skill));
  const chosenGenuineGaps = genuineGaps
    .filter((g) => !insertedSet.has(g.skill) && selectedGenuineGaps.includes(g.skill))
    .map((g) => g.skill);
  const allInserted = opportunities.length > 0 && remainingOpportunities.length === 0;
  const inProgressSet = new Set(inProgressSkills || []);
  const isWaitingForCoPilotSave =
    chosenOpportunities.length > 0 &&
    chosenOpportunities.every((o) => inProgressSet.has(o.skill));
  const discussedSet = new Set((discussedSkills || []).map((s) => String(s).toLowerCase()));

  return (
    <div className="bg-white border border-stone-200 rounded-2xl p-4 space-y-3 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="text-xs font-bold uppercase tracking-wider text-stone-800 flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-[#2C6E49]" />
            <span>Truthful Insertion Opportunities ({opportunities.length})</span>
          </h4>
          {insertedSet.size > 0 && (
            <span className="text-[11px] font-semibold text-[#2C6E49] bg-[#EFF6F1] border border-[#D4E8DC] px-2 py-0.5 rounded-full">
              {insertedSet.size}/{opportunities.length} inserted
            </span>
          )}
          <AiLatencyBadge durationMs={result?.duration_ms} prefix="Scanned in" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRescan}
            disabled={isScanning}
            className="shrink-0 flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-lg bg-stone-100 hover:bg-stone-200 text-stone-700 border border-stone-200 disabled:opacity-50 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isScanning ? "animate-spin" : ""}`} />
            <span>{isScanning ? "Scanning..." : "Re-scan"}</span>
          </button>
          {onOpenResume && (
            <button
              type="button"
              onClick={onOpenResume}
              className="shrink-0 inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1 rounded-lg bg-[#C25E38] hover:bg-[#B34B22] text-white transition-colors"
            >
              <span>Tailored Resume</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {isScanning && !result && (
        <div className="flex items-center gap-2 text-xs text-stone-500 bg-[#FAF8F5] border border-stone-200 rounded-xl p-3">
          <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#C25E38]" />
          <span>Analyzing your Master Resume for truthful keyword insertion anchors...</span>
        </div>
      )}

      {errorMsg && (
        <div className="flex items-start gap-2 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2.5">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {result && (
        <div className="space-y-3 pt-1">
          {opportunities.length === 0 ? (
            <p className="text-xs text-stone-500 italic bg-[#FAF8F5] border border-stone-200 rounded-lg p-3">
              No truthful insertion anchors found in your current Master Resume. Bridge these gaps via CLIFF Academy instead.
            </p>
          ) : (
            <div className="space-y-2">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {opportunities.map((opp) => {
                  const isBacked = backedSet.has(opp.skill);
                  const isInserted = insertedSet.has(opp.skill);
                  const isSkillOnly = isInserted && !isBacked;
                  const isChecked = isBacked || selectedSkills.includes(opp.skill);
                  const isDiscussing =
                    Boolean(activeDiscussSkill) &&
                    String(activeDiscussSkill).toLowerCase() === String(opp.skill || "").toLowerCase();
                  const isDiscussed = discussedSet.has(String(opp.skill || "").toLowerCase());
                  const aiBtnLabel = isDiscussing
                    ? "Close AI"
                    : isBacked
                      ? isDiscussed
                        ? "View Chat"
                        : "Refine with AI"
                      : isSkillOnly
                        ? isDiscussed
                          ? "Continue Chat"
                          : "Add Bullet with AI"
                        : isDiscussed
                          ? "Continue Chat"
                          : "Discuss with AI";
                  return (
                    <div key={opp.skill} className={`space-y-2 ${isDiscussing ? "md:col-span-2" : ""}`}>
                      <label
                        className={`block border rounded-xl p-3 transition-colors ${
                          isBacked
                            ? "bg-[#EFF6F1]/60 border-[#2C6E49]/50 cursor-default"
                            : isSkillOnly
                              ? "bg-amber-50/50 border-amber-300/70 cursor-pointer"
                              : isChecked
                                ? "bg-[#EFF6F1]/70 border-[#2C6E49]/40 cursor-pointer"
                                : "bg-[#FAF8F5] border-stone-200 hover:border-stone-300 cursor-pointer"
                        }`}
                      >
                        <div className="flex items-start gap-2.5">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            disabled={isBacked}
                            onChange={() => !isBacked && toggleSkill(opp.skill)}
                            className="mt-0.5 rounded border-stone-300 text-[#2C6E49] focus:ring-[#2C6E49] disabled:opacity-60"
                          />
                          <div className="flex-1 min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-xs font-bold text-stone-900">{opp.skill}</span>
                                {isBacked ? (
                                  <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-[#2C6E49] text-white inline-flex items-center gap-1">
                                    <CheckCircle2 className="w-2.5 h-2.5" />
                                    <span>Backed in Resume</span>
                                  </span>
                                ) : isSkillOnly ? (
                                  <span
                                    title="In skills list only — not yet mentioned in an experience bullet"
                                    className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 inline-flex items-center gap-1"
                                  >
                                    <AlertCircle className="w-2.5 h-2.5" />
                                    <span>Skill Only (no bullet)</span>
                                  </span>
                                ) : (
                                  <span
                                    className={`text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded ${
                                      opp.confidence === "high"
                                        ? "bg-[#EFF6F1] text-[#2C6E49] border border-[#D4E8DC]"
                                        : "bg-amber-50 text-amber-800 border border-amber-200"
                                    }`}
                                  >
                                    {opp.confidence}
                                  </span>
                                )}
                                {!isBacked && isDiscussed && (
                                  <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-[#FDF4EF] text-[#B34B22] border border-[#F2D7C9]">
                                    Discussed
                                  </span>
                                )}
                                <span className="text-[11px] text-stone-500">→ {opp.target_label}</span>
                              </div>
                              {onDiscussOpportunity && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    onDiscussOpportunity(opp);
                                  }}
                                  title={`${aiBtnLabel} for "${opp.skill}"`}
                                  className={`shrink-0 inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-md border transition-colors ${
                                    isDiscussing
                                      ? "bg-[#C25E38] text-white border-[#C25E38]"
                                      : isInserted
                                        ? "bg-white hover:bg-[#EFF6F1] text-[#2C6E49] border-[#C3D9CB]"
                                        : "bg-white hover:bg-[#FDF4EF] text-[#C25E38] border-[#F2D7C9] hover:border-[#C25E38]"
                                  }`}
                                >
                                  <MessageSquare className="w-3 h-3" />
                                  <span>{aiBtnLabel}</span>
                                </button>
                              )}
                            </div>
                            {opp.existing_text && (
                              <p className="text-[11px] text-stone-500 italic border-l-2 border-stone-300 pl-2">
                                &ldquo;{opp.existing_text}&rdquo;
                              </p>
                            )}
                            <p className="text-xs text-stone-700">{opp.proposed_angle}</p>
                            {!isInserted && opp.clarifying_question && (
                              <p className="text-[11px] text-[#B34B22] font-medium">
                                Interactive check: {opp.clarifying_question}
                              </p>
                            )}
                          </div>
                        </div>
                      </label>
                      {isDiscussing && renderInlineCopilot && renderInlineCopilot(opp)}
                    </div>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={allInserted || chosenOpportunities.length === 0 || isWaitingForCoPilotSave}
                onClick={() => onApplyInteractive(chosenOpportunities)}
                className="w-full sm:w-auto flex items-center justify-center gap-2 bg-[#2C6E49] hover:bg-[#23583A] disabled:bg-stone-200 disabled:text-stone-500 disabled:cursor-not-allowed text-white font-semibold text-xs py-2.5 px-4 rounded-xl transition-colors"
              >
                {allInserted ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#2C6E49]" />
                    <span>All {opportunities.length} Opportunities Already Inserted</span>
                  </>
                ) : isWaitingForCoPilotSave ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 text-stone-500" />
                    <span>Sent to Co-Pilot Below — Click &ldquo;Save to Tailored Resume&rdquo;</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>
                      {hasDraft
                        ? `Insert ${chosenOpportunities.length} Selected via Interactive Co-Pilot`
                        : `Build Tailored Resume & Insert ${chosenOpportunities.length} Selected Interactively`}
                    </span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </>
                )}
              </button>
            </div>
          )}

          {genuineGaps.length > 0 && (
            <div className="bg-[#FAF8F5] border border-stone-200 rounded-xl p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-stone-600">
                    Genuine Gaps — Do Not Fabricate ({genuineGaps.length})
                  </span>
                  <span className="text-[10px] text-stone-400 ml-2">
                    Click any skill you actually have to select
                  </span>
                </div>
                {onOpenRoadmap && (
                  <button
                    type="button"
                    onClick={onOpenRoadmap}
                    className="text-[11px] font-semibold text-[#B34B22] hover:underline flex items-center gap-1"
                  >
                    <GraduationCap className="w-3.5 h-3.5" />
                    <span>Bridge in CLIFF Academy</span>
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {genuineGaps.map((g) => {
                  const isInserted = insertedSet.has(g.skill);
                  const isSelected = selectedGenuineGaps.includes(g.skill);
                  const isBookmarked = savedBacklogSkills.includes(g.skill);
                  return (
                    <span
                      key={g.skill}
                      className={`inline-flex items-center rounded-md border overflow-hidden transition-colors ${
                        isInserted
                          ? "bg-[#EFF6F1] text-[#2C6E49] border-[#D4E8DC] opacity-80"
                          : isSelected
                            ? "bg-[#EFF6F1] text-[#2C6E49] border-[#2C6E49]"
                            : "bg-white text-stone-700 border-stone-200"
                      }`}
                    >
                      <button
                        type="button"
                        disabled={isInserted}
                        onClick={() => toggleGenuineGap(g.skill)}
                        title={
                          isInserted
                            ? `${g.skill} is already in your tailored resume`
                            : `${g.reason} — click to select if you have this skill`
                        }
                        className="text-[11px] px-2 py-1 inline-flex items-center gap-1 font-medium hover:bg-stone-50 disabled:cursor-default"
                      >
                        {isInserted || isSelected ? (
                          <Check className="w-3 h-3" />
                        ) : (
                          <Plus className="w-3 h-3 text-stone-400" />
                        )}
                        <span>{g.skill}</span>
                      </button>
                      {!isInserted && (
                        <button
                          type="button"
                          onClick={() => handleBookmarkGenuineGap(g)}
                          title={isBookmarked ? "Saved to CLIFF Academy Reading List" : "Save to CLIFF Academy Reading List"}
                          aria-label={`Save ${g.skill} to Reading List`}
                          className={`px-1.5 py-1 border-l border-stone-200 transition-colors ${
                            isBookmarked ? "text-[#C25E38] bg-[#FDF4EF]" : "text-stone-400 hover:text-[#C25E38] hover:bg-[#FDF4EF]"
                          }`}
                        >
                          <Bookmark className={`w-3 h-3 ${isBookmarked ? "fill-[#C25E38]" : ""}`} />
                        </button>
                      )}
                    </span>
                  );
                })}
              </div>
              {onAddGenuineGaps && chosenGenuineGaps.length > 0 && (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      onAddGenuineGaps(chosenGenuineGaps);
                      setSelectedGenuineGaps([]);
                    }}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-2 rounded-xl bg-stone-900 hover:bg-stone-800 text-white transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add {chosenGenuineGaps.length} Selected to Tailored Resume</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
