// CLIFF Centralized ATS DOM Selector Map
// Single source of truth for Ashby, Greenhouse, Lever, Workday, Rippling, Naukri, and LinkedIn selectors.
(function () {
  if (window.__CLIFF_ATS_SELECTORS__) return;

  const ATS_SELECTORS = {
    ashby: {
      key: "ashby",
      label: "Ashby",
      hostPatterns: ["ashbyhq.com"],
      companyFromPathSegment: true,
      titleSelectors: [
        "h1.ashby-job-posting-heading",
        'h1[class*="job-posting-heading"]',
        "main h1",
        "h1",
      ],
      logoSelectors: [
        'img[class*="ashby-job-posting-logo"]',
        "header img[alt]",
        "nav img[alt]",
      ],
      leftPaneSelectors: [
        ".ashby-job-posting-left-pane",
        '[class*="job-posting-left-pane"]',
      ],
      descriptionSelectors: [
        ".ashby-job-posting-brief-description",
        '[class*="job-posting-description"]',
        '[role="tabpanel"]',
      ],
      fieldContainerSelectors: [
        ".ashby-application-form-field-entry",
        "fieldset",
        ".field",
        ".form-group",
      ],
    },
    greenhouse: {
      key: "greenhouse",
      label: "Greenhouse",
      hostPatterns: ["greenhouse.io"],
      companyFromPathSegment: true,
      titleSelectors: ["h1.app-title", ".job__title h1", "main h1", "h1"],
      descriptionSelectors: ["#content .job-post", "#content .body", ".job__description", "#content"],
      fieldContainerSelectors: [".field", ".application-question", "fieldset", ".form-group"],
    },
    lever: {
      key: "lever",
      label: "Lever",
      hostPatterns: ["lever.co"],
      companyFromPathSegment: true,
      titleSelectors: [".posting-headline h2", "main h1", "h1"],
      descriptionSelectors: [".posting-page .section-wrapper", '[data-qa="job-description"]', ".posting-page"],
      fieldContainerSelectors: [".application-question", ".field", "fieldset", ".form-group"],
    },
    workday: {
      key: "workday",
      label: "Workday",
      hostPatterns: ["myworkdayjobs.com", "myworkday.com"],
      companyFromPathSegment: false,
      titleSelectors: ['[data-automation-id="jobPostingHeader"]', "h2", "h1"],
      descriptionSelectors: ['[data-automation-id="jobPostingDescription"]', '[data-automation-id="job-posting-details"]'],
      fieldContainerSelectors: ['[data-automation-id*="formField"]', "fieldset", ".field", ".form-group"],
      applicationRowSelectors: [
        '[data-automation-id="compositeHeader"]',
        '[data-automation-id="applicationRow"]',
        ".workday-application-card",
        '[data-automation-id="myApplication"]',
      ],
      applicationTitleSelectors: ['[data-automation-id="jobTitle"]', "h3", "a"],
      applicationStatusSelectors: [
        '[data-automation-id="applicationStatus"]',
        '[data-automation-id="currentStatus"]',
        '[data-automation-id="status"]',
        ".css-1n97z65",
        ".status-badge",
      ],
    },
    rippling: {
      key: "rippling",
      label: "Rippling",
      hostPatterns: ["ats.rippling.com"],
      companyFromPathSegment: true,
      titleSelectors: [
        '[data-testid*="job-title"]',
        '[class*="JobTitle"]',
        '[class*="job-title"]',
        "main h1",
        "h1",
      ],
      logoSelectors: [
        'img[alt*="logo" i]',
        "header img[alt]",
        "nav img[alt]",
      ],
      descriptionSelectors: [
        '[data-testid*="job-description"]',
        '[data-testid*="description"]',
        '[class*="JobDescription"]',
        '[class*="job-description"]',
        "main article",
        "main",
      ],
      fieldContainerSelectors: [
        '[data-testid*="field"]',
        '[class*="FormField"]',
        "fieldset",
        ".field",
        ".form-group",
      ],
    },
    naukri: {
      key: "naukri",
      label: "Naukri",
      hostPatterns: ["naukri.com"],
      companyFromPathSegment: false,
      titleSelectors: [
        '[class*="jd-header-title"]',
        'h1[class*="title"]',
        ".jd-header-title",
        "main h1",
        "h1",
      ],
      companySelectors: [
        '[class*="jd-header-comp-name"] a',
        '[class*="jd-header-comp-name"]',
        'a[class*="comp-name"]',
        ".comp-name",
      ],
      logoSelectors: [
        '[class*="jd-header-comp-logo"] img',
        'img[class*="comp-logo"]',
        'img[alt*="logo" i]',
      ],
      descriptionSelectors: [
        '[class*="JDC__dang-inner-html"]',
        'section[class*="job-desc"]',
        '[class*="job-desc"]',
        ".job-desc",
        "main article",
        "main",
      ],
      locationSelectors: [
        '[class*="jhc__location"] a',
        '[class*="jhc__location"]',
        ".locWdth",
        ".location",
      ],
      salarySelectors: [
        '[class*="jhc__salary"]',
        '[class*="salary"]',
      ],
      experienceSelectors: [
        '[class*="jhc__exp"]',
        '[class*="experience"]',
      ],
      statsSelectors: [
        '[class*="jhc__job-stats"] span',
        '[class*="jhc__stat"]',
      ],
      keySkillSelectors: [
        '[class*="key-skill"] a',
        '[class*="key-skill"] span[class*="chip"]',
      ],
      fieldContainerSelectors: ["fieldset", ".field", ".form-group"],
    },
    linkedin: {
      key: "linkedin",
      label: "LinkedIn",
      hostPatterns: ["linkedin.com"],
      companyFromPathSegment: false,
      detailPaneSelectors: [
        ".jobs-search__job-details--container",
        ".scaffold-layout__detail",
        ".jobs-details__main-content",
        ".job-details-jobs-unified-top-card__container",
        "main",
      ],
      titleSelectors: [
        ".job-details-jobs-unified-top-card__job-title h1",
        ".job-details-jobs-unified-top-card__job-title h2",
        ".job-details-jobs-unified-top-card__job-title a",
        ".job-details-jobs-unified-top-card__job-title",
        ".jobs-unified-top-card__job-title",
        "h1.topcard__title",
        "h1.jobs-details-top-card__job-title",
        "main h1",
      ],
      companySelectors: [
        ".job-details-jobs-unified-top-card__company-name a",
        ".job-details-jobs-unified-top-card__company-name",
        ".jobs-unified-top-card__company-name a",
        ".jobs-unified-top-card__company-name",
        ".jobs-unified-top-card__subtitle-primary-grouping a",
        "a.topcard__org-name-link",
        ".topcard__flavor--black-link",
        ".jobs-details-top-card__company-url",
        'main a[href*="/company/"]',
        'a[href*="/company/"]',
        ".company-name",
      ],
      descriptionSelectors: [
        "#job-details",
        ".jobs-description__content",
        ".jobs-box__html-content",
        ".description__text",
        ".show-more-less-html__markup",
        ".jobs-description-content__text",
        '[data-testid="expandable-text-box"]',
      ],
      fieldContainerSelectors: [".fb-dash-form-element", "fieldset", ".field", ".form-group"],
    },
    generic: {
      key: "generic",
      label: "Web",
      hostPatterns: [],
      companyFromPathSegment: false,
      titleSelectors: ["main h1", "h1"],
      descriptionSelectors: ['[class*="job-description"]', '[id*="job-description"]', "article", "main"],
      fieldContainerSelectors: ["fieldset", ".field", ".form-group", ".application-question"],
    },
  };

  function detectPlatform(hostname) {
    const host = String(hostname || window.location.hostname || "").toLowerCase();
    for (const cfg of Object.values(ATS_SELECTORS)) {
      if (cfg.hostPatterns.some((pat) => host.includes(pat))) {
        return cfg;
      }
    }
    return ATS_SELECTORS.generic;
  }

  const NOISE_COMPANY_RE =
    /^(?:linkedin|greenhouse|lever|ashby|workday|rippling|naukri(?:\.com|\s+toptier|\s+360)?|home|activity|minis\s+feed|services|jobs?|follow|following|save|apply|easy apply|network|messaging|notifications|me|for business|reactivate premium.*)$/i;

  const NOISE_TITLE_RE =
    /^(?:\d+\s+(?:jobs?|results?)\b|naukri(?:\.com|\s+toptier|\s+360)?|job\s+description|expertise|about\s+the\s+job)$/i;

  function isValidCompanyText(text) {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    if (clean.length < 2 || clean.length > 100) return false;
    if (NOISE_COMPANY_RE.test(clean)) return false;
    if (/^\d+\s+(?:jobs?|results?|applicants?|notifications?)\b/i.test(clean)) return false;
    if (/^(?:skip to |reactivate premium|show match|tailor my|help me)/i.test(clean)) return false;
    return true;
  }

  function queryFirstCompany(selectors, root = document) {
    for (const sel of selectors || []) {
      const nodes = root.querySelectorAll(sel);
      for (const el of nodes) {
        const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
        if (isValidCompanyText(text)) {
          return { el, text, href: el.tagName === "A" ? el.href || "" : "", selector: sel };
        }
      }
    }
    return null;
  }

  function parseDocumentTitle(docTitle) {
    const raw = String(docTitle || "")
      .replace(/^\(\d+\)\s*/, "")
      .replace(/\s*[|\-–—]\s*Naukri\.com.*$/i, "")
      .trim();
    const out = { title: "", company: "", location: "" };
    if (!raw) return out;

    const hiringMatch = raw.match(/^(.+?)\s+hiring\s+(.+?)(?:\s+in\s+(.+?))?(?:\s*[|\-]\s*LinkedIn)?$/i);
    if (hiringMatch) {
      if (isValidCompanyText(hiringMatch[1])) out.company = hiringMatch[1].trim();
      out.title = hiringMatch[2].trim();
      if (hiringMatch[3]) out.location = hiringMatch[3].trim();
      return out;
    }

    const parts = raw.split("|").map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const first = parts[0];
      if (!/^\d+\s+jobs?\b/i.test(first)) out.title = first;
      const candidate = parts[1];
      if (isValidCompanyText(candidate)) out.company = candidate;
      return out;
    }

    const dashParts = raw.split(" - ").map((p) => p.trim()).filter(Boolean);
    if (dashParts.length >= 2) {
      if (!/^\d+\s+jobs?\b/i.test(dashParts[0])) out.title = dashParts[0];
      if (isValidCompanyText(dashParts[1])) out.company = dashParts[1];
      return out;
    }

    if (!/^\d+\s+jobs?\b/i.test(raw)) out.title = raw;
    return out;
  }

  function extractLinkedinTextFields(bodyText, knownTitle) {
    const out = { company: "", location: "", description: "" };
    const text = String(bodyText || "");
    if (!text) return out;

    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const titleLower = String(knownTitle || "").trim().toLowerCase();
    if (titleLower) {
      const titleIdx = lines.findIndex((l) => l.toLowerCase() === titleLower);
      if (titleIdx > 0) {
        for (let i = titleIdx - 1; i >= Math.max(0, titleIdx - 3); i--) {
          if (isValidCompanyText(lines[i])) {
            out.company = lines[i];
            break;
          }
        }
      }
      if (titleIdx >= 0 && titleIdx + 1 < lines.length) {
        const metaLine = lines[titleIdx + 1];
        if (metaLine.includes("·")) {
          const loc = metaLine.split("·")[0].trim();
          if (loc && loc.length <= 80 && !/\b(?:ago|applicant|reposted)\b/i.test(loc)) {
            out.location = loc;
          }
        }
      }
    }

    const aboutIdx = text.search(/\bAbout the job\b/i);
    if (aboutIdx >= 0) {
      out.description = text.slice(aboutIdx).replace(/^About the job\s*/i, "").trim().slice(0, 12000);
    }
    return out;
  }

  const NAUKRI_NAV_RE =
    /^(?:home|activity|minis\s+feed|naukri\s+360|services|jobs|companies|login|register|for\s+employers|search\s+jobs.*|go\s+to\s+company\s+site|apply(?:\s+on\s+company\s+site)?|quick\s+apply|save|share|\d+)$/i;
  const NAUKRI_FOOTER_CUTOFF_RE =
    /^(?:quick\s+apply|all\s+about\s+us|beware\s+of\s+imposters|report\s+this\s+job|similar\s+jobs|connect\s+with\s+us|employer\s+home|summons\/notices|grievances|report\s+issue|fraud\s+alert|trust\s*&\s*safety|apply\s+on\s+the\s+go|get\s+real-time\s+updates\s+on\s+the\s+app|all\s+trademarks\s+are\s+the\s+property\s+of\s+their\s+respective\s+owners|all\s+rights\s+reserved|apply\s+on\s+company\s+site)|info\s+edge\s*\(india\)/i;
  const NAUKRI_FOOTER_LINK_RE =
    /^(?:careers|employer\s+home|sitemap|credits|help\s+center|summons\/notices|grievances|report\s+issue|privacy\s+policy|terms\s*&\s*conditions|fraud\s+alert|trust\s*&\s*safety)$/i;

  function stripNaukriFooterLines(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (NAUKRI_FOOTER_CUTOFF_RE.test(line)) break;
      if (/^(?:view|read|show)\s+(?:more|less)$/i.test(line)) continue;
      if (/^(?:about\s+us|careers)$/i.test(line)) {
        const nextFew = lines.slice(i + 1, i + 4);
        if (nextFew.some((l) => NAUKRI_FOOTER_LINK_RE.test(l) || NAUKRI_FOOTER_CUTOFF_RE.test(l))) {
          break;
        }
      }
      out.push(line);
    }
    return out;
  }

  function extractNaukriTextFields(bodyText) {
    const out = {
      title: "",
      company: "",
      location: "",
      salaryRange: "",
      postedDate: "",
      applicantCount: "",
      companySize: "",
      companyIndustry: "",
      companyRating: "",
      isEasyApply: false,
      keySkills: [],
      description: "",
    };
    const text = String(bodyText || "").replace(/\r\n/g, "\n");
    if (!text.trim()) return out;

    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    const jdIdx = lines.findIndex((l) => /^job\s+description$/i.test(l));
    const searchIdx = lines.findIndex((l) => /^search\s+jobs/i.test(l));
    const headerStart = searchIdx >= 0 ? searchIdx + 1 : 0;
    const headerEnd = jdIdx > headerStart ? jdIdx : Math.min(lines.length, headerStart + 35);
    const headerLines = lines.slice(headerStart, headerEnd);

    const expIdx = headerLines.findIndex((l) => /^expertise$/i.test(l));
    const topMetaLines = expIdx >= 0 ? headerLines.slice(0, expIdx) : headerLines;

    if (expIdx >= 0) {
      const seen = new Set();
      for (const s of headerLines.slice(expIdx + 1)) {
        if (NAUKRI_NAV_RE.test(s) || s.length > 50) continue;
        if (!seen.has(s.toLowerCase())) {
          seen.add(s.toLowerCase());
          out.keySkills.push(s);
        }
      }
    }

    let companyIdx = -1;
    let lastMetaIdx = -1;
    for (let i = 0; i < topMetaLines.length; i++) {
      const line = topMetaLines[i];
      if (/quick\s+apply/i.test(line)) {
        out.isEasyApply = true;
      }
      if (NAUKRI_NAV_RE.test(line)) continue;
      if (companyIdx < 0 && isValidCompanyText(line) && !/^\d+(?:\.\d+)?$/.test(line)) {
        out.company = line;
        companyIdx = i;
        lastMetaIdx = i;
        continue;
      }
      if (/^\d+(?:\.\d+)?$/.test(line) || /\bemployees\b/i.test(line)) {
        if (/^\d+(?:\.\d+)?$/.test(line) && !out.companyRating) {
          const val = parseFloat(line);
          if (val >= 1.0 && val <= 5.0) out.companyRating = line;
        }
        if (/\bemployees\b/i.test(line) && !out.companySize) out.companySize = line;
        lastMetaIdx = i;
        continue;
      }
      if (!out.postedDate && /(?:\d+\+?\s*d\s+ago|\d+\s+(?:day|week|month|hour)s?\s+ago|posted)/i.test(line)) {
        out.postedDate = line;
        continue;
      }
      if (!out.applicantCount && /applicant/i.test(line)) {
        out.applicantCount = line;
        continue;
      }
      if (!out.salaryRange && /(?:₹|lacs?|lpa|lakhs?|cr\b|\$\d)/i.test(line) && !/not\s+disclosed/i.test(line)) {
        out.salaryRange = line;
        continue;
      }
      if (out.keySkills.length === 0 && line.includes(",") && line.split(",").length >= 3 && line.length < 180) {
        out.keySkills = line.split(",").map((s) => s.trim()).filter(Boolean);
        continue;
      }
    }

    // Identify title & location from lines between company metadata and salary/experience/skills
    const stopIdx = topMetaLines.findIndex(
      (l, idx) =>
        idx > lastMetaIdx &&
        (/not\s+disclosed/i.test(l) ||
          /\d+\s*-\s*\d+\s*yrs?\b/i.test(l) ||
          /(?:₹|lacs?|lpa|lakhs?)/i.test(l) ||
          (l.includes(",") && l.split(",").length >= 3))
    );
    const candidateEnd = stopIdx > lastMetaIdx ? stopIdx : topMetaLines.length;
    const candidates = topMetaLines
      .slice(lastMetaIdx + 1, candidateEnd)
      .filter((l) => !NAUKRI_NAV_RE.test(l) && !NOISE_TITLE_RE.test(l));

    if (candidates.length >= 2) {
      // Last candidate before salary/exp is usually location (e.g. "Remote - Remote" or "Bengaluru")
      out.location = candidates[candidates.length - 1].replace(/^remote\s*-\s*remote$/i, "Remote");
      out.title = candidates[candidates.length - 2];
      if (candidates.length >= 3 && !out.companyIndustry) {
        out.companyIndustry = candidates.slice(0, candidates.length - 2).join(" • ");
      }
    } else if (candidates.length === 1) {
      out.title = candidates[0];
    }

    if (jdIdx >= 0) {
      const jdLines = stripNaukriFooterLines(lines.slice(jdIdx + 1));
      out.description = jdLines.join("\n").trim().slice(0, 12000);
    }

    return out;
  }

  const SOCIAL_OR_BOARD_HOST_RE =
    /(?:naukri\.com|ambitionbox\.com|infoedge\.|facebook\.com|twitter\.com|x\.com|instagram\.com|youtube\.com|linkedin\.com|play\.google\.com|apps\.apple\.com)/i;

  function findAboutUsContainer(doc) {
    const headings = doc.querySelectorAll("h1, h2, h3, h4, div, span");
    for (const el of headings) {
      if (el.children.length > 0) continue;
      if (/^all\s+about\s+us$/i.test((el.innerText || el.textContent || "").trim())) {
        return el.closest("section, aside, article") || el.parentElement?.parentElement || el.parentElement;
      }
    }
    return null;
  }

  function extractNaukriDomLinks(doc = document) {
    const out = {
      companyUrl: "",
      applyUrl: "",
      companyReviews: {},
    };
    const anchors = Array.from(doc.querySelectorAll("a[href]"));
    const aboutRoot = findAboutUsContainer(doc);
    let naukriCompanyUrl = "";
    let websiteUrl = "";

    for (const a of anchors) {
      const href = String(a.href || "").trim();
      if (!/^https?:\/\//i.test(href)) continue;
      const text = (a.innerText || a.textContent || "").replace(/\s+/g, " ").trim();

      if (!out.companyReviews.reviews_url && (/\d+\s+reviews?/i.test(text) || /ambitionbox\.com.*review|naukri\.com.*review/i.test(href))) {
        out.companyReviews.reviews_url = href;
        if (/\d+\s+reviews?/i.test(text)) out.companyReviews.review_count = text;
        out.companyReviews.source = /ambitionbox\.com/i.test(href) ? "AmbitionBox" : "Naukri";
      }

      if (!out.applyUrl && /(?:go\s+to\s+company\s+site|apply\s+on\s+company\s+site|apply\s+now)/i.test(text) && !SOCIAL_OR_BOARD_HOST_RE.test(href)) {
        out.applyUrl = href;
      }

      if (!naukriCompanyUrl && /naukri\.com\/(?:.*-jobs|company\/)/i.test(href) && !/job-listings-/i.test(href)) {
        naukriCompanyUrl = href;
      }

      if (aboutRoot && aboutRoot.contains(a) && !websiteUrl && !SOCIAL_OR_BOARD_HOST_RE.test(href)) {
        websiteUrl = href;
      }
    }

    if (aboutRoot) {
      const aboutLines = (aboutRoot.innerText || aboutRoot.textContent || "")
        .replace(/\r\n/g, "\n")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      for (const line of aboutLines) {
        if (!out.companyReviews.rating && /^\d(?:\.\d)?$/.test(line)) {
          const val = parseFloat(line);
          if (val >= 1.0 && val <= 5.0) out.companyReviews.rating = line;
        } else if (!out.companyReviews.review_count && /\d+\s+reviews?/i.test(line)) {
          out.companyReviews.review_count = line;
        } else if (
          !out.companyReviews.legal_name &&
          line.length >= 6 &&
          line.length <= 120 &&
          line === line.toUpperCase() &&
          /[A-Z]{3,}/.test(line)
        ) {
          out.companyReviews.legal_name = line;
        }
      }
    }

    if (websiteUrl) {
      out.companyReviews.website_url = websiteUrl;
      out.companyUrl = websiteUrl;
    } else if (naukriCompanyUrl) {
      out.companyUrl = naukriCompanyUrl;
    }

    return out;
  }

  function queryFirst(selectors, root = document) {
    for (const sel of selectors || []) {
      const el = root.querySelector(sel);
      if (el) return { el, selector: sel };
    }
    return null;
  }

  function extractJdFromDom(hostname) {
    const platform = detectPlatform(hostname);
    const warnings = [];
    let title = "";
    let company = "";
    let jdText = "";
    let matchedSelector = "";

    // 1. Structured JSON-LD JobPosting
    const ldScripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (const script of ldScripts) {
      try {
        const parsed = JSON.parse(script.innerText);
        const jp =
          parsed?.["@type"] === "JobPosting"
            ? parsed
            : parsed?.["@graph"]?.find((item) => item?.["@type"] === "JobPosting");
        if (jp) {
          title = title || jp.title || "";
          company = company || jp.hiringOrganization?.name || "";
          if (jp.description && !jdText) {
            const doc = new DOMParser().parseFromString(jp.description, "text/html");
            jdText = (doc.body?.textContent || "").trim();
            matchedSelector = "ld+json:JobPosting";
          }
          break;
        }
      } catch (err) {
        console.warn("[CLIFF Selectors] Failed to parse JSON-LD script:", err?.message || err);
        warnings.push("json_ld_parse_failed");
      }
    }

    // 2. Platform-specific title & JD DOM selectors
    if (!title) {
      const titleHit = queryFirst(platform.titleSelectors);
      const hitText = titleHit?.el?.innerText?.trim() || "";
      if (hitText && !NOISE_TITLE_RE.test(hitText)) title = hitText;
    }

    if (jdText.length < 120) {
      for (const sel of platform.descriptionSelectors) {
        const el = document.querySelector(sel);
        const rawTxt = el?.innerText?.trim() || "";
        const txt =
          platform.key === "naukri" && rawTxt
            ? stripNaukriFooterLines(rawTxt.replace(/\r\n/g, "\n").split("\n").map((l) => l.trim()).filter(Boolean)).join("\n")
            : rawTxt;
        if (txt.length >= 160 && !el.querySelector("form textarea")) {
          jdText = txt;
          matchedSelector = sel;
          break;
        }
      }
    }

    if (!jdText) {
      warnings.push(`jd_selector_miss:${platform.key}`);
    }

    // 3. Company extraction via platform selectors, og:site_name, document.title, or URL slug
    if (!company && platform.companySelectors) {
      const compHit = queryFirstCompany(platform.companySelectors);
      if (compHit) company = compHit.text;
    }
    if (!company) {
      const ogSite = document.querySelector('meta[property="og:site_name"]')?.content?.trim();
      if (ogSite && !/ashby|greenhouse|lever|workday|linkedin|rippling|naukri/i.test(ogSite)) {
        company = ogSite;
      }
    }
    if (!company) {
      const parsedTitle = parseDocumentTitle(document.title);
      if (parsedTitle.company) company = parsedTitle.company;
    }
    if (!company && platform.companyFromPathSegment) {
      const segs = window.location.pathname.split("/").filter(Boolean);
      if (segs.length > 0) {
        try {
          const decoded = decodeURIComponent(segs[0]).replace(/[-_]+/g, " ").trim();
          company =
            decoded && decoded === decoded.toLowerCase()
              ? decoded.replace(/\b\w/g, (ch) => ch.toUpperCase())
              : decoded;
        } catch (err) {
          console.warn("[CLIFF Selectors] Failed to decode company path segment:", err?.message || err);
          company = segs[0];
        }
      }
    }

    const fallbackDocTitle = document.title.split("|")[0].split("-")[0].trim();
    return {
      platform: platform.key,
      platformLabel: platform.label,
      title: title || (NOISE_TITLE_RE.test(fallbackDocTitle) ? "" : fallbackDocTitle),
      company,
      jd_text: jdText.slice(0, 12000),
      matched_selector: matchedSelector,
      selector_warnings: warnings,
    };
  }

  window.__CLIFF_ATS_SELECTORS__ = {
    ATS_SELECTORS,
    detectPlatform,
    queryFirst,
    queryFirstCompany,
    parseDocumentTitle,
    extractLinkedinTextFields,
    extractNaukriTextFields,
    extractNaukriDomLinks,
    extractJdFromDom,
  };
})();
