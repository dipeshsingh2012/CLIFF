import React, { useState, useEffect } from "react";
import { 
  Globe, 
  Sparkles, 
  ExternalLink, 
  Copy, 
  Check, 
  RotateCw, 
  Building2, 
  MapPin, 
  ShieldAlert, 
  FileText, 
  CheckCircle2, 
  AlertTriangle, 
  ArrowRight, 
  Lock, 
  Briefcase, 
  ArrowLeft,
  DollarSign,
  Zap,
  BookmarkPlus,
  Plus,
  X
} from "lucide-react";
import { ingestJobFromUrl, createJob } from "../api";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * Preprocesses job descriptions into clean GitHub-Flavored Markdown.
 * Normalizes pseudo-headings (e.g. `**Role Description:**`, `**Qualifications**`),
 * separating inline bold titles into clean sections, and standardizing bullet points.
 */
export function preprocessJobMarkdown(text) {
  if (!text) return "";
  const clean = text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\n[ \t]+\n/g, "\n\n");

  const lines = clean.split("\n");
  const processed = lines.map((line) => {
    const trimmed = line.trim();

    // Standalone bold line like `**Role Description:**` or `**Qualifications**`
    const standaloneBold = trimmed.match(/^\*\*([^*]+)\*\*:?$/);
    if (standaloneBold) {
      const content = standaloneBold[1].trim();
      if (content.length > 50 || content.includes(".")) {
        return `> **${content}**`;
      }
      return `### ${content}`;
    }

    // Bold title at start of a paragraph like `**Company Description** Srotas Health...`
    const inlineHeaderBold = trimmed.match(/^\*\*([A-Za-z0-9\s&/-]{3,40})\*\*:?\s+([A-Z].+)$/);
    if (inlineHeaderBold) {
      return `### ${inlineHeaderBold[1].trim()}\n\n${inlineHeaderBold[2].trim()}`;
    }

    // Convert bullet character `•` to standard markdown `- `
    if (/^\s*•\s+/.test(line)) {
      return line.replace(/^\s*•\s+/, "- ");
    }

    return trimmed;
  });

  return processed.join("\n").replace(/\n{3,}/g, "\n\n");
}

export default function InAppBrowser({ 
  initialUrl = "", 
  initialMode = "url",
  onUrlStateChange = null,
  title = "", 
  company = "", 
  jobId = null,
  jobs = [],
  onJobUpdated = null,
  onOpenStudio = null,
  onClose = null
}) {
  const [ingestMode, setIngestModeState] = useState(initialMode === "text" ? "text" : "url");
  const [urlInput, setUrlInput] = useState(initialUrl || "");
  const [activeUrl, setActiveUrlState] = useState(initialUrl || "");

  const setIngestMode = (nextMode) => {
    setIngestModeState(nextMode);
    if (onUrlStateChange) onUrlStateChange({ mode: nextMode === "url" ? null : nextMode });
  };
  const setActiveUrl = (nextUrl) => {
    setActiveUrlState(nextUrl);
    if (onUrlStateChange) onUrlStateChange({ url: nextUrl || null });
  };
  
  // Text Ingestion States
  const [textTitle, setTextTitle] = useState("");
  const [textCompany, setTextCompany] = useState("");
  const [textLocation, setTextLocation] = useState("Remote");
  const [textDescription, setTextDescription] = useState("");

  const [isLoading, setIsLoading] = useState(false);
  const [loadingStep, setLoadingStep] = useState(1);
  const [errorMsg, setErrorMsg] = useState(null);
  const [isAuthwall, setIsAuthwall] = useState(false);
  const [copied, setCopied] = useState(false);

  // Parsed Job State
  const [parsedData, setParsedData] = useState(null);

  // If initialUrl is passed, check if it matches an existing job in `jobs`, or auto-parse
  useEffect(() => {
    if (initialUrl) {
      setUrlInput(initialUrl);
      setActiveUrl(initialUrl);
      const existing = (jobs || []).find(j => j.url === initialUrl);
      if (existing) {
        setParsedData({
          title: existing.title,
          company: existing.company,
          location: existing.location || "Remote",
          url: existing.url,
          markdown_description: existing.raw_description || "",
          salary_range: existing.salary_range || "",
          match_score: existing.match_score || 0,
          intelligence: existing.intelligence || {},
          jobId: existing.id,
          saved: true
        });
      } else {
        handleParseUrl(initialUrl);
      }
    }
  }, [initialUrl]);

  const handleParseUrl = async (urlToFetch) => {
    const target = (urlToFetch || urlInput).trim();
    if (!target) return;

    let formattedUrl = target;
    if (!formattedUrl.startsWith("http://") && !formattedUrl.startsWith("https://")) {
      formattedUrl = "https://" + formattedUrl;
    }

    const t0 = performance.now();
    console.info(`[CLIFF Ingestion Studio] Initiating parse for URL: "${formattedUrl}"`);
    setIsLoading(true);
    setLoadingStep(1);
    setErrorMsg(null);
    setIsAuthwall(false);
    setActiveUrl(formattedUrl);
    setUrlInput(formattedUrl);

    // Simulate animated step indicator
    const stepTimer1 = setTimeout(() => {
      console.info("[CLIFF Ingestion Studio] Stage 2: Extracting clean DOM and stripping scripts/authwalls...");
      setLoadingStep(2);
    }, 700);
    const stepTimer2 = setTimeout(() => {
      console.info("[CLIFF Ingestion Studio] Stage 3: Running AI skill gap evaluation & ATS matching...");
      setLoadingStep(3);
    }, 1400);

    try {
      const res = await ingestJobFromUrl({ url: formattedUrl, auto_save: true });
      clearTimeout(stepTimer1);
      clearTimeout(stepTimer2);

      const scraped = res.scraped || {};
      const intel = res.intelligence || {};
      const savedJob = res.job || {};
      const dur = (performance.now() - t0).toFixed(1);

      console.info(`[CLIFF Ingestion Studio] Ingest & parse completed successfully in ${dur}ms:`, {
        title: scraped.title || savedJob.title,
        company: scraped.company || savedJob.company,
        score: intel.match_score ?? savedJob.match_score,
        jobId: savedJob.id,
        descLength: (scraped.markdown_description || savedJob.raw_description || "").length
      });

      setParsedData({
        title: scraped.title || savedJob.title || "Position",
        company: scraped.company || savedJob.company || "Company",
        location: scraped.location || savedJob.location || "Remote",
        url: formattedUrl,
        markdown_description: scraped.markdown_description || savedJob.raw_description || "",
        salary_range: intel.salary_range || savedJob.salary_range || "",
        match_score: intel.match_score ?? savedJob.match_score ?? 0,
        intelligence: intel,
        jobId: savedJob.id,
        saved: true
      });

      if (onJobUpdated) {
        onJobUpdated(savedJob);
      }
    } catch (err) {
      clearTimeout(stepTimer1);
      clearTimeout(stepTimer2);
      const dur = (performance.now() - t0).toFixed(1);
      const message = err.message || "Failed to parse URL";
      console.error(`[CLIFF Ingestion Studio] Ingest failed after ${dur}ms: ${message}`, err);
      setErrorMsg(message);
      if (message.toLowerCase().includes("login") || message.toLowerCase().includes("authwall") || message.toLowerCase().includes("session") || message.includes("403")) {
        console.warn("[CLIFF Ingestion Studio] Authwall detected on target page.");
        setIsAuthwall(true);
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleParseText = async (e) => {
    if (e) e.preventDefault();
    const desc = textDescription.trim();
    if (!desc) {
      setErrorMsg("Please paste a job description or click 'Pre-fill Sample JD'.");
      return;
    }

    const t0 = performance.now();
    console.info(`[CLIFF Ingestion Studio] Initiating parse for raw text (${desc.length} chars)`);
    setIsLoading(true);
    setLoadingStep(1);
    setErrorMsg(null);
    setIsAuthwall(false);

    const stepTimer1 = setTimeout(() => {
      console.info("[CLIFF Ingestion Studio] Stage 2: Extracting requirements, salary, and company details with AI...");
      setLoadingStep(2);
    }, 700);
    const stepTimer2 = setTimeout(() => {
      console.info("[CLIFF Ingestion Studio] Stage 3: Evaluating skill gaps against master profile...");
      setLoadingStep(3);
    }, 1400);

    try {
      const generatedUrl = `https://cliff.local/jobs/${Date.now()}`;
      const payload = {
        title: textTitle.trim() || "Software Engineer",
        company: textCompany.trim() || "Technology Co",
        location: textLocation.trim() || "Remote",
        url: generatedUrl,
        raw_description: desc,
        status: "Saved",
        source: "Manual / Dashboard"
      };

      const res = await createJob(payload);
      clearTimeout(stepTimer1);
      clearTimeout(stepTimer2);

      const savedJob = res.job || {};
      const intel = res.intelligence || {};
      const dur = (performance.now() - t0).toFixed(1);

      console.info(`[CLIFF Ingestion Studio] Raw text job created & analyzed in ${dur}ms:`, {
        title: savedJob.title,
        company: savedJob.company,
        score: savedJob.match_score,
        jobId: savedJob.id
      });

      setParsedData({
        title: savedJob.title || payload.title,
        company: savedJob.company || payload.company,
        location: savedJob.location || payload.location,
        url: savedJob.url || generatedUrl,
        markdown_description: savedJob.raw_description || desc,
        salary_range: intel.salary_range || savedJob.salary_range || "",
        match_score: intel.match_score ?? savedJob.match_score ?? 0,
        intelligence: intel,
        jobId: savedJob.id,
        saved: true
      });

      if (onJobUpdated) {
        onJobUpdated(savedJob);
      }
    } catch (err) {
      clearTimeout(stepTimer1);
      clearTimeout(stepTimer2);
      const dur = (performance.now() - t0).toFixed(1);
      const message = err.message || "Failed to create and analyze job";
      console.error(`[CLIFF Ingestion Studio] Text ingest failed after ${dur}ms: ${message}`, err);
      setErrorMsg(message);
    } finally {
      setIsLoading(false);
    }
  };

  const handlePreFillSample = () => {
    setIngestMode("text");
    setTextTitle("Senior Distributed Systems & AI Engineer");
    setTextCompany("OpenAI / CloudScale");
    setTextLocation("San Francisco, CA (Hybrid)");
    setTextDescription(`We are looking for a Senior Systems & AI Engineer to scale our inference microservices and workflow infrastructure.
Responsibilities:
- Architect high-throughput distributed APIs in Python, FastAPI, and TypeScript.
- Build resilient RAG architectures utilizing vector databases (Pinecone, ChromaDB) and Redis.
- Deploy and manage containerized services on AWS using Docker and Kubernetes.
- Drive engineering excellence, CI/CD pipeline automation, and system observability.
Requirements:
- 5+ years of software engineering experience with Python and FastAPI.
- Deep understanding of modern frontend integrations (React, Next.js).
- Strong proficiency in PostgreSQL, Redis, Docker, and AWS.
- Excellent communication and technical leadership skills.`);
  };

  const handleCopyText = () => {
    if (parsedData?.markdown_description) {
      console.info(`[CLIFF Ingestion Studio] Copying job description to clipboard (${parsedData.markdown_description.length} chars)`);
      navigator.clipboard.writeText(parsedData.markdown_description);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleReset = () => {
    console.info("[CLIFF Ingestion Studio] Resetting state to ingest another job");
    setUrlInput("");
    setActiveUrl("");
    setTextTitle("");
    setTextCompany("");
    setTextDescription("");
    setParsedData(null);
    setErrorMsg(null);
    setIsAuthwall(false);
  };

  const getScoreColor = (score) => {
    if (score >= 80) return "text-emerald-700 bg-emerald-50 border-emerald-200";
    if (score >= 65) return "text-[#C25E38] bg-[#FDF4EF] border-[#F2D7CB]";
    if (score >= 50) return "text-amber-700 bg-amber-50 border-amber-200";
    return "text-stone-600 bg-stone-100 border-stone-200";
  };

  return (
    <div className="flex flex-col h-full w-full bg-white rounded-2xl border border-stone-200 overflow-hidden shadow-xs">
      
      {/* Top Address & Action Bar */}
      <div className="bg-[#FAF8F5] border-b border-stone-200 px-4 py-3 flex items-center justify-between gap-3 shrink-0">
        
        {/* Left: Close or Reset */}
        <div className="flex items-center space-x-2">
          {onClose && (
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-stone-500 hover:text-stone-800 hover:bg-stone-200/60 transition-colors"
              title="Close"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}

          <div className="flex items-center space-x-1.5 text-stone-800 font-bold text-xs">
            <div className="w-6 h-6 rounded-lg bg-amber-100 border border-amber-200 text-[#C25E38] flex items-center justify-center">
              <Sparkles className="w-3.5 h-3.5 fill-[#C25E38]" />
            </div>
            <span>
              {parsedData 
                ? `${parsedData.company} • ${parsedData.title}` 
                : "Job Ingestion & AI Reader Studio"}
            </span>
          </div>
        </div>

        {/* Right: Quick actions if parsed */}
        <div className="flex items-center space-x-2">
          {parsedData && (
            <button
              type="button"
              onClick={handleReset}
              className="flex items-center space-x-1.5 text-stone-700 hover:text-stone-900 bg-white hover:bg-stone-100 border border-stone-200 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors shadow-2xs"
            >
              <Plus className="w-3.5 h-3.5 text-[#C25E38]" />
              <span>Ingest Another Job</span>
            </button>
          )}
          {onClose && (
            <button
              onClick={onClose}
              className="p-1.5 text-stone-400 hover:text-stone-700 rounded-lg hover:bg-stone-100 transition-colors"
              title="Close"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

      </div>

      {/* Main Viewport */}
      <div className="flex-1 overflow-y-auto bg-stone-50/50 p-6 flex flex-col">
        
        {/* State 1: Loading Progress */}
        {isLoading && (
          <div className="max-w-md w-full mx-auto my-auto py-12 px-6 bg-white border border-stone-200 rounded-2xl shadow-sm text-center space-y-5 animate-in fade-in">
            <div className="w-12 h-12 bg-amber-50 border border-amber-200 text-[#C25E38] rounded-2xl mx-auto flex items-center justify-center">
              <RotateCw className="w-6 h-6 animate-spin text-[#C25E38]" />
            </div>

            <div className="space-y-1">
              <h3 className="text-sm font-bold text-stone-900">
                Parsing Job Posting with AI
              </h3>
              <p className="text-xs text-stone-500">
                Extracting core requirements, responsibilities, and skill matches.
              </p>
            </div>

            <div className="space-y-2 text-left bg-[#FAF8F5] p-3.5 rounded-xl border border-stone-200 text-xs">
              <div className={`flex items-center space-x-2 ${loadingStep >= 1 ? "text-stone-900 font-medium" : "text-stone-400"}`}>
                {loadingStep > 1 ? <CheckCircle2 className="w-4 h-4 text-emerald-600" /> : <div className="w-2 h-2 rounded-full bg-[#C25E38] animate-ping" />}
                <span>1. Cleaning content & sanitizing requirements...</span>
              </div>
              <div className={`flex items-center space-x-2 ${loadingStep >= 2 ? "text-stone-900 font-medium" : "text-stone-400"}`}>
                {loadingStep > 2 ? <CheckCircle2 className="w-4 h-4 text-emerald-600" /> : <div className="w-2 h-2 rounded-full bg-stone-300" />}
                <span>2. Extracting title, company, salary, and hard/soft skills...</span>
              </div>
              <div className={`flex items-center space-x-2 ${loadingStep >= 3 ? "text-stone-900 font-medium" : "text-stone-400"}`}>
                <div className={`w-2 h-2 rounded-full ${loadingStep >= 3 ? "bg-[#C25E38] animate-ping" : "bg-stone-300"}`} />
                <span>3. Evaluating candidate skill match against your master profile...</span>
              </div>
            </div>
          </div>
        )}

        {/* State 2: Authwall / Error Callout */}
        {!isLoading && errorMsg && (
          <div className="max-w-lg w-full mx-auto my-auto p-6 bg-white border border-stone-200 rounded-2xl shadow-sm space-y-4 animate-in fade-in">
            <div className="flex items-start space-x-3.5">
              <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${isAuthwall ? "bg-amber-100 text-amber-800 border border-amber-200" : "bg-rose-100 text-rose-800 border border-rose-200"}`}>
                {isAuthwall ? <Lock className="w-5 h-5" /> : <ShieldAlert className="w-5 h-5" />}
              </div>
              <div className="space-y-1">
                <h4 className="text-sm font-bold text-stone-900">
                  {isAuthwall ? "Login Session Required" : "Unable to Parse Job"}
                </h4>
                <p className="text-xs text-stone-600 leading-relaxed">
                  {errorMsg}
                </p>
              </div>
            </div>

            {isAuthwall && (
              <div className="bg-[#FAF8F5] border border-stone-200 rounded-xl p-3.5 space-y-2 text-xs text-stone-700">
                <p className="font-semibold text-stone-800 flex items-center gap-1.5">
                  <Zap className="w-3.5 h-3.5 text-[#C25E38]" />
                  Recommended: Use the CLIFF Chrome Extension or Paste Description
                </p>
                <p className="text-[11px] text-stone-500 leading-relaxed">
                  Because CLIFF respects your privacy and never stores your passwords, open this job in your browser where you are logged in and click <strong>⚡ Save to CLIFF</strong>, or simply switch to <strong>Paste Job Description</strong> tab below.
                </p>
              </div>
            )}

            <div className="flex items-center justify-end space-x-2 pt-2">
              <button
                type="button"
                onClick={() => { setErrorMsg(null); setIngestMode("text"); }}
                className="bg-stone-100 hover:bg-stone-200 text-stone-800 font-semibold text-xs px-3.5 py-2 rounded-xl transition-colors"
              >
                Paste Description Manually
              </button>
              {activeUrl && (
                <a
                  href={activeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="bg-[#C25E38] hover:bg-[#A84F2B] text-white font-bold text-xs px-4 py-2 rounded-xl transition-colors flex items-center space-x-1.5"
                >
                  <span>Open in Browser</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          </div>
        )}

        {/* State 3: Successfully Parsed Native View */}
        {!isLoading && parsedData && (
          <div className="max-w-6xl w-full mx-auto grid grid-cols-1 lg:grid-cols-12 gap-6 items-start animate-in fade-in">
            
            {/* Left Column: Clean Distraction-Free Job Reader (7 cols) */}
            <div className="lg:col-span-7 bg-white border border-stone-200 rounded-2xl p-6 space-y-5 shadow-xs">
              
              {/* Header Details */}
              <div className="border-b border-stone-200 pb-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-stone-100 text-stone-700 border border-stone-200 flex items-center gap-1">
                      <Building2 className="w-3 h-3 text-stone-500" />
                      <span>{parsedData.company}</span>
                    </span>
                    {parsedData.location && (
                      <span className="text-xs text-stone-500 flex items-center gap-1">
                        <MapPin className="w-3 h-3 text-stone-400" />
                        <span>{parsedData.location}</span>
                      </span>
                    )}
                  </div>

                  <div className="flex items-center space-x-2">
                    <button
                      type="button"
                      onClick={handleCopyText}
                      className="p-1.5 text-stone-500 hover:text-stone-800 hover:bg-stone-100 rounded-lg transition-colors border border-stone-200"
                      title="Copy Job Description"
                    >
                      {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                    {parsedData.url && parsedData.url.startsWith("http") && !parsedData.url.includes("cliff.local") && (
                      <a
                        href={parsedData.url}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center space-x-1 text-xs font-semibold text-stone-700 hover:text-stone-900 bg-stone-100 hover:bg-stone-200 px-3 py-1.5 rounded-lg border border-stone-200 transition-colors"
                      >
                        <span>Open Source Link</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                </div>

                <h1 className="text-xl font-bold text-stone-900 tracking-tight">
                  {parsedData.title}
                </h1>
                
                {parsedData.salary_range && (
                  <p className="text-xs text-emerald-700 font-semibold flex items-center gap-1">
                    <DollarSign className="w-3.5 h-3.5" />
                    <span>{parsedData.salary_range}</span>
                  </p>
                )}
              </div>

              {/* Clean Formatted Markdown Body */}
              <div className="space-y-3">
                <span className="text-xs font-bold uppercase tracking-wider text-stone-400">
                  Clean Job Description (Reader Mode)
                </span>
                <div className="bg-[#FAF8F5] border border-stone-200 rounded-xl p-5 text-xs text-stone-800 font-sans leading-relaxed max-h-[580px] overflow-y-auto selection:bg-amber-100 selection:text-amber-900">
                  {parsedData.markdown_description ? (
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm]}
                      components={{
                        h1: ({ node: _n, ...props }) => (
                          <h1 className="text-base sm:text-lg font-bold text-stone-900 tracking-tight mt-5 mb-2.5 pb-1.5 border-b border-stone-200 first:mt-0" {...props} />
                        ),
                        h2: ({ node: _n, ...props }) => (
                          <h2 className="text-sm sm:text-base font-bold text-stone-900 tracking-tight mt-4 mb-2 flex items-center gap-1.5 first:mt-0" {...props} />
                        ),
                        h3: ({ node: _n, ...props }) => (
                          <h3 className="text-xs sm:text-sm font-bold text-[#C25E38] mt-3.5 mb-1.5 flex items-center gap-1.5 first:mt-0" {...props} />
                        ),
                        h4: ({ node: _n, ...props }) => (
                          <h4 className="text-xs font-bold uppercase tracking-wider text-stone-600 mt-3 mb-1 first:mt-0" {...props} />
                        ),
                        p: ({ node: _n, ...props }) => (
                          <p className="text-xs text-stone-700 leading-relaxed my-2 first:mt-0 last:mb-0" {...props} />
                        ),
                        ul: ({ node: _n, ...props }) => (
                          <ul className="list-disc pl-5 space-y-1.5 my-2 text-xs text-stone-700 marker:text-[#C25E38]" {...props} />
                        ),
                        ol: ({ node: _n, ...props }) => (
                          <ol className="list-decimal pl-5 space-y-1.5 my-2 text-xs text-stone-700 marker:text-[#C25E38] marker:font-semibold" {...props} />
                        ),
                        li: ({ node: _n, ...props }) => (
                          <li className="leading-relaxed pl-0.5" {...props} />
                        ),
                        strong: ({ node: _n, ...props }) => (
                          <strong className="font-semibold text-stone-900" {...props} />
                        ),
                        em: ({ node: _n, ...props }) => (
                          <em className="italic text-stone-800" {...props} />
                        ),
                        blockquote: ({ node: _n, ...props }) => (
                          <blockquote className="my-2.5 pl-3 border-l-2 border-[#C25E38]/60 italic text-stone-600 bg-stone-100/50 py-1.5 rounded-r" {...props} />
                        ),
                        code: ({ node: _n, inline: _inline, ...props }) => (
                          <code className="px-1.5 py-0.5 rounded bg-stone-200/70 text-stone-900 font-mono text-[11px] font-medium border border-stone-300/50" {...props} />
                        ),
                        a: ({ node: _n, ...props }) => (
                          <a target="_blank" rel="noopener noreferrer" className="text-[#C25E38] hover:text-[#A84F2B] underline decoration-[#C25E38]/40 font-medium" {...props} />
                        ),
                        hr: ({ node: _n, ...props }) => (
                          <hr className="my-3.5 border-stone-200" {...props} />
                        )
                      }}
                    >
                      {preprocessJobMarkdown(parsedData.markdown_description)}
                    </ReactMarkdown>
                  ) : (
                    <span className="text-stone-400">No readable content extracted.</span>
                  )}
                </div>
              </div>

            </div>

            {/* Right Column: AI Intelligence & Matching Studio (5 cols) */}
            <div className="lg:col-span-5 space-y-4">
              
              {/* Match Score Card */}
              <div className="bg-white border border-stone-200 rounded-2xl p-5 shadow-xs space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <span className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
                      AI Match Score
                    </span>
                    <p className="text-xs text-stone-400">
                      Evaluated against your active candidate profile
                    </p>
                  </div>
                  <div className={`px-3 py-1 rounded-xl text-lg font-black border ${getScoreColor(parsedData.match_score)}`}>
                    {parsedData.match_score}%
                  </div>
                </div>

                <div className="w-full bg-stone-100 rounded-full h-2 overflow-hidden border border-stone-200">
                  <div 
                    className="bg-[#C25E38] h-full transition-all duration-500 rounded-full"
                    style={{ width: `${Math.min(100, Math.max(0, parsedData.match_score))}%` }}
                  />
                </div>
              </div>

              {/* Matched Skills */}
              {parsedData.intelligence?.matched_skills && parsedData.intelligence.matched_skills.length > 0 && (
                <div className="bg-white border border-stone-200 rounded-2xl p-5 shadow-xs space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-stone-800 flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      <span>Matched Skills ({parsedData.intelligence.matched_skills.length})</span>
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto p-1">
                    {parsedData.intelligence.matched_skills.map((skill, idx) => (
                      <span 
                        key={idx}
                        className="text-[11px] bg-emerald-50 text-emerald-800 border border-emerald-200 px-2.5 py-1 rounded-lg font-medium"
                      >
                        ✓ {skill}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Missing Skills / Gaps */}
              {parsedData.intelligence?.missing_skills && parsedData.intelligence.missing_skills.length > 0 && (
                <div className="bg-white border border-stone-200 rounded-2xl p-5 shadow-xs space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-stone-800 flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 text-[#C25E38]" />
                      <span>Skill Gaps Detected ({parsedData.intelligence.missing_skills.length})</span>
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto p-1">
                    {parsedData.intelligence.missing_skills.map((skill, idx) => (
                      <span 
                        key={idx}
                        className="text-[11px] bg-amber-50 text-amber-900 border border-amber-200 px-2.5 py-1 rounded-lg font-medium"
                      >
                        {skill}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Next Actions */}
              <div className="bg-white border border-stone-200 rounded-2xl p-5 shadow-xs space-y-3">
                <span className="text-[11px] font-bold uppercase tracking-wider text-stone-400 block">
                  Next Actions
                </span>

                {onOpenStudio && parsedData.jobId && (
                  <button
                    type="button"
                    onClick={() => onOpenStudio({ id: parsedData.jobId, title: parsedData.title, company: parsedData.company })}
                    className="w-full flex items-center justify-center space-x-2 bg-[#C25E38] hover:bg-[#A84F2B] text-white font-bold text-xs py-3 rounded-xl shadow-xs transition-all active:scale-[0.99]"
                  >
                    <Sparkles className="w-4 h-4 fill-white" />
                    <span>Open in AI Studio (Tailor Resume & Letters)</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                )}

                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center justify-between text-xs text-emerald-800 font-medium">
                  <span className="flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    Saved to Your Career Pipeline
                  </span>
                  <span className="text-[10px] text-emerald-600 font-semibold">Status: Saved</span>
                </div>

                {onClose && (
                  <button
                    type="button"
                    onClick={onClose}
                    className="w-full bg-stone-100 hover:bg-stone-200 text-stone-800 text-xs font-semibold py-2.5 rounded-xl transition-colors"
                  >
                    View in Pipeline
                  </button>
                )}
              </div>

            </div>

          </div>
        )}

        {/* State 4: Unified Ingestion Launchpad (When No Job is Currently Loaded) */}
        {!isLoading && !parsedData && !errorMsg && (
          <div className="max-w-2xl w-full mx-auto my-auto space-y-6 animate-in fade-in py-6">
            
            <div className="text-center space-y-2">
              <div className="w-12 h-12 bg-amber-50 border border-amber-200 text-[#C25E38] rounded-2xl mx-auto flex items-center justify-center shadow-xs">
                <Sparkles className="w-6 h-6 fill-[#C25E38]" />
              </div>
              <h2 className="text-lg font-bold text-stone-900">
                Unified Job Ingestion & AI Reader
              </h2>
              <p className="text-xs text-stone-500 max-w-md mx-auto leading-relaxed">
                Add any job to CLIFF via direct URL or by pasting the job description. The AI engine instantly parses requirements, measures skill gaps, and stores it in your pipeline.
              </p>
            </div>

            {/* Mode Selector Tabs */}
            <div className="flex items-center justify-center space-x-2 bg-stone-200/60 p-1 rounded-xl max-w-xs mx-auto border border-stone-200">
              <button
                type="button"
                onClick={() => setIngestMode("url")}
                className={`flex-1 flex items-center justify-center space-x-1.5 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                  ingestMode === "url"
                    ? "bg-white text-stone-900 shadow-xs border border-stone-200"
                    : "text-stone-600 hover:text-stone-900"
                }`}
              >
                <Globe className="w-3.5 h-3.5 text-[#C25E38]" />
                <span>Import via URL</span>
              </button>
              <button
                type="button"
                onClick={() => setIngestMode("text")}
                className={`flex-1 flex items-center justify-center space-x-1.5 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                  ingestMode === "text"
                    ? "bg-white text-stone-900 shadow-xs border border-stone-200"
                    : "text-stone-600 hover:text-stone-900"
                }`}
              >
                <FileText className="w-3.5 h-3.5 text-[#C25E38]" />
                <span>Paste Description</span>
              </button>
            </div>

            {/* Mode 1: URL Form */}
            {ingestMode === "url" && (
              <form 
                onSubmit={(e) => { e.preventDefault(); handleParseUrl(); }}
                className="bg-white border border-stone-200 rounded-2xl p-5 shadow-xs space-y-4"
              >
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-stone-800 flex items-center gap-1.5">
                    <Globe className="w-3.5 h-3.5 text-[#C25E38]" />
                    <span>Job Posting URL</span>
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      value={urlInput}
                      onChange={(e) => setUrlInput(e.target.value)}
                      placeholder="https://www.linkedin.com/jobs/view/... or Greenhouse / Lever / Workday"
                      className="w-full bg-[#FAF8F5] border border-stone-300 rounded-xl px-3.5 py-2.5 text-xs text-stone-900 placeholder-stone-400 focus:outline-none focus:border-[#C25E38] focus:ring-1 focus:ring-[#C25E38]/20 transition-all"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px] text-stone-500">
                    <span className="font-medium text-stone-400">Supported:</span>
                    <span className="px-1.5 py-0.5 rounded bg-stone-100 border border-stone-200 text-stone-600">LinkedIn</span>
                    <span className="px-1.5 py-0.5 rounded bg-stone-100 border border-stone-200 text-stone-600">Greenhouse</span>
                    <span className="px-1.5 py-0.5 rounded bg-stone-100 border border-stone-200 text-stone-600">Lever</span>
                    <span className="px-1.5 py-0.5 rounded bg-stone-100 border border-stone-200 text-stone-600">Workday</span>
                    <span className="px-1.5 py-0.5 rounded bg-stone-100 border border-stone-200 text-stone-600">Ashby</span>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isLoading || !urlInput.trim()}
                  className="w-full bg-[#C25E38] hover:bg-[#A84F2B] text-white font-bold text-xs py-3 rounded-xl shadow-xs transition-all active:scale-[0.99] flex items-center justify-center space-x-2 disabled:opacity-50"
                >
                  <Sparkles className="w-4 h-4 fill-white" />
                  <span>⚡ Ingest & Analyze with AI</span>
                </button>
              </form>
            )}

            {/* Mode 2: Text Form */}
            {ingestMode === "text" && (
              <form 
                onSubmit={handleParseText}
                className="bg-white border border-stone-200 rounded-2xl p-5 shadow-xs space-y-4"
              >
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-stone-800">Job Title</label>
                    <input
                      type="text"
                      value={textTitle}
                      onChange={(e) => setTextTitle(e.target.value)}
                      placeholder="e.g. Staff Backend Engineer"
                      className="w-full bg-[#FAF8F5] border border-stone-300 rounded-xl px-3 py-2 text-xs text-stone-900 placeholder-stone-400 focus:outline-none focus:border-[#C25E38]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-stone-800">Company</label>
                    <input
                      type="text"
                      value={textCompany}
                      onChange={(e) => setTextCompany(e.target.value)}
                      placeholder="e.g. Stripe, OpenAI"
                      className="w-full bg-[#FAF8F5] border border-stone-300 rounded-xl px-3 py-2 text-xs text-stone-900 placeholder-stone-400 focus:outline-none focus:border-[#C25E38]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-stone-800">Location</label>
                    <input
                      type="text"
                      value={textLocation}
                      onChange={(e) => setTextLocation(e.target.value)}
                      placeholder="e.g. Remote, San Francisco"
                      className="w-full bg-[#FAF8F5] border border-stone-300 rounded-xl px-3 py-2 text-xs text-stone-900 placeholder-stone-400 focus:outline-none focus:border-[#C25E38]"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-stone-800 flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5 text-[#C25E38]" />
                      <span>Job Description Text</span>
                    </label>
                    <button
                      type="button"
                      onClick={handlePreFillSample}
                      className="text-xs text-[#C25E38] hover:text-[#A84F2B] font-semibold flex items-center space-x-1 hover:underline"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Pre-fill Sample JD</span>
                    </button>
                  </div>
                  <textarea
                    rows={6}
                    value={textDescription}
                    onChange={(e) => setTextDescription(e.target.value)}
                    placeholder="Paste full job description, qualifications, responsibilities, or recruiter message here..."
                    className="w-full bg-[#FAF8F5] border border-stone-300 rounded-xl p-3 text-xs text-stone-900 placeholder-stone-400 focus:outline-none focus:border-[#C25E38] font-mono leading-relaxed"
                  />
                </div>

                <button
                  type="submit"
                  disabled={isLoading || !textDescription.trim()}
                  className="w-full bg-[#C25E38] hover:bg-[#A84F2B] text-white font-bold text-xs py-3 rounded-xl shadow-xs transition-all active:scale-[0.99] flex items-center justify-center space-x-2 disabled:opacity-50"
                >
                  <Sparkles className="w-4 h-4 fill-white" />
                  <span>⚡ Ingest & Analyze with AI</span>
                </button>
              </form>
            )}

            {/* Quick Inspect Saved Jobs */}
            {(jobs || []).length > 0 && (
              <div className="pt-2 border-t border-stone-200 space-y-2.5 text-left">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-stone-400 block text-center">
                  Or inspect a saved job in Reader mode
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto p-1">
                  {(jobs || []).slice(0, 6).map((job) => (
                    <button
                      key={job.id}
                      onClick={() => {
                        setUrlInput(job.url || "");
                        setActiveUrl(job.url || "");
                        setParsedData({
                          title: job.title,
                          company: job.company,
                          location: job.location || "Remote",
                          url: job.url,
                          markdown_description: job.raw_description || "",
                          salary_range: job.salary_range || "",
                          match_score: job.match_score || 0,
                          intelligence: job.intelligence || {},
                          jobId: job.id,
                          saved: true
                        });
                      }}
                      className="bg-white hover:bg-amber-50/50 border border-stone-200 hover:border-amber-300 p-3 rounded-xl text-left transition-all group flex items-start justify-between gap-2 shadow-2xs"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-stone-800 truncate group-hover:text-[#C25E38]">
                          {job.title}
                        </p>
                        <p className="text-[11px] text-stone-500 truncate flex items-center gap-1 mt-0.5">
                          <Building2 className="w-3 h-3 shrink-0" />
                          <span>{job.company}</span>
                        </p>
                      </div>
                      {job.match_score > 0 && (
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0">
                          {job.match_score}%
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}

          </div>
        )}

      </div>

    </div>
  );
}
