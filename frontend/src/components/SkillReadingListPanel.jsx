import React, { useEffect, useState } from "react";
import { Bookmark, CheckCircle2, ExternalLink, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import {
  deleteSkillBacklogItem,
  getSkillBacklog,
  graduateSkillBacklogItem,
  saveSkillToBacklog,
  updateSkillBacklogItem,
} from "../api";

const STATUS_OPTIONS = [
  { id: "TO_READ", label: "To Read", cls: "bg-amber-50 text-amber-800 border-amber-200" },
  { id: "LEARNING", label: "Learning", cls: "bg-sky-50 text-sky-800 border-sky-200" },
  { id: "LEARNED", label: "Learned", cls: "bg-[#EFF6F1] text-[#2C6E49] border-[#D4E8DC]" },
];

export default function SkillReadingListPanel({ job = null, onSkillGraduated = null }) {
  const [items, setItems] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [query, setQuery] = useState("");
  const [newSkill, setNewSkill] = useState("");
  const [newNotes, setNewNotes] = useState("");
  const [editingNotesId, setEditingNotesId] = useState(null);
  const [notesDraft, setNotesDraft] = useState("");
  const [linkDrafts, setLinkDrafts] = useState({});
  const [feedback, setFeedback] = useState("");

  const loadItems = async () => {
    setIsLoading(true);
    try {
      const data = await getSkillBacklog();
      setItems(data.items || []);
    } catch {
      setItems([]);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => { loadItems(); }, []);

  const handleQuickAdd = async (e) => {
    e.preventDefault();
    if (!newSkill.trim()) return;
    const res = await saveSkillToBacklog({
      skill: newSkill.trim(),
      drop_reason: "Added to Reading List",
      notes: newNotes.trim(),
      source_job: job ? { job_id: job.id, title: job.title, company: job.company, url: job.url } : null,
    });
    setNewSkill("");
    setNewNotes("");
    setFeedback(`Saved "${res.item.skill}" to Reading List.`);
    await loadItems();
  };

  const handleStatusChange = async (item, nextStatus) => {
    const res = await updateSkillBacklogItem(item.id, { status: nextStatus });
    setItems((prev) => prev.map((x) => (x.id === item.id ? res.item : x)));
  };

  const handleSaveNotes = async (item) => {
    const res = await updateSkillBacklogItem(item.id, { notes: notesDraft });
    setItems((prev) => prev.map((x) => (x.id === item.id ? res.item : x)));
    setEditingNotesId(null);
  };

  const handleAddLink = async (item) => {
    const url = (linkDrafts[item.id] || "").trim();
    if (!/^https?:\/\//i.test(url)) return;
    const nextLinks = [...(item.reference_links || []), { label: url.replace(/^https?:\/\//i, "").slice(0, 42), url }];
    const res = await updateSkillBacklogItem(item.id, { reference_links: nextLinks });
    setItems((prev) => prev.map((x) => (x.id === item.id ? res.item : x)));
    setLinkDrafts((prev) => ({ ...prev, [item.id]: "" }));
  };

  const handleGraduate = async (item) => {
    const res = await graduateSkillBacklogItem(item.id);
    setItems((prev) => prev.map((x) => (x.id === item.id ? res.item : x)));
    setFeedback(`Added "${item.skill}" to Master Resume (rescored ${res.rescored_jobs_count} jobs).`);
    if (onSkillGraduated) onSkillGraduated();
  };

  const handleDelete = async (item) => {
    await deleteSkillBacklogItem(item.id);
    setItems((prev) => prev.filter((x) => x.id !== item.id));
  };

  const filtered = items.filter((item) => {
    if (statusFilter !== "ALL" && item.status !== statusFilter) return false;
    if (!query.trim()) return true;
    const q = query.toLowerCase();
    return (
      item.skill.toLowerCase().includes(q) ||
      (item.notes || "").toLowerCase().includes(q) ||
      (item.seen_in_jobs || []).some((j) => (j.company || "").toLowerCase().includes(q))
    );
  });

  return (
    <div className="space-y-4">
      <div className="bg-white border border-stone-200 rounded-2xl p-4 space-y-3 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {["ALL", "TO_READ", "LEARNING", "LEARNED"].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`text-xs font-semibold px-2.5 py-1 rounded-lg border transition-colors ${
                  statusFilter === st ? "bg-stone-900 text-white border-stone-900" : "bg-stone-50 text-stone-600 border-stone-200 hover:bg-stone-100"
                }`}
              >
                {st === "ALL" ? `All (${items.length})` : STATUS_OPTIONS.find((o) => o.id === st)?.label}
              </button>
            ))}
          </div>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-stone-400 absolute left-2.5 top-2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter skills or company..."
              className="pl-8 pr-3 py-1 text-xs border border-stone-200 rounded-lg bg-[#FAF8F5] focus:outline-none focus:border-[#C25E38]"
            />
          </div>
        </div>

        <form onSubmit={handleQuickAdd} className="flex flex-wrap gap-2 pt-2 border-t border-stone-100">
          <input
            type="text"
            value={newSkill}
            onChange={(e) => setNewSkill(e.target.value)}
            placeholder="Save a skill to study later (e.g. X12 270/271, AWS CDK)..."
            className="flex-1 min-w-[200px] text-xs px-3 py-1.5 rounded-lg border border-stone-200 bg-[#FAF8F5] focus:outline-none focus:border-[#C25E38]"
          />
          <input
            type="text"
            value={newNotes}
            onChange={(e) => setNewNotes(e.target.value)}
            placeholder="Optional context / note..."
            className="flex-1 min-w-[180px] text-xs px-3 py-1.5 rounded-lg border border-stone-200 bg-[#FAF8F5] focus:outline-none focus:border-[#C25E38]"
          />
          <button type="submit" className="inline-flex items-center gap-1 text-xs font-bold px-3.5 py-1.5 rounded-lg bg-[#C25E38] hover:bg-[#B34B22] text-white">
            <Plus className="w-3.5 h-3.5" /><span>Save Skill</span>
          </button>
        </form>
        {feedback && <p className="text-xs font-semibold text-[#2C6E49]">{feedback}</p>}
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center gap-2 py-8 text-xs text-stone-500">
          <RefreshCw className="w-4 h-4 animate-spin text-[#C25E38]" /><span>Loading reading list...</span>
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-white border border-dashed border-stone-300 rounded-2xl p-8 text-center space-y-1.5">
          <Bookmark className="w-6 h-6 text-stone-400 mx-auto" />
          <p className="text-xs font-semibold text-stone-700">No saved skills yet.</p>
          <p className="text-[11px] text-stone-500">Bookmark dropped skills in Tailored Resume or Genuine Gaps to study them here later.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {filtered.map((item) => (
            <div key={item.id} className="bg-white border border-stone-200 rounded-xl p-4 space-y-2.5 shadow-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-bold text-stone-900">{item.skill}</span>
                    {item.jobs_count > 0 && (
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-stone-100 text-stone-600 border border-stone-200">
                        Seen in {item.jobs_count} {item.jobs_count === 1 ? "job" : "jobs"}
                      </span>
                    )}
                  </div>
                  {item.drop_reason && <p className="text-[11px] text-stone-500">{item.drop_reason}</p>}
                </div>
                <div className="flex items-center gap-1">
                  <select
                    aria-label={`Status for ${item.skill}`}
                    value={item.status}
                    onChange={(e) => handleStatusChange(item, e.target.value)}
                    className="text-[11px] font-semibold border border-stone-200 rounded-md px-2 py-0.5 bg-[#FAF8F5]"
                  >
                    {STATUS_OPTIONS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                  <button type="button" onClick={() => handleDelete(item)} aria-label={`Delete ${item.skill}`} className="p-1 text-stone-400 hover:text-rose-600">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {(item.seen_in_jobs || []).length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {item.seen_in_jobs.map((j, idx) => (
                    <span key={idx} className="text-[10px] px-2 py-0.5 rounded-full bg-[#FAF8F5] border border-stone-200 text-stone-600">
                      {j.company || j.title || `Job #${j.job_id}`}
                    </span>
                  ))}
                </div>
              )}

              {editingNotesId === item.id ? (
                <div className="space-y-1.5">
                  <textarea rows={2} value={notesDraft} onChange={(e) => setNotesDraft(e.target.value)} className="w-full text-xs border border-stone-300 rounded-lg p-2" />
                  <div className="flex gap-1.5 justify-end">
                    <button type="button" onClick={() => setEditingNotesId(null)} className="text-[11px] px-2 py-0.5 rounded bg-stone-100 text-stone-600">Cancel</button>
                    <button type="button" onClick={() => handleSaveNotes(item)} className="text-[11px] font-semibold px-2.5 py-0.5 rounded bg-[#2C6E49] text-white">Save Note</button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => { setEditingNotesId(item.id); setNotesDraft(item.notes || ""); }}
                  className="w-full text-left text-xs text-stone-600 bg-[#FAF8F5] hover:bg-stone-100 border border-stone-100 rounded-lg px-2.5 py-1.5"
                >
                  {item.notes || "Click to add study notes..."}
                </button>
              )}

              <div className="flex flex-wrap items-center gap-1.5">
                {(item.reference_links || []).map((lnk, idx) => (
                  <a key={idx} href={lnk.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#0A66C2] bg-sky-50 border border-sky-200 px-2 py-0.5 rounded-md hover:underline">
                    <span>{lnk.label}</span><ExternalLink className="w-2.5 h-2.5" />
                  </a>
                ))}
                <div className="flex items-center gap-1 flex-1 min-w-[160px]">
                  <input
                    type="url"
                    value={linkDrafts[item.id] || ""}
                    onChange={(e) => setLinkDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                    placeholder="Add doc link (https://...)..."
                    className="flex-1 text-[11px] px-2 py-0.5 border border-stone-200 rounded-md"
                  />
                  <button type="button" onClick={() => handleAddLink(item)} className="text-[10px] font-semibold px-2 py-0.5 rounded bg-stone-100 hover:bg-stone-200 text-stone-700">Add</button>
                </div>
              </div>

              <div className="pt-1 border-t border-stone-100 flex justify-end">
                <button
                  type="button"
                  onClick={() => handleGraduate(item)}
                  className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-lg bg-[#EFF6F1] hover:bg-[#D4E8DC] text-[#2C6E49] border border-[#C3D9CB]"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{item.status === "LEARNED" ? "In Master / Re-sync" : "Add to Master Resume"}</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
