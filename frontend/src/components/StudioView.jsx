import React, { useEffect, useState } from "react";
import { 
  Sparkles, 
  FileText, 
  Mail, 
  GraduationCap, 
  Copy, 
  Check, 
  RefreshCw, 
  Send,
  CheckCircle2,
  Sliders,
  Download,
  Printer,
  ExternalLink,
  AlertCircle
} from "lucide-react";
import { generateCoverLetter, getCoverLetter, getCoverLetterExportUrl } from "../api";
import MiniLmsAcademy from "./MiniLmsAcademy";
import ResumeBuilderPanel from "./ResumeBuilderPanel";
import KeywordInsertionPanel from "./KeywordInsertionPanel";
import AiLatencyBadge from "./AiLatencyBadge";

export default function StudioView({
  jobs,
  selectedJobId,
  activeSubTab: controlledSubTab = "resume",
  routeParams = null,
  onSelectJobId: _onSelectJobId = null,
  onChangeSubTab = null,
  onUpdateParams = null,
  onSkillGraduated,
}) {
  const [localSubTab, setLocalSubTab] = useState(controlledSubTab);
  const activeSubTab = onChangeSubTab ? controlledSubTab : localSubTab;
  const setActiveSubTab = (next) => {
    if (onChangeSubTab) onChangeSubTab(next);
    else setLocalSubTab(next);
  };

  const selectedJob = jobs.find((j) => j.id === selectedJobId) || jobs[0] || null;
  const [keywordsMeta, setKeywordsMeta] = useState(null);

  const rawCompanyUrl = selectedJob?.company_url || selectedJob?.company_reviews?.website_url || "";
  const safeCompanyUrl = /^https?:\/\//i.test(String(rawCompanyUrl).trim()) ? String(rawCompanyUrl).trim() : "";

  const handleSwitchSubTab = (nextTab) => {
    if (activeSubTab === "keywords" && nextTab !== "keywords" && keywordsMeta?.hasUnsavedCopilotDraft) {
      const leave = window.confirm(
        "You have an unsaved Co-Pilot keyword draft below. Leave without saving it to your tailored resume?"
      );
      if (!leave) {
        document.getElementById("copilot-draft-preview")?.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }
    }
    setActiveSubTab(nextTab);
  };

  // Cover Letter State
  const [coverLetterData, setCoverLetterData] = useState(null);
  const [coverLetterJobId, setCoverLetterJobId] = useState(null);
  const [isGeneratingCoverLetter, setIsGeneratingCoverLetter] = useState(false);
  const [localTone, setLocalTone] = useState("Confident & Professional");
  const tone = routeParams?.get("tone") || localTone;
  const setTone = (nextTone) => {
    setLocalTone(nextTone);
    if (onUpdateParams) onUpdateParams({ tone: nextTone }, { replace: true });
  };

  // Copy feedback states
  const [copiedKey, setCopiedKey] = useState(null);

  const visibleCoverLetter = coverLetterJobId === selectedJob?.id ? coverLetterData : null;
  const isLoadingCoverLetter = Boolean(selectedJob?.id && coverLetterJobId !== selectedJob.id);

  // Hydrate persisted cover letter whenever the selected job changes
  useEffect(() => {
    const targetJobId = selectedJob?.id;
    if (!targetJobId) return undefined;
    let isCancelled = false;
    getCoverLetter(targetJobId)
      .then((saved) => {
        if (isCancelled) return;
        setCoverLetterData(saved || null);
        setCoverLetterJobId(targetJobId);
        if (saved?.tone) setLocalTone(saved.tone);
      })
      .catch(() => {
        if (!isCancelled) {
          setCoverLetterData(null);
          setCoverLetterJobId(targetJobId);
        }
      });
    return () => {
      isCancelled = true;
    };
  }, [selectedJob?.id]);

  // Handle generating cover letter
  const handleGenerateCoverLetter = async (jobTarget = selectedJob, currentTone = tone) => {
    if (!jobTarget) return;
    setIsGeneratingCoverLetter(true);
    try {
      const data = await generateCoverLetter({ job_id: jobTarget.id, tone: currentTone });
      setCoverLetterData(data);
      setCoverLetterJobId(jobTarget.id);
    } catch (err) {
      console.error(err);
    } finally {
      setIsGeneratingCoverLetter(false);
    }
  };

  const handleCopy = (text, key) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  if (!selectedJob) {
    return (
      <div className="bg-white border border-stone-200 rounded-2xl p-12 text-center max-w-xl mx-auto shadow-xs">
        <Sparkles className="w-10 h-10 text-[#C25E38] mx-auto mb-4" />
        <h3 className="text-lg font-bold text-stone-900 mb-2">No Jobs Tracked Yet</h3>
        <p className="text-sm text-stone-600 mb-6">
          Add a job from LinkedIn with the CLIFF extension or manual form to use the AI Studio.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      
      {/* Unified Single-Row Studio Header: Target Job + Company Link + Live Status + Sub-Tabs */}
      <div className="bg-white border border-stone-200 rounded-2xl px-4 py-2.5 flex flex-wrap gap-3 items-center justify-between shadow-xs">
        
        {/* Left: Target Job & Clickable Company Link + Live Keywords Status */}
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <div className="flex flex-wrap items-center gap-1.5 text-sm font-bold text-stone-900 min-w-0">
            <span className="truncate max-w-[260px]" title={selectedJob.title}>{selectedJob.title}</span>
            <span className="text-stone-400 font-normal">@</span>
            {safeCompanyUrl ? (
              <a
                href={safeCompanyUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[#C25E38] hover:text-[#B34B22] hover:underline truncate max-w-[200px]"
                title={`Open ${selectedJob.company}`}
              >
                <span className="truncate">{selectedJob.company}</span>
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
              </a>
            ) : (
              <span className="text-stone-700 truncate max-w-[200px]">{selectedJob.company}</span>
            )}
          </div>

          {activeSubTab === "keywords" && keywordsMeta?.version ? (
            <>
              <span className="text-[11px] font-bold bg-stone-900 text-white px-2 py-0.5 rounded-md">
                v{keywordsMeta.version}
              </span>
              <span className="text-[11px] font-semibold text-[#2C6E49] bg-[#EFF6F1] border border-[#D4E8DC] px-2 py-0.5 rounded-md">
                Live ATS: {keywordsMeta.liveAtsScore ?? 0}%
              </span>
            </>
          ) : (
            <span className="text-[11px] font-semibold text-stone-600 bg-stone-100 border border-stone-200 px-2 py-0.5 rounded-md">
              {selectedJob.match_score}% Match
            </span>
          )}

          {activeSubTab === "keywords" && keywordsMeta?.isSaving && (
            <span className="text-[11px] text-stone-500 inline-flex items-center gap-1">
              <RefreshCw className="w-3 h-3 animate-spin" />Saving...
            </span>
          )}

          {activeSubTab === "keywords" && !keywordsMeta?.isSaving && keywordsMeta?.statusMessage && (
            <span className="text-[11px] text-stone-600 inline-flex items-center gap-1 truncate max-w-[260px]" title={keywordsMeta.statusMessage}>
              <CheckCircle2 className="w-3.5 h-3.5 text-[#2C6E49] shrink-0" />
              <span className="truncate">{keywordsMeta.statusMessage}</span>
            </span>
          )}

          {activeSubTab === "keywords" && keywordsMeta?.hasUnsavedCopilotDraft && (
            <button
              type="button"
              onClick={() => {
                document
                  .getElementById("copilot-draft-preview")
                  ?.scrollIntoView({ behavior: "smooth", block: "center" });
              }}
              className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-md bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 transition-colors"
            >
              <AlertCircle className="w-3 h-3" />
              <span>Unsaved Draft</span>
            </button>
          )}
        </div>

        {/* Right: Studio Sub-tabs */}
        <div className="flex flex-wrap items-center gap-1 bg-stone-100 p-1 rounded-xl border border-stone-200">
          <button
            type="button"
            onClick={() => handleSwitchSubTab("keywords")}
            className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              activeSubTab === "keywords"
                ? "bg-white text-stone-900 shadow-xs border border-stone-200/80 font-bold"
                : "text-stone-600 hover:text-stone-900"
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 text-[#2C6E49]" />
            <span>Keyword Insertion</span>
          </button>

          <button
            type="button"
            onClick={() => handleSwitchSubTab("resume")}
            className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              activeSubTab === "resume"
                ? "bg-white text-stone-900 shadow-xs border border-stone-200/80 font-bold"
                : "text-stone-600 hover:text-stone-900"
            }`}
          >
            <FileText className="w-3.5 h-3.5 text-[#C25E38]" />
            <span>Tailored Resume</span>
          </button>

          <button
            type="button"
            onClick={() => handleSwitchSubTab("cover_letter")}
            className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              activeSubTab === "cover_letter"
                ? "bg-white text-stone-900 shadow-xs border border-stone-200/80 font-bold"
                : "text-stone-600 hover:text-stone-900"
            }`}
          >
            <Mail className="w-3.5 h-3.5 text-[#C25E38]" />
            <span>Cover Letter & Outreach</span>
          </button>

          <button
            type="button"
            onClick={() => handleSwitchSubTab("roadmap")}
            className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              activeSubTab === "roadmap"
                ? "bg-white text-stone-900 shadow-xs border border-stone-200/80 font-bold"
                : "text-stone-600 hover:text-stone-900"
            }`}
          >
            <GraduationCap className="w-3.5 h-3.5 text-[#C25E38]" />
            <span>CLIFF Academy (LMS)</span>
          </button>
        </div>

      </div>

      {/* Sub-Tab 0: Dedicated Keyword Insertion & Interactive Co-Pilot */}
      {activeSubTab === "keywords" && (
        <KeywordInsertionPanel
          key={selectedJob.id}
          job={selectedJob}
          onOpenResume={() => handleSwitchSubTab("resume")}
          onOpenRoadmap={() => handleSwitchSubTab("roadmap")}
          onResumeUpdated={onSkillGraduated}
          onHeaderMetaChange={setKeywordsMeta}
        />
      )}

      {/* Sub-Tab 1: Focused Tailored Resume View & Editor */}
      {activeSubTab === "resume" && (
        <ResumeBuilderPanel
          key={selectedJob.id}
          job={selectedJob}
          onOpenKeywords={() => setActiveSubTab("keywords")}
          onResumeUpdated={onSkillGraduated}
        />
      )}

      {/* Sub-Tab 2: Cover Letter & Outreach */}
      {activeSubTab === "cover_letter" && (
        <div className="space-y-6">
          
          {/* Tone Selector & Generator bar */}
          <div className="bg-white border border-stone-200 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4 shadow-xs">
            <div className="flex items-center space-x-3">
              <Sliders className="w-4 h-4 text-[#C25E38]" />
              <span className="text-xs font-semibold text-stone-700">Tone Persona:</span>
              <div className="flex space-x-1 bg-stone-100 p-1 rounded-xl border border-stone-200">
                {["Confident & Professional", "Enthusiastic & High-Energy", "Executive & Strategic"].map((t) => (
                  <button
                    key={t}
                    onClick={() => {
                      setTone(t);
                      if (visibleCoverLetter) handleGenerateCoverLetter(selectedJob, t);
                    }}
                    className={`text-xs px-3 py-1.5 rounded-lg transition-all font-medium ${
                      tone === t
                        ? "bg-stone-900 text-white font-bold shadow-xs"
                        : "text-stone-600 hover:text-stone-900"
                    }`}
                  >
                    {t.split(" & ")[0]}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <AiLatencyBadge durationMs={visibleCoverLetter?.duration_ms} prefix="Generated in" />
              <button
                onClick={() => handleGenerateCoverLetter()}
                disabled={isGeneratingCoverLetter}
                className="bg-[#C25E38] hover:bg-[#B34B22] text-white font-bold text-xs px-4 py-2 rounded-xl shadow-xs transition-all active:scale-95 inline-flex items-center space-x-1.5"
              >
                <Sparkles className="w-3.5 h-3.5 fill-white" />
                <span>{isGeneratingCoverLetter ? "Generating..." : "Generate Cover Letter & DM"}</span>
              </button>
            </div>
          </div>

          {!visibleCoverLetter && !isGeneratingCoverLetter && !isLoadingCoverLetter && (
            <div className="bg-[#FAF8F5] border border-dashed border-stone-300 rounded-2xl p-12 text-center max-w-xl mx-auto space-y-3">
              <Mail className="w-10 h-10 text-[#C25E38] mx-auto" />
              <h3 className="text-base font-bold text-stone-900">Cover Letter & Recruiter Outreach Generator</h3>
              <p className="text-xs text-stone-600 leading-relaxed">
                Click generate above to craft a compelling cover letter with concrete metrics plus a short, high-response LinkedIn InMail message for hiring managers.
              </p>
            </div>
          )}

          {isGeneratingCoverLetter && (
            <div className="bg-white border border-stone-200 rounded-2xl p-12 text-center max-w-md mx-auto space-y-3 shadow-xs">
              <RefreshCw className="w-8 h-8 text-[#C25E38] mx-auto animate-spin" />
              <h4 className="text-sm font-semibold text-stone-900">Writing Tailored Outreach...</h4>
              <p className="text-xs text-stone-500">Injecting impact metrics and aligning with {selectedJob.company}</p>
            </div>
          )}

          {visibleCoverLetter && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              
              {/* Full Cover Letter (8 cols) */}
              <div className="lg:col-span-8 bg-white border border-stone-200 rounded-2xl p-6 space-y-4 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-stone-200">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-bold text-stone-900">Application Cover Letter</h3>
                      {coverLetterData.version && (
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-stone-100 text-stone-600 border border-stone-200">
                          Saved v{coverLetterData.version}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-stone-500 mt-0.5">{coverLetterData.subject_line}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleCopy(coverLetterData.cover_letter, "cover_letter")}
                      className="text-xs flex items-center space-x-1 text-stone-600 hover:text-stone-900 bg-stone-100 hover:bg-stone-200 px-3 py-1.5 rounded-lg border border-stone-200 transition-colors"
                    >
                      {copiedKey === "cover_letter" ? <Check className="w-3.5 h-3.5 text-[#2C6E49]" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedKey === "cover_letter" ? "Copied" : "Copy"}</span>
                    </button>
                    <a
                      href={getCoverLetterExportUrl(selectedJob.id, "docx")}
                      download
                      aria-label="Download cover letter as DOCX"
                      className="text-xs font-semibold flex items-center space-x-1 text-stone-800 hover:text-stone-900 bg-stone-100 hover:bg-stone-200 px-3 py-1.5 rounded-lg border border-stone-200 transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>DOCX</span>
                    </a>
                    <a
                      href={getCoverLetterExportUrl(selectedJob.id, "html")}
                      target="_blank"
                      rel="noreferrer"
                      aria-label="Open print-ready cover letter for PDF"
                      className="text-xs font-semibold flex items-center space-x-1 text-stone-800 hover:text-stone-900 bg-stone-100 hover:bg-stone-200 px-3 py-1.5 rounded-lg border border-stone-200 transition-colors"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>Print / PDF</span>
                    </a>
                  </div>
                </div>

                <div className="bg-[#FAF8F5] border border-stone-200 rounded-xl p-5 text-xs text-stone-800 leading-relaxed font-sans whitespace-pre-wrap">
                  {coverLetterData.cover_letter}
                </div>
              </div>

              {/* Recruiter Outreach DM & Hooks (4 cols) */}
              <div className="lg:col-span-4 space-y-6">
                
                {/* LinkedIn / Email DM */}
                <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-3 shadow-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wider text-[#C25E38] flex items-center gap-1.5">
                      <Send className="w-3.5 h-3.5" />
                      Recruiter Cold InMail / DM
                    </span>
                    <button
                      onClick={() => handleCopy(coverLetterData.recruiter_dm, "dm")}
                      className="text-[11px] flex items-center space-x-1 text-stone-600 hover:text-stone-900 bg-stone-100 hover:bg-stone-200 px-2 py-0.5 rounded border border-stone-200 transition-colors"
                    >
                      {copiedKey === "dm" ? <Check className="w-3 h-3 text-[#2C6E49]" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedKey === "dm" ? "Copied" : "Copy"}</span>
                    </button>
                  </div>

                  {selectedJob.hiring_manager?.name && (
                    <div className="text-[11px] text-[#2C6E49] bg-[#F0F5F2] border border-[#C3D9CB] px-3 py-1.5 rounded-xl flex items-center justify-between">
                      <span className="truncate">Recipient: <strong>{selectedJob.hiring_manager.name}</strong></span>
                      {selectedJob.hiring_manager.profile_url && (
                        <a href={selectedJob.hiring_manager.profile_url} target="_blank" rel="noreferrer" className="text-[#2C6E49] hover:underline text-[10px] shrink-0 ml-2 font-medium">
                          View Profile
                        </a>
                      )}
                    </div>
                  )}

                  <p className="text-xs text-stone-800 leading-relaxed bg-[#FAF8F5] p-3.5 rounded-xl border border-stone-200">
                    {coverLetterData.recruiter_dm}
                  </p>
                </div>

                {/* Key Hooks */}
                {coverLetterData.key_hooks && (
                  <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-3 shadow-xs">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-stone-500">
                      Value Proposition Hooks
                    </h4>
                    <ul className="space-y-2">
                      {coverLetterData.key_hooks.map((hook, idx) => (
                        <li key={idx} className="text-xs text-stone-700 flex items-start space-x-2">
                          <CheckCircle2 className="w-3.5 h-3.5 text-[#2C6E49] shrink-0 mt-0.5" />
                          <span>{hook}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

              </div>

            </div>
          )}

        </div>
      )}

      {/* Sub-Tab 3: CLIFF Academy / Mini-LMS */}
      {activeSubTab === "roadmap" && (
        <MiniLmsAcademy 
          job={selectedJob} 
          routeParams={routeParams}
          onUpdateParams={onUpdateParams}
          onSkillGraduated={onSkillGraduated} 
        />
      )}

    </div>
  );
}

