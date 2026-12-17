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
      titleSelectors: [
        ".job-details-jobs-unified-top-card__job-title h1",
        ".job-details-jobs-unified-top-card__job-title h2",
        ".jobs-unified-top-card__job-title",
        "h1.topcard__title",
      ],
      descriptionSelectors: [
        "#job-details",
        ".jobs-description__content",
        ".jobs-box__html-content",
        ".description__text",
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

    // 3. Company extraction via og:site_name or URL slug
    if (!company) {
      const ogSite = document.querySelector('meta[property="og:site_name"]')?.content?.trim();
      if (ogSite && !/ashby|greenhouse|lever|workday|linkedin|rippling/i.test(ogSite)) {
        company = ogSite;
      }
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
    extractJdFromDom,
  };
})();
