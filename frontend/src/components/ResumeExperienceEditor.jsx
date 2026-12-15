import React, { useState } from "react";
import { FileText, Copy, Check, Wand2, Plus, Trash2, GitCompare, RefreshCw } from "lucide-react";
import MetricHighlightText from "./MetricHighlightText";
import { splitMetricPlaceholders } from "../types/resume";

const REFINE_PRESETS = [
  { id: "shorten", label: "Shorten" },
  { id: "quantify", label: "STAR / Impact" },
  { id: "ats_keywords", label: "ATS Keywords" },
  { id: "leadership", label: "Leadership" },
];

export default function ResumeExperienceEditor({
  experiences = [],
  onChangeExperiences,
  onRefineBullet,
  refiningKey = null,
  onCopyAll,
  isCopiedAll = false,
}) {
  const [showDiff, setShowDiff] = useState(false);
  const [openRefineKey, setOpenRefineKey] = useState(null);
  const [customInstruction, setCustomInstruction] = useState("");

  const handleBulletChange = (expIdx, bIdx, value) => {
    const next = experiences.map((exp, i) => {
      if (i !== expIdx) return exp;
      const bullets = [...(exp.bullets || [])];
      bullets[bIdx] = value;
      return { ...exp, bullets };
    });
    onChangeExperiences(next);
  };

  const handleAddBullet = (expIdx) => {
    const next = experiences.map((exp, i) =>
      i === expIdx ? { ...exp, bullets: [...(exp.bullets || []), ""] } : exp
    );
    onChangeExperiences(next);
  };

  const handleDeleteBullet = (expIdx, bIdx) => {
    const next = experiences.map((exp, i) => {
      if (i !== expIdx) return exp;
      return { ...exp, bullets: (exp.bullets || []).filter((_, j) => j !== bIdx) };
    });
    onChangeExperiences(next);
  };

  const triggerRefine = async (expIdx, bIdx, instruction) => {
    if (!instruction.trim()) return;
    await onRefineBullet(expIdx, bIdx, instruction.trim());
    setCustomInstruction("");
    setOpenRefineKey(null);
  };

  return (
    <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-5 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-bold uppercase tracking-wider text-[#C25E38] flex items-center gap-1.5">
          <FileText className="w-3.5 h-3.5" />
          Role-Targeted Experience (Editable)
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowDiff((v) => !v)}
            className={`text-xs flex items-center space-x-1 px-2.5 py-1 rounded-md border transition-colors ${
              showDiff
                ? "bg-stone-900 text-white border-stone-900"
                : "bg-stone-100 text-stone-700 hover:bg-stone-200 border-stone-200"
            }`}
          >
            <GitCompare className="w-3.5 h-3.5" />
            <span>{showDiff ? "Hide Original Diff" : "Compare Original"}</span>
          </button>
          <button
            type="button"
            onClick={onCopyAll}
            className="text-xs flex items-center space-x-1 text-stone-600 hover:text-stone-900 bg-stone-100 hover:bg-stone-200 border border-stone-200 px-2.5 py-1 rounded-md transition-colors"
          >
            {isCopiedAll ? <Check className="w-3.5 h-3.5 text-[#2C6E49]" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{isCopiedAll ? "Copied All" : "Copy All"}</span>
          </button>
        </div>
      </div>

      <div className="space-y-4">
        {experiences.map((exp, expIdx) => (
          <div key={expIdx} className="bg-[#FAF8F5] border border-stone-200 rounded-xl p-4 space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h4 className="text-sm font-bold text-stone-900">{exp.role}</h4>
              {exp.period && <span className="text-xs text-stone-500 shrink-0">{exp.period}</span>}
            </div>

            {showDiff && Array.isArray(exp.original_bullets) && exp.original_bullets.length > 0 && (
              <div className="bg-stone-100/80 border border-stone-200 rounded-lg p-3 space-y-1">
                <span className="text-[10px] font-bold uppercase tracking-wider text-stone-500">
                  Original Master Bullets
                </span>
                <ul className="space-y-1">
                  {exp.original_bullets.map((ob, oi) => (
                    <li key={oi} className="text-[11px] text-stone-600 leading-relaxed">
                      • {ob}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="space-y-2.5">
              {(exp.bullets || []).map((bullet, bIdx) => {
                const key = `${expIdx}-${bIdx}`;
                const isRefining = refiningKey === key;
                const isOpen = openRefineKey === key;

                return (
                  <div key={bIdx} className="space-y-1.5">
                    <div className="flex items-start gap-2">
                      <span className="text-[#C25E38] font-bold text-sm mt-2">•</span>
                      <textarea
                        rows={2}
                        aria-label={`Experience ${expIdx + 1} bullet ${bIdx + 1}`}
                        value={bullet}
                        onChange={(e) => handleBulletChange(expIdx, bIdx, e.target.value)}
                        className="flex-1 text-xs text-stone-800 bg-white border border-stone-200 rounded-lg p-2 leading-relaxed focus:outline-none focus:border-[#C25E38] resize-y"
                      />
                      <div className="flex flex-col gap-1 pt-1">
                        <button
                          type="button"
                          disabled={isRefining}
                          onClick={() => setOpenRefineKey(isOpen ? null : key)}
                          aria-label="AI refine this bullet"
                          title="Refine bullet with AI"
                          className="p-1.5 rounded-md bg-white border border-stone-200 text-[#C25E38] hover:bg-[#FDF4EF] disabled:opacity-50"
                        >
                          {isRefining ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteBullet(expIdx, bIdx)}
                          aria-label="Delete bullet"
                          title="Delete bullet"
                          className="p-1.5 rounded-md bg-white border border-stone-200 text-stone-500 hover:text-red-600 hover:border-red-200"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {splitMetricPlaceholders(bullet).some((s) => s.isPlaceholder) && (
                      <div className="ml-4 px-2.5 py-1.5 rounded-lg bg-amber-50/80 border border-amber-200 text-[11px] text-stone-700 leading-relaxed">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-amber-800 mr-1.5">
                          Fill metric:
                        </span>
                        <MetricHighlightText
                          text={bullet}
                          onReplaceBullet={(nextText) => handleBulletChange(expIdx, bIdx, nextText)}
                        />
                      </div>
                    )}

                    {isOpen && (
                      <div className="ml-4 bg-white border border-[#F2D7C9] rounded-xl p-2.5 space-y-2 shadow-xs">
                        <div className="flex flex-wrap gap-1.5">
                          {REFINE_PRESETS.map((preset) => (
                            <button
                              key={preset.id}
                              type="button"
                              disabled={isRefining}
                              onClick={() => triggerRefine(expIdx, bIdx, preset.id)}
                              className="text-[11px] font-medium px-2.5 py-1 rounded-md bg-[#FDF4EF] text-[#C25E38] border border-[#F2D7C9] hover:bg-[#C25E38] hover:text-white transition-colors"
                            >
                              {preset.label}
                            </button>
                          ))}
                        </div>
                        <div className="flex gap-1.5">
                          <input
                            type="text"
                            aria-label="Custom bullet refinement instruction"
                            value={customInstruction}
                            onChange={(e) => setCustomInstruction(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                triggerRefine(expIdx, bIdx, customInstruction);
                              }
                            }}
                            placeholder="Or custom instruction (e.g. emphasize Kubernetes)..."
                            className="flex-1 text-xs bg-[#FAF8F5] border border-stone-300 rounded-lg px-2.5 py-1 text-stone-900 focus:outline-none focus:border-[#C25E38]"
                          />
                          <button
                            type="button"
                            disabled={isRefining || !customInstruction.trim()}
                            onClick={() => triggerRefine(expIdx, bIdx, customInstruction)}
                            className="text-xs font-semibold px-3 py-1 rounded-lg bg-[#C25E38] text-white hover:bg-[#B34B22] disabled:opacity-50"
                          >
                            Apply
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => handleAddBullet(expIdx)}
              className="text-[11px] font-semibold text-stone-600 hover:text-[#C25E38] inline-flex items-center gap-1 pt-1"
            >
              <Plus className="w-3 h-3" />
              <span>Add Bullet</span>
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
