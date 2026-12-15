import React, { useState } from "react";
import { Plus, X, ArrowLeft, ArrowRight, ArrowUp, ArrowDown, Trash2 } from "lucide-react";
import { MAX_SKILL_CATEGORIES, MAX_TOTAL_SKILLS, flattenSkillCategories } from "../types/resume";

export default function CategorizedSkillsEditor({
  categories = [],
  onChangeCategories,
  compact = false,
}) {
  const [newCategoryName, setNewCategoryName] = useState("");
  const [draftInputs, setDraftInputs] = useState({});
  const [editingChip, setEditingChip] = useState(null);
  const [editingValue, setEditingValue] = useState("");

  const totalSkills = flattenSkillCategories(categories).length;

  const updateCategories = (next) => {
    onChangeCategories(next);
  };

  const handleAddCategory = (e) => {
    e.preventDefault();
    const label = newCategoryName.trim();
    if (!label || categories.length >= MAX_SKILL_CATEGORIES) return;
    if (categories.some((c) => c.category.toLowerCase() === label.toLowerCase())) return;
    updateCategories([...categories, { category: label, items: [] }]);
    setNewCategoryName("");
  };

  const handleAddSkillsToCategory = (e, catIdx) => {
    e.preventDefault();
    const raw = String(draftInputs[catIdx] || "");
    const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return;
    const globalSeen = new Set(flattenSkillCategories(categories).map((s) => s.toLowerCase()));
    const added = [];
    for (const part of parts) {
      if (totalSkills + added.length >= MAX_TOTAL_SKILLS) break;
      const key = part.toLowerCase();
      if (!globalSeen.has(key)) {
        globalSeen.add(key);
        added.push(part);
      }
    }
    if (added.length > 0) {
      const next = categories.map((c, idx) =>
        idx === catIdx ? { ...c, items: [...c.items, ...added] } : c
      );
      updateCategories(next);
    }
    setDraftInputs((prev) => ({ ...prev, [catIdx]: "" }));
  };

  const handleMoveChip = (catIdx, itemIdx, dir) => {
    const items = [...(categories[catIdx]?.items || [])];
    const target = itemIdx + dir;
    if (target < 0 || target >= items.length) return;
    [items[itemIdx], items[target]] = [items[target], items[itemIdx]];
    updateCategories(categories.map((c, i) => (i === catIdx ? { ...c, items } : c)));
  };

  const handleDeleteChip = (catIdx, itemIdx) => {
    const next = categories.map((c, i) =>
      i === catIdx ? { ...c, items: c.items.filter((_, j) => j !== itemIdx) } : c
    );
    updateCategories(next);
  };

  const handleCommitChipEdit = (catIdx, itemIdx) => {
    const cleaned = editingValue.trim();
    if (cleaned) {
      const next = categories.map((c, i) => {
        if (i !== catIdx) return c;
        const items = [...c.items];
        items[itemIdx] = cleaned;
        return { ...c, items };
      });
      updateCategories(next);
    }
    setEditingChip(null);
    setEditingValue("");
  };

  const handleMoveCategory = (catIdx, dir) => {
    const target = catIdx + dir;
    if (target < 0 || target >= categories.length) return;
    const next = [...categories];
    [next[catIdx], next[target]] = [next[target], next[catIdx]];
    updateCategories(next);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-[11px] text-stone-500">
        <span>
          {categories.length}/{MAX_SKILL_CATEGORIES} categories ·{" "}
          <strong className={totalSkills > MAX_TOTAL_SKILLS ? "text-amber-700" : "text-stone-700"}>
            {totalSkills}/{MAX_TOTAL_SKILLS}
          </strong>{" "}
          skills
        </span>
        <span className="text-[10px] text-stone-400">Click any skill to edit</span>
      </div>

      <div className="space-y-2.5">
        {categories.map((cat, catIdx) => (
          <div
            key={`${cat.category}-${catIdx}`}
            className={`bg-[#FAF8F5] border border-stone-200 rounded-xl ${compact ? "p-2.5" : "p-3"} space-y-2`}
          >
            <div className="flex items-center justify-between gap-2">
              <input
                type="text"
                aria-label={`Skill category ${catIdx + 1} name`}
                value={cat.category}
                onChange={(e) =>
                  updateCategories(
                    categories.map((c, i) => (i === catIdx ? { ...c, category: e.target.value } : c))
                  )
                }
                className="text-xs font-bold text-stone-800 bg-transparent border-b border-transparent focus:border-[#C25E38] focus:outline-none flex-1 min-w-0"
              />
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  disabled={catIdx === 0}
                  onClick={() => handleMoveCategory(catIdx, -1)}
                  aria-label={`Move ${cat.category} up`}
                  className="p-1 rounded bg-white border border-stone-200 text-stone-500 hover:text-stone-900 disabled:opacity-30"
                >
                  <ArrowUp className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  disabled={catIdx === categories.length - 1}
                  onClick={() => handleMoveCategory(catIdx, 1)}
                  aria-label={`Move ${cat.category} down`}
                  className="p-1 rounded bg-white border border-stone-200 text-stone-500 hover:text-stone-900 disabled:opacity-30"
                >
                  <ArrowDown className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => updateCategories(categories.filter((_, i) => i !== catIdx))}
                  aria-label={`Delete category ${cat.category}`}
                  className="p-1 rounded bg-white border border-stone-200 text-stone-400 hover:text-rose-600"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(cat.items || []).map((skill, itemIdx) => {
                const chipKey = `${catIdx}-${itemIdx}`;
                const isEditing = editingChip === chipKey;
                return (
                  <span
                    key={chipKey}
                    className="inline-flex items-center gap-1 text-xs bg-white border border-stone-200 px-2 py-0.5 rounded-lg text-stone-800"
                  >
                    {isEditing ? (
                      <input
                        type="text"
                        autoFocus
                        aria-label={`Edit skill ${skill}`}
                        value={editingValue}
                        onChange={(e) => setEditingValue(e.target.value)}
                        onBlur={() => handleCommitChipEdit(catIdx, itemIdx)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleCommitChipEdit(catIdx, itemIdx);
                          } else if (e.key === "Escape") {
                            setEditingChip(null);
                          }
                        }}
                        className="w-24 text-xs bg-[#FAF8F5] px-1 rounded focus:outline-none"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingChip(chipKey);
                          setEditingValue(skill);
                        }}
                        className="hover:text-[#C25E38] text-left"
                      >
                        {skill}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={itemIdx === 0}
                      onClick={() => handleMoveChip(catIdx, itemIdx, -1)}
                      aria-label={`Move ${skill} left`}
                      className="text-stone-300 hover:text-stone-700 disabled:opacity-20"
                    >
                      <ArrowLeft className="w-2.5 h-2.5" />
                    </button>
                    <button
                      type="button"
                      disabled={itemIdx === cat.items.length - 1}
                      onClick={() => handleMoveChip(catIdx, itemIdx, 1)}
                      aria-label={`Move ${skill} right`}
                      className="text-stone-300 hover:text-stone-700 disabled:opacity-20"
                    >
                      <ArrowRight className="w-2.5 h-2.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteChip(catIdx, itemIdx)}
                      aria-label={`Remove skill ${skill}`}
                      className="text-stone-400 hover:text-rose-600"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                );
              })}
            </div>

            <form onSubmit={(e) => handleAddSkillsToCategory(e, catIdx)} className="flex gap-1.5">
              <input
                type="text"
                aria-label={`Add skills to ${cat.category}`}
                value={draftInputs[catIdx] || ""}
                onChange={(e) => setDraftInputs((prev) => ({ ...prev, [catIdx]: e.target.value }))}
                placeholder={`Add to ${cat.category}...`}
                className="flex-1 text-xs bg-white border border-stone-200 rounded-lg px-2.5 py-1 text-stone-900 focus:outline-none focus:border-[#C25E38]"
              />
              <button
                type="submit"
                aria-label={`Add skill to ${cat.category}`}
                className="px-2 py-1 rounded-lg bg-stone-100 hover:bg-stone-200 text-[#C25E38] border border-stone-200"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </form>
          </div>
        ))}
      </div>

      {categories.length < MAX_SKILL_CATEGORIES && (
        <form onSubmit={handleAddCategory} className="flex gap-1.5 pt-1">
          <input
            type="text"
            aria-label="New skill category name"
            value={newCategoryName}
            onChange={(e) => setNewCategoryName(e.target.value)}
            placeholder="Add category (e.g. Cloud & Infrastructure)..."
            className="flex-1 text-xs bg-[#FAF8F5] border border-stone-300 rounded-lg px-2.5 py-1.5 text-stone-900 focus:outline-none focus:border-[#C25E38]"
          />
          <button
            type="submit"
            className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-stone-100 hover:bg-stone-200 text-stone-800 border border-stone-200 inline-flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Category</span>
          </button>
        </form>
      )}
    </div>
  );
}
