import React, { useState, useEffect } from "react";
import { Sparkles, ArrowRight, RefreshCw, CheckCircle2, AlertCircle } from "lucide-react";
import {
  tailorResume,
  getTailoredResume,
  updateTailoredResume,
  askResumeCopilot,
} from "../api";
import GapOpportunitiesCard from "./GapOpportunitiesCard";
import MasterAiCoachPanel from "./MasterAiCoachPanel";
import { ensureSkillCategories, flattenSkillCategories } from "../types/resume";
import { toggleKeywordInCategories } from "../utils/tailoredResumeActions";

const STUDIO_COPILOT_TARGETS = [
  { id: "general", label: "Full Resume" },
  { id: "experience", label: "Experience" },
  { id: "summary", label: "Summary" },
  { id: "skills", label: "Skills & Gaps" },
];

const STUDIO_QUICK_PROMPTS = [
  "Reframe my summary & recent bullets for a hands-on IC 'Team of One' builder — foreground architecture, prototyping, and technical delivery over headcount management while keeping my real title",
  "Remove [X%] metric placeholders I don't have across all roles without inventing numbers",
  "Keep my current designation in the summary instead of copying the JD title",
  "How should I bridge the missing ATS keywords honestly?",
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

export default function KeywordInsertionPanel({
  job,
  onOpenResume,
  onOpenRoadmap,
  onResumeUpdated = null,
}) {
  const [resume, setResume] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [copilotPrompt, setCopilotPrompt] = useState(null);
  const [inProgressSkills, setInProgressSkills] = useState([]);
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

  const handleGenerateAndLaunch = async (chosen) => {
    if (!job?.id) return;
    setIsGenerating(true);
    setStatusMessage("");
    try {
      const data = await tailorResume({ job_id: job.id });
      setResume(data);
      if (onResumeUpdated) onResumeUpdated();
      setStatusMessage(`Generated v${data.version || 1} — ready for interactive keyword insertion.`);
      if (data?.id && Array.isArray(chosen) && chosen.length > 0) {
        setInProgressSkills(chosen.map((o) => o.skill));
        setCopilotPrompt({ target: "general", text: buildGapInsertionPrompt(chosen), autoSend: true });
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
      setInProgressSkills(chosen.map((o) => o.skill));
      setCopilotPrompt({ target: "general", text: buildGapInsertionPrompt(chosen), autoSend: true });
    } else {
      handleGenerateAndLaunch(chosen);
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
        nextCats = toggleKeywordInCategories(nextCats, sk);
      }
      const nextFlat = flattenSkillCategories(nextCats);
      const updated = await updateTailoredResume(targetResume.id, {
        tailored_summary: targetResume.tailored_summary,
        tailored_experience: targetResume.tailored_experience,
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
    if (Array.isArray(suggested_skills) && suggested_skills.length > 0) {
      const existing = new Set((next.highlighted_skills || []).map((s) => s.toLowerCase()));
      const added = suggested_skills.filter((s) => s && !existing.has(s.toLowerCase()));
      if (added.length > 0) {
        let nextCats = ensureSkillCategories(next.skill_categories, next.highlighted_skills);
        for (const sk of added) {
          nextCats = toggleKeywordInCategories(nextCats, sk);
        }
        next.skill_categories = nextCats;
        next.highlighted_skills = flattenSkillCategories(nextCats);
      }
    }
    setIsSaving(true);
    try {
      const updated = await updateTailoredResume(resume.id, {
        tailored_summary: next.tailored_summary,
        tailored_experience: next.tailored_experience,
        highlighted_skills: next.highlighted_skills,
        skill_categories: next.skill_categories,
        match_strategy_notes: next.match_strategy_notes,
      });
      setResume(updated);
      setInProgressSkills([]);
      setHasUnsavedCopilotDraft(false);
      if (onResumeUpdated) onResumeUpdated();
      setStatusMessage(`Saved to tailored resume! Live ATS score: ${updated.tailored_match_score}%.`);
    } catch (err) {
      setResume(next);
      setStatusMessage(err.message || "Applied locally, but failed to save to server.");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Compact Header Bar */}
      <div className="bg-white border border-stone-200 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-xs">
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          {resume ? (
            <>
              <span className="font-bold bg-stone-900 text-white px-2.5 py-1 rounded-lg">
                v{resume.version || 1}
              </span>
              <span className="font-semibold text-[#2C6E49] bg-[#EFF6F1] border border-[#D4E8DC] px-2.5 py-1 rounded-lg">
                Live ATS: {resume.tailored_match_score ?? 0}%
              </span>
            </>
          ) : (
            <span className="text-stone-500">
              {isLoading ? "Checking saved resume..." : "No tailored draft yet — select keywords below to build & insert."}
            </span>
          )}
          {isSaving && (
            <span className="text-stone-500 flex items-center gap-1">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />Saving...
            </span>
          )}
          {statusMessage && !isSaving && (
            <span className="text-stone-600 flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5 text-[#2C6E49]" />
              {statusMessage}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {hasUnsavedCopilotDraft && (
            <button
              type="button"
              onClick={() => {
                document
                  .getElementById("copilot-draft-preview")
                  ?.scrollIntoView({ behavior: "smooth", block: "center" });
              }}
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 transition-colors"
            >
              <AlertCircle className="w-3.5 h-3.5" />
              <span>Unsaved Co-Pilot Draft — Review &amp; Save</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              if (hasUnsavedCopilotDraft) {
                const leave = window.confirm(
                  "You have an unsaved Co-Pilot keyword draft below. Leave without saving it to your tailored resume?"
                );
                if (!leave) {
                  document
                    .getElementById("copilot-draft-preview")
                    ?.scrollIntoView({ behavior: "smooth", block: "center" });
                  return;
                }
              }
              onOpenResume();
            }}
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-1.5 rounded-xl bg-[#C25E38] hover:bg-[#B34B22] text-white transition-colors"
          >
            <span>View &amp; Edit Tailored Resume</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {isGenerating && (
        <div className="bg-white border border-stone-200 rounded-2xl p-6 flex items-center justify-center gap-3 text-xs text-stone-600 shadow-xs">
          <RefreshCw className="w-4 h-4 text-[#C25E38] animate-spin" />
          <span>Building baseline tailored resume for {job.company} before starting interactive insertion...</span>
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
        onAddGenuineGaps={handleAddGenuineGapsToResume}
        onOpenRoadmap={onOpenRoadmap}
      />

      {resume?.id ? (
        <MasterAiCoachPanel
          title={`Interactive Keyword Insertion Co-Pilot — ${job.company}`}
          subtitle="Confirm each keyword insertion interactively, keep your real current title, and save directly to your tailored resume."
          storageKey={`cliff.resumeCopilot.v1.${resume.id}`}
          targets={STUDIO_COPILOT_TARGETS}
          defaultTarget="general"
          defaultOpen={true}
          quickPrompts={STUDIO_QUICK_PROMPTS}
          acceptLabel="Save to Tailored Resume"
          startPlaceholder="Ask to insert keywords, refine bullets, or clarify your experience for this JD..."
          replyPlaceholder="Reply with details or request another revision..."
          externalPrompt={copilotPrompt}
          onConsumeExternalPrompt={() => setCopilotPrompt(null)}
          onPendingDraftChange={setHasUnsavedCopilotDraft}
          onCoachTurn={({ messages, target_section }) =>
            askResumeCopilot(resume.id, {
              messages,
              focus_section: target_section,
              current_summary: resume.tailored_summary || "",
              current_experience: resume.tailored_experience || [],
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
