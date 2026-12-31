import React, { useState, useEffect, useRef } from "react";
import {
  ArrowLeft,
  ExternalLink,
  Sparkles,
  CheckCircle,
  AlertTriangle,
  Briefcase,
  MapPin,
  Building2,
  ArrowRight,
  GraduationCap,
  FileText,
  Clock,
  Zap,
  User,
  Users,
  Trash2,
  Copy,
  Check,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import InAppBrowser from "./InAppBrowser";
import CompanyReviewCard from "./CompanyReviewCard";
import TopSkillsCard from "./TopSkillsCard";
import { parseJobDescriptionForDisplay } from "../utils/jobDescriptionFormatter";
import { getJobTimestamps } from "../utils/jobTimestamps";
import { prefetchJobGapOpportunities } from "../api";

function SectionCopyButton({ text, label, className = "" }) {
  const [hasCopied, setHasCopied] = useState(false);
  const timeoutRef = useRef(null);

  useEffect(() => () => { if (timeoutRef.current) clearTimeout(timeoutRef.current); }, []);

  const handleCopy = async () => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setHasCopied(true);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      timeoutRef.current = setTimeout(() => setHasCopied(false), 1500);
    } catch {
      // Clipboard API unavailable
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      disabled={!text}
      title={hasCopied ? "Copied!" : label}
      aria-label={label}
      className={`p-1 rounded-md transition-colors disabled:opacity-30 disabled:cursor-not-allowed ${
        hasCopied ? "text-[#2C6E49] bg-[#EFF6F1]" : "text-stone-400 hover:text-stone-700 hover:bg-stone-200/60"
      } ${className}`}
    >
      {hasCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
    </button>
  );
}

const JD_MARKDOWN_COMPONENTS = {
  h1: ({ node: _n, ...props }) => <h1 className="text-base font-bold text-stone-900 tracking-tight mt-6 mb-2.5 pb-1.5 border-b border-stone-200 first:mt-0" {...props} />,
  h2: ({ node: _n, ...props }) => <h2 className="text-[15px] font-bold text-stone-900 tracking-tight mt-6 mb-2 first:mt-0" {...props} />,
  h3: ({ node: _n, ...props }) => <h3 className="text-[14px] font-semibold text-stone-900 mt-4 mb-1.5 first:mt-0" {...props} />,
  h4: ({ node: _n, ...props }) => <h4 className="text-[13px] font-semibold text-stone-800 mt-3 mb-1 first:mt-0" {...props} />,
  p: ({ node: _n, ...props }) => <p className="text-[14px] text-stone-800 leading-6 my-2.5 first:mt-0 last:mb-0" {...props} />,
  ul: ({ node: _n, ...props }) => <ul className="list-disc pl-5 space-y-1.5 my-2 text-[14px] text-stone-800 leading-6 marker:text-stone-500" {...props} />,
  ol: ({ node: _n, ...props }) => <ol className="list-decimal pl-5 space-y-1.5 my-2 text-[14px] text-stone-800 leading-6 marker:text-stone-500 marker:font-semibold" {...props} />,
  li: ({ node: _n, ...props }) => <li className="leading-6 pl-0.5" {...props} />,
  strong: ({ node: _n, ...props }) => <strong className="font-semibold text-stone-900" {...props} />,
  em: ({ node: _n, ...props }) => <em className="italic text-stone-800" {...props} />,
  blockquote: ({ node: _n, ...props }) => <blockquote className="my-3 pl-3.5 border-l-2 border-stone-300 italic text-stone-700 bg-stone-50 py-1.5 rounded-r" {...props} />,
  code: ({ node: _n, ...props }) => <code className="px-1.5 py-0.5 rounded bg-stone-100 text-stone-900 font-mono text-[12px] font-medium border border-stone-200" {...props} />,
  a: ({ node: _n, ...props }) => <a target="_blank" rel="noopener noreferrer" className="text-[#0A66C2] hover:underline font-medium" {...props} />,
  hr: ({ node: _n, ...props }) => <hr className="my-4 border-stone-200" {...props} />,
};

function getScoreColor(score) {
  if (score >= 80) return "text-emerald-500";
  if (score >= 65) return "text-teal-500";
  if (score >= 50) return "text-amber-500";
  return "text-slate-500";
}

export default function JobDetailPage({
  job,
  viewTab = "intel",
  onChangeViewTab,
  onBack,
  onUpdateStatus,
  onOpenStudio,
  onOpenRoadmap,
  onDeleteJob,
}) {
  const [currentJob, setCurrentJob] = useState(job);
  const [hasCopiedJobId, setHasCopiedJobId] = useState(false);
  const [hasCopiedApplyUrl, setHasCopiedApplyUrl] = useState(false);
  const [showRawJd, setShowRawJd] = useState(false);
  const [scoreSource, setScoreSource] = useState(() => (job?.tailored_status ? "tailored" : "master"));
  const copyTimeoutRef = useRef(null);
  const applyCopyTimeoutRef = useRef(null);

  useEffect(() => () => {
    if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
    if (applyCopyTimeoutRef.current) clearTimeout(applyCopyTimeoutRef.current);
  }, []);

  // Silently pre-scan Master Resume gap opportunities so results are ready on the next page (Studio)
  const missingSkillsCount = (currentJob?.intelligence?.missing_skills || []).length;
  useEffect(() => {
    if (!currentJob?.id || missingSkillsCount === 0) return;
    prefetchJobGapOpportunities(currentJob.id).catch(() => {
      // Studio page will surface errors or allow retry if prefetch fails
    });
  }, [currentJob?.id, missingSkillsCount]);

  if (!job) return null;

  const intel = currentJob.intelligence || {};
  const tailored = currentJob.tailored_status || null;
  const showingTailored = Boolean(tailored && scoreSource === "tailored");
  const activeScore = showingTailored ? tailored.tailored_match_score : job.match_score;
  const matchedSkills = showingTailored
    ? tailored.matched_keywords || []
    : intel.matched_skills || [];
  const missingSkills = showingTailored
    ? tailored.missing_keywords || []
    : intel.missing_skills || [];
  const responsibilities = intel.role_responsibilities || [];
  const parsedJd = parseJobDescriptionForDisplay(job.raw_description || "");

  const hiringTeamText = job.hiring_manager?.name
    ? [job.hiring_manager.name, job.hiring_manager.title || "Talent Acquisition / Recruiter", job.hiring_manager.profile_url || ""].filter(Boolean).join("\n")
    : "";
  const matchSummaryText = [
    `Job #${currentJob.id} — ${job.title} @ ${job.company}`,
    `Computed AI Match: ${job.match_score}%`,
    `Required Level: ${intel.experience_level_required || job.seniority_level || "Mid-Senior"}`,
    job.salary_range ? `Salary: ${job.salary_range}` : "",
    job.company_size ? `Company Size: ${job.company_size}` : "",
  ].filter(Boolean).join("\n");
  const matchedSkillsText = matchedSkills.join(", ");
  const missingSkillsText = missingSkills.join(", ");
  const skillAlignmentText = `Matched Skills (${matchedSkills.length}): ${matchedSkillsText || "None"}\nSkill Gaps (${missingSkills.length}): ${missingSkillsText || "None"}`;
  const responsibilitiesText = responsibilities.map((r) => `- ${r}`).join("\n");

  const handleCopyJobId = async () => {
    try {
      await navigator.clipboard.writeText(String(currentJob.id));
      setHasCopiedJobId(true);
      if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
      copyTimeoutRef.current = setTimeout(() => setHasCopiedJobId(false), 1500);
    } catch {
      // Clipboard unavailable
    }
  };

  const directApplyUrl =
    typeof currentJob.apply_url === "string" && /^https?:\/\//i.test(currentJob.apply_url.trim())
      ? currentJob.apply_url.trim()
      : "";
  const effectiveApplyUrl = directApplyUrl || currentJob.url || "";
  const applyButtonLabel = directApplyUrl
    ? "Apply on Company Site"
    : currentJob.is_easy_apply && (currentJob.source || "").toLowerCase() === "naukri"
      ? "Quick Apply on Naukri"
      : "Apply Now";

  const handleCopyApplyUrl = async () => {
    if (!effectiveApplyUrl) return;
    try {
      await navigator.clipboard.writeText(effectiveApplyUrl);
      setHasCopiedApplyUrl(true);
      if (applyCopyTimeoutRef.current) clearTimeout(applyCopyTimeoutRef.current);
      applyCopyTimeoutRef.current = setTimeout(() => setHasCopiedApplyUrl(false), 1500);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <div className="space-y-5">
      {/* Top Breadcrumb + Page Header Card */}
      <div className="bg-white border border-stone-200 rounded-2xl p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-600 hover:text-stone-900 bg-[#FAF8F5] hover:bg-stone-100 border border-stone-200 px-3 py-1.5 rounded-lg transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Pipeline</span>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            {currentJob.url && (
              <button
                type="button"
                onClick={() => onChangeViewTab(viewTab === "intel" ? "browser" : "intel")}
                className={`flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg border transition-all ${
                  viewTab === "browser"
                    ? "bg-[#C25E38] text-white border-[#C25E38] shadow-xs"
                    : "bg-white text-stone-700 hover:text-stone-900 border-stone-200 hover:bg-stone-50"
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                <span>{viewTab === "browser" ? "⚡ Job Intelligence" : "📖 Clean Reader"}</span>
              </button>
            )}
            {effectiveApplyUrl && (
              <div className="inline-flex items-center rounded-lg overflow-hidden border border-[#C25E38] shadow-xs">
                <a
                  href={effectiveApplyUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 text-xs font-semibold text-white bg-[#C25E38] hover:bg-[#B34B22] px-3 py-1.5 transition-colors"
                >
                  <span>{applyButtonLabel}</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
                <button
                  type="button"
                  onClick={handleCopyApplyUrl}
                  title={hasCopiedApplyUrl ? "Apply link copied!" : "Copy apply link"}
                  aria-label="Copy apply link"
                  className={`px-2 py-1.5 text-xs font-semibold border-l border-white/25 transition-colors ${
                    hasCopiedApplyUrl
                      ? "bg-[#2C6E49] text-white"
                      : "bg-[#B34B22] text-white/90 hover:bg-[#9E3F1A] hover:text-white"
                  }`}
                >
                  {hasCopiedApplyUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            )}
            {currentJob.url && (
              <a
                href={currentJob.url}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1.5 text-xs font-medium text-stone-700 hover:text-stone-900 bg-white hover:bg-stone-50 px-3 py-1.5 rounded-lg border border-stone-200 transition-colors"
              >
                <span>Original Page</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
            {onDeleteJob && (
              <button
                type="button"
                onClick={() => onDeleteJob(currentJob.id)}
                className="flex items-center gap-1.5 text-xs font-medium text-rose-700 hover:text-rose-800 bg-rose-50 hover:bg-rose-100 px-3 py-1.5 rounded-lg border border-rose-200 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete</span>
              </button>
            )}
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCopyJobId}
              title="Click to copy job ID"
              aria-label={`Copy job ID ${currentJob.id}`}
              className={`text-xs font-mono font-semibold px-2.5 py-0.5 rounded-full border transition-colors flex items-center gap-1 select-all ${
                hasCopiedJobId
                  ? "bg-[#EFF6F1] text-[#2C6E49] border-[#D4E8DC]"
                  : "bg-stone-100 text-stone-700 border-stone-200 hover:bg-stone-200/70 hover:text-stone-900"
              }`}
            >
              <span>Job #{currentJob.id}</span>
              {hasCopiedJobId ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3 text-stone-400" />}
            </button>
            <span className="text-xs uppercase font-semibold tracking-wider px-2.5 py-0.5 rounded-full bg-[#FAF8F5] text-stone-700 border border-stone-200">
              {job.source || "LinkedIn"}
            </span>
            {job.is_easy_apply && (
              <span className="text-xs font-semibold bg-[#EFF6F1] text-[#2C6E49] border border-[#D4E8DC] px-2.5 py-0.5 rounded-full flex items-center gap-1">
                <Zap className="w-3 h-3 fill-[#2C6E49]" />
                <span>Easy Apply</span>
              </span>
            )}
            {job.workplace_type && (
              <span className="text-xs bg-white text-stone-700 border border-stone-200 px-2.5 py-0.5 rounded-full flex items-center gap-1 font-medium">
                <Briefcase className="w-3 h-3 text-[#C25E38]" />
                <span>{job.workplace_type}</span>
              </span>
            )}
            {job.employment_type && (
              <span className="text-xs bg-white text-stone-600 border border-stone-200 px-2.5 py-0.5 rounded-full">{job.employment_type}</span>
            )}
            <span className="text-xs text-stone-600 flex items-center gap-1.5">
              {job.company_logo ? (
                <img src={job.company_logo} alt={job.company} className="w-4 h-4 rounded object-contain bg-white border border-stone-200 shrink-0" onError={(e) => { e.target.style.display = "none"; }} />
              ) : (
                <Building2 className="w-3.5 h-3.5 text-stone-400" />
              )}
              {job.company_url ? (
                <a href={job.company_url} target="_blank" rel="noreferrer" className="hover:text-[#B34B22] underline">{job.company}</a>
              ) : (
                <span className="font-medium text-stone-800">{job.company}</span>
              )}
            </span>
            {job.location && <span className="text-xs text-stone-500 flex items-center gap-1"><MapPin className="w-3.5 h-3.5 text-stone-400" />{job.location}</span>}
            {job.applicant_count && <span className="text-xs text-stone-500 flex items-center gap-1"><Users className="w-3.5 h-3.5 text-stone-400" />{job.applicant_count}</span>}
            {job.posted_date && <span className="text-xs text-stone-500 flex items-center gap-1"><Clock className="w-3.5 h-3.5 text-stone-400" />{job.posted_date}</span>}
            {(() => {
              const { added, applied } = getJobTimestamps(job);
              return (
                <>
                  {added && (
                    <span className="text-xs text-stone-500 flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5 text-stone-400" />
                      <time dateTime={added.iso} title={`Added ${added.full}`}>
                        Added {added.label}
                      </time>
                    </span>
                  )}
                  {applied && (
                    <span className="text-xs text-[#B34B22] font-medium flex items-center gap-1">
                      <CheckCircle className="w-3.5 h-3.5 text-[#C25E38]" />
                      <time dateTime={applied.iso} title={`Applied ${applied.full}`}>
                        Applied {applied.label}
                      </time>
                    </span>
                  )}
                </>
              );
            })()}
          </div>
          <h1 className="text-2xl font-bold text-stone-900 tracking-tight">{job.title}</h1>
        </div>
      </div>

      {/* Main Content: Clean Reader OR Full-Page Intelligence Grid */}
      {viewTab === "browser" ? (
        <div className="min-h-[75vh] bg-white border border-stone-200 rounded-2xl p-5 shadow-xs">
          <InAppBrowser
            initialUrl={currentJob.url}
            title={currentJob.title}
            company={currentJob.company}
            jobId={currentJob.id}
            jobs={[currentJob]}
            onJobUpdated={(updated) => { if (updated) setCurrentJob(updated); }}
            onOpenStudio={onOpenStudio}
            onClose={() => onChangeViewTab("intel")}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column (5 cols) */}
          <div className="lg:col-span-5 space-y-5">
            {job.hiring_manager?.name && (
              <div className="bg-white border border-[#F2D7CB] rounded-xl p-3.5 space-y-2 shadow-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#B34B22] flex items-center gap-1.5">
                    <User className="w-3.5 h-3.5" />Hiring Team &amp; Recruiter
                  </span>
                  <div className="flex items-center gap-1.5">
                    {job.hiring_manager.profile_url && (
                      <a href={job.hiring_manager.profile_url} target="_blank" rel="noreferrer" className="text-[11px] text-[#B34B22] hover:underline flex items-center gap-1 font-medium">
                        <span>LinkedIn</span><ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                    <SectionCopyButton text={hiringTeamText} label="Copy hiring team details" />
                  </div>
                </div>
                <div>
                  <div className="text-sm font-bold text-stone-900">{job.hiring_manager.name}</div>
                  <div className="text-xs text-stone-500 mt-0.5">{job.hiring_manager.title || "Talent Acquisition / Recruiter"}</div>
                </div>
              </div>
            )}

            <div className="bg-white border border-stone-200 rounded-xl p-4 space-y-2.5 shadow-xs">
              {tailored && (
                <div className="flex items-center justify-between gap-2 pb-2 border-b border-stone-100">
                  <span className="text-[11px] font-semibold text-[#2C6E49] bg-[#EFF6F1] border border-[#D4E8DC] px-2 py-0.5 rounded-full">
                    Tailored Resume v{tailored.version} Active
                  </span>
                  <div className="inline-flex bg-stone-100 p-0.5 rounded-lg border border-stone-200 text-[10px] font-semibold">
                    <button
                      type="button"
                      onClick={() => setScoreSource("tailored")}
                      className={`px-2 py-0.5 rounded-md transition-colors ${
                        showingTailored ? "bg-white text-stone-900 shadow-xs" : "text-stone-500 hover:text-stone-800"
                      }`}
                    >
                      Tailored ({tailored.tailored_match_score}%)
                    </button>
                    <button
                      type="button"
                      onClick={() => setScoreSource("master")}
                      className={`px-2 py-0.5 rounded-md transition-colors ${
                        !showingTailored ? "bg-white text-stone-900 shadow-xs" : "text-stone-500 hover:text-stone-800"
                      }`}
                    >
                      Master ({job.match_score}%)
                    </button>
                  </div>
                </div>
              )}
              <div className="flex items-center justify-between">
                <div>
                  <div className="flex items-center gap-1">
                    <span className="text-xs text-stone-500 font-medium">
                      {showingTailored ? `Tailored Resume Match (v${tailored.version})` : "Master Resume Baseline"}
                    </span>
                    <SectionCopyButton text={matchSummaryText} label="Copy AI match summary" />
                  </div>
                  <div className="flex items-baseline space-x-2 mt-0.5">
                    <span className={`text-3xl font-extrabold ${getScoreColor(activeScore)}`}>{activeScore}%</span>
                    <span className="text-xs text-stone-400">
                      {showingTailored ? `vs. ${job.match_score}% Master` : "alignment"}
                    </span>
                  </div>
                </div>
                <div className="text-right text-xs space-y-1">
                  <div className="text-stone-600">
                    Required Level: <strong className="text-stone-900 font-semibold">{intel.experience_level_required || job.seniority_level || "Mid-Senior"}</strong>
                  </div>
                  {job.salary_range && <div className="text-[#2C6E49] font-medium">{job.salary_range}</div>}
                  {job.company_size && <div className="text-stone-500 text-[11px]">Size: {job.company_size}</div>}
                </div>
              </div>
            </div>

            <div className="bg-white border border-stone-200 rounded-xl p-4 space-y-2 shadow-xs">
              <label className="text-xs font-semibold text-stone-500 uppercase tracking-wider block">Application Status</label>
              <div className="grid grid-cols-5 gap-1.5 bg-stone-100 p-1.5 rounded-xl border border-stone-200">
                {["Saved", "Applied", "Interviewing", "Offer", "Rejected"].map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => onUpdateStatus(job.id, st)}
                    className={`text-[11px] font-medium py-1.5 rounded-lg transition-all ${
                      job.status === st ? "bg-stone-900 text-white font-bold shadow-xs" : "text-stone-600 hover:text-stone-900 hover:bg-white"
                    }`}
                  >
                    {st === "Interviewing" ? "Interview" : st}
                  </button>
                ))}
              </div>
            </div>

            <CompanyReviewCard job={currentJob} />

            <TopSkillsCard
              topSkills={currentJob.top_skills || []}
              matchedSkills={matchedSkills}
              source={currentJob.source || ""}
            />

            <div className="space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-stone-500 flex items-center justify-between">
                <span>Skill Alignment Breakdown</span>
                <span className="flex items-center gap-1.5">
                  <span className="text-[10px] text-stone-400 lowercase">{matchedSkills.length} matched / {missingSkills.length} missing</span>
                  <SectionCopyButton text={skillAlignmentText} label="Copy skill alignment breakdown" />
                </span>
              </h3>

              <div className="bg-[#EFF6F1] border border-[#D4E8DC] rounded-xl p-3.5">
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center space-x-1.5 text-xs font-semibold text-[#2C6E49]">
                    <CheckCircle className="w-3.5 h-3.5" />
                    <span>Your Matched Skills ({matchedSkills.length})</span>
                  </div>
                  <SectionCopyButton text={matchedSkillsText} label="Copy matched skills" className="hover:bg-[#D4E8DC]/60" />
                </div>
                {matchedSkills.length === 0 ? (
                  <p className="text-xs text-stone-500 italic">No direct keyword matches found</p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {matchedSkills.map((skill, idx) => (
                      <span key={idx} className="text-xs bg-white text-[#2C6E49] border border-[#D4E8DC] px-2 py-0.5 rounded-md font-medium">{skill}</span>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-[#FDF4EF] border border-[#F2D7CB] rounded-xl p-3.5">
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center space-x-1.5 text-xs font-semibold text-[#B34B22]">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>Skill Gaps ({missingSkills.length})</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {missingSkills.length > 0 && (
                      <button type="button" onClick={() => onOpenRoadmap(job)} className="text-[10px] font-semibold text-[#B34B22] hover:underline flex items-center gap-0.5">
                        <GraduationCap className="w-3 h-3" /><span>Bridge Gaps</span>
                      </button>
                    )}
                    <SectionCopyButton text={missingSkillsText} label="Copy skill gaps" className="hover:bg-[#F2D7CB]/60" />
                  </div>
                </div>
                {missingSkills.length === 0 ? (
                  <p className="text-xs text-[#2C6E49] font-medium">100% skill requirements matched!</p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {missingSkills.map((skill, idx) => (
                      <span key={idx} className="text-xs bg-white text-[#B34B22] border border-[#F2D7CB] px-2 py-0.5 rounded-md font-medium">{skill}</span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {responsibilities.length > 0 && (
              <div className="bg-white border border-stone-200 rounded-xl p-4 space-y-2 shadow-xs">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-stone-500">Key Extracted Responsibilities</h4>
                  <SectionCopyButton text={responsibilitiesText} label="Copy key extracted responsibilities" />
                </div>
                <ul className="space-y-1.5 text-xs text-stone-700">
                  {responsibilities.map((resp, idx) => (
                    <li key={idx} className="flex items-start space-x-2">
                      <span className="text-[#C25E38] font-bold">•</span>
                      <span>{resp}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <button
              type="button"
              onClick={() => onOpenStudio(job)}
              className="w-full flex items-center justify-center space-x-2 bg-[#C25E38] hover:bg-[#A84F2B] text-white font-bold text-sm py-3 rounded-xl shadow-sm transition-all active:scale-[0.99]"
            >
              <Sparkles className="w-4 h-4 fill-white" />
              <span>
                {tailored
                  ? `Continue Tailoring Resume (v${tailored.version})`
                  : "Tailor Resume & Generate Cover Letter"}
              </span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

          {/* Right Column (7 cols) */}
          <div className="lg:col-span-7 space-y-5">
            <div className="bg-white border border-stone-200 rounded-2xl p-6 space-y-4 shadow-xs">
              <div className="flex items-center justify-between border-b border-stone-100 pb-3">
                <h2 className="text-base font-bold text-stone-900 tracking-tight">About the job</h2>
                <div className="flex items-center gap-2">
                  {parsedJd.hasTrimmedChrome && (
                    <button
                      type="button"
                      onClick={() => setShowRawJd((prev) => !prev)}
                      className="text-[11px] font-medium text-stone-500 hover:text-stone-800 bg-stone-100 hover:bg-stone-200/70 px-2 py-0.5 rounded-md transition-colors"
                    >
                      {showRawJd ? "Formatted view" : "Raw scraped text"}
                    </button>
                  )}
                  <SectionCopyButton
                    text={showRawJd ? (job.raw_description || "") : parsedJd.markdown}
                    label="Copy job description"
                  />
                </div>
              </div>
              {job.raw_description ? (
                showRawJd ? (
                  <pre className="whitespace-pre-wrap font-sans text-xs text-stone-600 leading-relaxed bg-[#FAF8F5] border border-stone-200 rounded-xl p-4">
                    {job.raw_description}
                  </pre>
                ) : (
                  <div className="space-y-4">
                    <div className="text-[14px] text-stone-800 font-sans leading-6">
                      <ReactMarkdown remarkPlugins={[remarkGfm]} components={JD_MARKDOWN_COMPONENTS}>
                        {parsedJd.markdown}
                      </ReactMarkdown>
                    </div>
                    {parsedJd.linkedinSkills.length > 0 && (
                      <div className="pt-4 border-t border-stone-200 space-y-2">
                        <div className="text-xs font-semibold text-stone-600">Skills listed on posting</div>
                        <div className="flex flex-wrap gap-1.5">
                          {parsedJd.linkedinSkills.map((skill, idx) => (
                            <span
                              key={idx}
                              className="text-xs bg-stone-100 text-stone-700 border border-stone-200 px-2.5 py-0.5 rounded-full font-medium"
                            >
                              {skill}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )
              ) : (
                <span className="text-sm text-stone-400">No description provided.</span>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
