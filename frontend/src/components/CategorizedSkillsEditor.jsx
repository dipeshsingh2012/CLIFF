import React, { useState } from "react";
import { Plus, X, ArrowLeft, ArrowRight, ArrowUp, ArrowDown, Trash2, Bookmark } from "lucide-react";
import { MAX_SKILL_CATEGORIES, MAX_TOTAL_SKILLS, flattenSkillCategories } from "../types/resume";
import {
  addSkillsToCategory,
  moveSkillChip,
  deleteSkillChip,
  editSkillChip,
  addSkillCategory,
  moveSkillCategory,
} from "../utils/tailoredResumeActions";

export default function CategorizedSkillsEditor({
  categories = [],
  onChangeCategories,
  onSaveDroppedSkill = null,
  compact = false,
  maxTotalSkills = MAX_TOTAL_SKILLS,
}) {
  const [newCategoryName, setNewCategoryName] = useState("");
  const [draftInputs, setDraftInputs] = useState({});
  const [editingChip, setEditingChip] = useState(null);
  const [editingValue, setEditingValue] = useState("");
  const [catFeedback, setCatFeedback] = useState({});

  const totalSkills = flattenSkillCategories(categories).length;

  const updateCategories = (next) => {
    onChangeCategories(next);
  };

  const handleAddCategory = (e) => {
    e.preventDefault();
    const next = addSkillCategory(categories, newCategoryName, MAX_SKILL_CATEGORIES);
    if (next !== categories) {
      updateCategories(next);
      setNewCategoryName("");
    }
  };

  const handleAddSkillsToCategory = (e, catIdx) => {
    e.preventDefault();
    const { categories: next, addedCount, movedCount, hitCap, dupCount } = addSkillsToCategory(
      categories,
      catIdx,
      draftInputs[catIdx] || "",
      maxTotalSkills
    );
    const catName = categories[catIdx]?.category || "category";
    if (addedCount > 0 || movedCount > 0) {
      updateCategories(next);
      const msgs = [];
      if (movedCount > 0) msgs.push(`Moved ${movedCount} existing skill(s) into ${catName}.`);
      if (hitCap) msgs.push(`Reached ${maxTotalSkills}-skill limit.`);
      setCatFeedback({ [catIdx]: msgs.join(" ") });
    } else if (hitCap) {
      setCatFeedback({ [catIdx]: `Reached the ${maxTotalSkills}-skill limit. Remove a skill first.` });
    } else if (dupCount > 0) {
      setCatFeedback({ [catIdx]: `Already listed in ${catName}.` });
    }
    setDraftInputs((prev) => ({ ...prev, [catIdx]: "" }));
  };

  const handleMoveChip = (catIdx, itemIdx, dir) => {
    updateCategories(moveSkillChip(categories, catIdx, itemIdx, dir));
  };

  const handleDeleteChip = (catIdx, itemIdx) => {
    updateCategories(deleteSkillChip(categories, catIdx, itemIdx));
  };

  const handleCommitChipEdit = (catIdx, itemIdx) => {
    updateCategories(editSkillChip(categories, catIdx, itemIdx, editingValue));
    setEditingChip(null);
    setEditingValue("");
  };

  const handleMoveCategory = (catIdx, dir) => {
    updateCategories(moveSkillCategory(categories, catIdx, dir));
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-[11px] text-stone-500">
        <span>
          {categories.length}/{MAX_SKILL_CATEGORIES} categories ·{" "}
          <strong className={totalSkills > maxTotalSkills ? "text-amber-700" : "text-stone-700"}>
            {totalSkills}/{maxTotalSkills}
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
                    {onSaveDroppedSkill && (
                      <button
                        type="button"
                        onClick={() => {
                          onSaveDroppedSkill(skill, cat.category || "");
                          handleDeleteChip(catIdx, itemIdx);
                        }}
                        title={`Drop "${skill}" from tailored resume & save to Reading List`}
                        aria-label={`Save ${skill} to Reading List and remove`}
                        className="text-stone-400 hover:text-[#C25E38]"
                      >
                        <Bookmark className="w-2.5 h-2.5" />
                      </button>
                    )}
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
            {catFeedback[catIdx] && (
              <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1">
                {catFeedback[catIdx]}
              </div>
            )}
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
