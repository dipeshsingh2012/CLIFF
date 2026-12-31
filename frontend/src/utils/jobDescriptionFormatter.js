/**
 * Cleans and formats scraped plain-text or Markdown job descriptions
 * into structured LinkedIn-style Markdown with extracted LinkedIn skill pills.
 */

const LINKEDIN_CHROME_CUTOFF_PATTERNS = [
  /^set alert for similar jobs$/i,
  /^job search (?:faster|smarter) with premium$/i,
  /^reactivate premium/i,
  /^more jobs$/i,
  /^see more jobs like this$/i,
  /^looking for talent\??$/i,
  /^linkedin corporation\s*©/i,
  /^select language$/i,
  /^about the company$/i,
  /^quick apply$/i,
  /^all about us$/i,
  /^beware of imposters/i,
  /^report this job$/i,
  /^similar jobs$/i,
  /^connect with us$/i,
  /^employer home$/i,
  /^summons\/notices$/i,
  /^grievances$/i,
  /^report issue$/i,
  /^fraud alert$/i,
  /^trust\s*&\s*safety$/i,
  /^apply on the go$/i,
  /^get real-time updates on the app$/i,
  /^all trademarks are the property of their respective owners/i,
  /info edge\s*\(india\)/i,
];

const NAUKRI_FOOTER_NEIGHBOR_RE =
  /^(?:careers|employer home|sitemap|credits|help center|summons\/notices|grievances|report issue|privacy policy|terms\s*&\s*conditions|fraud alert|trust\s*&\s*safety)$/i;

const KNOWN_SECTION_HEADINGS = new Set([
  "about the job",
  "about the role",
  "about us",
  "role overview",
  "overview",
  "job description",
  "job purpose",
  "position summary",
  "summary",
  "the opportunity",
  "what you'll do",
  "what you will do",
  "responsibilities",
  "duties & responsibilities",
  "duties and responsibilities",
  "key responsibilities",
  "core responsibilities",
  "primary responsibilities",
  "your responsibilities",
  "what we're looking for",
  "what we are looking for",
  "qualifications",
  "minimum qualifications",
  "basic qualifications",
  "required qualifications",
  "preferred qualifications",
  "required",
  "preferred",
  "requirements",
  "must have",
  "nice to have",
  "bonus points",
  "what you bring",
  "skills & qualifications",
  "skills and qualifications",
  "technology stack",
  "tech stack",
  "technical stack",
  "what success looks like",
  "ideal candidate",
  "who you are",
  "benefits",
  "perks & benefits",
  "perks and benefits",
  "working conditions",
  "compensation",
  "compensation & benefits",
  "why join us",
  "how we work",
  "our mission",
  "our culture",
]);

const LIST_SECTIONS = new Set([
  "responsibilities",
  "duties & responsibilities",
  "duties and responsibilities",
  "key responsibilities",
  "core responsibilities",
  "primary responsibilities",
  "your responsibilities",
  "what you'll do",
  "what you will do",
  "qualifications",
  "minimum qualifications",
  "basic qualifications",
  "required qualifications",
  "preferred qualifications",
  "required",
  "preferred",
  "requirements",
  "must have",
  "nice to have",
  "bonus points",
  "what you bring",
  "skills & qualifications",
  "skills and qualifications",
  "technology stack",
  "tech stack",
  "technical stack",
  "what success looks like",
  "benefits",
  "perks & benefits",
  "perks and benefits",
  "working conditions",
]);

function isTitleCaseSubheading(line, nextLine) {
  if (!line || line.length < 4 || line.length > 72) return false;
  if (/[.!?;]$/.test(line) || line.includes(":")) return false;
  if (/^[-*•#>]/.test(line)) return false;
  const words = line.split(/\s+/);
  if (words.length < 2 || words.length > 10) return false;
  const minor = new Set(["and", "or", "of", "the", "in", "for", "to", "with", "on", "a", "an", "&", "at"]);
  const capitalized = words.filter((w) => minor.has(w.toLowerCase()) || /^[A-Z0-9]/.test(w)).length;
  if (capitalized / words.length < 0.85) return false;
  // Subheading is typically followed by a descriptive sentence or bullet line
  return Boolean(nextLine && (nextLine.length > 35 || /[.!?:]$/.test(nextLine) || /^[A-Za-z0-9 &/-]{2,28}:\s+/.test(nextLine)));
}

function formatKeyValuePrefix(line) {
  const match = line.match(/^([A-Za-z0-9][A-Za-z0-9 &/+#.-]{1,30}):\s+(.+)$/);
  if (!match) return line;
  const key = match[1].trim();
  const val = match[2].trim();
  // Avoid turning URLs or full sentences into key-value bold prefixes
  if (/^https?$/i.test(key) || key.split(/\s+/).length > 5) return line;
  return `**${key}:** ${val}`;
}

export function parseJobDescriptionForDisplay(rawText) {
  if (!rawText) {
    return { markdown: "", linkedinSkills: [], hasTrimmedChrome: false };
  }

  const normalized = String(rawText)
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");

  const rawLines = normalized.split("\n");
  const keptLines = [];
  let linkedinSkills = [];
  let hasTrimmedChrome = false;

  for (let i = 0; i < rawLines.length; i += 1) {
    const trimmed = rawLines[i].trim();

    if (LINKEDIN_CHROME_CUTOFF_PATTERNS.some((re) => re.test(trimmed))) {
      hasTrimmedChrome = true;
      break;
    }

    if (/^(?:about us|careers)$/i.test(trimmed)) {
      const nextNonEmpty = rawLines
        .slice(i + 1, i + 8)
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(0, 3);
      if (nextNonEmpty.some((l) => NAUKRI_FOOTER_NEIGHBOR_RE.test(l) || LINKEDIN_CHROME_CUTOFF_PATTERNS.some((re) => re.test(l)))) {
        hasTrimmedChrome = true;
        break;
      }
    }

    const skillsMatch = trimmed.match(/^(?:key\s+)?skills:\s*(.+)$/i);
    if (skillsMatch && skillsMatch[1].includes(",")) {
      linkedinSkills = skillsMatch[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      continue;
    }

    if (/^(?:…|\.\.\.)\s*more$/i.test(trimmed) || /^(?:show|view|read)\s+(?:more|less)$/i.test(trimmed)) {
      continue;
    }

    keptLines.push(trimmed);
  }

  const output = [];
  let inListSection = false;

  for (let i = 0; i < keptLines.length; i += 1) {
    const trimmed = keptLines[i];
    if (!trimmed) {
      output.push("");
      continue;
    }

    const nextNonEmpty = keptLines.slice(i + 1).find((l) => l.length > 0) || "";

    // Existing Markdown heading
    if (/^#{1,4}\s+/.test(trimmed)) {
      const headingText = trimmed.replace(/^#{1,4}\s+/, "").trim().toLowerCase().replace(/:$/, "");
      inListSection = LIST_SECTIONS.has(headingText);
      output.push("", trimmed, "");
      continue;
    }

    // Standalone bold line like **Role Description:**
    const standaloneBold = trimmed.match(/^\*\*([^*]+)\*\*:?$/);
    if (standaloneBold) {
      const content = standaloneBold[1].trim();
      const key = content.toLowerCase();
      if (content.length > 60 || content.includes(".")) {
        output.push(`> **${content}**`);
      } else {
        inListSection = LIST_SECTIONS.has(key);
        output.push("", `## ${content}`, "");
      }
      continue;
    }

    // Inline bold header at start of paragraph
    const inlineHeaderBold = trimmed.match(/^\*\*([A-Za-z0-9\s&/-]{3,40})\*\*:?\s+([A-Z].+)$/);
    if (inlineHeaderBold) {
      const heading = inlineHeaderBold[1].trim();
      inListSection = LIST_SECTIONS.has(heading.toLowerCase());
      output.push("", `## ${heading}`, "", inlineHeaderBold[2].trim());
      continue;
    }

    // Known plain-text LinkedIn section heading
    const headingKey = trimmed.toLowerCase().replace(/:$/, "");
    if (KNOWN_SECTION_HEADINGS.has(headingKey)) {
      inListSection = LIST_SECTIONS.has(headingKey);
      output.push("", `## ${trimmed.replace(/:$/, "")}`, "");
      continue;
    }

    // Explicit bullet marker
    if (/^[•·▪◦●-]\s+/.test(trimmed)) {
      const body = formatKeyValuePrefix(trimmed.replace(/^[•·▪◦●-]\s+/, "").trim());
      output.push(`- ${body}`);
      continue;
    }

    // Sub-heading inside a list section (e.g. "End-to-End Product Ownership")
    if (inListSection && isTitleCaseSubheading(trimmed, nextNonEmpty)) {
      output.push("", `### ${trimmed}`, "");
      continue;
    }

    // Items inside a list section become clean LinkedIn bullets
    if (inListSection) {
      output.push(`- ${formatKeyValuePrefix(trimmed)}`);
      continue;
    }

    // Outside list sections: preserve normal paragraphs (with blank line separation)
    output.push(formatKeyValuePrefix(trimmed), "");
  }

  const markdown = output.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return { markdown, linkedinSkills, hasTrimmedChrome };
}

export function preprocessJobMarkdown(text) {
  return parseJobDescriptionForDisplay(text).markdown;
}
