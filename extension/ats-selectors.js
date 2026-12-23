// CLIFF Centralized ATS DOM Selector Map
// Single source of truth for Ashby, Greenhouse, Lever, Workday, Rippling, and LinkedIn selectors.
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
    /^(?:linkedin|greenhouse|lever|ashby|workday|rippling|jobs?|follow|following|save|apply|easy apply|home|network|messaging|notifications|me|for business|reactivate premium.*)$/i;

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
    const raw = String(docTitle || "").replace(/^\(\d+\)\s*/, "").trim();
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
      if (titleHit?.el?.innerText?.trim()) title = titleHit.el.innerText.trim();
    }

    if (jdText.length < 120) {
      for (const sel of platform.descriptionSelectors) {
        const el = document.querySelector(sel);
        const txt = el?.innerText?.trim() || "";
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
      if (ogSite && !/ashby|greenhouse|lever|workday|linkedin|rippling/i.test(ogSite)) {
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

    return {
      platform: platform.key,
      platformLabel: platform.label,
      title: title || document.title.split("|")[0].split("-")[0].trim(),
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
    extractJdFromDom,
  };
})();
