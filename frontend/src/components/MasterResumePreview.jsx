import React from "react";
import { CheckCircle2, Circle, FileText, Download, Printer } from "lucide-react";
import MetricHighlightText from "./MetricHighlightText";
import ResumeLintBanner from "./ResumeLintBanner";
import { ensureSkillCategories, mergeLiveLintWarnings } from "../types/resume";

function normalizePreviewHref(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed || /\s/.test(trimmed)) return "";
  if (/^(https?:\/\/|mailto:)/i.test(trimmed)) return trimmed;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return "";
  return trimmed.includes(".") ? `https://${trimmed.replace(/^\/+/, "")}` : "";
}

function formatAtsDisplayUrl(href) {
  if (/^mailto:/i.test(href)) return href.slice(7);
  return href.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, "");
}

function formatPeriod(start, end, fallback) {
  if (start && end) return `${start} – ${end}`;
  return start || end || fallback || "";
}

export default function MasterResumePreview({
  draft,
  health,
  docxUrl,
  htmlUrl,
  onInlineReplaceBullet,
  onApplyLintFix,
  mergeSummary = null,
}) {
  const plainContact = [draft.location, draft.email, draft.phone].filter(Boolean);
  const rawLinks = Array.isArray(draft.links) && draft.links.length > 0
    ? draft.links
    : [
        draft.linkedin_url ? { label: "LinkedIn", url: draft.linkedin_url } : null,
        draft.github_url ? { label: "GitHub", url: draft.github_url } : null,
        draft.portfolio_url ? { label: "Portfolio", url: draft.portfolio_url } : null,
      ].filter(Boolean);
  const links = rawLinks
    .map((l) => {
      const href = normalizePreviewHref(l?.url);
      return href ? { label: formatAtsDisplayUrl(href) || l.label, url: href } : null;
    })
    .filter(Boolean);
  const skillCategories = ensureSkillCategories(draft.skill_categories, draft.skills);
  const lintWarnings = mergeLiveLintWarnings(draft);
  const addedSkillSet = new Set((mergeSummary?.added_skills || []).map((s) => s.toLowerCase()));
  const mergedRoleKeySet = new Set(mergeSummary?.merged_role_keys || []);

  return (
    <aside className="space-y-4 lg:sticky lg:top-24">
      <ResumeLintBanner warnings={lintWarnings} onApplyFix={onApplyLintFix} />
      {/* Health Checklist Card */}
      {health && (
        <div className="bg-white border border-stone-200 rounded-2xl p-4 space-y-3 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-stone-700">
              Master Resume Health
            </span>
            <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-[#F0F5F2] text-[#2C6E49] border border-[#C3D9CB]">
              {health.score}% Ready
            </span>
          </div>
          <div className="flex flex-wrap gap-3 text-[11px] text-stone-500">
            <span>Words: <strong className="text-stone-800">{health.word_count}</strong></span>
            <span>Est. Pages: <strong className="text-stone-800">{health.estimated_pages}</strong></span>
            <span>Quantified Bullets: <strong className="text-stone-800">{health.quantified_bullets}/{health.bullet_count}</strong></span>
          </div>
          <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-1.5">
            {(health.checks || []).map((c) => (
              <li key={c.id} className="flex items-center gap-2 text-[11px]">
                {c.passed ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#2C6E49] shrink-0" />
                ) : (
                  <Circle className="w-3.5 h-3.5 text-stone-300 shrink-0" />
                )}
                <span className={c.passed ? "text-stone-700" : "text-stone-400"}>{c.label}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Live Single-Column ATS Paper Preview */}
      <div className="bg-white border border-stone-300 rounded-2xl shadow-sm overflow-hidden">
        <div className="bg-[#FAF8F5] border-b border-stone-200 px-4 py-2.5 flex items-center justify-between gap-2">
          <span className="text-[11px] font-bold uppercase tracking-wider text-stone-600 flex items-center gap-1.5">
            <FileText className="w-3.5 h-3.5 text-[#C25E38]" />
            Live ATS Preview
          </span>
          <div className="flex items-center gap-1.5">
            <a
              href={docxUrl}
              className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-md bg-white border border-stone-200 text-stone-700 hover:border-[#C25E38] hover:text-[#C25E38]"
            >
              <Download className="w-3 h-3" /> DOCX
            </a>
            <a
              href={htmlUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-md bg-white border border-stone-200 text-stone-700 hover:border-[#C25E38] hover:text-[#C25E38]"
            >
              <Printer className="w-3 h-3" /> PDF
            </a>
          </div>
        </div>

        <div className="p-6 max-h-[68vh] overflow-y-auto space-y-4 text-stone-900 font-sans">
          <header className="pb-2">
            <h2 className="text-xl font-bold tracking-tight text-[#0F5C6E]">
              {draft.full_name || "Your Name"}
            </h2>
            {draft.headline && (
              <p className="text-[11px] font-bold text-stone-900 mt-0.5">{draft.headline}</p>
            )}
            {(plainContact.length > 0 || links.length > 0) && (
              <p className="text-[10px] text-stone-700 mt-0.5 break-words">
                {plainContact.join(" | ")}
                {plainContact.length > 0 && links.length > 0 ? " | " : ""}
                {links.map((link, idx) => (
                  <React.Fragment key={link.url}>
                    {idx > 0 ? " | " : ""}
                    <a
                      href={link.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-stone-900 hover:underline"
                    >
                      {link.label}
                    </a>
                  </React.Fragment>
                ))}
              </p>
            )}
          </header>

          {draft.summary && (
            <div>
              <h4 className="text-[11.5px] font-bold text-[#0F5C6E] pb-0.5 mb-1">
                Professional Summary
              </h4>
              <p className="text-[11px] leading-relaxed text-stone-700">{draft.summary}</p>
            </div>
          )}

          {skillCategories.length > 0 && (
            <div className="space-y-1">
              <h4 className="text-[11.5px] font-bold text-[#0F5C6E] pb-0.5 mb-1">
                Core Skills
              </h4>
              {skillCategories.map((cat, idx) => (
                <p key={idx} className="text-[11px] leading-relaxed text-stone-700">
                  <strong className="text-stone-900">{cat.category}:</strong>{" "}
                  {(cat.items || []).map((item, sIdx) => (
                    <React.Fragment key={sIdx}>
                      {sIdx > 0 ? ", " : ""}
                      {addedSkillSet.has(String(item).toLowerCase()) ? (
                        <span className="px-1 py-0 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-medium">
                          {item}
                        </span>
                      ) : (
                        item
                      )}
                    </React.Fragment>
                  ))}
                </p>
              ))}
            </div>
          )}

          {draft.experience_blocks?.length > 0 && (
            <div className="space-y-2.5">
              <h4 className="text-[11.5px] font-bold text-[#0F5C6E] pb-0.5">
                Professional Experience
              </h4>
              {draft.experience_blocks.map((exp, i) => {
                const roleKey = String(exp.company || exp.role || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
                const isMergedRole = mergedRoleKeySet.has(roleKey);
                const periodText = formatPeriod(exp.start_date, exp.end_date, exp.period);
                return (
                <div
                  key={i}
                  className={`space-y-1 ${isMergedRole ? "bg-emerald-50/50 border border-emerald-200 rounded-lg p-2" : ""}`}
                >
                  <div>
                    <div className="text-[11px] font-bold text-[#0F5C6E] flex items-center gap-1.5">
                      <span>{exp.role || exp.title || "Role"}</span>
                      {isMergedRole && (
                        <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">
                          Preserved DB Role
                        </span>
                      )}
                    </div>
                    {(exp.company || periodText) && (
                      <div className="text-[10px] text-stone-600">
                        {exp.company && <strong className="text-stone-800">{exp.company}</strong>}
                        {exp.company && periodText ? " | " : ""}
                        {periodText && <span className="italic text-stone-500">{periodText}</span>}
                      </div>
                    )}
                  </div>
                  <ul className="list-disc pl-4 space-y-0.5 text-[10.5px] text-stone-700 leading-snug">
                    {(exp.bullets || []).map((b, j) =>
                      String(b).trim() ? (
                        <li key={j}>
                          <MetricHighlightText
                            text={String(b)}
                            onReplaceBullet={
                              onInlineReplaceBullet
                                ? (nextText) => onInlineReplaceBullet(i, j, nextText)
                                : undefined
                            }
                          />
                        </li>
                      ) : null
                    )}
                  </ul>
                </div>
                );
              })}
            </div>
          )}

          {draft.projects?.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-[11.5px] font-bold text-[#0F5C6E] pb-0.5">
                Projects
              </h4>
              {draft.projects.map((p, i) => (
                <div key={i} className="space-y-0.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[11px] font-bold">{p.name || "Project"}</span>
                    {p.period && <span className="text-[10px] text-stone-500">{p.period}</span>}
                  </div>
                  <ul className="list-disc pl-4 space-y-0.5 text-[10.5px] text-stone-700">
                    {(p.bullets || []).filter((b) => String(b).trim()).map((b, j) => (
                      <li key={j}>{b}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}

          {draft.education?.length > 0 && (
            <div>
              <h4 className="text-[11.5px] font-bold text-[#0F5C6E] pb-0.5 mb-1">
                Education
              </h4>
              {draft.education.map((e, i) => (
                <p key={i} className="text-[11px] text-stone-700">
                  <strong>{e.degree}</strong>{e.school ? ` — ${e.school}` : ""}{e.end_date ? ` (${e.end_date})` : ""}
                </p>
              ))}
            </div>
          )}

          {draft.certifications?.length > 0 && (
            <div>
              <h4 className="text-[11.5px] font-bold text-[#0F5C6E] pb-0.5 mb-1">
                Certifications
              </h4>
              <ul className="list-disc pl-4 text-[10.5px] text-stone-700 space-y-0.5">
                {draft.certifications.map((c, i) => (
                  <li key={i}>{[c.name, c.issuer, c.year].filter(Boolean).join(" | ")}</li>
                ))}
              </ul>
            </div>
          )}

          {draft.languages?.length > 0 && (
            <div>
              <h4 className="text-[11.5px] font-bold text-[#0F5C6E] pb-0.5 mb-1">
                Languages
              </h4>
              <p className="text-[11px] text-stone-700">{draft.languages.join(" • ")}</p>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
