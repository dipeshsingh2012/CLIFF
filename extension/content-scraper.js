// CLIFF Content Scraper - LinkedIn & ATS Job Ingestion
(function () {
  console.log("[CLIFF] Content Scraper initialized on", window.location.href);

  const API_BASE = "https://cliff-backend-prod-gimnyg4ehq-uc.a.run.app/api";
  const CLIFF_APP_BASE = "http://localhost:8080";

  function buildCliffJobUrl(jobId) {
    return jobId ? `${CLIFF_APP_BASE}/jobs/${encodeURIComponent(String(jobId))}` : CLIFF_APP_BASE;
  }

  function detectSourcePlatform(hostname) {
    if (window.__CLIFF_ATS_SELECTORS__) {
      return window.__CLIFF_ATS_SELECTORS__.detectPlatform(hostname).label;
    }
    return "Web";
  }

  function htmlToPlainText(rawHtml) {
    if (!rawHtml || typeof rawHtml !== "string") return "";
    try {
      const doc = new DOMParser().parseFromString(rawHtml, "text/html");
      return (doc.body?.textContent || "").replace(/\n{3,}/g, "\n\n").trim();
    } catch (err) {
      console.warn("[CLIFF Scraper] DOMParser failed, using tag-strip fallback:", err?.message || err);
      return rawHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    }
  }

  function canonicalizeJobUrl(rawHref) {
    let jobUrl = (rawHref || "").split("?")[0].split("#")[0];
    try {
      const urlObj = new URL(rawHref);
      const host = urlObj.hostname.toLowerCase();
      if (host.includes("linkedin.com")) {
        const currentJobId = urlObj.searchParams.get("currentJobId");
        if (currentJobId) return `https://www.linkedin.com/jobs/view/${currentJobId}/`;
        const viewMatch = urlObj.pathname.match(/\/jobs\/view\/(\d+)/);
        if (viewMatch) return `https://www.linkedin.com/jobs/view/${viewMatch[1]}/`;
      }
      if (host.includes("ashbyhq.com")) {
        const cleanPath = urlObj.pathname.replace(/\/application\/?$/i, "").replace(/\/+$/, "");
        return `${urlObj.origin}${cleanPath}`;
      }
      if (host === "ats.rippling.com") {
        const cleanPath = urlObj.pathname.replace(/\/(?:application|apply)\/?$/i, "").replace(/\/+$/, "");
        return `${urlObj.origin}${cleanPath}`;
      }
      if (host === "naukri.com" || host.endsWith(".naukri.com")) {
        const cleanPath = urlObj.pathname.replace(/\/+$/, "");
        return `https://www.naukri.com${cleanPath}`;
      }
      return `${urlObj.origin}${urlObj.pathname.replace(/\/+$/, "")}`;
    } catch (err) {
      console.warn("[CLIFF Scraper] URL canonicalization failed:", err?.message || err);
      return jobUrl;
    }
  }

  function extractAtsStructuredFields() {
    const out = {
      title: "",
      company: "",
      location: "",
      workplaceType: "",
      employmentType: "",
      salaryRange: "",
      rawDescription: "",
      companyLogo: ""
    };
    const selApi = window.__CLIFF_ATS_SELECTORS__;
    if (!selApi) return out;

    const dom = selApi.extractJdFromDom(window.location.hostname);
    out.title = dom.title || "";
    out.company = dom.company || "";
    out.rawDescription = dom.jd_text || "";

    const platformCfg = selApi.detectPlatform(window.location.hostname);
    const logoHit = selApi.queryFirst(platformCfg.logoSelectors);
    if (logoHit?.el) {
      if (logoHit.el.src) out.companyLogo = logoHit.el.src;
      if (!out.company && logoHit.el.alt && !/logo/i.test(logoHit.el.alt.trim())) {
        out.company = logoHit.el.alt.trim();
      }
    }

    const leftPaneHit = selApi.queryFirst(platformCfg.leftPaneSelectors);
    if (leftPaneHit?.el) {
      const sections = leftPaneHit.el.querySelectorAll("div, section");
      for (const sec of sections) {
        const label = sec.querySelector("h2, h3, h4, dt")?.innerText?.trim()?.toLowerCase() || "";
        const val = sec.querySelector("p, dd")?.innerText?.trim() || "";
        if (!label || !val) continue;
        if (label.includes("location type") && !out.workplaceType) out.workplaceType = val;
        else if (label.includes("location") && !out.location) out.location = val;
        else if (label.includes("employment type") && !out.employmentType) out.employmentType = val;
        else if (label.includes("compensation") && !out.salaryRange) out.salaryRange = val;
      }
    }
    return out;
  }

  function extractNaukriFields(platformCfg) {
    const out = { location: "", salaryRange: "", postedDate: "", applicantCount: "", keySkills: [] };
    if (!platformCfg) return out;
    const selApi = window.__CLIFF_ATS_SELECTORS__;
    const locHit = selApi?.queryFirst(platformCfg.locationSelectors);
    if (locHit?.el?.innerText?.trim()) out.location = locHit.el.innerText.trim();

    const salHit = selApi?.queryFirst(platformCfg.salarySelectors);
    const salText = salHit?.el?.innerText?.trim() || "";
    if (salText && !/not\s+disclosed/i.test(salText)) out.salaryRange = salText;

    for (const sel of platformCfg.statsSelectors || []) {
      document.querySelectorAll(sel).forEach((el) => {
        const txt = (el.innerText || "").replace(/\s+/g, " ").trim();
        if (!out.postedDate && /posted|ago/i.test(txt)) out.postedDate = txt;
        else if (!out.applicantCount && /applicant/i.test(txt)) out.applicantCount = txt;
      });
    }

    const seen = new Set();
    for (const sel of platformCfg.keySkillSelectors || []) {
      document.querySelectorAll(sel).forEach((el) => {
        const skill = (el.innerText || "").replace(/\s+/g, " ").trim();
        if (skill && skill.length <= 60 && !seen.has(skill.toLowerCase())) {
          seen.add(skill.toLowerCase());
          out.keySkills.push(skill);
        }
      });
    }
    return out;
  }

  function extractJobDetails() {
    let title = "";
    let company = "";
    let location = "";
    let rawDescription = "";
    let salaryRange = "";
    let workplaceType = "";
    let employmentType = "";
    let seniorityLevel = "";
    let isEasyApply = false;
    let applicantCount = "";
    let postedDate = "";
    let companyLogo = "";
    let companyUrl = "";
    let companySize = "";
    let companyIndustry = "";
    let hiringManager = null;
    let applyUrl = "";
    let topSkills = [];
    let companyReviews = {};

    // 0. Scope to active job detail container (crucial for LinkedIn /jobs/search/ two-column layouts)
    const detailPane = 
      document.querySelector(".jobs-search__job-details--container") ||
      document.querySelector(".scaffold-layout__detail") ||
      document.querySelector(".jobs-details__main-content") ||
      document.querySelector(".job-details-jobs-unified-top-card__container") ||
      document;

    // A. Parse Schema.org JSON-LD if available on the page
    try {
      const ldScripts = document.querySelectorAll('script[type="application/ld+json"]');
      for (const script of ldScripts) {
        const json = JSON.parse(script.innerText);
        const data = json["@type"] === "JobPosting" ? json : (json["@graph"] ? json["@graph"].find(i => i["@type"] === "JobPosting") : null);
        if (data) {
          if (data.title && !/^\d+\s+jobs?\b/i.test(data.title)) title = data.title;
          if (data.hiringOrganization?.name) company = data.hiringOrganization.name;
          if (data.hiringOrganization?.sameAs) companyUrl = data.hiringOrganization.sameAs;
          if (data.hiringOrganization?.logo) companyLogo = data.hiringOrganization.logo;
          if (data.employmentType) employmentType = data.employmentType.replace(/_/g, " ").toLowerCase();
          if (data.datePosted) postedDate = data.datePosted;
          const primaryLoc = Array.isArray(data.jobLocation) ? data.jobLocation[0] : data.jobLocation;
          const locAddr = primaryLoc?.address;
          if (locAddr?.addressLocality || locAddr?.addressRegion || locAddr?.addressCountry) {
            location = [locAddr.addressLocality, locAddr.addressRegion, locAddr.addressCountry]
              .filter(Boolean)
              .join(", ");
          }
          if (data.baseSalary?.value) {
            const v = data.baseSalary.value;
            salaryRange = `${data.baseSalary.currency || "$"} ${v.minValue || ""} - ${v.maxValue || ""} ${v.unitText || ""}`.trim();
          }
          if (data.description && !rawDescription) {
            rawDescription = htmlToPlainText(data.description).slice(0, 12000);
          }
          if (data.jobLocationType && /telecommute|remote/i.test(String(data.jobLocationType))) {
            workplaceType = "Remote";
          }
          break;
        }
      }
    } catch (e) {
      // JSON-LD parsing optional fallback
    }

    // A2. Centralized ATS extraction (Ashby, Greenhouse, Lever, Workday via ATS_SELECTORS)
    const sourcePlatform = detectSourcePlatform(window.location.hostname);
    if (sourcePlatform !== "LinkedIn") {
      const ats = extractAtsStructuredFields();
      if (!title && ats.title) title = ats.title;
      if (!company && ats.company) company = ats.company;
      if (!location && ats.location) location = ats.location;
      if (!workplaceType && ats.workplaceType) workplaceType = ats.workplaceType;
      if (!employmentType && ats.employmentType) employmentType = ats.employmentType;
      if (!salaryRange && ats.salaryRange) salaryRange = ats.salaryRange;
      if (!companyLogo && ats.companyLogo) companyLogo = ats.companyLogo;
      if (ats.rawDescription && ats.rawDescription.length > rawDescription.length) {
        rawDescription = ats.rawDescription;
      }
      if (sourcePlatform === "Naukri") {
        const selApi = window.__CLIFF_ATS_SELECTORS__;
        const platformCfg = selApi?.detectPlatform(window.location.hostname);
        const nkDom = extractNaukriFields(platformCfg);
        const nkText = selApi?.extractNaukriTextFields
          ? selApi.extractNaukriTextFields(document.body?.innerText || "")
          : null;

        if (!title && nkText?.title) title = nkText.title;
        if (!company && nkText?.company) company = nkText.company;
        if (!location) location = nkDom.location || nkText?.location || "";
        if (!salaryRange) salaryRange = nkDom.salaryRange || nkText?.salaryRange || "";
        if (!postedDate) postedDate = nkDom.postedDate || nkText?.postedDate || "";
        if (!applicantCount) applicantCount = nkDom.applicantCount || nkText?.applicantCount || "";
        if (!companySize && nkText?.companySize) companySize = nkText.companySize;
        if (!companyIndustry && nkText?.companyIndustry) companyIndustry = nkText.companyIndustry;
        if (!isEasyApply && nkText?.isEasyApply) isEasyApply = true;
        if (nkText?.description && nkText.description.length >= 120 && rawDescription.length < 160) {
          rawDescription = nkText.description;
        }
        const mergedSkills = nkDom.keySkills.length > 0 ? nkDom.keySkills : (nkText?.keySkills || []);
        if (mergedSkills.length > 0) {
          topSkills = mergedSkills;
          if (rawDescription && !/key skills:/i.test(rawDescription)) {
            rawDescription = `${rawDescription}\n\nKey Skills: ${mergedSkills.join(", ")}`.trim();
          }
        }
        const nkLinks = selApi?.extractNaukriDomLinks ? selApi.extractNaukriDomLinks(document) : null;
        if (nkLinks) {
          if (!companyUrl && nkLinks.companyUrl) companyUrl = nkLinks.companyUrl;
          if (!applyUrl && nkLinks.applyUrl) applyUrl = nkLinks.applyUrl;
          if (nkLinks.companyReviews && Object.keys(nkLinks.companyReviews).length > 0) {
            companyReviews = { ...nkLinks.companyReviews };
          }
        }
        if (nkText?.companyRating && !companyReviews.rating) {
          companyReviews = { ...companyReviews, rating: nkText.companyRating, source: companyReviews.source || "Naukri" };
        }
      }
    }

    // B. Title Selectors (scoped to detailPane first to avoid capturing search results count like "2 jobs in India")
    if (!title) {
      const titleSelectors = [
        ".job-details-jobs-unified-top-card__job-title h1",
        ".job-details-jobs-unified-top-card__job-title h2",
        ".job-details-jobs-unified-top-card__job-title a",
        ".job-details-jobs-unified-top-card__job-title",
        ".jobs-unified-top-card__job-title",
        "h1.topcard__title",
        "h1.jobs-details-top-card__job-title",
        ".jobs-details__main-content h1",
        ".jobs-details__main-content h2",
        ".jobs-search__job-details--container h1",
        ".jobs-search__job-details--container h2",
        "h1.t-24"
      ];

      for (const sel of titleSelectors) {
        const el = detailPane.querySelector(sel) || document.querySelector(sel);
        if (el && el.innerText.trim()) {
          const text = el.innerText.trim();
          // Ignore search results counter headings like "2 jobs in India" or "10 results"
          if (!/^\d+\s+jobs?\b/i.test(text) && !/^\d+\s+results?\b/i.test(text)) {
            title = text;
            break;
          }
        }
      }
    }

    // C. Company Selectors (centralized in ats-selectors.js, iterating all matches to skip logo-only links)
    if (!company) {
      const selApi = window.__CLIFF_ATS_SELECTORS__;
      const platformCfg = selApi?.detectPlatform(window.location.hostname);
      const companySelectors = platformCfg?.companySelectors || [
        ".job-details-jobs-unified-top-card__company-name a",
        ".job-details-jobs-unified-top-card__company-name",
        ".jobs-unified-top-card__company-name a",
        ".jobs-unified-top-card__company-name",
        ".jobs-unified-top-card__subtitle-primary-grouping a",
        "a.topcard__org-name-link",
        ".topcard__flavor--black-link",
        ".jobs-details-top-card__company-url",
        'main a[href*="/company/"]',
        ".company-name"
      ];
      if (selApi?.queryFirstCompany) {
        const hit =
          selApi.queryFirstCompany(companySelectors, detailPane) ||
          selApi.queryFirstCompany(companySelectors, document);
        if (hit) {
          company = hit.text;
          if (hit.href) companyUrl = hit.href;
        }
      } else {
        for (const sel of companySelectors) {
          const el = detailPane.querySelector(sel) || document.querySelector(sel);
          if (el && el.innerText.trim()) {
            company = el.innerText.trim();
            if (el.tagName === "A" && el.href) companyUrl = el.href;
            break;
          }
        }
      }
    }

    // D. Location Selectors
    if (!location) {
      const locationSelectors = [
        ".job-details-jobs-unified-top-card__primary-description-container span.tvm__text",
        ".jobs-unified-top-card__bullet",
        ".topcard__flavor--bullet",
        ".job-details-jobs-unified-top-card__workplace-type",
        ".jobs-details-top-card__bullet"
      ];
      for (const sel of locationSelectors) {
        const el = detailPane.querySelector(sel) || document.querySelector(sel);
        if (el && el.innerText.trim()) {
          location = el.innerText.trim();
          break;
        }
      }
    }

    // E. Mode of Work / Workplace Type (Remote / Hybrid / On-site)
    const workplaceSelectors = [
      ".job-details-jobs-unified-top-card__workplace-type",
      ".jobs-unified-top-card__workplace-type",
      ".ui-label--workplace-type",
      ".jobs-description-details__item--workplace-type",
      ".job-details-jobs-unified-top-card__bullet"
    ];
    for (const sel of workplaceSelectors) {
      const el = detailPane.querySelector(sel);
      if (el && el.innerText.trim()) {
        const text = el.innerText.trim();
        if (/remote|hybrid|on-site|onsite/i.test(text)) {
          workplaceType = text;
          break;
        }
      }
    }

    if (!workplaceType) {
      const searchTarget = (location + " " + title + " " + (detailPane.innerText || "")).slice(0, 2500);
      if (/\b(remote|wfh|work from home|telecommute)\b/i.test(searchTarget)) {
        workplaceType = "Remote";
      } else if (/\b(hybrid)\b/i.test(searchTarget)) {
        workplaceType = "Hybrid";
      } else if (/\b(on-site|onsite|in-office)\b/i.test(searchTarget)) {
        workplaceType = "On-site";
      }
    }

    // Clean and normalize (e.g. "(Hybrid)" -> "Hybrid", "Onsite" -> "On-site")
    if (/remote/i.test(workplaceType)) workplaceType = "Remote";
    else if (/hybrid/i.test(workplaceType)) workplaceType = "Hybrid";
    else if (/on-?site|office/i.test(workplaceType)) workplaceType = "On-site";

    // F. Insight Pills: Employment Type, Seniority, Company Size & Industry
    const insightItems = detailPane.querySelectorAll(".job-details-jobs-unified-top-card__job-insight, .jobs-unified-top-card__job-insight, .jobs-box__group");
    insightItems.forEach(item => {
      const text = item.innerText.trim();
      if (!employmentType && /\b(Full-time|Part-time|Contract|Temporary|Internship)\b/i.test(text)) {
        const match = text.match(/\b(Full-time|Part-time|Contract|Temporary|Internship)\b/i);
        if (match) employmentType = match[1];
      }
      if (!seniorityLevel && /\b(Entry level|Associate|Mid-Senior level|Director|Executive|Internship)\b/i.test(text)) {
        const match = text.match(/\b(Entry level|Associate|Mid-Senior level|Director|Executive|Internship)\b/i);
        if (match) seniorityLevel = match[1];
      }
      if (!companySize && /\b\d+[\d,]*\s*-\s*\d+[\d,]*\s+employees\b|\b\d+[\d,]*\+\s+employees\b/i.test(text)) {
        const match = text.match(/\b\d+[\d,]*\s*-\s*\d+[\d,]*\s+employees\b|\b\d+[\d,]*\+\s+employees\b/i);
        if (match) companySize = match[0];
      }
      if (!salaryRange && /(\$\d{2,3}(?:,\d{3})*(?:\s*-\s*\$\d{2,3}(?:,\d{3})*)?(?:\s*(?:k|usd|per year|\/yr|\/hr))?|₹\s*\d+(?:,\d+)*(?:\s*-\s*₹?\s*\d+(?:,\d+)*)?(?:\s*(?:lakhs?|lpa|\/yr))?)/i.test(text)) {
        const match = text.match(/(\$\d{2,3}(?:,\d{3})*(?:\s*-\s*\$\d{2,3}(?:,\d{3})*)?(?:\s*(?:k|usd|per year|\/yr|\/hr))?|₹\s*\d+(?:,\d+)*(?:\s*-\s*₹?\s*\d+(?:,\d+)*)?(?:\s*(?:lakhs?|lpa|\/yr))?)/i);
        if (match) salaryRange = match[0];
      }
    });

    // G. Easy Apply Detection
    const applyButtons = detailPane.querySelectorAll("button.jobs-apply-button, .jobs-apply-button--top-card, button[aria-label*='Apply']");
    for (const btn of applyButtons) {
      const label = (btn.innerText + " " + (btn.getAttribute("aria-label") || "")).toLowerCase();
      if (label.includes("easy apply")) {
        isEasyApply = true;
        break;
      }
    }

    // H. Applicant Count & Velocity
    const applicantEl = detailPane.querySelector(".jobs-unified-top-card__applicant-count");
    if (applicantEl && applicantEl.innerText.trim()) {
      applicantCount = applicantEl.innerText.trim();
    } else {
      const descSpans = detailPane.querySelectorAll(".job-details-jobs-unified-top-card__primary-description-container span, .jobs-unified-top-card__primary-description span, span.tvm__text");
      for (const s of descSpans) {
        if (/applicant/i.test(s.innerText)) {
          applicantCount = s.innerText.trim();
          break;
        }
      }
    }


    // I. Posted Date / Freshness
    const postedEl = detailPane.querySelector(".posted-time-ago__text, time");
    if (postedEl && postedEl.innerText.trim()) {
      postedDate = postedEl.innerText.trim();
    } else {
      const descSpans = detailPane.querySelectorAll(".job-details-jobs-unified-top-card__primary-description-container span, .jobs-unified-top-card__primary-description span");
      for (const s of descSpans) {
        if (/ago|posted|reposted/i.test(s.innerText)) {
          postedDate = s.innerText.trim();
          break;
        }
      }
    }

    // J. Company Logo
    const logoEl = detailPane.querySelector(".job-details-jobs-unified-top-card__company-logo img, .jobs-unified-top-card__company-logo img, img.evi-image");
    if (logoEl && logoEl.src) {
      companyLogo = logoEl.src;
    }

    // K. Hiring Team / Recruiter Card Extraction
    const hirerSection = detailPane.querySelector(".hirer-card, .hirer-card__hirer-information, .jobs-poster");
    if (hirerSection) {
      const nameEl = hirerSection.querySelector(".jobs-poster__name, strong, .app-aware-link");
      const titleEl = hirerSection.querySelector(".jobs-poster__headline, .text-body-small, .hirer-card__hirer-headline");
      const linkEl = hirerSection.querySelector("a[href*='/in/']");

      if (nameEl && nameEl.innerText.trim()) {
        hiringManager = {
          name: nameEl.innerText.trim(),
          title: titleEl ? titleEl.innerText.trim() : "Talent Acquisition / Recruiter",
          profile_url: linkEl ? linkEl.href : ""
        };
      }
    }

    // L. Try expanding "Show more" button if collapsed
    const showMoreBtn = detailPane.querySelector('button[aria-label*="Show more"], .jobs-description__footer-button, button.show-more-less-html__button');
    if (showMoreBtn) {
      try {
        showMoreBtn.click();
      } catch (err) {
        console.debug("[CLIFF Scraper] Expand 'Show more' click skipped:", err?.message || err);
      }
    }

    // M. Description Selectors
    const descSelectors = [
      "#job-details",
      ".jobs-description__content",
      ".jobs-box__html-content",
      ".description__text",
      ".show-more-less-html__markup",
      ".jobs-description-content__text"
    ];
    for (const sel of descSelectors) {
      const el = detailPane.querySelector(sel) || document.querySelector(sel);
      if (el && el.innerText.trim().length > 50) {
        rawDescription = el.innerText.trim();
        break;
      }
    }

    // Clean up trailing button artifacts from description
    if (rawDescription) {
      rawDescription = rawDescription.replace(/Show\s+(more|less)\s*$/i, "").trim();
    }

    // N. Fallbacks (document.title + LinkedIn SDUI body text parsing before hard defaults)
    const selApi = window.__CLIFF_ATS_SELECTORS__;
    const titleMeta = selApi?.parseDocumentTitle ? selApi.parseDocumentTitle(document.title) : null;
    if (!title) {
      if (titleMeta?.title && !/^naukri(?:\.com|\s+toptier|\s+360)?$/i.test(titleMeta.title)) {
        title = titleMeta.title;
      } else {
        const docTitle = document.title.split("|")[0].split("-")[0].trim();
        title =
          !/^\d+\s+jobs?\b/i.test(docTitle) && !/^naukri(?:\.com|\s+toptier|\s+360)?$/i.test(docTitle)
            ? docTitle
            : "Job Opportunity";
      }
    }
    if (!company && titleMeta?.company) {
      company = titleMeta.company;
    }
    if (!location && titleMeta?.location) {
      location = titleMeta.location;
    }

    if (sourcePlatform === "LinkedIn" && selApi?.extractLinkedinTextFields && (!company || !location || !rawDescription)) {
      const bodyText = rawDescription || document.body.innerText || "";
      const extracted = selApi.extractLinkedinTextFields(bodyText, title);
      if (!company && extracted.company) company = extracted.company;
      if (!location && extracted.location) location = extracted.location;
      if (!rawDescription && extracted.description) rawDescription = extracted.description;
    }

    if (!company) company = "Unknown Company";
    if (!location) location = "Remote / Unspecified";
    if (!rawDescription) {
      const bodyText = document.body.innerText;
      rawDescription = bodyText.slice(0, 3000);
    }

    // O. Canonical URL construction (LinkedIn, Ashby /application stripping, generic ATS)
    const jobUrl = canonicalizeJobUrl(window.location.href);

    return {
      title,
      company,
      location,
      url: jobUrl,
      raw_description: rawDescription,
      salary_range: salaryRange,
      workplace_type: workplaceType,
      employment_type: employmentType,
      seniority_level: seniorityLevel,
      is_easy_apply: isEasyApply,
      applicant_count: applicantCount,
      posted_date: postedDate,
      company_logo: companyLogo,
      company_url: companyUrl,
      company_size: companySize,
      company_industry: companyIndustry,
      hiring_manager: hiringManager,
      apply_url: applyUrl,
      top_skills: topSkills,
      company_reviews: companyReviews,
      source: sourcePlatform
    };
  }

  function cacheJobContext(jobData, savedJobId = null, matchScore = null) {
    try {
      if (!chrome?.storage?.local || !jobData?.url) return;
      const jdText = String(jobData.raw_description || "").trim();
      if (jdText.length < 80 && !savedJobId) return;
      const key = canonicalizeJobUrl(jobData.url);
      chrome.storage.local.get(["cliff_cached_jds"], (res) => {
        if (chrome.runtime?.lastError) return;
        const map = (res && typeof res.cliff_cached_jds === "object" && res.cliff_cached_jds) || {};
        const prev = map[key] || {};
        map[key] = {
          job_id: savedJobId ?? prev.job_id ?? null,
          match_score: matchScore ?? prev.match_score ?? null,
          title: jobData.title || prev.title || "",
          company: jobData.company || prev.company || "",
          jd_text: (jdText || prev.jd_text || "").slice(0, 12000),
          job_url: key,
          ats_domain: window.location.hostname,
          cached_at: new Date().toISOString(),
        };
        const keys = Object.keys(map);
        if (keys.length > 25) {
          keys
            .sort((a, b) => String(map[a]?.cached_at || "").localeCompare(String(map[b]?.cached_at || "")))
            .slice(0, keys.length - 25)
            .forEach((oldKey) => delete map[oldKey]);
        }
        chrome.storage.local.set({ cliff_cached_jds: map });
      });
    } catch (err) {
      console.warn("[CLIFF Scraper] Failed to cache JD in chrome.storage:", err?.message || err);
    }
  }

  let isSavingJob = false;

  async function handleSaveJob() {
    if (isSavingJob) return;
    isSavingJob = true;
    const dock = window.__CLIFF_DOCK__;
    const jobData = extractJobDetails();
    cacheJobContext(jobData);
    dock?.setActionBusy("save-job", "Saving...");

    // Send ingestion payload via background worker (not subject to webpage CORS)
    const sendViaBackground = () => new Promise((resolve, reject) => {
      if (!chrome.runtime?.sendMessage) {
        return reject(new Error("chrome.runtime not available"));
      }
      chrome.runtime.sendMessage({ action: "ingest_job", jobData }, (response) => {
        if (chrome.runtime.lastError) {
          return reject(new Error(chrome.runtime.lastError.message));
        }
        if (!response || !response.success) {
          return reject(new Error(response?.error || "Ingestion failed"));
        }
        resolve(response.data);
      });
    });

    try {
      let result;
      try {
        result = await sendViaBackground();
      } catch (bgErr) {
        console.warn("[CLIFF] Background proxy failed, attempting direct fetch:", bgErr);
        const response = await fetch(`${API_BASE}/jobs`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(jobData)
        });
        if (!response.ok) throw new Error("HTTP " + response.status);
        result = await response.json();
      }

      const savedJobId = result.job?.id ?? result.id ?? null;
      const score = result.job?.match_score ?? result.intelligence?.match_score ?? 80;
      const cliffJobUrl = buildCliffJobUrl(savedJobId);
      if (savedJobId) {
        cacheJobContext(jobData, savedJobId, score);
      }
      const toastLabel =
        result.action === "unchanged" ? `✓ Already in CLIFF (${score}% Match)` : `✓ Saved to CLIFF (${score}% Match)`;
      dock?.setActionBusy("save-job", "");
      applySavedDockState(savedJobId, score);
      dock?.showToast(toastLabel, {
        color: "#34d399",
        linkHref: cliffJobUrl,
        linkText: "Open in CLIFF ↗",
        durationMs: 4500,
      });
    } catch (err) {
      console.warn("[CLIFF] Ingest failed:", err);
      dock?.setActionBusy("save-job", "");
      dock?.showToast(`Sync failed: ${err.message || "Check console"}`, {
        color: "#f87171",
        durationMs: 3500,
      });
    } finally {
      isSavingJob = false;
    }
  }

  function applySavedDockState(savedJobId, score) {
    const dock = window.__CLIFF_DOCK__;
    if (!dock) return;
    const savedLabel = typeof score === "number" ? `✓ Saved (${score}%)` : "✓ Saved";
    dock.updateAction?.("save-job", { label: savedLabel, primary: false, variant: "success" });
    dock.registerAction({
      id: "open-cliff",
      label: "Open in CLIFF ↗",
      href: buildCliffJobUrl(savedJobId),
      order: 2,
    });
  }

  function restoreSavedDockStateForUrl(canonicalUrl) {
    try {
      if (!chrome?.storage?.local || !canonicalUrl) return;
      chrome.storage.local.get(["cliff_cached_jds"], (res) => {
        if (chrome.runtime?.lastError) return;
        const entry = res?.cliff_cached_jds?.[canonicalUrl];
        if (entry?.job_id) {
          applySavedDockState(entry.job_id, entry.match_score);
        }
      });
    } catch (err) {
      console.warn("[CLIFF Scraper] Failed to restore saved dock state:", err?.message || err);
    }
  }

  // Register "Save Job" action in the unified CLIFF floating dock & cache JD for cross-tab autofill
  function registerDockSaveAction() {
    let jobData = null;
    try {
      jobData = extractJobDetails();
      cacheJobContext(jobData);
    } catch (err) {
      console.warn("[CLIFF Scraper] Initial JD cache extraction failed:", err?.message || err);
    }
    if (!window.__CLIFF_DOCK__) return;
    window.__CLIFF_DOCK__.removeAction?.("open-cliff");
    window.__CLIFF_DOCK__.registerAction({
      id: "save-job",
      label: "Save Job",
      primary: true,
      order: 1,
      onClick: handleSaveJob,
    });
    restoreSavedDockStateForUrl(jobData?.url || canonicalizeJobUrl(window.location.href));
  }

  // Run on page load and observe DOM changes (for LinkedIn / ATS single-page navigation)
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      setTimeout(registerDockSaveAction, 800);
    });
  } else {
    setTimeout(registerDockSaveAction, 800);
  }

  // Re-check when URL changes in single-page apps
  let lastUrl = location.href;
  new MutationObserver(() => {
    const url = location.href;
    if (url !== lastUrl) {
      lastUrl = url;
      setTimeout(registerDockSaveAction, 800);
    }
  }).observe(document, { subtree: true, childList: true });

  // Listen for messages from popup
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "scrape_job") {
      const details = extractJobDetails();
      cacheJobContext(details);
      sendResponse({ success: true, job: details });
    }
    return true;
  });
})();

