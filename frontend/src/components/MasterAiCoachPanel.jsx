import React, { useState } from "react";
import { Sparkles, Send, RefreshCw, Check, RotateCcw, ChevronDown, ChevronUp, MessageSquare } from "lucide-react";

const TARGETS = [
  { id: "experience", label: "Work Experience" },
  { id: "project", label: "Project Block" },
  { id: "summary", label: "Summary Rewrite" },
];

const COACH_STORAGE_KEY = "cliff.masterCoachSession.v1";

function loadCoachSession() {
  try {
    const raw = window.localStorage.getItem(COACH_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export default function MasterAiCoachPanel({ onCoachTurn, onAcceptDraft }) {
  const initial = loadCoachSession();
  const [isOpen, setIsOpen] = useState(true);
  const [targetSection, setTargetSection] = useState(initial?.targetSection || "experience");
  const [messages, setMessages] = useState(initial?.messages || []);
  const [input, setInput] = useState("");
  const [liveDraft, setLiveDraft] = useState(initial?.liveDraft || null);
  const [liveSummary, setLiveSummary] = useState(initial?.liveSummary || "");
  const [suggestedSkills, setSuggestedSkills] = useState(initial?.suggestedSkills || []);
  const [questions, setQuestions] = useState(initial?.questions || []);
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState("");

  const persistSession = (patch) => {
    try {
      window.localStorage.setItem(COACH_STORAGE_KEY, JSON.stringify(patch));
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
    setSuggestedSkills([]);
    setQuestions([]);
    setError("");
    try {
      window.localStorage.removeItem(COACH_STORAGE_KEY);
    } catch {
      // Ignore
    }
  };

  const handleSend = async (e) => {
    if (e) e.preventDefault();
    const trimmed = input.trim();
    if (trimmed.length < 2 || isSending) return;
    const nextMessages = [...messages, { role: "user", content: trimmed }];
    setMessages(nextMessages);
    setInput("");
    setError("");
    setIsSending(true);
    try {
      const res = await onCoachTurn({
        messages: nextMessages,
        target_section: targetSection,
        current_draft: liveDraft,
      });
      const updatedMsgs = [...nextMessages, { role: "assistant", content: res.assistant_message }];
      setMessages(updatedMsgs);
      setLiveDraft(res.updated_draft || null);
      setLiveSummary(res.draft_summary || "");
      setSuggestedSkills(res.suggested_skills || []);
      setQuestions(res.follow_up_questions || []);
      persistSession({
        targetSection,
        messages: updatedMsgs,
        liveDraft: res.updated_draft || null,
        liveSummary: res.draft_summary || "",
        suggestedSkills: res.suggested_skills || [],
        questions: res.follow_up_questions || [],
      });
    } catch (err) {
      setError(err.message || "Coach request failed.");
    } finally {
      setIsSending(false);
    }
  };

  const handleMerge = () => {
    onAcceptDraft({
      target_section: targetSection,
      draft_block: liveDraft,
      draft_summary: liveSummary,
      suggested_skills: suggestedSkills,
    });
    resetSession(targetSection);
  };

  const hasDraft = Boolean((targetSection === "summary" && liveSummary) || (targetSection !== "summary" && liveDraft));

  return (
    <section className="bg-gradient-to-br from-[#FDF4EF] via-white to-white border border-[#F2D7C9] rounded-2xl p-5 space-y-3 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#B34B22] flex items-center gap-1.5">
            <MessageSquare className="w-4 h-4 text-[#C25E38]" />
            AI Resume Coach (Interactive Interview)
          </h3>
          <p className="text-[11px] text-stone-600 mt-0.5">
            Describe a recent role or project. CLIFF matches your existing resume style, splits it into crisp bullets, and asks follow-up questions to pull out impact & metrics.
          </p>
        </div>
        <div className="flex items-center gap-1">
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => resetSession(targetSection)}
              aria-label="Reset AI coach chat"
              title="Start a new coaching session"
              className="p-1.5 rounded-lg text-stone-500 hover:bg-stone-100"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            aria-label={isOpen ? "Collapse AI coach" : "Expand AI coach"}
            onClick={() => setIsOpen((v) => !v)}
            className="p-1.5 rounded-lg text-stone-500 hover:bg-stone-100"
          >
            {isOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {isOpen && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {TARGETS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => resetSession(t.id)}
                className={`text-[11px] font-semibold px-3 py-1 rounded-lg border transition-colors ${
                  targetSection === t.id
                    ? "bg-[#C25E38] text-white border-[#C25E38]"
                    : "bg-white text-stone-600 border-stone-200 hover:border-[#C25E38]/50"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {messages.length > 0 && (
            <div className="max-h-56 overflow-y-auto space-y-2 bg-white/80 border border-stone-200 rounded-xl p-3">
              {messages.map((m, idx) => (
                <div key={idx} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                  <div
                    className={`max-w-[88%] rounded-xl px-3 py-2 text-xs leading-relaxed ${
                      m.role === "user"
                        ? "bg-[#C25E38] text-white"
                        : "bg-[#FAF8F5] text-stone-800 border border-stone-200"
                    }`}
                  >
                    {m.content}
                  </div>
                </div>
              ))}
              {isSending && (
                <div className="text-[11px] text-[#C25E38] inline-flex items-center gap-1.5 px-2">
                  <RefreshCw className="w-3 h-3 animate-spin" />
                  <span>Matching your resume style & drafting follow-up questions...</span>
                </div>
              )}
            </div>
          )}

          {questions.length > 0 && (
            <div className="space-y-1.5">
              <span className="text-[10px] font-bold uppercase tracking-wider text-stone-500">
                Coach Follow-Up Questions (click to answer):
              </span>
              <div className="flex flex-col gap-1.5">
                {questions.map((q, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => setInput((prev) => (prev ? `${prev}\n` : "") + `Re: "${q}" -> `)}
                    className="text-left text-[11px] px-3 py-1.5 rounded-lg bg-white border border-[#F2D7C9] text-stone-700 hover:border-[#C25E38] hover:text-[#B34B22] transition-colors"
                  >
                    • {q}
                  </button>
                ))}
              </div>
            </div>
          )}

          <form onSubmit={handleSend} className="space-y-2">
            <textarea
              rows={2}
              aria-label="Message AI Resume Coach"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder={
                messages.length === 0
                  ? "Tell me about your recent role or project (Shift+Enter for new line)..."
                  : "Reply with metrics, dates, team size, or stack details..."
              }
              className="w-full bg-white border border-stone-300 rounded-xl p-3 text-xs text-stone-900 placeholder:text-stone-400 focus:outline-none focus:border-[#C25E38] resize-y"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-rose-600">{error}</span>
              <button
                type="submit"
                disabled={isSending || input.trim().length < 2}
                className="inline-flex items-center gap-1.5 bg-[#C25E38] hover:bg-[#B34B22] text-white font-semibold text-xs px-4 py-1.5 rounded-xl shadow-xs disabled:opacity-50"
              >
                {isSending ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                <span>{messages.length === 0 ? "Start Coaching" : "Reply"}</span>
              </button>
            </div>
          </form>

          {hasDraft && (
            <div className="bg-white border border-[#C3D9CB] rounded-xl p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#2C6E49] flex items-center gap-1">
                  <Sparkles className="w-3.5 h-3.5" />
                  Live Style-Matched Draft
                </span>
                <button
                  type="button"
                  onClick={handleMerge}
                  className="inline-flex items-center gap-1 text-[11px] font-bold px-3 py-1 rounded-lg bg-[#2C6E49] text-white hover:bg-[#23583a]"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Merge into Master</span>
                </button>
              </div>
              {targetSection === "summary" ? (
                <p className="text-xs text-stone-800 leading-relaxed">{liveSummary}</p>
              ) : (
                <div className="space-y-1.5 text-xs">
                  <div className="font-bold text-stone-900">
                    {liveDraft?.role || liveDraft?.name}
                    {liveDraft?.company ? ` @ ${liveDraft.company}` : ""}
                    {liveDraft?.start_date || liveDraft?.end_date
                      ? ` (${[liveDraft.start_date, liveDraft.end_date].filter(Boolean).join(" – ")})`
                      : ""}
                  </div>
                  <ul className="space-y-1 pl-4 list-disc text-[11px] text-stone-700 leading-relaxed">
                    {(liveDraft?.bullets || []).map((b, i) => (
                      <li key={i}>{b}</li>
                    ))}
                  </ul>
                </div>
              )}
              {suggestedSkills.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-1">
                  {suggestedSkills.map((s, i) => (
                    <span key={i} className="text-[10px] bg-[#F0F5F2] text-[#2C6E49] border border-[#C3D9CB] px-2 py-0.5 rounded-md">
                      +{s}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
