import React, { useState, useEffect } from "react";
import { FileText, Save, Check, RefreshCw, Download, Printer, FileUp, ShieldCheck } from "lucide-react";
import {
  getMasterResume,
  saveMasterResume,
  refineMasterBullet,
  coachMasterResumeChat,
  reviewMasterResume,
  syncMasterFromText,
  getMasterResumeExportUrl,
} from "../api";
import MasterHeaderSummary from "./MasterHeaderSummary";
import MasterAiCoachPanel from "./MasterAiCoachPanel";
import MasterResumeReviewPanel from "./MasterResumeReviewPanel";
import MasterExperienceSection from "./MasterExperienceSection";
import MasterCredentialsSection from "./MasterCredentialsSection";
import MasterResumePreview from "./MasterResumePreview";
import RebaseResumeModal from "./RebaseResumeModal";
import AtsAutofillPanel from "./AtsAutofillPanel";
import { applyLintIssueFix, ensureSkillCategories, flattenSkillCategories } from "../types/resume";
import { assimilateExperienceDraft } from "../utils/masterResumeMerge";
import { toggleKeywordInCategories } from "../utils/tailoredResumeActions";

const DRAFT_STORAGE_KEY = "cliff.masterResumeDraft.v1";

function loadLocalDraft() {
  try {
    const raw = window.localStorage.getItem(DRAFT_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveLocalDraft(data) {
  try {
    window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

function clearLocalDraft() {
  try {
    window.localStorage.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function sanitizeExperienceBlocks(blocks) {
  return (blocks || []).map((b) => ({
    role: String(b.role || b.title || ""),
    title: String(b.title || b.role || ""),
    company: String(b.company || ""),
    location: String(b.location || ""),
    start_date: String(b.start_date || ""),
    end_date: String(b.end_date || ""),
    period: String(b.period || ""),
    skills_used: (b.skills_used || []).map((s) => String(s || "")).filter(Boolean),
    bullets: (b.bullets || []).map((x) => String(x || "")),
  }));
}

function mergeUniqueSkills(existing, incoming) {
  const seen = new Set((existing || []).map((s) => s.toLowerCase()));
  const next = [...(existing || [])];
  for (const s of incoming || []) {
    const clean = String(s || "").trim();
    if (clean && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      next.push(clean);
    }
  }
  return next;
}

export default function MasterResumeBuilder({
  activeSubTab = "builder",
  onChangeSubTab = null,
  onMasterUpdated,
}) {
  const [draft, setDraft] = useState(null);
  const [serverSnapshot, setServerSnapshot] = useState(null);
  const [restoredFromLocal, setRestoredFromLocal] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [isPolishingSummary, setIsPolishingSummary] = useState(false);
  const [polishFeedback, setPolishFeedback] = useState(null);
  const [isReviewing, setIsReviewing] = useState(false);
  const [reviewResult, setReviewResult] = useState(null);
  const [appliedReviewIds, setAppliedReviewIds] = useState([]);
  const [refiningKey, setRefiningKey] = useState(null);
  const [statusMsg, setStatusMsg] = useState("");
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [isRebaseOpen, setIsRebaseOpen] = useState(false);
  const [mergeSummary, setMergeSummary] = useState(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const data = await getMasterResume();
        if (cancelled) return;
        setServerSnapshot(data);
        const local = loadLocalDraft();
        if (local) {
          setDraft({ ...data, ...local, health: data.health });
          setIsDirty(true);
          setRestoredFromLocal(true);
        } else {
          setDraft(data);
        }
      } catch (err) {
        if (!cancelled) setStatusMsg(err.message || "Failed to load master resume.");
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!isDirty) return;
    const handleBeforeUnload = (e) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isDirty]);

  const updateField = (key, value) => {
    setDraft((prev) => {
      const next = { ...prev, [key]: value };
      saveLocalDraft(next);
      return next;
    });
    setIsDirty(true);
    setSaveSuccess(false);
  };

  const handleSave = async () => {
    if (!draft) return;
    setIsSaving(true);
    setStatusMsg("");
    try {
      const updated = await saveMasterResume({
        full_name: draft.full_name,
        headline: draft.headline || "",
        email: draft.email,
        phone: draft.phone,
        location: draft.location,
        linkedin_url: draft.linkedin_url,
        github_url: draft.github_url,
        portfolio_url: draft.portfolio_url,
        links: (draft.links || []).filter((l) => l?.url).map((l) => ({ label: String(l.label || "Link"), url: String(l.url) })),
        summary: draft.summary,
        skills: draft.skills,
        skill_categories: (draft.skill_categories || []).map((c) => ({
          category: String(c.category || "Core Skills"),
          items: (c.items || []).map((s) => String(s || "")).filter(Boolean),
        })),
        experience_blocks: sanitizeExperienceBlocks(draft.experience_blocks),
        projects: (draft.projects || []).map((p) => ({
          name: String(p.name || ""),
          role: String(p.role || ""),
          url: String(p.url || ""),
          period: String(p.period || ""),
          tech_stack: (p.tech_stack || []).map((s) => String(s || "")).filter(Boolean),
          bullets: (p.bullets || []).map((x) => String(x || "")),
        })),
        education: (draft.education || []).map((e) => ({
          school: String(e.school || ""),
          degree: String(e.degree || ""),
          field: String(e.field || ""),
          start_date: String(e.start_date || ""),
          end_date: String(e.end_date || ""),
          location: String(e.location || ""),
          gpa: String(e.gpa || ""),
        })),
        certifications: (draft.certifications || []).map((c) => ({
          name: String(c.name || ""),
          issuer: String(c.issuer || ""),
          year: String(c.year || ""),
        })),
        sync_plain_text: true,
      });
      clearLocalDraft();
      setServerSnapshot(updated);
      setRestoredFromLocal(false);
      setDraft(updated);
      setIsDirty(false);
      setSaveSuccess(true);
      setStatusMsg("Master resume saved, plain text synced, and job scores recalculated.");
      if (onMasterUpdated) onMasterUpdated();
      setTimeout(() => setSaveSuccess(false), 3000);
    } catch (err) {
      setStatusMsg(err.message || "Failed to save master resume.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleSyncFromText = async () => {
    setIsSyncing(true);
    setStatusMsg("");
    try {
      const updated = await syncMasterFromText();
      setDraft(updated);
      setIsDirty(false);
      setStatusMsg("Re-parsed structured blocks from your saved Master Resume text.");
      if (onMasterUpdated) onMasterUpdated();
    } catch (err) {
      setStatusMsg(err.message || "Failed to parse raw resume text.");
    } finally {
      setIsSyncing(false);
    }
  };

  const handlePolishSummary = async () => {
    if (!draft?.summary?.trim()) return;
    setIsPolishingSummary(true);
    setPolishFeedback(null);
    try {
      const res = await refineMasterBullet({
        bullet: draft.summary,
        instruction: "polish_summary",
        skills: draft.skills || [],
      });
      if (res?.refined_bullet) {
        updateField("summary", res.refined_bullet);
      }
      const modelTag = res?.model_name ? ` (${res.model_name})` : "";
      const isFallback = res?.model_name === "heuristic";
      const msg = `${res?.rationale || "Summary polished."}${modelTag}`;
      setPolishFeedback({ text: msg, isError: isFallback });
      setStatusMsg(msg);
    } catch (err) {
      const msg = err.message || "Failed to polish summary.";
      setPolishFeedback({ text: msg, isError: true });
      setStatusMsg(msg);
    } finally {
      setIsPolishingSummary(false);
    }
  };

  const handleRefineBullet = async (expIdx, bIdx, instruction) => {
    const block = draft?.experience_blocks?.[expIdx];
    const original = block?.bullets?.[bIdx];
    if (!original?.trim()) return;
    setRefiningKey(`exp-${expIdx}-${bIdx}`);
    try {
      const res = await refineMasterBullet({
        bullet: original,
        instruction,
        role: block.role || block.title || "",
        company: block.company || "",
        skills: draft.skills || [],
      });
      const nextBlocks = draft.experience_blocks.map((b, i) => {
        if (i !== expIdx) return b;
        const nextBullets = [...(b.bullets || [])];
        const replacements = Array.isArray(res.refined_bullets) && res.refined_bullets.length > 1
          ? res.refined_bullets
          : [res.refined_bullet];
        nextBullets.splice(bIdx, 1, ...replacements);
        return { ...b, bullets: nextBullets };
      });
      updateField("experience_blocks", nextBlocks);
      setStatusMsg(res.rationale || "Bullet refined.");
    } catch (err) {
      setStatusMsg(err.message || "Failed to refine bullet.");
    } finally {
      setRefiningKey(null);
    }
  };

  const handleAcceptIntakeDraft = (preview) => {
    let feedbackMsg = "Merged AI draft into your master resume — click Save Master Resume to persist.";
    setDraft((prev) => {
      const next = (() => {
        const mergedSkills = mergeUniqueSkills(prev.skills, preview.suggested_skills);
        let nextCategories = prev.skill_categories;
        if (Array.isArray(preview.suggested_skills) && preview.suggested_skills.length > 0) {
          const existingSet = new Set((prev.skills || []).map((s) => String(s || "").trim().toLowerCase()));
          const brandNewSkills = preview.suggested_skills.filter(
            (s) => s && !existingSet.has(String(s).trim().toLowerCase())
          );
          if (brandNewSkills.length > 0) {
            nextCategories = ensureSkillCategories(prev.skill_categories, prev.skills);
            for (const sk of brandNewSkills) {
              nextCategories = toggleKeywordInCategories(nextCategories, sk);
            }
          }
        }
        const finalSkills = Array.isArray(nextCategories) && nextCategories.length > 0
          ? flattenSkillCategories(nextCategories)
          : mergedSkills;

        if (preview.target_section === "summary" || (preview.draft_summary && !preview.draft_block)) {
          feedbackMsg = "Updated executive summary — click Save Master Resume to persist.";
          return { ...prev, summary: preview.draft_summary || prev.summary, skills: finalSkills, skill_categories: nextCategories };
        }
        if (preview.target_section === "project" && preview.draft_block) {
          return { ...prev, projects: [preview.draft_block, ...(prev.projects || [])], skills: finalSkills, skill_categories: nextCategories };
        }
        if (preview.draft_block) {
          const assimilated = assimilateExperienceDraft(prev.experience_blocks, preview.draft_block);
          if (assimilated.mode === "assimilated") {
            feedbackMsg = `Assimilated ${assimilated.addedBulletsCount} new bullet(s) into ${assimilated.matchedCompany} — click Save Master Resume to persist.`;
          } else if (assimilated.mode === "added") {
            feedbackMsg = `Added new role${assimilated.matchedCompany ? ` (${assimilated.matchedCompany})` : ""} — click Save Master Resume to persist.`;
          }
          return { ...prev, experience_blocks: assimilated.blocks, skills: finalSkills, skill_categories: nextCategories };
        }
        return { ...prev, skills: finalSkills, skill_categories: nextCategories };
      })();
      saveLocalDraft(next);
      return next;
    });
    setIsDirty(true);
    setStatusMsg(feedbackMsg);
  };

  const handleReviewResume = async () => {
    if (!draft) return;
    setIsReviewing(true);
    setStatusMsg("");
    try {
      const res = await reviewMasterResume({
        summary: draft.summary || "",
        skills: draft.skills || [],
        experience_blocks: sanitizeExperienceBlocks(draft.experience_blocks),
      });
      setReviewResult(res);
      setAppliedReviewIds([]);
    } catch (err) {
      setStatusMsg(err.message || "Failed to review master resume.");
    } finally {
      setIsReviewing(false);
    }
  };

  const applySingleFixToDraft = (prev, fix) => {
    if (!fix?.type) return { next: prev, changed: false };
    if (fix.type === "update_experience_field") {
      const expIdx = Number(fix.exp_index);
      const blocks = prev.experience_blocks || [];
      if (!Number.isInteger(expIdx) || expIdx < 0 || expIdx >= blocks.length) return { next: prev, changed: false };
      const nextBlocks = blocks.map((b, i) => {
        if (i !== expIdx) return b;
        const patch = { [fix.field]: fix.value };
        if (fix.field === "role") patch.title = fix.value;
        if (fix.field === "start_date" || fix.field === "end_date") patch.period = "";
        return { ...b, ...patch };
      });
      return { next: { ...prev, experience_blocks: nextBlocks }, changed: true };
    }
    if (fix.type === "reorder_experience" && Array.isArray(fix.order)) {
      const blocks = prev.experience_blocks || [];
      const reordered = fix.order.map((idx) => blocks[Number(idx)]).filter(Boolean);
      if (reordered.length !== blocks.length) return { next: prev, changed: false };
      return { next: { ...prev, experience_blocks: reordered }, changed: true };
    }
    if (fix.type === "update_summary") {
      const val = String(fix.value || fix.summary || fix.text || "").trim();
      if (!val) return { next: prev, changed: false };
      return { next: { ...prev, summary: val }, changed: true };
    }
    if (fix.type === "add_skills" && Array.isArray(fix.skills)) {
      return { next: { ...prev, skills: mergeUniqueSkills(prev.skills, fix.skills) }, changed: true };
    }
    if (fix.type === "replace_bullet") {
      const expIdx = Number(fix.exp_index);
      const bIdx = Number(fix.bullet_index);
      const blocks = prev.experience_blocks || [];
      if (!Number.isInteger(expIdx) || !Number.isInteger(bIdx) || expIdx < 0 || expIdx >= blocks.length) {
        return { next: prev, changed: false };
      }
      let didChange = false;
      const nextBlocks = blocks.map((b, i) => {
        if (i !== expIdx) return b;
        const bullets = [...(b.bullets || [])];
        if (bIdx >= 0 && bIdx < bullets.length) {
          bullets[bIdx] = String(fix.value || fix.bullet || fix.text || "");
          didChange = true;
        }
        return { ...b, bullets };
      });
      return { next: { ...prev, experience_blocks: nextBlocks }, changed: didChange };
    }
    if (fix.type === "split_bullet" && Array.isArray(fix.bullets)) {
      const expIdx = Number(fix.exp_index);
      const bIdx = Number(fix.bullet_index);
      const blocks = prev.experience_blocks || [];
      if (!Number.isInteger(expIdx) || !Number.isInteger(bIdx) || expIdx < 0 || expIdx >= blocks.length) {
        return { next: prev, changed: false };
      }
      let didChange = false;
      const nextBlocks = blocks.map((b, i) => {
        if (i !== expIdx) return b;
        const bullets = [...(b.bullets || [])];
        if (bIdx >= 0 && bIdx < bullets.length) {
          bullets.splice(bIdx, 1, ...fix.bullets.map((x) => String(x || "")).filter(Boolean));
          didChange = true;
        }
        return { ...b, bullets };
      });
      return { next: { ...prev, experience_blocks: nextBlocks }, changed: didChange };
    }
    return { next: prev, changed: false };
  };

  const handleApplyReviewFix = (issue) => {
    if (!draft) return;
    const { next, changed } = applySingleFixToDraft(draft, issue.auto_fix);
    if (changed) {
      saveLocalDraft(next);
      setDraft(next);
      setAppliedReviewIds((prev) => [...prev, issue.id]);
      setIsDirty(true);
      setStatusMsg(`Applied fix: "${issue.title}" — Live ATS Preview updated! Click Save Master Resume to persist.`);
    } else {
      setStatusMsg(`Could not auto-apply "${issue.title}" (index out of date). Re-run Review with AI.`);
    }
  };

  const handleApplyAllReviewFixes = (issuesToApply) => {
    if (!draft) return;
    // Apply field/bullet/summary/skill fixes first (in descending bullet order), reorder_experience last
    const ordered = [...issuesToApply].sort((a, b) => {
      const aReorder = a.auto_fix?.type === "reorder_experience" ? 1 : 0;
      const bReorder = b.auto_fix?.type === "reorder_experience" ? 1 : 0;
      if (aReorder !== bReorder) return aReorder - bReorder;
      return (Number(b.auto_fix?.bullet_index) || 0) - (Number(a.auto_fix?.bullet_index) || 0);
    });
    const appliedIds = [];
    let next = draft;
    for (const issue of ordered) {
      const res = applySingleFixToDraft(next, issue.auto_fix);
      if (res.changed) {
        next = res.next;
        appliedIds.push(issue.id);
      }
    }
    if (appliedIds.length > 0) {
      saveLocalDraft(next);
      setDraft(next);
      setAppliedReviewIds((prev) => [...prev, ...appliedIds]);
      setIsDirty(true);
      setStatusMsg(`Applied ${appliedIds.length} auto-fix(es) — Live ATS Preview updated! Click Save Master Resume to persist.`);
    }
  };

  if (isLoading || !draft) {
    return (
      <div className="bg-white border border-stone-200 rounded-2xl p-12 text-center text-xs text-stone-500 shadow-xs">
        <RefreshCw className="w-5 h-5 text-[#C25E38] mx-auto mb-2 animate-spin" />
        Loading Master Resume Builder...
      </div>
    );
  }

  const docxUrl = getMasterResumeExportUrl("docx");
  const htmlUrl = getMasterResumeExportUrl("html");

  return (
    <div className="space-y-6">
      {/* Sub-Tab Switcher: Resume Builder vs ATS Autofill & Extension */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="inline-flex items-center bg-stone-200/70 p-1 rounded-xl border border-stone-200">
          <button
            type="button"
            onClick={() => onChangeSubTab && onChangeSubTab("builder")}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all ${
              activeSubTab === "builder"
                ? "bg-white text-stone-900 shadow-xs border border-stone-200"
                : "text-stone-600 hover:text-stone-900"
            }`}
          >
            <FileText className="w-3.5 h-3.5 text-[#C25E38]" />
            <span>Resume Builder</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeSubTab && onChangeSubTab("ats")}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all ${
              activeSubTab === "ats"
                ? "bg-white text-stone-900 shadow-xs border border-stone-200"
                : "text-stone-600 hover:text-stone-900"
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5 text-[#2C6E49]" />
            <span>ATS Autofill &amp; Extension</span>
          </button>
        </div>
      </div>

      {activeSubTab === "ats" ? (
        <AtsAutofillPanel onProfileUpdated={onMasterUpdated} />
      ) : (
      <>
      <div className="bg-[#FAF8F5]/95 border border-stone-200 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 sticky top-16 z-20 backdrop-blur-md shadow-xs">
        <div>
          <h1 className="text-lg font-bold text-stone-900 flex items-center gap-2">
            <FileText className="w-5 h-5 text-[#C25E38]" />
            Master Resume Builder
            {isDirty && (
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200">
                Unsaved changes
              </span>
            )}
          </h1>
          <p className="text-xs text-stone-500">
            Update your ground-truth resume once—automatically syncs with job scoring, AI tailoring, and ATS autofill.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isReviewing}
            onClick={handleReviewResume}
            title="Audit timeline dates, summary alignment, skills, and bullet formatting"
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-xl bg-[#FDF4EF] border border-[#F2D7C9] text-[#B34B22] hover:bg-[#C25E38] hover:text-white transition-colors disabled:opacity-50"
          >
            {isReviewing ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
            <span>{isReviewing ? "Reviewing..." : "Review with AI"}</span>
          </button>
          <button
            type="button"
            onClick={() => setIsRebaseOpen(true)}
            title="Upload your original formatted PDF/DOCX to restore skill categories, headline & links while preserving newer DB roles"
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-xl bg-white border border-stone-300 text-stone-800 hover:border-[#C25E38] hover:text-[#C25E38] transition-colors"
          >
            <FileUp className="w-3.5 h-3.5 text-[#C25E38]" />
            <span>Restore / Rebase from PDF</span>
          </button>
          <button
            type="button"
            disabled={isSyncing}
            onClick={handleSyncFromText}
            title="Re-parse structured blocks from your existing Master Resume plain text"
            className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-2 rounded-xl bg-white border border-stone-200 text-stone-700 hover:bg-stone-50 disabled:opacity-50"
          >
            <FileUp className={`w-3.5 h-3.5 ${isSyncing ? "animate-spin" : ""}`} />
            <span>{isSyncing ? "Parsing..." : "Sync from Text"}</span>
          </button>
          <a
            href={docxUrl}
            className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-2 rounded-xl bg-white border border-stone-200 text-stone-700 hover:border-[#C25E38] hover:text-[#C25E38]"
          >
            <Download className="w-3.5 h-3.5" />
            <span>DOCX</span>
          </a>
          <a
            href={htmlUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-2 rounded-xl bg-white border border-stone-200 text-stone-700 hover:border-[#C25E38] hover:text-[#C25E38]"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Print / PDF</span>
          </a>
          <button
            type="button"
            disabled={isSaving}
            onClick={handleSave}
            className={`inline-flex items-center gap-1.5 text-xs font-bold px-4 py-2 rounded-xl text-white shadow-xs transition-all active:scale-95 ${
              saveSuccess ? "bg-[#2C6E49] hover:bg-[#23583a]" : "bg-[#C25E38] hover:bg-[#B34B22]"
            }`}
          >
            {saveSuccess ? <Check className="w-4 h-4 stroke-[3]" /> : <Save className="w-4 h-4" />}
            <span>{saveSuccess ? "Saved & Synced!" : isSaving ? "Saving..." : "Save Master Resume"}</span>
          </button>
        </div>
      </div>

      {restoredFromLocal && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-2.5 flex items-center justify-between gap-2 text-xs text-amber-900">
          <span>Restored your unsaved local draft automatically. Click <strong>Save Master Resume</strong> to persist to your database.</span>
          <button
            type="button"
            onClick={() => {
              clearLocalDraft();
              if (serverSnapshot) setDraft(serverSnapshot);
              setIsDirty(false);
              setRestoredFromLocal(false);
            }}
            className="text-xs font-semibold text-amber-800 underline hover:text-amber-950 shrink-0"
          >
            Discard local draft
          </button>
        </div>
      )}

      {reviewResult && (
        <MasterResumeReviewPanel
          review={reviewResult}
          appliedIds={appliedReviewIds}
          onApplyFix={handleApplyReviewFix}
          onApplyAllFixes={handleApplyAllReviewFixes}
          onDismiss={() => setReviewResult(null)}
        />
      )}

      {statusMsg && (
        <div className="bg-white border border-stone-200 rounded-xl px-4 py-2.5 text-xs text-stone-700 shadow-xs">
          {statusMsg}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 space-y-6">
          <MasterAiCoachPanel
            onCoachTurn={coachMasterResumeChat}
            onAcceptDraft={handleAcceptIntakeDraft}
            existingExperience={draft.experience_blocks || []}
          />
          <MasterHeaderSummary
            draft={draft}
            onChangeField={updateField}
            onPolishSummary={handlePolishSummary}
            isPolishingSummary={isPolishingSummary}
            polishFeedback={polishFeedback}
          />
          <MasterExperienceSection
            blocks={draft.experience_blocks || []}
            onChangeBlocks={(next) => updateField("experience_blocks", next)}
            onRefineBullet={handleRefineBullet}
            refiningKey={refiningKey}
          />
          <MasterCredentialsSection
            skills={draft.skills || []}
            skillCategories={draft.skill_categories || []}
            projects={draft.projects || []}
            education={draft.education || []}
            certifications={draft.certifications || []}
            onChangeSkillCategories={(nextCats) => {
              setDraft((prev) => {
                const next = {
                  ...prev,
                  skill_categories: nextCats,
                  skills: flattenSkillCategories(nextCats),
                };
                saveLocalDraft(next);
                return next;
              });
              setIsDirty(true);
              setSaveSuccess(false);
            }}
            onChangeProjects={(next) => updateField("projects", next)}
            onChangeEducation={(next) => updateField("education", next)}
            onChangeCertifications={(next) => updateField("certifications", next)}
          />
        </div>

        <div className="lg:col-span-5">
          <MasterResumePreview
            draft={draft}
            health={draft.health}
            docxUrl={docxUrl}
            htmlUrl={htmlUrl}
            mergeSummary={mergeSummary}
            onApplyLintFix={(issue, inputValue) => {
              const patched = applyLintIssueFix(draft, issue, inputValue);
              if (!patched) return;
              saveLocalDraft(patched);
              setDraft(patched);
              setIsDirty(true);
              setSaveSuccess(false);
              setStatusMsg(`Applied fix (${issue.category_label}) — click Save Master Resume to persist.`);
            }}
            onInlineReplaceBullet={(expIdx, bIdx, nextText) => {
              const nextBlocks = (draft.experience_blocks || []).map((b, i) => {
                if (i !== expIdx) return b;
                const bullets = [...(b.bullets || [])];
                bullets[bIdx] = nextText;
                return { ...b, bullets };
              });
              updateField("experience_blocks", nextBlocks);
            }}
          />
        </div>
      </div>

      <RebaseResumeModal
        isOpen={isRebaseOpen}
        onClose={() => setIsRebaseOpen(false)}
        onRebased={({ resume: rebased, merge_summary }) => {
          clearLocalDraft();
          setDraft(rebased);
          setServerSnapshot(rebased);
          setMergeSummary(merge_summary);
          setIsDirty(false);
          setRestoredFromLocal(false);
          setStatusMsg(
            `Rebased from original file: restored ${merge_summary.restored_categories_count} skill categories and preserved ${merge_summary.preserved_roles?.length || 0} newer DB role(s).`
          );
          if (onMasterUpdated) onMasterUpdated();
        }}
      />
      </>
      )}
    </div>
  );
}
