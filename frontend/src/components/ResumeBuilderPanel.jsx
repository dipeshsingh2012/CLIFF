import React, { useState, useEffect } from "react";
import { Sparkles, Copy, Check, RefreshCw, Save, Download, Printer } from "lucide-react";
import {
  tailorResume,
  getTailoredResume,
  updateTailoredResume,
  refineResumeBullet,
  askResumeCopilot,
  getResumeExportUrl,
} from "../api";
import ResumeExperienceEditor from "./ResumeExperienceEditor";
import ResumeAtsSidebar from "./ResumeAtsSidebar";
import ResumeLintBanner from "./ResumeLintBanner";
import MasterAiCoachPanel from "./MasterAiCoachPanel";
import { applyLintIssueFix, flattenSkillCategories, mergeLiveLintWarnings } from "../types/resume";

const STUDIO_COPILOT_TARGETS = [
  { id: "general", label: "Full Resume" },
  { id: "experience", label: "Experience" },
  { id: "summary", label: "Summary" },
  { id: "skills", label: "Skills & Gaps" },
];

const STUDIO_QUICK_PROMPTS = [
  "Remove [X%] metric placeholders I don't have across all roles without inventing numbers",
  "Keep my current designation in the summary instead of copying the JD title",
  "How should I bridge the missing ATS keywords honestly?",
];

export default function ResumeBuilderPanel({ job }) {
  const [resume, setResume] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [refiningKey, setRefiningKey] = useState(null);
  const [statusMessage, setStatusMessage] = useState("");
  const [copiedKey, setCopiedKey] = useState(null);
  const [copilotPrompt, setCopilotPrompt] = useState(null);

  useEffect(() => {
    let cancelled = false;
    async function loadSaved() {
      if (!job?.id) return;
      setIsLoading(true);
      setIsDirty(false);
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

  const handleGenerate = async () => {
    if (!job?.id) return;
    setIsGenerating(true);
    setStatusMessage("");
    try {
      const data = await tailorResume({ job_id: job.id });
      setResume(data);
      setIsDirty(false);
      setStatusMessage(`Generated v${data.version || 1} — grounded in your profile.`);
    } catch (err) {
      setStatusMessage(err.message || "Failed to generate tailored resume.");
    } finally {
      setIsGenerating(false);
    }
  };

  const handleSave = async () => {
    if (!resume?.id) return;
    setIsSaving(true);
    try {
      const updated = await updateTailoredResume(resume.id, {
        tailored_summary: resume.tailored_summary,
        tailored_experience: resume.tailored_experience,
        highlighted_skills: resume.highlighted_skills,
        skill_categories: resume.skill_categories,
        match_strategy_notes: resume.match_strategy_notes,
      });
      setResume(updated);
      setIsDirty(false);
      setStatusMessage(`Saved! Live ATS score: ${updated.tailored_match_score}%.`);
    } catch (err) {
      setStatusMessage(err.message || "Failed to save edits.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleRefineBullet = async (expIdx, bIdx, instruction) => {
    if (!resume?.id) return;
    const key = `${expIdx}-${bIdx}`;
    setRefiningKey(key);
    try {
      if (isDirty) {
        await updateTailoredResume(resume.id, {
          tailored_summary: resume.tailored_summary,
          tailored_experience: resume.tailored_experience,
          highlighted_skills: resume.highlighted_skills,
          skill_categories: resume.skill_categories,
        });
      }
      const res = await refineResumeBullet(resume.id, {
        exp_index: expIdx,
        bullet_index: bIdx,
        instruction,
      });
      setResume(res.resume);
      setIsDirty(false);
      setStatusMessage(res.rationale || "Bullet refined.");
    } catch (err) {
      setStatusMessage(err.message || "Failed to refine bullet.");
    } finally {
      setRefiningKey(null);
    }
  };

  const handleCopy = (text, key) => {
    navigator.clipboard.writeText(text || "");
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  if (isLoading) {
    return (
      <div className="bg-white border border-stone-200 rounded-2xl p-10 text-center max-w-md mx-auto space-y-2 shadow-xs">
        <RefreshCw className="w-6 h-6 text-[#C25E38] mx-auto animate-spin" />
        <p className="text-xs text-stone-500">Checking saved resume versions for {job.company}...</p>
      </div>
    );
  }

  if (isGenerating) {
    return (
      <div className="bg-white border border-stone-200 rounded-2xl p-12 text-center max-w-md mx-auto space-y-3 shadow-xs">
        <RefreshCw className="w-8 h-8 text-[#C25E38] mx-auto animate-spin" />
        <h4 className="text-sm font-semibold text-stone-900">Building Grounded Tailored Resume...</h4>
        <p className="text-xs text-stone-500">Aligning real experience blocks to {job.company}&apos;s requirements</p>
      </div>
    );
  }

  if (!resume) {
    return (
      <div className="bg-[#FAF8F5] border border-dashed border-stone-300 rounded-2xl p-12 text-center max-w-xl mx-auto space-y-4">
        <Sparkles className="w-10 h-10 text-[#C25E38] mx-auto" />
        <h3 className="text-base font-bold text-stone-900">Grounded Resume Builder</h3>
        <p className="text-xs text-stone-600 leading-relaxed">
          Generate a persisted, editable resume for &ldquo;{job.title}&rdquo; at {job.company} grounded in your profile experience blocks, complete with live ATS re-scoring, per-bullet AI refinement, and DOCX/PDF export.
        </p>
        <button
          type="button"
          onClick={handleGenerate}
          className="bg-[#C25E38] hover:bg-[#B34B22] text-white font-bold text-xs px-5 py-2.5 rounded-xl shadow-xs transition-all active:scale-95 inline-flex items-center space-x-2"
        >
          <Sparkles className="w-4 h-4 fill-white" />
          <span>Build Tailored Resume</span>
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="bg-white border border-stone-200 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-xs">
        <div className="flex items-center gap-2.5">
          <span className="text-xs font-bold bg-stone-900 text-white px-2.5 py-1 rounded-lg">
            v{resume.version || 1}
          </span>
          {isDirty && (
            <span className="text-[11px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md">
              Unsaved edits
            </span>
          )}
          {statusMessage && <span className="text-xs text-stone-600">{statusMessage}</span>}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!isDirty || isSaving}
            onClick={handleSave}
            className="text-xs font-bold px-3.5 py-1.5 rounded-xl bg-[#2C6E49] hover:bg-[#23583A] text-white disabled:opacity-40 inline-flex items-center gap-1.5 transition-colors"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{isSaving ? "Saving..." : "Save & Re-Score"}</span>
          </button>
          {resume.id && (
            <>
              <a
                href={getResumeExportUrl(resume.id, "docx")}
                download
                className="text-xs font-semibold px-3 py-1.5 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-800 border border-stone-200 inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>DOCX</span>
              </a>
              <a
                href={getResumeExportUrl(resume.id, "html")}
                target="_blank"
                rel="noreferrer"
                className="text-xs font-semibold px-3 py-1.5 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-800 border border-stone-200 inline-flex items-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print / PDF</span>
              </a>
            </>
          )}
          <button
            type="button"
            onClick={handleGenerate}
            className="text-xs font-medium px-3 py-1.5 rounded-xl bg-[#FDF4EF] hover:bg-[#F7E5DA] text-[#C25E38] border border-[#F2D7C9] inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Regenerate</span>
          </button>
        </div>
      </div>

      <ResumeLintBanner
        warnings={mergeLiveLintWarnings(resume)}
        onApplyFix={(issue, inputValue) => {
          const patched = applyLintIssueFix(resume, issue, inputValue);
          if (!patched) return;
          setResume(patched);
          setIsDirty(true);
        }}
      />

      {resume.id && (
        <MasterAiCoachPanel
          title={`Resume Co-Pilot — ${job.company}`}
          subtitle="Ask positioning questions, keep your real current title, or refine your summary & truthful skill coverage for this JD."
          storageKey={`cliff.resumeCopilot.v1.${resume.id}`}
          targets={STUDIO_COPILOT_TARGETS}
          defaultTarget="general"
          defaultOpen={false}
          quickPrompts={STUDIO_QUICK_PROMPTS}
          acceptLabel="Apply to Draft"
          startPlaceholder="Ask to update experience bullets, remove [X%] placeholders, keep your title, or refine your full draft..."
          replyPlaceholder="Follow up or request another revision..."
          externalPrompt={copilotPrompt}
          onConsumeExternalPrompt={() => setCopilotPrompt(null)}
          onCoachTurn={({ messages, target_section }) =>
            askResumeCopilot(resume.id, {
              messages,
              focus_section: target_section,
              current_summary: resume.tailored_summary || "",
              current_experience: resume.tailored_experience || [],
              current_skills: resume.highlighted_skills || [],
            })
          }
          onAcceptDraft={({ draft_summary, suggested_experience, suggested_skills }) => {
            const next = { ...resume };
            if (draft_summary) next.tailored_summary = draft_summary;
            if (Array.isArray(suggested_experience) && suggested_experience.length > 0) {
              next.tailored_experience = suggested_experience;
            }
            if (Array.isArray(suggested_skills) && suggested_skills.length > 0) {
              const existing = new Set((next.highlighted_skills || []).map((s) => s.toLowerCase()));
              const added = suggested_skills.filter((s) => s && !existing.has(s.toLowerCase()));
              if (added.length > 0) {
                next.highlighted_skills = [...(next.highlighted_skills || []), ...added];
                const cats = Array.isArray(next.skill_categories) ? [...next.skill_categories] : [];
                if (cats.length > 0) {
                  cats[0] = { ...cats[0], skills: [...(cats[0].skills || []), ...added] };
                  next.skill_categories = cats;
                }
              }
            }
            setResume(next);
            setIsDirty(true);
            setStatusMessage("Applied Co-Pilot update to draft — click Save & Re-Score to persist.");
          }}
        />
      )}

      {/* Main 12-col Editor Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 space-y-5">
          {/* Editable Summary */}
          <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-3 shadow-xs">
            <div className="flex items-center justify-between">
              <label htmlFor="tailored-summary-input" className="text-xs font-bold uppercase tracking-wider text-[#C25E38] flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                Tailored Executive Summary
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setCopilotPrompt({
                      target: "summary",
                      text: "Rewrite this executive summary keeping my actual current designation instead of copying the JD's title, while staying aligned to this role's scope.",
                    })
                  }
                  className="text-xs flex items-center space-x-1 text-[#C25E38] hover:text-[#B34B22] bg-[#FDF4EF] hover:bg-[#F7E5DA] border border-[#F2D7C9] px-2.5 py-1 rounded-md font-medium"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Keep My Title</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleCopy(resume.tailored_summary, "summary")}
                  className="text-xs flex items-center space-x-1 text-stone-600 hover:text-stone-900 bg-stone-100 hover:bg-stone-200 border border-stone-200 px-2.5 py-1 rounded-md"
                >
                  {copiedKey === "summary" ? <Check className="w-3.5 h-3.5 text-[#2C6E49]" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedKey === "summary" ? "Copied" : "Copy"}</span>
                </button>
              </div>
            </div>
            <textarea
              id="tailored-summary-input"
              rows={4}
              value={resume.tailored_summary || ""}
              onChange={(e) => {
                setResume({ ...resume, tailored_summary: e.target.value });
                setIsDirty(true);
              }}
              className="w-full text-sm text-stone-800 leading-relaxed bg-[#FAF8F5] p-3.5 rounded-xl border border-stone-200 focus:outline-none focus:border-[#C25E38]"
            />
          </div>

          <ResumeExperienceEditor
            experiences={resume.tailored_experience || []}
            onChangeExperiences={(next) => {
              setResume({ ...resume, tailored_experience: next });
              setIsDirty(true);
            }}
            onRefineBullet={handleRefineBullet}
            refiningKey={refiningKey}
            isCopiedAll={copiedKey === "all_bullets"}
            onCopyAll={() => {
              const all = (resume.tailored_experience || [])
                .map((e) => `${e.role}\n` + (e.bullets || []).map((b) => `• ${b}`).join("\n"))
                .join("\n\n");
              handleCopy(all, "all_bullets");
            }}
          />
        </div>

        <div className="lg:col-span-4">
          <ResumeAtsSidebar
            baselineScore={resume.baseline_match_score || 0}
            tailoredScore={resume.tailored_match_score || 0}
            matchedKeywords={resume.matched_keywords || []}
            missingKeywords={resume.missing_keywords || []}
            highlightedSkills={resume.highlighted_skills || []}
            skillCategories={resume.skill_categories || []}
            matchStrategyNotes={resume.match_strategy_notes || ""}
            onChangeSkillCategories={(nextCats) => {
              setResume({
                ...resume,
                skill_categories: nextCats,
                highlighted_skills: flattenSkillCategories(nextCats),
              });
              setIsDirty(true);
            }}
          />
        </div>
      </div>
    </div>
  );
}
