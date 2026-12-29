import React, { useState, useEffect, useRef } from "react";
import { Send, RefreshCw, RotateCcw, ChevronDown, ChevronUp, MessageSquare } from "lucide-react";
import CoachDraftPreview from "./CoachDraftPreview";
import CoachMessageBubble from "./CoachMessageBubble";
import { findMatchingExperienceIndex } from "../utils/masterResumeMerge";

const DEFAULT_TARGETS = [
  { id: "experience", label: "Work Experience" },
  { id: "project", label: "Project Block" },
  { id: "summary", label: "Summary Rewrite" },
];

const DEFAULT_STORAGE_KEY = "cliff.masterCoachSession.v1";

function loadCoachSession(key) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export default function MasterAiCoachPanel({
  onCoachTurn,
  onAcceptDraft,
  title = "AI Resume Coach (Interactive Interview)",
  subtitle = "Describe a recent role or project. CLIFF matches your existing resume style, splits it into crisp bullets, and asks follow-up questions to pull out impact & metrics.",
  storageKey = DEFAULT_STORAGE_KEY,
  targets = DEFAULT_TARGETS,
  defaultTarget = "experience",
  defaultOpen = true,
  quickPrompts = [],
  acceptLabel = "Merge into Master",
  startPlaceholder = "Tell me about your recent role or project (Shift+Enter for new line)...",
  replyPlaceholder = "Reply with metrics, dates, team size, or stack details...",
  externalPrompt = null,
  onConsumeExternalPrompt = null,
  onPendingDraftChange = null,
  existingExperience = [],
}) {
  const initial = loadCoachSession(storageKey);
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [targetSection, setTargetSection] = useState(initial?.targetSection || defaultTarget);
  const [messages, setMessages] = useState(initial?.messages || []);
  const [input, setInput] = useState("");
  const [liveDraft, setLiveDraft] = useState(initial?.liveDraft || null);
  const [liveSummary, setLiveSummary] = useState(initial?.liveSummary || "");
  const [suggestedExperience, setSuggestedExperience] = useState(initial?.suggestedExperience || []);
  const [suggestedSkills, setSuggestedSkills] = useState(initial?.suggestedSkills || []);
  const [questions, setQuestions] = useState(initial?.questions || []);
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState("");
  const sectionRef = useRef(null);
  const draftPreviewRef = useRef(null);

  const hasPendingDraft = Boolean(
    liveDraft ||
    liveSummary ||
    (Array.isArray(suggestedExperience) && suggestedExperience.length > 0) ||
    (Array.isArray(suggestedSkills) && suggestedSkills.length > 0)
  );

  useEffect(() => {
    if (onPendingDraftChange) onPendingDraftChange(hasPendingDraft);
  }, [hasPendingDraft, onPendingDraftChange]);

  useEffect(() => {
    const saved = loadCoachSession(storageKey);
    setTargetSection(saved?.targetSection || defaultTarget);
    setMessages(saved?.messages || []);
    setLiveDraft(saved?.liveDraft || null);
    setLiveSummary(saved?.liveSummary || "");
    setSuggestedExperience(saved?.suggestedExperience || []);
    setSuggestedSkills(saved?.suggestedSkills || []);
    setQuestions(saved?.questions || []);
    setInput("");
    setError("");
  }, [storageKey, defaultTarget]);

  const persistSession = (patch) => {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(patch));
    } catch {
      // Ignore storage quota errors
    }
  };

  const resetSession = (nextTarget = targetSection) => {
    setTargetSection(nextTarget);
    setMessages([]);
    setInput("");
    setLiveDraft(null);
    setLiveSummary("");
    setSuggestedExperience([]);
    setSuggestedSkills([]);
    setQuestions([]);
    setError("");
    try {
      window.localStorage.removeItem(storageKey);
    } catch {
      // Ignore
    }
  };

  const runCoachRequest = async (historyMessages, overrideTarget = targetSection) => {
    setError("");
    setIsSending(true);
    try {
      const apiMessages = historyMessages.map((m) => ({
        role: m.role,
        content: m.content,
      }));
      const res = await onCoachTurn({
        messages: apiMessages,
        target_section: overrideTarget,
        current_draft: liveDraft,
      });
      const nextSummary = res.draft_summary || res.suggested_summary || "";
      const nextDraft = res.updated_draft || null;
      const nextExperience = Array.isArray(res.suggested_experience) ? res.suggested_experience : [];
      const nextSkills = res.suggested_skills || [];
      const nextQuestions = res.follow_up_questions || [];
      const assistantMsg = {
        role: "assistant",
        content: res.assistant_message,
        created_at: new Date().toISOString(),
        model_name: res.model_name || "",
      };
      const updatedMsgs = [...historyMessages, assistantMsg];
      setMessages(updatedMsgs);
      setLiveDraft(nextDraft);
      setLiveSummary(nextSummary);
      setSuggestedExperience(nextExperience);
      setSuggestedSkills(nextSkills);
      setQuestions(nextQuestions);
      persistSession({
        targetSection: overrideTarget,
        messages: updatedMsgs,
        liveDraft: nextDraft,
        liveSummary: nextSummary,
        suggestedExperience: nextExperience,
        suggestedSkills: nextSkills,
        questions: nextQuestions,
      });
      if (nextSummary || nextDraft || nextExperience.length > 0 || nextSkills.length > 0) {
        window.setTimeout(() => {
          draftPreviewRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
        }, 80);
      }
    } catch (err) {
      setError(err.message || "Coach request failed.");
    } finally {
      setIsSending(false);
    }
  };

  const sendPromptText = async (rawText, overrideTarget = targetSection) => {
    const trimmed = String(rawText || "").trim();
    if (trimmed.length < 2 || isSending) return;
    const nextMessages = [
      ...messages,
      { role: "user", content: trimmed, created_at: new Date().toISOString() },
    ];
    setMessages(nextMessages);
    setInput("");
    await runCoachRequest(nextMessages, overrideTarget);
  };

  const handleRetryAssistantMessage = async (assistantIdx) => {
    if (isSending) return;
    const prefix = messages.slice(0, assistantIdx);
    if (!prefix.some((m) => m.role === "user")) return;
    setMessages(prefix);
    await runCoachRequest(prefix, targetSection);
  };

  const handleEditMessage = async (msgIdx, nextContent, isUserMsg) => {
    if (isSending) return;
    if (isUserMsg) {
      const updatedPrefix = messages.slice(0, msgIdx + 1).map((m, i) =>
        i === msgIdx ? { ...m, content: nextContent, created_at: new Date().toISOString() } : m
      );
      setMessages(updatedPrefix);
      await runCoachRequest(updatedPrefix, targetSection);
      return;
    }
    const updatedMsgs = messages.map((m, i) =>
      i === msgIdx ? { ...m, content: nextContent } : m
    );
    setMessages(updatedMsgs);
    persistSession({
      targetSection,
      messages: updatedMsgs,
      liveDraft,
      liveSummary,
      suggestedExperience,
      suggestedSkills,
      questions,
    });
  };

  useEffect(() => {
    if (!externalPrompt?.text) return;
    setIsOpen(true);
    const nextTarget = externalPrompt.target || targetSection;
    setTargetSection(nextTarget);
    if (sectionRef.current) {
      sectionRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
    if (externalPrompt.autoSend) {
      sendPromptText(externalPrompt.text, nextTarget);
    } else {
      setInput(externalPrompt.text);
    }
    if (onConsumeExternalPrompt) onConsumeExternalPrompt();
  }, [externalPrompt]);

  const handleSend = (e) => {
    if (e) e.preventDefault();
    sendPromptText(input);
  };

  const handleMerge = () => {
    onAcceptDraft({
      target_section: targetSection,
      draft_block: liveDraft,
      draft_summary: liveSummary,
      suggested_experience: suggestedExperience,
      suggested_skills: suggestedSkills,
    });
    setLiveDraft(null);
    setLiveSummary("");
    setSuggestedExperience([]);
    setSuggestedSkills([]);
    persistSession({
      targetSection,
      messages,
      liveDraft: null,
      liveSummary: "",
      suggestedExperience: [],
      suggestedSkills: [],
      questions,
    });
  };

  const matchedExpIdx =
    targetSection === "experience" && liveDraft
      ? findMatchingExperienceIndex(existingExperience, liveDraft)
      : -1;
  const matchedRoleLabel =
    matchedExpIdx !== -1
      ? String(existingExperience[matchedExpIdx]?.company || existingExperience[matchedExpIdx]?.role || "").trim()
      : "";

  return (
    <section ref={sectionRef} className="bg-gradient-to-br from-[#FDF4EF] via-white to-white border border-[#F2D7C9] rounded-2xl p-5 space-y-3 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#B34B22] flex items-center gap-1.5">
            <MessageSquare className="w-4 h-4 text-[#C25E38]" />
            {title}
          </h3>
          <p className="text-[11px] text-stone-600 mt-0.5">{subtitle}</p>
        </div>
        <div className="flex items-center gap-1">
          {messages.length > 0 && (
            <button type="button" onClick={() => resetSession(targetSection)} aria-label="Reset AI coach chat" title="Start a new session" className="p-1.5 rounded-lg text-stone-500 hover:bg-stone-100">
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          )}
          <button type="button" aria-label={isOpen ? "Collapse AI coach" : "Expand AI coach"} onClick={() => setIsOpen((v) => !v)} className="p-1.5 rounded-lg text-stone-500 hover:bg-stone-100">
            {isOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {isOpen && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {targets.map((t) => (
              <button key={t.id} type="button" onClick={() => setTargetSection(t.id)} className={`text-[11px] font-semibold px-3 py-1 rounded-lg border transition-colors ${targetSection === t.id ? "bg-[#C25E38] text-white border-[#C25E38]" : "bg-white text-stone-600 border-stone-200 hover:border-[#C25E38]/50"}`}>
                {t.label}
              </button>
            ))}
          </div>

          {messages.length === 0 && quickPrompts.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {quickPrompts.map((qp, idx) => (
                <button key={idx} type="button" onClick={() => sendPromptText(qp)} className="text-[11px] px-2.5 py-1 rounded-lg bg-white border border-[#F2D7C9] text-stone-700 hover:border-[#C25E38] hover:text-[#B34B22] transition-colors">
                  {qp}
                </button>
              ))}
            </div>
          )}

          {messages.length > 0 && (
            <div className="max-h-64 overflow-y-auto space-y-3 bg-white/80 border border-stone-200 rounded-xl p-3">
              {messages.map((m, idx) => (
                <CoachMessageBubble
                  key={idx}
                  message={m}
                  index={idx}
                  isSending={isSending}
                  onRetry={handleRetryAssistantMessage}
                  onEditMessage={handleEditMessage}
                />
              ))}
              {isSending && (
                <div className="text-[11px] text-[#C25E38] inline-flex items-center gap-1.5 px-2">
                  <RefreshCw className="w-3 h-3 animate-spin" />
                  <span>Analyzing resume & drafting grounded guidance...</span>
                </div>
              )}
            </div>
          )}

          {questions.length > 0 && (
            <div className="space-y-1.5">
              <span className="text-[10px] font-bold uppercase tracking-wider text-stone-500">Suggested Follow-Ups:</span>
              <div className="flex flex-col gap-1.5">
                {questions.map((q, i) => (
                  <button key={i} type="button" onClick={() => setInput((prev) => (prev ? `${prev}\n` : "") + `Re: "${q}" -> `)} className="text-left text-[11px] px-3 py-1.5 rounded-lg bg-white border border-[#F2D7C9] text-stone-700 hover:border-[#C25E38] hover:text-[#B34B22] transition-colors">
                    • {q}
                  </button>
                ))}
              </div>
            </div>
          )}

          <form onSubmit={handleSend} className="space-y-2">
            <textarea rows={2} aria-label={title} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSend(); } }} placeholder={messages.length === 0 ? startPlaceholder : replyPlaceholder} className="w-full bg-white border border-stone-300 rounded-xl p-3 text-xs text-stone-900 placeholder:text-stone-400 focus:outline-none focus:border-[#C25E38] resize-y" />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-rose-600">{error}</span>
              <button type="submit" disabled={isSending || input.trim().length < 2} className="inline-flex items-center gap-1.5 bg-[#C25E38] hover:bg-[#B34B22] text-white font-semibold text-xs px-4 py-1.5 rounded-xl shadow-xs disabled:opacity-50">
                {isSending ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                <span>{messages.length === 0 ? "Ask Co-Pilot" : "Reply"}</span>
              </button>
            </div>
          </form>

          <div ref={draftPreviewRef} id="copilot-draft-preview">
            <CoachDraftPreview draftSummary={liveSummary} liveDraft={liveDraft} suggestedExperience={suggestedExperience} suggestedSkills={suggestedSkills} acceptLabel={acceptLabel} matchedRoleLabel={matchedRoleLabel} onAccept={handleMerge} />
          </div>
        </div>
      )}
    </section>
  );
}
