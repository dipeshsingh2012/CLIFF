import React from "react";
import { User, Sparkles, RefreshCw } from "lucide-react";

const CONTACT_FIELDS = [
  { key: "full_name", label: "Full Name", type: "text", placeholder: "Your Full Name" },
  { key: "headline", label: "Headline Tagline", type: "text", placeholder: "Engineering Manager | Full Stack & AI Enthusiast" },
  { key: "email", label: "Email", type: "email", placeholder: "you@example.com" },
  { key: "phone", label: "Phone", type: "text", placeholder: "+1 (555) 234-5678" },
  { key: "location", label: "Location", type: "text", placeholder: "San Francisco, CA / Remote" },
  { key: "linkedin_url", label: "LinkedIn URL", type: "url", placeholder: "https://linkedin.com/in/..." },
  { key: "github_url", label: "GitHub URL", type: "url", placeholder: "https://github.com/..." },
  { key: "portfolio_url", label: "Portfolio / Website", type: "url", placeholder: "https://your-site.com" },
];

export default function MasterHeaderSummary({
  draft,
  onChangeField,
  onPolishSummary,
  isPolishingSummary = false,
  polishFeedback = null,
}) {
  return (
    <section className="bg-white border border-stone-200 rounded-2xl p-5 space-y-5 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-bold uppercase tracking-wider text-stone-700 flex items-center gap-1.5">
          <User className="w-4 h-4 text-[#C25E38]" />
          Header & Professional Summary
        </h3>
        <span className="text-[11px] text-stone-400">Synced with Profile & ATS Autofill</span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        {CONTACT_FIELDS.map((field) => (
          <div key={field.key}>
            <label htmlFor={`mr-${field.key}`} className="text-stone-600 block mb-1 font-medium">
              {field.label}
            </label>
            <input
              id={`mr-${field.key}`}
              type={field.type}
              value={draft[field.key] || ""}
              onChange={(e) => onChangeField(field.key, e.target.value)}
              placeholder={field.placeholder}
              className="w-full bg-[#FAF8F5] border border-stone-300 rounded-lg px-3 py-1.5 text-stone-900 focus:outline-none focus:border-[#C25E38] focus:bg-white"
            />
          </div>
        ))}
      </div>

      <div className="space-y-2 pt-2 border-t border-stone-100">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="mr-summary" className="text-xs font-semibold text-stone-700">
            Professional Summary
          </label>
          <button
            type="button"
            disabled={isPolishingSummary || !(draft.summary || "").trim()}
            onClick={onPolishSummary}
            className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-[#FDF4EF] text-[#C25E38] border border-[#F2D7C9] hover:bg-[#C25E38] hover:text-white transition-colors disabled:opacity-50"
          >
            {isPolishingSummary ? (
              <RefreshCw className="w-3 h-3 animate-spin" />
            ) : (
              <Sparkles className="w-3 h-3" />
            )}
            <span>{isPolishingSummary ? "Polishing..." : "AI Polish Summary"}</span>
          </button>
        </div>
        <textarea
          id="mr-summary"
          rows={4}
          value={draft.summary || ""}
          onChange={(e) => onChangeField("summary", e.target.value)}
          placeholder="2–3 crisp sentences summarizing your seniority, core technical domain, and measurable impact..."
          className="w-full bg-[#FAF8F5] border border-stone-300 rounded-xl p-3 text-xs text-stone-900 leading-relaxed focus:outline-none focus:border-[#C25E38] focus:bg-white resize-y"
        />
        {polishFeedback && (
          <p
            className={`text-[11px] ${
              polishFeedback.isError ? "text-rose-600 font-medium" : "text-[#2C6E49]"
            }`}
          >
            {polishFeedback.text}
          </p>
        )}
      </div>
    </section>
  );
}
