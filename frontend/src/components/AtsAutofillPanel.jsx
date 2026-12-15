import React, { useState, useEffect } from "react";
import { ShieldCheck, Save, Check, RefreshCw, FileText, Copy, ChevronDown, ChevronUp } from "lucide-react";
import { getUserProfile, updateUserProfile } from "../api";

const STANDARD_FIELDS = [
  { key: "work_authorization", label: "Work Authorization", type: "input", placeholder: "Authorized to work without sponsorship." },
  { key: "requires_sponsorship", label: "Requires Sponsorship?", type: "input", placeholder: "No" },
  { key: "notice_period", label: "Notice Period / Start Date", type: "input", placeholder: "2 weeks" },
  { key: "expected_salary", label: "Target Compensation", type: "input", placeholder: "$180,000 - $210,000 USD" },
  { key: "preferred_location", label: "Preferred Work Location", type: "input", placeholder: "Remote or Hybrid" },
  { key: "why_us", label: '"Why This Company?" Default Pitch', type: "textarea", placeholder: "Core value proposition for ATS screening questions..." },
];

export default function AtsAutofillPanel({ onProfileUpdated }) {
  const [profile, setProfile] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [showRawText, setShowRawText] = useState(false);
  const [copiedRaw, setCopiedRaw] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const data = await getUserProfile();
        if (!cancelled) setProfile(data);
      } catch (err) {
        if (!cancelled) setErrorMsg(err.message || "Failed to load ATS settings.");
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSave = async () => {
    if (!profile) return;
    setIsSaving(true);
    setErrorMsg("");
    try {
      const updated = await updateUserProfile({
        standard_answers: profile.standard_answers || {},
        master_resume_text: profile.master_resume_text || "",
      });
      setProfile(updated);
      setSaveSuccess(true);
      if (onProfileUpdated) onProfileUpdated();
      setTimeout(() => setSaveSuccess(false), 3000);
    } catch (err) {
      setErrorMsg(err.message || "Failed to save ATS settings.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleAnswerChange = (key, value) => {
    setProfile((prev) => ({
      ...prev,
      standard_answers: { ...(prev?.standard_answers || {}), [key]: value },
    }));
    setSaveSuccess(false);
  };

  if (isLoading || !profile) {
    return (
      <div className="bg-white border border-stone-200 rounded-2xl p-10 text-center text-xs text-stone-500 shadow-xs">
        <RefreshCw className="w-5 h-5 text-[#C25E38] mx-auto mb-2 animate-spin" />
        Loading ATS Autofill preferences...
      </div>
    );
  }

  const answers = profile.standard_answers || {};
  const rawText = profile.master_resume_text || "";

  return (
    <div className="max-w-4xl space-y-5">
      <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-stone-900 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[#2C6E49]" />
              Standard ATS Form Answers (Chrome Extension Autofill)
            </h2>
            <p className="text-xs text-stone-500 mt-0.5">
              Injected into Greenhouse, Lever, Ashby, and Workday application forms alongside your structured Master Resume.
            </p>
          </div>
          <button
            type="button"
            disabled={isSaving}
            onClick={handleSave}
            className={`inline-flex items-center gap-1.5 text-xs font-bold px-4 py-2 rounded-xl text-white shadow-xs transition-all active:scale-95 ${
              saveSuccess ? "bg-[#2C6E49] hover:bg-[#23583a]" : "bg-[#C25E38] hover:bg-[#B34B22]"
            }`}
          >
            {saveSuccess ? <Check className="w-4 h-4 stroke-[3]" /> : <Save className="w-4 h-4" />}
            <span>{saveSuccess ? "Saved!" : isSaving ? "Saving..." : "Save ATS Settings"}</span>
          </button>
        </div>

        {errorMsg && (
          <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
            {errorMsg}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          {STANDARD_FIELDS.map((field) => (
            <div key={field.key} className={field.type === "textarea" ? "sm:col-span-2" : ""}>
              <label htmlFor={`ats-${field.key}`} className="text-stone-700 block mb-1 font-medium">
                {field.label}
              </label>
              {field.type === "textarea" ? (
                <textarea
                  id={`ats-${field.key}`}
                  rows={3}
                  value={answers[field.key] || ""}
                  onChange={(e) => handleAnswerChange(field.key, e.target.value)}
                  placeholder={field.placeholder}
                  className="w-full bg-[#FAF8F5] border border-stone-300 rounded-xl p-2.5 text-stone-900 focus:outline-none focus:border-[#C25E38] focus:bg-white resize-y"
                />
              ) : (
                <input
                  id={`ats-${field.key}`}
                  type="text"
                  value={answers[field.key] || ""}
                  onChange={(e) => handleAnswerChange(field.key, e.target.value)}
                  placeholder={field.placeholder}
                  className="w-full bg-[#FAF8F5] border border-stone-300 rounded-lg px-3 py-2 text-stone-900 focus:outline-none focus:border-[#C25E38] focus:bg-white"
                />
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Collapsible Advanced Raw ATS Plain-Text View */}
      <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-3 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setShowRawText((v) => !v)}
            className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-stone-700 hover:text-[#C25E38]"
          >
            <FileText className="w-4 h-4 text-[#C25E38]" />
            <span>Synced Plain-Text Master Resume ({rawText.length.toLocaleString()} chars)</span>
            {showRawText ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
          {showRawText && (
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(rawText);
                setCopiedRaw(true);
                setTimeout(() => setCopiedRaw(false), 2000);
              }}
              className="text-xs inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-stone-100 hover:bg-stone-200 text-stone-700 border border-stone-200"
            >
              {copiedRaw ? <Check className="w-3.5 h-3.5 text-[#2C6E49]" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedRaw ? "Copied" : "Copy Plain Text"}</span>
            </button>
          )}
        </div>

        {showRawText && (
          <div className="space-y-2">
            <p className="text-[11px] text-stone-500">
              Automatically synthesized whenever you save in the Resume Builder tab. Used as fallback context by AI tailoring.
            </p>
            <textarea
              aria-label="Raw plain-text master resume"
              rows={12}
              value={rawText}
              onChange={(e) => {
                setProfile((prev) => ({ ...prev, master_resume_text: e.target.value }));
                setSaveSuccess(false);
              }}
              className="w-full font-mono text-[11px] bg-[#FAF8F5] border border-stone-300 rounded-xl p-3 text-stone-800 leading-relaxed focus:outline-none focus:border-[#C25E38] focus:bg-white"
            />
          </div>
        )}
      </div>
    </div>
  );
}
