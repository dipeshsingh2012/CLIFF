import React, { useState, useEffect, useRef } from "react";
import { Send, RefreshCw, RotateCcw, ChevronDown, ChevronUp, MessageSquare, X, CheckCircle2 } from "lucide-react";
import CoachDraftPreview from "./CoachDraftPreview";
import CoachMessageBubble from "./CoachMessageBubble";
import { findMatchingExperienceIndex } from "../utils/masterResumeMerge";
import { pickRicherThread } from "../utils/copilotThreads";

const DEFAULT_TARGETS = [
  { id: "experience", label: "Work Experience" },
  { id: "project", label: "Project Block" },
  { id: "summary", label: "Summary Rewrite" },
];

const DEFAULT_STORAGE_KEY = "cliff.masterCoachSession.v1";

function generateMessageId(role = "msg") {
  const prefix = role === "user" ? "u" : "a";
  try {
    if (typeof crypto !== "undefined" && crypto.randomUUID) {
      return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
    }
  } catch {
    // Fallback below
  }
  return `${prefix}_${Math.random().toString(16).slice(2, 10)}`;
}

function ensureMessageIds(list) {
  return (Array.isArray(list) ? list : []).map((m) =>
    m && !m.id ? { ...m, id: generateMessageId(m.role) } : m
  );
}

function loadCoachSession(key) {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.messages)) {
      const normalized = ensureMessageIds(parsed.messages);
      if (normalized.some((m, i) => m !== parsed.messages[i])) {
        parsed.messages = normalized;
        window.localStorage.setItem(key, JSON.stringify(parsed));
      }
    }
    return parsed;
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
  onTurnComplete = null,
  existingExperience = [],
  existingSummary = "",
  existingSkills = [],
  minimal = false,
  onClose = null,
  enableModeToggle = false,
  defaultMode = "draft",
  initialSession = null,
  onSessionChange = null,
}) {
  const initial = pickRicherThread(loadCoachSession(storageKey), initialSession);
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [targetSection, setTargetSection] = useState(initial?.targetSection || defaultTarget);
  const [copilotMode, setCopilotMode] = useState(defaultMode);
  const [messages, setMessages] = useState(initial?.messages || []);
  const [input, setInput] = useState("");
  const [liveDraft, setLiveDraft] = useState(initial?.liveDraft || null);
  const [liveSummary, setLiveSummary] = useState(initial?.liveSummary || "");
  const [suggestedExperience, setSuggestedExperience] = useState(initial?.suggestedExperience || []);
  const [suggestedSkills, setSuggestedSkills] = useState(initial?.suggestedSkills || []);
  const [skillsToRemove, setSkillsToRemove] = useState(initial?.skillsToRemove || []);
  const [questions, setQuestions] = useState(initial?.questions || []);
  const [isSending, setIsSending] = useState(false);
  const [isAccepting, setIsAccepting] = useState(false);
  const [savedFeedback, setSavedFeedback] = useState("");
  const [error, setError] = useState("");
  const sectionRef = useRef(null);
  const draftPreviewRef = useRef(null);
  const chatEndRef = useRef(null);
  const inputRef = useRef(null);

  const hasPendingDraft = Boolean(
    liveDraft ||
    liveSummary ||
    (Array.isArray(suggestedExperience) && suggestedExperience.length > 0) ||
    (Array.isArray(suggestedSkills) && suggestedSkills.length > 0) ||
    (Array.isArray(skillsToRemove) && skillsToRemove.length > 0)
  );

  useEffect(() => {
    if (onPendingDraftChange) onPendingDraftChange(hasPendingDraft);
  }, [hasPendingDraft, onPendingDraftChange]);

  useEffect(() => {
    if (isSending || error) {
      chatEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [isSending, error, messages.length]);

  useEffect(() => {
    const saved = pickRicherThread(loadCoachSession(storageKey), initialSession);
    setTargetSection(saved?.targetSection || defaultTarget);
    setMessages(ensureMessageIds(saved?.messages || []));
    setLiveDraft(saved?.liveDraft || null);
    setLiveSummary(saved?.liveSummary || "");
    setSuggestedExperience(saved?.suggestedExperience || []);
    setSuggestedSkills(saved?.suggestedSkills || []);
    setSkillsToRemove(saved?.skillsToRemove || []);
    setQuestions(saved?.questions || []);
    setInput("");
    setSavedFeedback("");
    setError("");
  }, [storageKey, defaultTarget, initialSession]);

  const persistSession = (patch) => {
    const stamped = { ...patch, updated_at: new Date().toISOString() };
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(stamped));
    } catch {
      // Ignore storage quota errors
    }
    if (onSessionChange) onSessionChange(stamped);
  };

  const resetSession = (nextTarget = targetSection) => {
    setTargetSection(nextTarget);
    setMessages([]);
    setInput("");
    setLiveDraft(null);
    setLiveSummary("");
    setSuggestedExperience([]);
    setSuggestedSkills([]);
    setSkillsToRemove([]);
    setQuestions([]);
    setSavedFeedback("");
    setError("");
    try {
      window.localStorage.removeItem(storageKey);
    } catch {
      // Ignore
    }
    if (onSessionChange) onSessionChange({ reset: true });
  };

  const runCoachRequest = async (historyMessages, overrideTarget = targetSection, overrideMode = copilotMode) => {
    setError("");
    setIsSending(true);
    const t0 = performance.now();
    try {
      const validTargets = new Set((targets || []).map((t) => t.id));
      const safeTarget = validTargets.has(overrideTarget) ? overrideTarget : defaultTarget;
      const apiMessages = historyMessages
        .filter((m) => m && String(m.content || "").trim())
        .map((m) => ({
          role: m.role === "assistant" ? "assistant" : "user",
          content: String(m.content).trim(),
        }));
      const res = await onCoachTurn({
        messages: apiMessages,
        target_section: safeTarget,
        mode: overrideMode,
        current_draft: liveDraft,
      });
      const nextSummary = res.draft_summary || res.suggested_summary || "";
      const nextDraft = res.updated_draft || null;
      const nextExperience = Array.isArray(res.suggested_experience) ? res.suggested_experience : [];
      const nextSkills = res.suggested_skills || [];
      const nextRemovals = Array.isArray(res.skills_to_remove) ? res.skills_to_remove : [];
      const nextQuestions = res.follow_up_questions || [];
      const elapsedMs =
        typeof res.duration_ms === "number" ? res.duration_ms : Math.round(performance.now() - t0);
      const assistantMsg = {
        id: generateMessageId("assistant"),
        role: "assistant",
        content: res.assistant_message,
        created_at: new Date().toISOString(),
        model_name: res.model_name || "",
        trace_id: res.trace_id || "",
        duration_ms: elapsedMs,
        token_usage: res.token_usage || null,
      };
      const updatedMsgs = [...historyMessages, assistantMsg];
      setMessages(updatedMsgs);
      setLiveDraft(nextDraft);
      setLiveSummary(nextSummary);
      setSuggestedExperience(nextExperience);
      setSuggestedSkills(nextSkills);
      setSkillsToRemove(nextRemovals);
      setQuestions(nextQuestions);
      persistSession({
        targetSection: overrideTarget,
        messages: updatedMsgs,
        liveDraft: nextDraft,
        liveSummary: nextSummary,
        suggestedExperience: nextExperience,
        suggestedSkills: nextSkills,
        skillsToRemove: nextRemovals,
        questions: nextQuestions,
      });
      const producedDraft = Boolean(
        nextSummary || nextDraft || nextExperience.length > 0 || nextSkills.length > 0 || nextRemovals.length > 0
      );
      if (onTurnComplete) onTurnComplete({ hasDraft: producedDraft, error: null });
      if (producedDraft) {
        window.setTimeout(() => {
          draftPreviewRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
        }, 80);
      }
    } catch (err) {
      const msg = err.message || "Coach request failed.";
      setError(msg);
      if (onTurnComplete) onTurnComplete({ hasDraft: false, error: msg });
    } finally {
      setIsSending(false);
    }
  };

  const sendPromptText = async (rawText, overrideTarget = targetSection, overrideMode = copilotMode) => {
    const trimmed = String(rawText || "").trim();
    if (trimmed.length < 2 || isSending) return;
    setSavedFeedback("");
    const nextMessages = [
      ...messages,
      { id: generateMessageId("user"), role: "user", content: trimmed, created_at: new Date().toISOString() },
    ];
    setMessages(nextMessages);
    setInput("");
    await runCoachRequest(nextMessages, overrideTarget, overrideMode);
  };

  const handleRetryMessage = async (msgIdx, isUserMsg = false) => {
    if (isSending) return;
    const rawPrefix = isUserMsg ? messages.slice(0, msgIdx + 1) : messages.slice(0, msgIdx);
    if (!rawPrefix.some((m) => m.role === "user")) return;
    const lastIdx = rawPrefix.length - 1;
    const prefix = rawPrefix.map((m, i) =>
      i === lastIdx && m.role === "user" ? { ...m, created_at: new Date().toISOString() } : m
    );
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
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 72), 420)}px`;
  }, [input, isOpen]);

  useEffect(() => {
    if (!externalPrompt?.text || isSending) return;
    setIsOpen(true);
    const nextTarget = externalPrompt.target || targetSection;
    setTargetSection(nextTarget);
    if (externalPrompt.autoSend) {
      if (sectionRef.current) {
        sectionRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
      sendPromptText(externalPrompt.text, nextTarget);
    } else {
      const shouldPrefill = !(externalPrompt.onlyIfEmpty && messages.length > 0);
      if (shouldPrefill) {
        setInput(externalPrompt.text);
      }
      window.setTimeout(() => {
        const el = inputRef.current;
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          el.focus();
          const len = el.value.length;
          el.setSelectionRange(len, len);
        } else if (sectionRef.current) {
          sectionRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      }, 60);
    }
    if (onConsumeExternalPrompt) onConsumeExternalPrompt();
  }, [externalPrompt, isSending]);

  const handleSend = (e) => {
    if (e) e.preventDefault();
    sendPromptText(input);
  };

  const handleDiscussDiffItem = (quoteText) => {
    if (!quoteText) return;
    setSavedFeedback("");
    setInput((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${quoteText}` : quoteText));
    window.setTimeout(() => {
      const el = inputRef.current;
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    }, 40);
  };

  const handleMerge = async () => {
    if (isAccepting) return;
    setIsAccepting(true);
    setError("");
    try {
      const resultMsg = await onAcceptDraft({
        target_section: targetSection,
        draft_block: liveDraft,
        draft_summary: liveSummary,
        suggested_experience: suggestedExperience,
        suggested_skills: suggestedSkills,
        skills_to_remove: skillsToRemove,
      });
      setLiveDraft(null);
      setLiveSummary("");
      setSuggestedExperience([]);
      setSuggestedSkills([]);
      setSkillsToRemove([]);
      persistSession({
        targetSection,
        messages,
        liveDraft: null,
        liveSummary: "",
        suggestedExperience: [],
        suggestedSkills: [],
        skillsToRemove: [],
        questions,
      });
      setSavedFeedback(
        typeof resultMsg === "string" && resultMsg.trim()
          ? resultMsg
          : "Saved to tailored resume!"
      );
    } catch (err) {
      setError(err?.message || "Failed to save draft.");
    } finally {
      setIsAccepting(false);
    }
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
    <section
      ref={sectionRef}
      className={
        minimal
          ? "bg-white border border-stone-200 rounded-xl p-3 space-y-2.5"
          : "bg-gradient-to-br from-[#FDF4EF] via-white to-white border border-[#F2D7C9] rounded-2xl p-5 space-y-3 shadow-xs"
      }
    >
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#B34B22] flex items-center gap-1.5">
            <MessageSquare className="w-3.5 h-3.5 text-[#C25E38]" />
            {title}
          </h3>
          {!minimal && subtitle && (
            <p className="text-[11px] text-stone-600 mt-0.5">{subtitle}</p>
          )}
        </div>
        <div className="flex items-center gap-1">
          {messages.length > 0 && (
            <button type="button" onClick={() => resetSession(targetSection)} aria-label="Reset AI coach chat" title="Start a new session" className="p-1.5 rounded-lg text-stone-500 hover:bg-stone-100">
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          )}
          {minimal && onClose ? (
            <button type="button" onClick={onClose} aria-label="Close Co-Pilot" title="Close" className="p-1 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-100">
              <X className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button type="button" aria-label={isOpen ? "Collapse AI coach" : "Expand AI coach"} onClick={() => setIsOpen((v) => !v)} className="p-1.5 rounded-lg text-stone-500 hover:bg-stone-100">
              {isOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
          )}
        </div>
      </div>

      {(minimal || isOpen) && (
        <div className="space-y-2.5">
          {!minimal && targets.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {targets.map((t) => (
                <button key={t.id} type="button" onClick={() => setTargetSection(t.id)} className={`text-[11px] font-semibold px-3 py-1 rounded-lg border transition-colors ${targetSection === t.id ? "bg-[#C25E38] text-white border-[#C25E38]" : "bg-white text-stone-600 border-stone-200 hover:border-[#C25E38]/50"}`}>
                  {t.label}
                </button>
              ))}
            </div>
          )}

          {!minimal && messages.length === 0 && quickPrompts.length > 0 && (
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
                  onRetry={handleRetryMessage}
                  onEditMessage={handleEditMessage}
                />
              ))}
              {isSending && (
                <div className="text-[11px] text-[#C25E38] inline-flex items-center gap-1.5 px-2">
                  <RefreshCw className="w-3 h-3 animate-spin" />
                  <span>Analyzing resume & drafting grounded guidance...</span>
                </div>
              )}
              {error && !isSending && (
                <div className="flex items-center justify-between gap-2 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2 text-[11px] text-rose-700">
                  <span className="break-words">{error}</span>
                  <button
                    type="button"
                    onClick={() => {
                      const lastUserIdx = [...messages].map((m) => m.role).lastIndexOf("user");
                      if (lastUserIdx !== -1) handleRetryMessage(lastUserIdx, true);
                    }}
                    className="shrink-0 inline-flex items-center gap-1 font-semibold px-2 py-1 rounded-md bg-white border border-rose-200 hover:bg-rose-100 text-rose-700"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Retry</span>
                  </button>
                </div>
              )}
              <div ref={chatEndRef} />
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
            <textarea ref={inputRef} rows={2} aria-label={title} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSend(); } }} placeholder={messages.length === 0 ? startPlaceholder : replyPlaceholder} className="w-full bg-white border border-stone-300 rounded-xl p-3 text-xs leading-5 text-stone-900 placeholder:text-stone-400 focus:outline-none focus:border-[#C25E38] resize-y overflow-y-auto max-h-[420px]" />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {enableModeToggle && (
                  <div className="inline-flex bg-stone-100 p-0.5 rounded-lg border border-stone-200 text-[11px] font-semibold">
                    <button
                      type="button"
                      onClick={() => setCopilotMode("discuss")}
                      title="Lightweight Q&A & brainstorming (no resume payload)"
                      className={`px-2.5 py-0.5 rounded-md transition-colors ${
                        copilotMode === "discuss" ? "bg-white text-stone-900 shadow-xs" : "text-stone-500 hover:text-stone-800"
                      }`}
                    >
                      Discuss
                    </button>
                    <button
                      type="button"
                      onClick={() => setCopilotMode("draft")}
                      title="Full-resume delta drafting"
                      className={`px-2.5 py-0.5 rounded-md transition-colors ${
                        copilotMode === "draft" ? "bg-[#2C6E49] text-white shadow-xs" : "text-stone-500 hover:text-stone-800"
                      }`}
                    >
                      Draft Resume
                    </button>
                  </div>
                )}
                {error && <span className="text-[11px] text-rose-600">{error}</span>}
              </div>
              <div className="flex items-center gap-2">
                {enableModeToggle && copilotMode === "discuss" && messages.length > 0 && (
                  <button
                    type="button"
                    disabled={isSending}
                    onClick={() => {
                      setCopilotMode("draft");
                      sendPromptText(
                        "Based on our discussion above, draft the grounded resume bullet and skill update now.",
                        targetSection,
                        "draft"
                      );
                    }}
                    className="inline-flex items-center gap-1 bg-[#2C6E49] hover:bg-[#23583A] text-white font-semibold text-xs px-3 py-1.5 rounded-xl shadow-xs disabled:opacity-50"
                  >
                    <span>Draft from Discussion</span>
                  </button>
                )}
                <button type="submit" disabled={isSending || input.trim().length < 2} className="inline-flex items-center gap-1.5 bg-[#C25E38] hover:bg-[#B34B22] text-white font-semibold text-xs px-4 py-1.5 rounded-xl shadow-xs disabled:opacity-50">
                  {isSending ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  <span>
                    {enableModeToggle && copilotMode === "discuss"
                      ? "Ask"
                      : messages.length === 0
                        ? "Ask Co-Pilot"
                        : "Reply"}
                  </span>
                </button>
              </div>
            </div>
          </form>

          {savedFeedback && (
            <div className="flex items-center gap-2 text-xs font-semibold text-[#2C6E49] bg-[#EFF6F1] border border-[#C3D9CB] rounded-xl px-3 py-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-[#2C6E49]" />
              <span>{savedFeedback}</span>
            </div>
          )}

          <div ref={draftPreviewRef} id="copilot-draft-preview">
            <CoachDraftPreview
              draftSummary={liveSummary}
              existingSummary={existingSummary}
              liveDraft={liveDraft}
              suggestedExperience={suggestedExperience}
              existingExperience={existingExperience}
              suggestedSkills={suggestedSkills}
              skillsToRemove={skillsToRemove}
              existingSkills={existingSkills}
              acceptLabel={isAccepting ? "Saving..." : acceptLabel}
              matchedRoleLabel={matchedRoleLabel}
              onAccept={handleMerge}
              onDiscussChange={handleDiscussDiffItem}
            />
          </div>
        </div>
      )}
    </section>
  );
}
