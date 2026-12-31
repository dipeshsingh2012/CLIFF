import React, { useState, useEffect } from "react";
import { Sparkles, Copy, Check, RefreshCw, Save, Download, Printer, FolderGit2, ExternalLink, ArrowUpRight } from "lucide-react";
import {
  tailorResume,
  getTailoredResume,
  updateTailoredResume,
  refineResumeBullet,
  askResumeCopilot,
  saveResumeCopilotThreads,
  getResumeExportUrl,
  saveSkillToBacklog,
} from "../api";
import ResumeExperienceEditor from "./ResumeExperienceEditor";
import ResumeAtsSidebar from "./ResumeAtsSidebar";
import ResumeLintBanner from "./ResumeLintBanner";
import MasterAiCoachPanel from "./MasterAiCoachPanel";
import PromoteToMasterModal from "./PromoteToMasterModal";
import { applyLintIssueFix, flattenSkillCategories, mergeLiveLintWarnings } from "../types/resume";
import { sanitizeTailoredExperienceForApi } from "../utils/tailoredResumeActions";
import {
  collectLocalResumeThreads,
  mergeAndDiffThreadsForSync,
  threadHasPendingDraft,
} from "../utils/copilotThreads";
import { formatDurationMs } from "../utils/formatDuration";

const QUALITY_COPILOT_TARGETS = [
  { id: "general", label: "Full Resume" },
  { id: "summary", label: "Summary" },
  { id: "experience", label: "Experience" },
  { id: "skills", label: "Skills" },
];

function buildQualityFixPrompt(issues) {
  const list = (issues || []).map(
    (w, i) => `${i + 1}. [${w.category_label || "Check"}] (${w.location || "Resume"}): ${w.message}`
  );
  return [
    "Fix these Pre-Export Quality Checks on my tailored resume WITHOUT inventing employers, dates, or fake metrics:",
    ...list,
    "DO NOT remove any existing skills or bullets unless I explicitly tell you to remove them. Weave truthful proof directly into actual `bullets` text (never hide it in metadata), and return the concrete revised `suggested_summary`, `suggested_experience`, and/or `suggested_skills`.",
  ].join("\n");
}

export default function ResumeBuilderPanel({
  job,
  onOpenKeywords = null,
  onResumeUpdated = null,
}) {
  const [resume, setResume] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [refiningKey, setRefiningKey] = useState(null);
  const [statusMessage, setStatusMessage] = useState("");
  const [copiedKey, setCopiedKey] = useState(null);
  const [copilotPrompt, setCopilotPrompt] = useState(null);
  const [activeQualityIssueId, setActiveQualityIssueId] = useState(null);
  const [copilotThreads, setCopilotThreads] = useState({});
  const [showPromoteModal, setShowPromoteModal] = useState(false);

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
    if (Object.keys(threadsToSync).length > 0) {
      saveResumeCopilotThreads(resume.id, threadsToSync)
        .then((res) => {
          if (res?.copilot_threads) {
            setCopilotThreads((prev) => ({ ...prev, ...res.copilot_threads }));
          }
        })
        .catch(() => {
          // Keep localStorage cache silently
        });
    }
  }, [resume?.id]);

  const persistQualityThread = (threadKey, sessionData) => {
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

  const discussedQualityIds = Object.entries(copilotThreads)
    .filter(
      ([k, v]) =>
        k.startsWith("quality:") &&
        k !== "quality:__all__" &&
        k !== "quality:__dismissed__" &&
        Array.isArray(v?.messages) &&
        v.messages.length > 0
    )
    .map(([k]) => k.slice("quality:".length));

  const draftReadyQualityIds = Object.entries(copilotThreads)
    .filter(
      ([k, v]) =>
        k.startsWith("quality:") &&
        k !== "quality:__all__" &&
        k !== "quality:__dismissed__" &&
        threadHasPendingDraft(v)
    )
    .map(([k]) => k.slice("quality:".length));

  const localDismissKey = resume?.id ? `cliff.qualityDismissed.v1.${resume.id}` : "";
  const dbDismissedIds = Array.isArray(copilotThreads["quality:__dismissed__"]?.dismissedIds)
    ? copilotThreads["quality:__dismissed__"].dismissedIds
    : [];
  const localDismissedIds = (() => {
    if (!localDismissKey) return [];
    try {
      const parsed = JSON.parse(window.localStorage.getItem(localDismissKey) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  })();
  const dismissedQualityIds = Array.from(new Set([...dbDismissedIds, ...localDismissedIds]));

  const handleChangeDismissedQualityIds = (nextIds) => {
    const clean = Array.from(new Set((nextIds || []).map((id) => String(id || "").trim()).filter(Boolean)));
    if (localDismissKey) {
      try {
        if (clean.length > 0) window.localStorage.setItem(localDismissKey, JSON.stringify(clean));
        else window.localStorage.removeItem(localDismissKey);
      } catch {
        // Ignore storage quota errors
      }
    }
    persistQualityThread(
      "quality:__dismissed__",
      clean.length > 0 ? { dismissedIds: clean, updated_at: new Date().toISOString() } : { reset: true }
    );
  };

  const handleOpenPromoteModal = async () => {
    if (!resume?.id) return;
    if (isDirty) {
      await handleSave();
    }
    setShowPromoteModal(true);
  };

  const handleSaveDroppedSkill = async (skill, category) => {
    try {
      await saveSkillToBacklog({
        skill,
        category: category || "",
        drop_reason: "Dropped from tailored resume",
        source_job: job ? { job_id: job.id, title: job.title, company: job.company, url: job.url } : null,
      });
      setStatusMessage(`Saved "${skill}" to CLIFF Academy Reading List.`);
    } catch (err) {
      setStatusMessage(err.message || `Failed to save "${skill}" to Reading List.`);
    }
  };

  const handleGenerate = async () => {
    if (!job?.id) return;
    setIsGenerating(true);
    setStatusMessage("");
    try {
      const data = await tailorResume({ job_id: job.id });
      setResume(data);
      setIsDirty(false);
      if (onResumeUpdated) onResumeUpdated();
      const timing = formatDurationMs(data?.duration_ms);
      setStatusMessage(`Generated v${data.version || 1}${timing ? ` in ${timing}` : ""} — grounded in your profile.`);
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
        tailored_experience: sanitizeTailoredExperienceForApi(resume.tailored_experience),
        highlighted_skills: resume.highlighted_skills,
        skill_categories: resume.skill_categories,
        match_strategy_notes: resume.match_strategy_notes,
      });
      setResume(updated);
      setIsDirty(false);
      const nextWarnings = mergeLiveLintWarnings(updated);
      if (
        nextWarnings.length === 0 ||
        (activeQualityIssueId &&
          activeQualityIssueId !== "__all__" &&
          !nextWarnings.some((w) => w.id === activeQualityIssueId))
      ) {
        setActiveQualityIssueId(null);
      }
      if (onResumeUpdated) onResumeUpdated();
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
        <div className="flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={handleGenerate}
            className="bg-[#C25E38] hover:bg-[#B34B22] text-white font-bold text-xs px-5 py-2.5 rounded-xl shadow-xs transition-all active:scale-95 inline-flex items-center space-x-2"
          >
            <Sparkles className="w-4 h-4 fill-white" />
            <span>Build Tailored Resume</span>
          </button>
          {onOpenKeywords && (
            <button
              type="button"
              onClick={onOpenKeywords}
              className="bg-[#EFF6F1] hover:bg-[#D4E8DC]/70 text-[#2C6E49] border border-[#D4E8DC] font-semibold text-xs px-4 py-2.5 rounded-xl transition-colors"
            >
              Open Keyword Insertion
            </button>
          )}
        </div>
      </div>
    );
  }

  const handleAcceptQualityDraft = async ({
    draft_summary,
    suggested_experience,
    suggested_skills,
    skills_to_remove,
  }) => {
    const next = { ...resume };
    if (draft_summary) next.tailored_summary = draft_summary;
    if (Array.isArray(suggested_experience) && suggested_experience.length > 0) {
      next.tailored_experience = suggested_experience;
    }
    if (Array.isArray(skills_to_remove) && skills_to_remove.length > 0) {
      const removeSet = new Set(skills_to_remove.map((s) => String(s || "").trim().toLowerCase()));
      next.highlighted_skills = (next.highlighted_skills || []).filter(
        (s) => !removeSet.has(String(s || "").trim().toLowerCase())
      );
      if (Array.isArray(next.skill_categories)) {
        next.skill_categories = next.skill_categories.map((cat) => ({
          ...cat,
          items: (cat.items || []).filter(
            (s) => !removeSet.has(String(s || "").trim().toLowerCase())
          ),
        }));
      }
    }
    if (Array.isArray(suggested_skills) && suggested_skills.length > 0) {
      const existing = new Set((next.highlighted_skills || []).map((s) => s.toLowerCase()));
      const added = suggested_skills.filter((s) => s && !existing.has(s.toLowerCase()));
      if (added.length > 0) {
        next.highlighted_skills = [...(next.highlighted_skills || []), ...added];
        const cats = Array.isArray(next.skill_categories) ? [...next.skill_categories] : [];
        if (cats.length > 0) {
          const existingItems = Array.isArray(cats[0].items) ? cats[0].items : [];
          cats[0] = { ...cats[0], items: [...existingItems, ...added] };
          next.skill_categories = cats;
        }
      }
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
      setIsDirty(false);
      const nextWarnings = mergeLiveLintWarnings(updated);
      if (
        nextWarnings.length === 0 ||
        (activeQualityIssueId &&
          activeQualityIssueId !== "__all__" &&
          !nextWarnings.some((w) => w.id === activeQualityIssueId))
      ) {
        setActiveQualityIssueId(null);
      }
      if (onResumeUpdated) onResumeUpdated();
      const msg = `Applied & saved! Live ATS score: ${updated.tailored_match_score}%.`;
      setStatusMessage(msg);
      return msg;
    } catch (err) {
      setResume(next);
      setIsDirty(true);
      const errMsg = err.message || "Applied locally — click Save & Re-Score to persist.";
      setStatusMessage(errMsg);
      throw new Error(errMsg);
    } finally {
      setIsSaving(false);
    }
  };

  const renderQualityCopilotPanel = (issueKey, title) => (
    <MasterAiCoachPanel
      minimal={true}
      enableModeToggle={true}
      defaultMode="draft"
      title={title}
      storageKey={
        issueKey === "__all__"
          ? `cliff.qualityCopilot.v1.${resume.id}`
          : `cliff.qualityCopilot.v1.${resume.id}.${issueKey.toLowerCase()}`
      }
      initialSession={copilotThreads[`quality:${issueKey.toLowerCase()}`] || null}
      onSessionChange={(sessionData) =>
        persistQualityThread(`quality:${issueKey.toLowerCase()}`, sessionData)
      }
      targets={QUALITY_COPILOT_TARGETS}
      defaultTarget="general"
      defaultOpen={true}
      existingExperience={resume.tailored_experience || []}
      existingSummary={resume.tailored_summary || ""}
      existingSkills={resume.highlighted_skills || []}
      acceptLabel="Apply & Re-Score"
      startPlaceholder="Ask to fix quality checks, back up skills in bullets, or reframe for IC vs EM..."
      replyPlaceholder="Reply with details or request another revision..."
      externalPrompt={copilotPrompt}
      onConsumeExternalPrompt={() => setCopilotPrompt(null)}
      onClose={() => setActiveQualityIssueId(null)}
      onCoachTurn={({ messages, target_section, mode }) =>
        askResumeCopilot(resume.id, {
          messages,
          focus_section: target_section,
          mode: mode || "draft",
          current_summary: resume.tailored_summary || "",
          current_experience: sanitizeTailoredExperienceForApi(resume.tailored_experience),
          current_skills: resume.highlighted_skills || [],
        })
      }
      onAcceptDraft={handleAcceptQualityDraft}
    />
  );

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
              <button
                type="button"
                onClick={handleOpenPromoteModal}
                className="text-xs font-semibold px-3 py-1.5 rounded-xl bg-[#EFF6F1] hover:bg-[#D4E8DC] text-[#2C6E49] border border-[#C3D9CB] inline-flex items-center gap-1.5 transition-colors"
              >
                <ArrowUpRight className="w-3.5 h-3.5" />
                <span>Promote to Master…</span>
              </button>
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
        activeIssueId={activeQualityIssueId}
        discussedIssueIds={discussedQualityIds}
        draftReadyIssueIds={draftReadyQualityIds}
        dismissedIds={dismissedQualityIds}
        onChangeDismissedIds={handleChangeDismissedQualityIds}
        onApplyFix={(issue, inputValue) => {
          const patched = applyLintIssueFix(resume, issue, inputValue);
          if (!patched) return;
          setResume(patched);
          setIsDirty(true);
        }}
        onFixWithCopilot={
          resume.id
            ? (issues) => {
                const isSingle = Array.isArray(issues) && issues.length === 1 && issues[0]?.id;
                const nextId = isSingle ? issues[0].id : "__all__";
                if (activeQualityIssueId === nextId) {
                  setActiveQualityIssueId(null);
                  return;
                }
                setActiveQualityIssueId(nextId);
                setCopilotPrompt({
                  target: "general",
                  text: buildQualityFixPrompt(issues),
                  autoSend: false,
                  onlyIfEmpty: true,
                  focusInput: true,
                });
              }
            : null
        }
        renderInlineCopilot={
          resume.id
            ? (issue) =>
                renderQualityCopilotPanel(
                  issue.id,
                  `Quality Check AI — ${issue.category_label || "Check"}`
                )
            : null
        }
      />

      {resume.id && activeQualityIssueId === "__all__" && (
        <div className="space-y-1.5">
          {renderQualityCopilotPanel("__all__", `Quality Check Co-Pilot — ${job.company}`)}
        </div>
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

          {/* Master Resume Projects & Portfolio Links (auto-included in DOCX & PDF export) */}
          <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-3 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-stone-700 flex items-center gap-1.5">
                <FolderGit2 className="w-3.5 h-3.5 text-[#2C6E49]" />
                <span>Selected Projects &amp; Portfolio Links</span>
              </h4>
              <span className="text-[11px] text-stone-400">Included in DOCX &amp; PDF exports</span>
            </div>

            {Array.isArray(resume.profile_links) && resume.profile_links.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {resume.profile_links.map((link, idx) => (
                  <a
                    key={idx}
                    href={link.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#2C6E49] bg-[#EFF6F1] border border-[#D4E8DC] px-2.5 py-1 rounded-lg hover:bg-[#D4E8DC]/60 transition-colors"
                  >
                    <span>{link.label || link.url}</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                ))}
              </div>
            )}

            {Array.isArray(resume.projects) && resume.projects.length > 0 ? (
              <div className="space-y-3">
                {resume.projects.map((proj, idx) => (
                  <div key={idx} className="bg-[#FAF8F5] border border-stone-200 rounded-xl p-3.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-stone-900">{proj.name || proj.title}</span>
                      {(proj.url || proj.link) && (
                        <a
                          href={proj.url || proj.link}
                          target="_blank"
                          rel="noreferrer"
                          className="text-xs text-[#C25E38] hover:underline inline-flex items-center gap-1"
                        >
                          <span>Repo / Demo</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                    {proj.description && <p className="text-xs text-stone-700">{proj.description}</p>}
                    {Array.isArray(proj.bullets) && proj.bullets.length > 0 && (
                      <ul className="list-disc pl-4 space-y-1 text-xs text-stone-700">
                        {proj.bullets.map((b, bIdx) => (
                          <li key={bIdx}>{b}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-stone-500 bg-[#FAF8F5] border border-dashed border-stone-300 rounded-xl p-3">
                No projects listed in your Master Resume yet. Add hands-on builds (e.g., AI/agent projects with GitHub links) in the <strong>Master Resume</strong> tab to automatically back up hands-on IC skills here and in exports.
              </p>
            )}
          </div>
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
            onSaveDroppedSkill={handleSaveDroppedSkill}
          />
        </div>
      </div>

      {showPromoteModal && resume?.id && (
        <PromoteToMasterModal
          resumeId={resume.id}
          onClose={() => setShowPromoteModal(false)}
          onPromoted={(res) => {
            if (res?.resume) setResume(res.resume);
            if (onResumeUpdated) onResumeUpdated();
            setStatusMessage(
              `Promoted ${res.promoted_bullets_count || 0} bullet(s), ${res.promoted_skills_count || 0} skill(s) to Master Resume.`
            );
          }}
        />
      )}
    </div>
  );
}
