import React, { useState, useEffect } from "react";
import { Sparkles, RefreshCw } from "lucide-react";
import {
  tailorResume,
  getTailoredResume,
  updateTailoredResume,
  askResumeCopilot,
  saveResumeCopilotThreads,
} from "../api";
import GapOpportunitiesCard from "./GapOpportunitiesCard";
import MasterAiCoachPanel from "./MasterAiCoachPanel";
import { ensureSkillCategories, flattenSkillCategories } from "../types/resume";
import {
  addKeywordToCategories,
  sanitizeTailoredExperienceForApi,
} from "../utils/tailoredResumeActions";
import {
  collectLocalResumeThreads,
  mergeAndDiffThreadsForSync,
  threadHasPendingDraft,
} from "../utils/copilotThreads";
import { formatDurationMs } from "../utils/formatDuration";

const STUDIO_COPILOT_TARGETS = [
  { id: "general", label: "Full Resume" },
];

function buildGapInsertionPrompt(opportunities) {
  const lines = (opportunities || []).map((opp, idx) => {
    const quote = opp.existing_text ? ` | Existing: "${opp.existing_text}"` : "";
    const q = opp.clarifying_question ? ` | Check: ${opp.clarifying_question}` : "";
    return `${idx + 1}. Skill "${opp.skill}" -> ${opp.target_label}${quote} | Angle: ${opp.proposed_angle}${q}`;
  });
  return [
    "Truthfully weave these exact missing JD keywords into my existing tailored resume WITHOUT inventing new projects, roles, or fake metrics:",
    ...lines,
    "IMMEDIATELY return the updated `suggested_experience` (weaving each exact keyword into the specified existing role/bullet) AND include those exact keywords in `suggested_skills` so I can preview and click Save to Tailored Resume — plus ask any brief follow-up questions if you want me to refine specific details first.",
  ].join("\n");
}

function buildOpportunityDiscussionPrompt(opp) {
  const parts = [
    `Let's discuss how to truthfully cover the missing keyword "${opp.skill}" under ${opp.target_label}.`,
  ];
  if (opp.existing_text) {
    parts.push(`Existing resume text: "${opp.existing_text}"`);
  }
  if (opp.proposed_angle) {
    parts.push(`Suggested angle: ${opp.proposed_angle}`);
  }
  if (opp.clarifying_question) {
    parts.push(`Question to think through: ${opp.clarifying_question}`);
  }
  parts.push("Here is my real experience with this (let's discuss first, then draft the story when I say so): ");
  return parts.join("\n");
}

export default function KeywordInsertionPanel({
  job,
  onOpenResume,
  onOpenRoadmap,
  onResumeUpdated = null,
  onHeaderMetaChange = null,
}) {
  const [resume, setResume] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [copilotPrompt, setCopilotPrompt] = useState(null);
  const [activeDiscussSkill, setActiveDiscussSkill] = useState(null);
  const [showBulkCopilot, setShowBulkCopilot] = useState(false);
  const [inProgressSkills, setInProgressSkills] = useState([]);
  const [copilotThreads, setCopilotThreads] = useState({});
  const [hasUnsavedCopilotDraft, setHasUnsavedCopilotDraft] = useState(false);

  const missingSkills = job?.intelligence?.missing_skills || [];

  useEffect(() => {
    let cancelled = false;
    async function loadSaved() {
      if (!job?.id) return;
      setIsLoading(true);
      setStatusMessage("");
      try {
        const saved = await getTailoredResume(job.id);
        if (!cancelled) setResume(saved);
      } catch {
        if (!cancelled) setResume(null);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }
    loadSaved();
    return () => {
      cancelled = true;
    };
  }, [job?.id]);

  useEffect(() => {
    if (!resume?.id) {
      setCopilotThreads({});
      return;
    }
    const localThreads = collectLocalResumeThreads(resume.id);
    const { mergedThreads, threadsToSync } = mergeAndDiffThreadsForSync(
      resume.copilot_threads,
      localThreads
    );
    setCopilotThreads(mergedThreads);
    const syncKeys = Object.keys(threadsToSync);
    if (syncKeys.length > 0) {
      saveResumeCopilotThreads(resume.id, threadsToSync)
        .then((res) => {
          if (res?.copilot_threads) {
            setCopilotThreads((prev) => ({ ...prev, ...res.copilot_threads }));
          }
          setStatusMessage(`Synced ${syncKeys.length} chat thread(s) to database.`);
        })
        .catch(() => {
          // Keep localStorage fallback silently if backend not yet migrated
        });
    }
  }, [resume?.id]);

  const persistThreadToDb = (threadKey, sessionData) => {
    if (!resume?.id || !threadKey) return;
    setCopilotThreads((prev) => {
      const next = { ...prev };
      if (sessionData?.reset) delete next[threadKey];
      else next[threadKey] = sessionData;
      return next;
    });
    saveResumeCopilotThreads(resume.id, { [threadKey]: sessionData }).catch(() => {
      // localStorage already holds the cache
    });
  };

  const discussedSkills = Object.entries(copilotThreads)
    .filter(([k, v]) => k.startsWith("keyword:") && k !== "keyword:__bulk__" && Array.isArray(v?.messages) && v.messages.length > 0)
    .map(([k]) => k.slice("keyword:".length));

  const unappliedDraftSkills = Object.entries(copilotThreads)
    .filter(([k, v]) => k.startsWith("keyword:") && k !== "keyword:__bulk__" && threadHasPendingDraft(v))
    .map(([k]) => k.slice("keyword:".length));

  useEffect(() => {
    if (!onHeaderMetaChange) return;
    onHeaderMetaChange({
      version: resume?.version || null,
      liveAtsScore: resume?.tailored_match_score ?? null,
      isSaving,
      statusMessage,
      hasUnsavedCopilotDraft,
    });
  }, [resume?.version, resume?.tailored_match_score, isSaving, statusMessage, hasUnsavedCopilotDraft, onHeaderMetaChange]);

  const handleGenerateAndLaunch = async (chosen, { autoSend = true, discussionOpp = null } = {}) => {
    if (!job?.id) return;
    setIsGenerating(true);
    setStatusMessage("");
    try {
      const data = await tailorResume({ job_id: job.id });
      setResume(data);
      if (onResumeUpdated) onResumeUpdated();
      const timing = formatDurationMs(data?.duration_ms);
      setStatusMessage(
        `Generated v${data.version || 1}${timing ? ` in ${timing}` : ""} — ready for interactive keyword insertion.`
      );
      if (data?.id && discussionOpp) {
        setShowBulkCopilot(false);
        setActiveDiscussSkill(discussionOpp.skill);
        setCopilotPrompt({
          target: "general",
          text: buildOpportunityDiscussionPrompt(discussionOpp),
          autoSend: false,
          onlyIfEmpty: true,
          focusInput: true,
        });
      } else if (data?.id && Array.isArray(chosen) && chosen.length > 0) {
        setActiveDiscussSkill(null);
        setShowBulkCopilot(true);
        setInProgressSkills(chosen.map((o) => o.skill));
        setCopilotPrompt({ target: "general", text: buildGapInsertionPrompt(chosen), autoSend });
      }
    } catch (err) {
      setStatusMessage(err.message || "Failed to generate baseline tailored resume.");
    } finally {
      setIsGenerating(false);
    }
  };

  const handleApplyInteractive = (chosen) => {
    if (!chosen || chosen.length === 0) return;
    if (resume?.id) {
      setActiveDiscussSkill(null);
      setShowBulkCopilot(true);
      setInProgressSkills(chosen.map((o) => o.skill));
      setCopilotPrompt({ target: "general", text: buildGapInsertionPrompt(chosen), autoSend: true });
    } else {
      handleGenerateAndLaunch(chosen, { autoSend: true });
    }
  };

  const handleDiscussOpportunity = (opp) => {
    if (!opp) return;
    if (activeDiscussSkill === opp.skill) {
      setActiveDiscussSkill(null);
      return;
    }
    setShowBulkCopilot(false);
    if (resume?.id) {
      setActiveDiscussSkill(opp.skill);
      setCopilotPrompt({
        target: "general",
        text: buildOpportunityDiscussionPrompt(opp),
        autoSend: false,
        onlyIfEmpty: true,
        focusInput: true,
      });
    } else {
      handleGenerateAndLaunch([], { autoSend: false, discussionOpp: opp });
    }
  };

  const handleAddGenuineGapsToResume = async (skillsToAdd) => {
    if (!skillsToAdd || skillsToAdd.length === 0 || !job?.id) return;
    setIsSaving(true);
    setStatusMessage("");
    try {
      let targetResume = resume;
      if (!targetResume?.id) {
        targetResume = await tailorResume({ job_id: job.id });
      }
      let nextCats = ensureSkillCategories(
        targetResume.skill_categories,
        targetResume.highlighted_skills
      );
      for (const sk of skillsToAdd) {
        nextCats = addKeywordToCategories(nextCats, sk);
      }
      const nextFlat = flattenSkillCategories(nextCats);
      const updated = await updateTailoredResume(targetResume.id, {
        tailored_summary: targetResume.tailored_summary,
        tailored_experience: sanitizeTailoredExperienceForApi(targetResume.tailored_experience),
        highlighted_skills: nextFlat,
        skill_categories: nextCats,
        match_strategy_notes: targetResume.match_strategy_notes,
      });
      setResume(updated);
      if (onResumeUpdated) onResumeUpdated();
      setStatusMessage(
        `Added ${skillsToAdd.length} skill(s) to tailored resume! Live ATS score: ${updated.tailored_match_score}%.`
      );
    } catch (err) {
      setStatusMessage(err.message || "Failed to add skills to tailored resume.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleAcceptCopilotDraft = async ({ draft_summary, suggested_experience, suggested_skills }) => {
    if (!resume?.id) return;
    const next = { ...resume };
    if (draft_summary) next.tailored_summary = draft_summary;
    if (Array.isArray(suggested_experience) && suggested_experience.length > 0) {
      next.tailored_experience = suggested_experience;
    }
    const skillsToEnsure = [
      ...(Array.isArray(suggested_skills) ? suggested_skills : []),
      ...(Array.isArray(inProgressSkills) ? inProgressSkills : []),
      ...(activeDiscussSkill ? [activeDiscussSkill] : []),
    ].filter((s) => typeof s === "string" && s.trim());
    if (skillsToEnsure.length > 0) {
      let nextCats = ensureSkillCategories(next.skill_categories, next.highlighted_skills);
      for (const sk of skillsToEnsure) {
        nextCats = addKeywordToCategories(nextCats, sk);
      }
      next.skill_categories = nextCats;
      next.highlighted_skills = flattenSkillCategories(nextCats);
    }
    setIsSaving(true);
    try {
      const updated = await updateTailoredResume(resume.id, {
        tailored_summary: next.tailored_summary,
        tailored_experience: sanitizeTailoredExperienceForApi(next.tailored_experience),
        highlighted_skills: next.highlighted_skills,
        skill_categories: next.skill_categories,
        match_strategy_notes: next.match_strategy_notes,
      });
      setResume(updated);
      setInProgressSkills([]);
      setHasUnsavedCopilotDraft(false);
      if (onResumeUpdated) onResumeUpdated();
      const msg = `Saved to tailored resume! Live ATS score: ${updated.tailored_match_score}%.`;
      setStatusMessage(msg);
      return msg;
    } catch (err) {
      setResume(next);
      setInProgressSkills([]);
      const errMsg = err.message || "Applied locally, but failed to save to server.";
      setStatusMessage(errMsg);
      throw new Error(errMsg);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {isGenerating && (
        <div className="bg-white border border-stone-200 rounded-2xl p-6 flex items-center justify-center gap-3 text-xs text-stone-600 shadow-xs">
          <RefreshCw className="w-4 h-4 text-[#C25E38] animate-spin" />
          <span>Building baseline tailored resume for {job.company} before starting interactive insertion...</span>
        </div>
      )}

      {unappliedDraftSkills.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
          <span className="font-semibold">
            Unapplied Co-Pilot draft(s) saved in chat ({unappliedDraftSkills.length}): click a skill to review &amp; save to your tailored resume.
          </span>
          <div className="flex flex-wrap gap-1.5">
            {unappliedDraftSkills.map((sk) => (
              <button
                key={sk}
                type="button"
                onClick={() => {
                  setShowBulkCopilot(false);
                  setActiveDiscussSkill(sk);
                }}
                className="text-[11px] font-bold px-2.5 py-0.5 rounded-lg bg-white hover:bg-amber-100 text-amber-900 border border-amber-300 transition-colors"
              >
                {sk}
              </button>
            ))}
          </div>
        </div>
      )}

      <GapOpportunitiesCard
        key={job.id}
        job={job}
        missingSkills={missingSkills}
        tailoredResume={resume}
        inProgressSkills={inProgressSkills}
        hasDraft={Boolean(resume?.id)}
        onApplyInteractive={handleApplyInteractive}
        onDiscussOpportunity={handleDiscussOpportunity}
        activeDiscussSkill={activeDiscussSkill}
        discussedSkills={discussedSkills}
        renderInlineCopilot={(opp) =>
          resume?.id ? (
            <MasterAiCoachPanel
              minimal={true}
              enableModeToggle={true}
              defaultMode="discuss"
              title={`Discuss "${opp.skill}" with AI`}
              storageKey={`cliff.resumeCopilot.v1.${resume.id}.${opp.skill.toLowerCase()}`}
              initialSession={copilotThreads[`keyword:${opp.skill.toLowerCase()}`] || null}
              onSessionChange={(sessionData) =>
                persistThreadToDb(`keyword:${opp.skill.toLowerCase()}`, sessionData)
              }
              targets={STUDIO_COPILOT_TARGETS}
              defaultTarget="general"
              defaultOpen={true}
              quickPrompts={[]}
              existingExperience={resume.tailored_experience || []}
              existingSummary={resume.tailored_summary || ""}
              existingSkills={resume.highlighted_skills || []}
              acceptLabel="Save to Tailored Resume"
              startPlaceholder={`Discuss your real experience with ${opp.skill}, then tell AI to draft the story...`}
              replyPlaceholder="Reply with details or ask AI to draft the bullet..."
              externalPrompt={copilotPrompt}
              onConsumeExternalPrompt={() => setCopilotPrompt(null)}
              onPendingDraftChange={setHasUnsavedCopilotDraft}
              onClose={() => setActiveDiscussSkill(null)}
              onTurnComplete={({ hasDraft, error }) => {
                if (error || !hasDraft) setInProgressSkills([]);
              }}
              onCoachTurn={({ messages, target_section, mode }) =>
                askResumeCopilot(resume.id, {
                  messages,
                  focus_section: target_section,
                  mode: mode || "discuss",
                  current_summary: resume.tailored_summary || "",
                  current_experience: sanitizeTailoredExperienceForApi(resume.tailored_experience),
                  current_skills: resume.highlighted_skills || [],
                })
              }
              onAcceptDraft={handleAcceptCopilotDraft}
            />
          ) : null
        }
        onAddGenuineGaps={handleAddGenuineGapsToResume}
        onOpenRoadmap={onOpenRoadmap}
        onOpenResume={onOpenResume}
      />

      {resume?.id && showBulkCopilot && !activeDiscussSkill ? (
        <MasterAiCoachPanel
          minimal={true}
          title={`Co-Pilot — ${job.company}`}
          storageKey={`cliff.resumeCopilot.v1.${resume.id}`}
          initialSession={copilotThreads["keyword:__bulk__"] || null}
          onSessionChange={(sessionData) => persistThreadToDb("keyword:__bulk__", sessionData)}
          targets={STUDIO_COPILOT_TARGETS}
          defaultTarget="general"
          defaultOpen={true}
          quickPrompts={[]}
          existingExperience={resume.tailored_experience || []}
          existingSummary={resume.tailored_summary || ""}
          existingSkills={resume.highlighted_skills || []}
          acceptLabel="Save to Tailored Resume"
          startPlaceholder="Discuss your experience or request keyword updates..."
          replyPlaceholder="Reply with details or request another revision..."
          externalPrompt={copilotPrompt}
          onConsumeExternalPrompt={() => setCopilotPrompt(null)}
          onPendingDraftChange={setHasUnsavedCopilotDraft}
          onClose={() => setShowBulkCopilot(false)}
          onTurnComplete={({ hasDraft, error }) => {
            if (error || !hasDraft) setInProgressSkills([]);
          }}
          onCoachTurn={({ messages, target_section }) =>
            askResumeCopilot(resume.id, {
              messages,
              focus_section: target_section,
              current_summary: resume.tailored_summary || "",
              current_experience: sanitizeTailoredExperienceForApi(resume.tailored_experience),
              current_skills: resume.highlighted_skills || [],
            })
          }
          onAcceptDraft={handleAcceptCopilotDraft}
        />
      ) : (
        !isLoading && !isGenerating && missingSkills.length === 0 && (
          <div className="bg-white border border-stone-200 rounded-2xl p-8 text-center space-y-3 shadow-xs">
            <Sparkles className="w-7 h-7 text-[#2C6E49] mx-auto" />
            <p className="text-xs text-stone-600">No skill gaps detected for this job! Head straight to the Tailored Resume tab.</p>
          </div>
        )
      )}
    </div>
  );
}
