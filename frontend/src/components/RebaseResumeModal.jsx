import React, { useState, useEffect } from "react";
import { Upload, X, CheckCircle2, RefreshCw, Sparkles, AlertCircle } from "lucide-react";
import { rebaseMasterResumeFromFile } from "../api";
import { useBodyScrollLock } from "../hooks/useBodyScrollLock";

export default function RebaseResumeModal({ isOpen, onClose, onRebased }) {
  const [selectedFile, setSelectedFile] = useState(null);
  const [isUploading, setIsUploading] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [summary, setSummary] = useState(null);

  useBodyScrollLock(isOpen);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!selectedFile) return;
    setIsUploading(true);
    setErrorMsg("");
    try {
      const res = await rebaseMasterResumeFromFile(selectedFile);
      setSummary(res.merge_summary);
      if (onRebased) onRebased(res);
    } catch (err) {
      setErrorMsg(err.message || "Failed to rebase from file.");
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="rebase-modal-title"
      className="fixed inset-0 z-50 bg-stone-950/50 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="bg-white border border-stone-200 rounded-2xl max-w-lg w-full p-5 space-y-4 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="rebase-modal-title" className="text-sm font-bold text-stone-900 flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-[#C25E38]" />
              Restore / Rebase from Original PDF or DOCX
            </h2>
            <p className="text-xs text-stone-500 mt-0.5">
              Restores your original skill categories, headline, and clean link labels while preserving newer roles and skills saved in CLIFF.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close rebase modal"
            className="p-1 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {!summary ? (
          <form onSubmit={handleSubmit} className="space-y-4">
            <label
              htmlFor="rebase-file-input"
              className="block border-2 border-dashed border-stone-300 hover:border-[#C25E38] rounded-xl p-6 text-center cursor-pointer bg-[#FAF8F5] transition-colors"
            >
              <Upload className="w-6 h-6 text-[#C25E38] mx-auto mb-2" />
              <span className="text-xs font-semibold text-stone-800 block">
                {selectedFile ? selectedFile.name : "Choose your original PDF, DOCX, or TXT resume"}
              </span>
              <span className="text-[11px] text-stone-500 mt-1 block">
                Non-destructive merge · Max 10 MB
              </span>
              <input
                id="rebase-file-input"
                type="file"
                accept=".pdf,.docx,.doc,.txt"
                onChange={(e) => {
                  setSelectedFile(e.target.files?.[0] || null);
                  setErrorMsg("");
                }}
                className="sr-only"
              />
            </label>

            {errorMsg && (
              <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="text-xs font-medium px-3.5 py-2 rounded-xl border border-stone-200 text-stone-700 hover:bg-stone-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!selectedFile || isUploading}
                className="text-xs font-bold px-4 py-2 rounded-xl bg-[#C25E38] hover:bg-[#B34B22] text-white disabled:opacity-40 inline-flex items-center gap-1.5"
              >
                {isUploading ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                <span>{isUploading ? "Rebasing & Merging..." : "Rebase & Preserve Newer Roles"}</span>
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-3">
            <div className="bg-[#F0F5F2] border border-[#C3D9CB] rounded-xl p-3.5 space-y-2 text-xs text-stone-800">
              <div className="font-bold text-[#2C6E49] flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" />
                Rebase Complete — Base Format Restored
              </div>
              <ul className="space-y-1 text-[11px] list-disc pl-4">
                <li>
                  Restored <strong>{summary.restored_categories_count}</strong> skill categories
                  {summary.restored_headline ? ", headline tagline" : ""}
                  {summary.restored_links_count > 0 ? `, & ${summary.restored_links_count} clickable link(s)` : ""} from your original file.
                </li>
                {summary.preserved_roles?.length > 0 && (
                  <li>
                    Preserved newer DB role(s): <strong>{summary.preserved_roles.join(", ")}</strong>.
                  </li>
                )}
                {summary.transitioned_roles?.length > 0 && (
                  <li>
                    Shifted prior current role(s) to past tense: <strong>{summary.transitioned_roles.join(", ")}</strong>.
                  </li>
                )}
                {summary.added_skills?.length > 0 && (
                  <li>
                    Routed <strong>{summary.added_skills.length}</strong> newer skill(s) into base categories:{" "}
                    {summary.added_skills.slice(0, 8).join(", ")}.
                  </li>
                )}
              </ul>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  setSummary(null);
                  setSelectedFile(null);
                  onClose();
                }}
                className="text-xs font-bold px-4 py-2 rounded-xl bg-stone-900 text-white hover:bg-stone-800"
              >
                View Merged Preview
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
