import React from "react";
import { GraduationCap, FolderGit2, Award, Wrench, Plus, Trash2 } from "lucide-react";
import CategorizedSkillsEditor from "./CategorizedSkillsEditor";
import { ensureSkillCategories, flattenSkillCategories } from "../types/resume";

export default function MasterCredentialsSection({
  skills = [],
  skillCategories = [],
  projects = [],
  education = [],
  certifications = [],
  onChangeSkillCategories,
  onChangeProjects,
  onChangeEducation,
  onChangeCertifications,
}) {
  const categories = ensureSkillCategories(skillCategories, skills);
  const totalSkillCount = flattenSkillCategories(categories).length;

  return (
    <div className="space-y-6">
      {/* Core Skills (Categorized) */}
      <section className="bg-white border border-stone-200 rounded-2xl p-5 space-y-3 shadow-xs">
        <h3 className="text-xs font-bold uppercase tracking-wider text-stone-700 flex items-center gap-1.5">
          <Wrench className="w-4 h-4 text-[#C25E38]" />
          Core Skills ({totalSkillCount})
        </h3>
        <CategorizedSkillsEditor
          categories={categories}
          onChangeCategories={onChangeSkillCategories}
          maxTotalSkills={80}
        />
      </section>

      {/* Projects */}
      <section className="bg-white border border-stone-200 rounded-2xl p-5 space-y-3 shadow-xs">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wider text-stone-700 flex items-center gap-1.5">
            <FolderGit2 className="w-4 h-4 text-[#C25E38]" />
            Projects ({projects.length})
          </h3>
          <button
            type="button"
            onClick={() => onChangeProjects([...projects, { name: "", role: "", url: "", period: "", tech_stack: [], bullets: [""] }])}
            className="text-xs font-semibold text-[#C25E38] hover:underline inline-flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" /> Add Project
          </button>
        </div>
        {projects.map((proj, idx) => (
          <div key={idx} className="bg-[#FAF8F5] border border-stone-200 rounded-xl p-3.5 space-y-2 text-xs">
            <div className="flex gap-2">
              <input
                type="text"
                aria-label={`Project ${idx + 1} name`}
                value={proj.name || ""}
                onChange={(e) => onChangeProjects(projects.map((p, i) => (i === idx ? { ...p, name: e.target.value } : p)))}
                placeholder="Project Name"
                className="flex-1 bg-white border border-stone-300 rounded-lg px-2.5 py-1.5 font-semibold"
              />
              <input
                type="text"
                aria-label={`Project ${idx + 1} period`}
                value={proj.period || ""}
                onChange={(e) => onChangeProjects(projects.map((p, i) => (i === idx ? { ...p, period: e.target.value } : p)))}
                placeholder="Year / Period"
                className="w-28 bg-white border border-stone-300 rounded-lg px-2.5 py-1.5"
              />
              <button
                type="button"
                aria-label={`Delete project ${idx + 1}`}
                onClick={() => onChangeProjects(projects.filter((_, i) => i !== idx))}
                className="p-1.5 text-stone-400 hover:text-rose-600"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
            <textarea
              rows={2}
              aria-label={`Project ${idx + 1} bullets`}
              value={(proj.bullets || []).join("\n")}
              onChange={(e) => onChangeProjects(projects.map((p, i) => (i === idx ? { ...p, bullets: e.target.value.split("\n") } : p)))}
              placeholder="One bullet per line..."
              className="w-full bg-white border border-stone-200 rounded-lg p-2 text-xs leading-relaxed"
            />
          </div>
        ))}
      </section>

      {/* Education */}
      <section className="bg-white border border-stone-200 rounded-2xl p-5 space-y-3 shadow-xs">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wider text-stone-700 flex items-center gap-1.5">
            <GraduationCap className="w-4 h-4 text-[#C25E38]" />
            Education ({education.length})
          </h3>
          <button
            type="button"
            onClick={() => onChangeEducation([...education, { school: "", degree: "", field: "", start_date: "", end_date: "", location: "", gpa: "" }])}
            className="text-xs font-semibold text-[#C25E38] hover:underline inline-flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" /> Add Education
          </button>
        </div>
        {education.map((edu, idx) => (
          <div key={idx} className="bg-[#FAF8F5] border border-stone-200 rounded-xl p-3 grid grid-cols-1 sm:grid-cols-12 gap-2 text-xs items-center">
            <input
              type="text"
              aria-label={`Education ${idx + 1} degree`}
              value={edu.degree || ""}
              onChange={(e) => onChangeEducation(education.map((ed, i) => (i === idx ? { ...ed, degree: e.target.value } : ed)))}
              placeholder="Degree (e.g. B.S. Computer Science)"
              className="sm:col-span-5 bg-white border border-stone-300 rounded-lg px-2.5 py-1.5 font-medium"
            />
            <input
              type="text"
              aria-label={`Education ${idx + 1} school`}
              value={edu.school || ""}
              onChange={(e) => onChangeEducation(education.map((ed, i) => (i === idx ? { ...ed, school: e.target.value } : ed)))}
              placeholder="University / Institution"
              className="sm:col-span-4 bg-white border border-stone-300 rounded-lg px-2.5 py-1.5"
            />
            <input
              type="text"
              aria-label={`Education ${idx + 1} graduation year`}
              value={edu.end_date || ""}
              onChange={(e) => onChangeEducation(education.map((ed, i) => (i === idx ? { ...ed, end_date: e.target.value } : ed)))}
              placeholder="Year"
              className="sm:col-span-2 bg-white border border-stone-300 rounded-lg px-2.5 py-1.5"
            />
            <button
              type="button"
              aria-label={`Delete education ${idx + 1}`}
              onClick={() => onChangeEducation(education.filter((_, i) => i !== idx))}
              className="sm:col-span-1 p-1.5 text-stone-400 hover:text-rose-600 justify-self-end"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </section>

      {/* Certifications */}
      <section className="bg-white border border-stone-200 rounded-2xl p-5 space-y-3 shadow-xs">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wider text-stone-700 flex items-center gap-1.5">
            <Award className="w-4 h-4 text-[#C25E38]" />
            Certifications ({certifications.length})
          </h3>
          <button
            type="button"
            onClick={() => onChangeCertifications([...certifications, { name: "", issuer: "", year: "" }])}
            className="text-xs font-semibold text-[#C25E38] hover:underline inline-flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" /> Add Certification
          </button>
        </div>
        {certifications.map((cert, idx) => (
          <div key={idx} className="bg-[#FAF8F5] border border-stone-200 rounded-xl p-3 grid grid-cols-1 sm:grid-cols-12 gap-2 text-xs items-center">
            <input
              type="text"
              aria-label={`Certification ${idx + 1} name`}
              value={cert.name || ""}
              onChange={(e) => onChangeCertifications(certifications.map((c, i) => (i === idx ? { ...c, name: e.target.value } : c)))}
              placeholder="Certification Name"
              className="sm:col-span-5 bg-white border border-stone-300 rounded-lg px-2.5 py-1.5 font-medium"
            />
            <input
              type="text"
              aria-label={`Certification ${idx + 1} issuer`}
              value={cert.issuer || ""}
              onChange={(e) => onChangeCertifications(certifications.map((c, i) => (i === idx ? { ...c, issuer: e.target.value } : c)))}
              placeholder="Issuer (e.g. AWS, GCP)"
              className="sm:col-span-4 bg-white border border-stone-300 rounded-lg px-2.5 py-1.5"
            />
            <input
              type="text"
              aria-label={`Certification ${idx + 1} year`}
              value={cert.year || ""}
              onChange={(e) => onChangeCertifications(certifications.map((c, i) => (i === idx ? { ...c, year: e.target.value } : c)))}
              placeholder="Year"
              className="sm:col-span-2 bg-white border border-stone-300 rounded-lg px-2.5 py-1.5"
            />
            <button
              type="button"
              aria-label={`Delete certification ${idx + 1}`}
              onClick={() => onChangeCertifications(certifications.filter((_, i) => i !== idx))}
              className="sm:col-span-1 p-1.5 text-stone-400 hover:text-rose-600 justify-self-end"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </section>
    </div>
  );
}
