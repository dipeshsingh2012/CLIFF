import React from "react";
import { Lightbulb, TrendingUp, CheckCircle2, AlertCircle } from "lucide-react";
import CategorizedSkillsEditor from "./CategorizedSkillsEditor";
import { ensureSkillCategories } from "../types/resume";

export default function ResumeAtsSidebar({
  baselineScore = 0,
  tailoredScore = 0,
  matchedKeywords = [],
  missingKeywords = [],
  highlightedSkills = [],
  skillCategories = [],
  matchStrategyNotes = "",
  onChangeSkillCategories,
}) {
  const delta = tailoredScore - baselineScore;
  const categories = ensureSkillCategories(skillCategories, highlightedSkills);

  return (
    <div className="space-y-5">
      {/* Live ATS Match Score Card */}
      <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-3 shadow-xs">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-bold uppercase tracking-wider text-stone-500 flex items-center gap-1.5">
            <TrendingUp className="w-3.5 h-3.5 text-[#2C6E49]" />
            Live ATS Match Score
          </h4>
          <span
            className={`text-xs font-bold px-2 py-0.5 rounded-full border ${
              delta >= 0
                ? "bg-[#F0F5F2] text-[#2C6E49] border-[#C3D9CB]"
                : "bg-amber-50 text-amber-800 border-amber-200"
            }`}
          >
            {delta >= 0 ? `+${delta}%` : `${delta}%`} lift
          </span>
        </div>

        <div className="flex items-baseline justify-between">
          <div>
            <span className="text-3xl font-extrabold text-stone-900">{tailoredScore}%</span>
            <span className="text-xs text-stone-500 ml-2">vs. {baselineScore}% baseline</span>
          </div>
        </div>

        <div className="w-full h-2 bg-stone-100 rounded-full overflow-hidden">
          <div
            className="h-full bg-[#2C6E49] transition-all duration-300"
            style={{ width: `${Math.max(0, Math.min(100, tailoredScore))}%` }}
          />
        </div>

        {matchedKeywords.length > 0 && (
          <div className="pt-2 space-y-1.5">
            <span className="text-[11px] font-semibold text-[#2C6E49] flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3" />
              Covered JD Keywords ({matchedKeywords.length})
            </span>
            <div className="flex flex-wrap gap-1">
              {matchedKeywords.map((kw, idx) => (
                <span
                  key={idx}
                  className="text-[11px] bg-[#F0F5F2] text-[#2C6E49] border border-[#C3D9CB] px-2 py-0.5 rounded-md font-medium"
                >
                  {kw}
                </span>
              ))}
            </div>
          </div>
        )}

        {missingKeywords.length > 0 && (
          <div className="pt-2 space-y-1.5">
            <span className="text-[11px] font-semibold text-amber-700 flex items-center gap-1">
              <AlertCircle className="w-3 h-3" />
              Uncovered JD Keywords ({missingKeywords.length})
            </span>
            <div className="flex flex-wrap gap-1">
              {missingKeywords.map((kw, idx) => (
                <span
                  key={idx}
                  className="text-[11px] bg-amber-50 text-amber-800 border border-amber-200 px-2 py-0.5 rounded-md font-medium"
                >
                  {kw}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Categorized Priority Skills */}
      <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-3 shadow-xs">
        <h4 className="text-xs font-bold uppercase tracking-wider text-stone-500">
          Categorized Skills on Resume
        </h4>
        <CategorizedSkillsEditor
          categories={categories}
          onChangeCategories={onChangeSkillCategories}
          compact
        />
      </div>

      {/* Interview Pitch Strategy */}
      {matchStrategyNotes && (
        <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-2.5 shadow-xs">
          <h4 className="text-xs font-bold uppercase tracking-wider text-amber-700 flex items-center gap-1.5">
            <Lightbulb className="w-3.5 h-3.5" />
            Interview Pitch Strategy
          </h4>
          <p className="text-xs text-stone-700 leading-relaxed bg-[#FAF8F5] p-3.5 rounded-xl border border-stone-200">
            {matchStrategyNotes}
          </p>
        </div>
      )}
    </div>
  );
}
