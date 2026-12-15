import React, { useState } from "react";
import { Sparkles, RefreshCw, Check, X, ChevronDown, ChevronUp } from "lucide-react";

const TARGETS = [
  { id: "experience", label: "Work Experience" },
  { id: "project", label: "Project Block" },
  { id: "summary", label: "Summary Rewrite" },
];

export default function MasterAiIntakeCard({ onSynthesizeNotes, onAcceptDraft }) {
  const [isOpen, setIsOpen] = useState(true);
  const [targetSection, setTargetSection] = useState("experience");
  const [notes, setNotes] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState(null);

  const handleDraft = async () => {
    if (notes.trim().length < 10) {
      setError("Add at least a sentence or two of rough notes.");
      return;
    }
    setIsGenerating(true);
    setError("");
    try {
      const res = await onSynthesizeNotes({ notes: notes.trim(), target_section: targetSection });
      setPreview(res);
    } catch (err) {
      setError(err.message || "Failed to draft from notes.");
    } finally {
      setIsGenerating(false);
    }
  };

  const handleAccept = () => {
    if (!preview) return;
    onAcceptDraft(preview);
    setPreview(null);
    setNotes("");
  };

  return (
    <section className="bg-gradient-to-br from-[#FDF4EF] via-white to-white border border-[#F2D7C9] rounded-2xl p-5 space-y-3 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#B34B22] flex items-center gap-1.5">
            <Sparkles className="w-4 h-4 text-[#C25E38]" />
            AI Quick-Update from Rough Notes
          </h3>
          <p className="text-[11px] text-stone-600 mt-0.5">
            Paste messy notes about recent work, promotions, or side projects—CLIFF structures them into quantified bullets and skills.
          </p>
        </div>
        <button
          type="button"
          aria-label={isOpen ? "Collapse AI intake" : "Expand AI intake"}
          onClick={() => setIsOpen((v) => !v)}
          className="p-1.5 rounded-lg text-stone-500 hover:bg-stone-100"
        >
          {isOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </button>
      </div>

      {isOpen && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {TARGETS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setTargetSection(t.id);
                  setPreview(null);
                }}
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

          <textarea
            rows={3}
            aria-label="Rough career notes for AI resume update"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g. Senior Backend Eng at Stripe (2024-Present): migrated billing webhooks to Kafka + Go, cut p99 latency by 42%, mentored 3 engineers..."
            className="w-full bg-white border border-stone-300 rounded-xl p-3 text-xs text-stone-900 placeholder:text-stone-400 focus:outline-none focus:border-[#C25E38] resize-y"
          />

          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-rose-600">{error}</span>
            <button
              type="button"
              disabled={isGenerating || notes.trim().length < 10}
              onClick={handleDraft}
              className="inline-flex items-center gap-1.5 bg-[#C25E38] hover:bg-[#B34B22] text-white font-semibold text-xs px-4 py-2 rounded-xl shadow-xs disabled:opacity-50"
            >
              {isGenerating ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
              <span>{isGenerating ? "Drafting..." : "Draft with AI"}</span>
            </button>
          </div>

          {preview && (
            <div className="bg-white border border-[#C3D9CB] rounded-xl p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#2C6E49]">
                  Preview Draft — {preview.rationale}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleAccept}
                    className="inline-flex items-center gap-1 text-[11px] font-bold px-3 py-1 rounded-lg bg-[#2C6E49] text-white hover:bg-[#23583a]"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Merge into Master</span>
                  </button>
                  <button
                    type="button"
                    aria-label="Discard AI draft"
                    onClick={() => setPreview(null)}
                    className="p-1 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-100"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {preview.target_section === "summary" ? (
                <p className="text-xs text-stone-800 leading-relaxed">{preview.draft_summary}</p>
              ) : (
                <div className="space-y-1.5 text-xs text-stone-800">
                  <div className="font-bold text-stone-900">
                    {preview.draft_block?.role || preview.draft_block?.name}
                    {preview.draft_block?.company ? ` @ ${preview.draft_block.company}` : ""}
                  </div>
                  <ul className="space-y-1 pl-3 list-disc text-[11px] text-stone-700">
                    {(preview.draft_block?.bullets || []).map((b, i) => (
                      <li key={i}>{b}</li>
                    ))}
                  </ul>
                </div>
              )}

              {preview.suggested_skills?.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-1">
                  <span className="text-[10px] font-semibold text-stone-500 mr-1">Skills to merge:</span>
                  {preview.suggested_skills.map((s, i) => (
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
