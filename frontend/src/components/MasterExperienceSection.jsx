import React, { useState } from "react";
import { Briefcase, Plus, Trash2, ArrowUp, ArrowDown, Wand2, RefreshCw } from "lucide-react";

const PRESETS = [
  { id: "split_bullets", label: "Split into Bullets" },
  { id: "shorten", label: "Shorten" },
  { id: "quantify", label: "STAR / Impact" },
  { id: "impact", label: "Sharpen" },
  { id: "leadership", label: "Leadership" },
];

const EMPTY_ROLE = {
  role: "",
  company: "",
  location: "",
  start_date: "",
  end_date: "Present",
  skills_used: [],
  bullets: [""],
};

export default function MasterExperienceSection({
  blocks = [],
  onChangeBlocks,
  onRefineBullet,
  refiningKey = null,
}) {
  const [openRefineKey, setOpenRefineKey] = useState(null);
  const [customPrompt, setCustomPrompt] = useState("");

  const updateBlock = (idx, patch) => {
    onChangeBlocks(blocks.map((b, i) => (i === idx ? { ...b, ...patch } : b)));
  };

  const moveBlock = (idx, dir) => {
    const target = idx + dir;
    if (target < 0 || target >= blocks.length) return;
    const next = [...blocks];
    [next[idx], next[target]] = [next[target], next[idx]];
    onChangeBlocks(next);
  };

  const updateBullet = (expIdx, bIdx, val) => {
    const bullets = [...(blocks[expIdx].bullets || [])];
    bullets[bIdx] = val;
    updateBlock(expIdx, { bullets });
  };

  const triggerRefine = async (expIdx, bIdx, instruction) => {
    if (!instruction.trim()) return;
    await onRefineBullet(expIdx, bIdx, instruction.trim());
    setCustomPrompt("");
    setOpenRefineKey(null);
  };

  return (
    <section className="bg-white border border-stone-200 rounded-2xl p-5 space-y-4 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-bold uppercase tracking-wider text-stone-700 flex items-center gap-1.5">
          <Briefcase className="w-4 h-4 text-[#C25E38]" />
          Work Experience ({blocks.length})
        </h3>
        <button
          type="button"
          onClick={() => onChangeBlocks([{ ...EMPTY_ROLE, bullets: [""] }, ...blocks])}
          className="inline-flex items-center gap-1 text-xs font-semibold px-3 py-1.5 rounded-lg bg-[#FDF4EF] text-[#C25E38] border border-[#F2D7C9] hover:bg-[#C25E38] hover:text-white transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Add Role</span>
        </button>
      </div>

      {blocks.length === 0 && (
        <div className="p-6 border border-dashed border-stone-300 rounded-xl text-center text-xs text-stone-500">
          No roles yet. Click <strong>Add Role</strong> above or paste notes into <strong>AI Quick-Update</strong>.
        </div>
      )}

      <div className="space-y-4">
        {blocks.map((block, expIdx) => (
          <div key={expIdx} className="bg-[#FAF8F5] border border-stone-200 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
                Role #{expIdx + 1}
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={expIdx === 0}
                  onClick={() => moveBlock(expIdx, -1)}
                  aria-label="Move role up"
                  className="p-1 rounded-md bg-white border border-stone-200 text-stone-500 hover:text-stone-900 disabled:opacity-30"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={expIdx === blocks.length - 1}
                  onClick={() => moveBlock(expIdx, 1)}
                  aria-label="Move role down"
                  className="p-1 rounded-md bg-white border border-stone-200 text-stone-500 hover:text-stone-900 disabled:opacity-30"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onChangeBlocks(blocks.filter((_, i) => i !== expIdx))}
                  aria-label="Delete role"
                  className="p-1 rounded-md bg-white border border-stone-200 text-stone-500 hover:text-rose-600 hover:border-rose-200"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
              <input
                type="text"
                aria-label={`Role ${expIdx + 1} title`}
                value={block.role || block.title || ""}
                onChange={(e) => updateBlock(expIdx, { role: e.target.value, title: e.target.value })}
                placeholder="Job Title (e.g. Senior Software Engineer)"
                className="bg-white border border-stone-300 rounded-lg px-2.5 py-1.5 font-semibold text-stone-900 focus:outline-none focus:border-[#C25E38]"
              />
              <input
                type="text"
                aria-label={`Role ${expIdx + 1} company`}
                value={block.company || ""}
                onChange={(e) => updateBlock(expIdx, { company: e.target.value })}
                placeholder="Company Name"
                className="bg-white border border-stone-300 rounded-lg px-2.5 py-1.5 text-stone-900 focus:outline-none focus:border-[#C25E38]"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  aria-label={`Role ${expIdx + 1} start date`}
                  value={block.start_date || ""}
                  onChange={(e) => updateBlock(expIdx, { start_date: e.target.value })}
                  placeholder="Start (2022-03)"
                  className="w-1/2 bg-white border border-stone-300 rounded-lg px-2.5 py-1.5 text-stone-900 focus:outline-none focus:border-[#C25E38]"
                />
                <input
                  type="text"
                  aria-label={`Role ${expIdx + 1} end date`}
                  value={block.end_date || ""}
                  onChange={(e) => updateBlock(expIdx, { end_date: e.target.value })}
                  placeholder="End / Present"
                  className="w-1/2 bg-white border border-stone-300 rounded-lg px-2.5 py-1.5 text-stone-900 focus:outline-none focus:border-[#C25E38]"
                />
              </div>
              <input
                type="text"
                aria-label={`Role ${expIdx + 1} location`}
                value={block.location || ""}
                onChange={(e) => updateBlock(expIdx, { location: e.target.value })}
                placeholder="Location (e.g. San Francisco, CA)"
                className="bg-white border border-stone-300 rounded-lg px-2.5 py-1.5 text-stone-900 focus:outline-none focus:border-[#C25E38]"
              />
            </div>

            <div className="space-y-2">
              {(block.bullets || []).map((bullet, bIdx) => {
                const key = `exp-${expIdx}-${bIdx}`;
                const isRefining = refiningKey === key;
                const isOpen = openRefineKey === key;
                return (
                  <div key={bIdx} className="space-y-1.5">
                    <div className="flex items-start gap-2">
                      <span className="text-[#C25E38] font-bold text-sm mt-1.5">•</span>
                      <textarea
                        rows={2}
                        aria-label={`Role ${expIdx + 1} bullet ${bIdx + 1}`}
                        value={bullet}
                        onChange={(e) => updateBullet(expIdx, bIdx, e.target.value)}
                        placeholder="Action verb + what you built + measurable outcome..."
                        className="flex-1 text-xs bg-white border border-stone-200 rounded-lg p-2 text-stone-800 leading-relaxed focus:outline-none focus:border-[#C25E38] resize-y"
                      />
                      <div className="flex flex-col gap-1 pt-0.5">
                        <button
                          type="button"
                          disabled={isRefining || !bullet.trim()}
                          onClick={() => setOpenRefineKey(isOpen ? null : key)}
                          aria-label="AI refine bullet"
                          title="Refine bullet with AI"
                          className="p-1.5 rounded-md bg-white border border-stone-200 text-[#C25E38] hover:bg-[#FDF4EF] disabled:opacity-40"
                        >
                          {isRefining ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => updateBlock(expIdx, { bullets: (block.bullets || []).filter((_, j) => j !== bIdx) })}
                          aria-label="Delete bullet"
                          className="p-1.5 rounded-md bg-white border border-stone-200 text-stone-400 hover:text-rose-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {isOpen && (
                      <div className="ml-4 bg-white border border-[#F2D7C9] rounded-xl p-2.5 space-y-2 shadow-xs">
                        <div className="flex flex-wrap gap-1.5">
                          {PRESETS.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              disabled={isRefining}
                              onClick={() => triggerRefine(expIdx, bIdx, p.id)}
                              className="text-[11px] font-medium px-2.5 py-1 rounded-md bg-[#FDF4EF] text-[#C25E38] border border-[#F2D7C9] hover:bg-[#C25E38] hover:text-white"
                            >
                              {p.label}
                            </button>
                          ))}
                        </div>
                        <div className="flex gap-1.5">
                          <input
                            type="text"
                            aria-label="Custom bullet polish prompt"
                            value={customPrompt}
                            onChange={(e) => setCustomPrompt(e.target.value)}
                            onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), triggerRefine(expIdx, bIdx, customPrompt))}
                            placeholder="Custom instruction (e.g. emphasize scale)..."
                            className="flex-1 text-xs bg-[#FAF8F5] border border-stone-300 rounded-lg px-2.5 py-1 focus:outline-none focus:border-[#C25E38]"
                          />
                          <button
                            type="button"
                            disabled={isRefining || !customPrompt.trim()}
                            onClick={() => triggerRefine(expIdx, bIdx, customPrompt)}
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
              onClick={() => updateBlock(expIdx, { bullets: [...(block.bullets || []), ""] })}
              className="text-[11px] font-semibold text-stone-600 hover:text-[#C25E38] inline-flex items-center gap-1"
            >
              <Plus className="w-3 h-3" />
              <span>Add Bullet</span>
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
