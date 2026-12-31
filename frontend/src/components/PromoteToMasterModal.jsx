import React, { useEffect, useState } from "react";
import { ArrowUpRight, Check, RefreshCw, Sparkles, X } from "lucide-react";
import { useBodyScrollLock } from "../hooks/useBodyScrollLock";
import { getTailoredMasterDiff, promoteTailoredToMaster } from "../api";

export default function PromoteToMasterModal({ resumeId, onClose, onPromoted }) {
  useBodyScrollLock(true);
  const [diff, setDiff] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isPromoting, setIsPromoting] = useState(false);
  const [error, setError] = useState("");
  const [promoteSummary, setPromoteSummary] = useState(false);
  const [selectedBullets, setSelectedBullets] = useState({});
  const [selectedSkills, setSelectedSkills] = useState([]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    getTailoredMasterDiff(resumeId)
      .then((data) => {
        if (cancelled) return;
        setDiff(data);
        const initBullets = {};
        (data.bullet_diffs || []).forEach((roleDiff) => {
          (roleDiff.changes || []).forEach((ch) => {
            const key = `${roleDiff.master_exp_index}:${ch.tailored_bullet_index}`;
            initBullets[key] = {
              checked: true,
              mode: ch.change_type === "modified" ? "replace" : "append",
              master_exp_index: roleDiff.master_exp_index,
              tailored_exp_index: roleDiff.tailored_exp_index,
              tailored_bullet_index: ch.tailored_bullet_index,
              master_bullet_index: ch.master_bullet_index,
            };
          });
        });
        setSelectedBullets(initBullets);
        setSelectedSkills((data.new_skills || []).map((s) => s.skill));
      })
      .catch((err) => { if (!cancelled) setError(err.message || "Failed to load diff."); })
      .finally(() => { if (!cancelled) setIsLoading(false); });
    return () => { cancelled = true; };
  }, [resumeId]);

  const activeBullets = Object.values(selectedBullets).filter((b) => b.checked);
  const activeSkills = (diff?.new_skills || []).filter((s) => selectedSkills.includes(s.skill));
  const totalSelected = (promoteSummary ? 1 : 0) + activeBullets.length + activeSkills.length;
  const hasAnyDiff = Boolean(
    diff?.summary_diff?.has_change ||
    (diff?.bullet_diffs || []).length > 0 ||
    (diff?.new_skills || []).length > 0
  );

  const handleConfirm = async () => {
    if (totalSelected === 0) return;
    setIsPromoting(true);
    setError("");
    try {
      const res = await promoteTailoredToMaster(resumeId, {
        promote_summary: promoteSummary,
        promoted_bullets: activeBullets.map(({ checked: _c, ...rest }) => rest),
        promoted_skills: activeSkills,
      });
      if (onPromoted) onPromoted(res);
      onClose();
    } catch (err) {
      setError(err.message || "Failed to promote changes to Master Resume.");
    } finally {
      setIsPromoting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-stone-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white border border-stone-200 rounded-2xl shadow-xl max-w-3xl w-full max-h-[86vh] flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-stone-200 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-stone-900 flex items-center gap-1.5">
              <ArrowUpRight className="w-4 h-4 text-[#2C6E49]" />
              <span>Promote Improvements to Master Resume</span>
            </h3>
            <p className="text-[11px] text-stone-500 mt-0.5">
              Select only the bullets, skills, or summary you want to carry back into your ground-truth Master Resume.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close promote modal" className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-100">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 flex-1">
          {isLoading && (
            <div className="flex items-center gap-2 text-xs text-stone-500 py-8 justify-center">
              <RefreshCw className="w-4 h-4 animate-spin text-[#C25E38]" />
              <span>Comparing tailored resume against Master Resume...</span>
            </div>
          )}
          {error && <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-3">{error}</div>}
          {!isLoading && !error && !hasAnyDiff && (
            <div className="text-center py-8 space-y-2">
              <Sparkles className="w-7 h-7 text-[#2C6E49] mx-auto" />
              <p className="text-xs font-semibold text-stone-700">Your tailored resume has no unpromoted changes vs. Master Resume.</p>
            </div>
          )}

          {!isLoading && diff?.summary_diff?.has_change && (
            <label className="block border border-stone-200 rounded-xl p-3 space-y-1.5 bg-[#FAF8F5] cursor-pointer">
              <div className="flex items-center gap-2">
                <input type="checkbox" checked={promoteSummary} onChange={(e) => setPromoteSummary(e.target.checked)} className="rounded border-stone-300 text-[#2C6E49]" />
                <span className="text-xs font-bold text-stone-900">Executive Summary</span>
                <span className="text-[10px] text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">Opt-in (may be job-specific)</span>
              </div>
              <p className="text-[11px] text-emerald-900 bg-emerald-50 border-l-2 border-emerald-500 px-2 py-1 rounded-r">{diff.summary_diff.tailored}</p>
            </label>
          )}

          {!isLoading && (diff?.bullet_diffs || []).map((roleDiff) => (
            <div key={`${roleDiff.master_exp_index}-${roleDiff.role}`} className="border border-stone-200 rounded-xl p-3.5 space-y-2">
              <div className="text-xs font-bold text-stone-900">{roleDiff.role} @ {roleDiff.company}</div>
              {roleDiff.changes.map((ch) => {
                const key = `${roleDiff.master_exp_index}:${ch.tailored_bullet_index}`;
                const sel = selectedBullets[key] || { checked: false, mode: "append" };
                return (
                  <div key={key} className="border border-stone-100 bg-[#FAF8F5] rounded-lg p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="flex items-center gap-2 cursor-pointer text-[11px] font-semibold text-stone-700">
                        <input
                          type="checkbox"
                          checked={sel.checked}
                          onChange={(e) => setSelectedBullets((prev) => ({ ...prev, [key]: { ...sel, checked: e.target.checked } }))}
                          className="rounded border-stone-300 text-[#2C6E49]"
                        />
                        <span>{ch.change_type === "modified" ? "Modified Bullet" : "New Bullet"}</span>
                      </label>
                      {ch.change_type === "modified" && sel.checked && (
                        <div className="inline-flex bg-white border border-stone-200 rounded-md p-0.5 text-[10px]">
                          {["replace", "append"].map((m) => (
                            <button
                              key={m}
                              type="button"
                              onClick={() => setSelectedBullets((prev) => ({ ...prev, [key]: { ...sel, mode: m } }))}
                              className={`px-2 py-0.5 rounded capitalize font-semibold ${sel.mode === m ? "bg-stone-900 text-white" : "text-stone-500"}`}
                            >
                              {m}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    {ch.master_text && (
                      <p className="text-[11px] text-rose-800 bg-rose-50 border-l-2 border-rose-400 px-2 py-1 rounded-r line-through">- {ch.master_text}</p>
                    )}
                    <p className="text-[11px] text-emerald-900 bg-emerald-50 border-l-2 border-emerald-500 px-2 py-1 rounded-r">+ {ch.tailored_text}</p>
                  </div>
                );
              })}
            </div>
          ))}

          {!isLoading && (diff?.new_skills || []).length > 0 && (
            <div className="border border-stone-200 rounded-xl p-3.5 space-y-2">
              <div className="text-xs font-bold text-stone-900">Newly Added Skills ({diff.new_skills.length})</div>
              <div className="flex flex-wrap gap-1.5">
                {diff.new_skills.map((s) => {
                  const isOn = selectedSkills.includes(s.skill);
                  return (
                    <button
                      key={s.skill}
                      type="button"
                      onClick={() => setSelectedSkills((prev) => (isOn ? prev.filter((x) => x !== s.skill) : [...prev, s.skill]))}
                      className={`text-xs px-2.5 py-1 rounded-lg border inline-flex items-center gap-1 font-medium transition-colors ${
                        isOn ? "bg-[#EFF6F1] text-[#2C6E49] border-[#2C6E49]" : "bg-stone-50 text-stone-500 border-stone-200"
                      }`}
                    >
                      {isOn && <Check className="w-3 h-3" />}
                      <span>{s.skill}</span>
                      <span className="text-[10px] opacity-70">({s.category})</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-3 border-t border-stone-200 bg-[#FAF8F5] flex items-center justify-between">
          <span className="text-xs text-stone-500">{totalSelected} item(s) selected</span>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="text-xs font-semibold px-3.5 py-1.5 rounded-lg bg-white border border-stone-200 text-stone-700 hover:bg-stone-100">
              Cancel
            </button>
            <button
              type="button"
              disabled={isPromoting || totalSelected === 0}
              onClick={handleConfirm}
              className="inline-flex items-center gap-1.5 text-xs font-bold px-4 py-1.5 rounded-lg bg-[#2C6E49] hover:bg-[#23583A] text-white disabled:opacity-50"
            >
              {isPromoting ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              <span>{isPromoting ? "Promoting..." : "Promote to Master"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
