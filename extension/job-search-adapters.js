// CLIFF Multi-Site Job Search Adapter Registry
// Single source of truth for search-result extraction and on-page filter application
// across Naukri, LinkedIn, Indeed, Foundit, Wellfound, and Instahyre.
(function (global) {
  if (global.__CLIFF_SEARCH_ADAPTERS__) return;

  function cleanText(el) {
    return (el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
  }

  function firstText(root, selectors) {
    for (const sel of selectors || []) {
      const el = root.querySelector(sel);
      const txt = cleanText(el);
      if (txt) return txt;
    }
    return "";
  }

  function resolveHttpUrl(href, baseUrl) {
    if (!href) return "";
    try {
      const resolved = new URL(href, baseUrl || window.location.href);
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return "";
      return resolved.href;
    } catch {
      return "";
    }
  }

  function collectSkills(root, selectors, limit = 10) {
    const out = [];
    const seen = new Set();
    for (const sel of selectors || []) {
      root.querySelectorAll(sel).forEach((el) => {
        const t = cleanText(el);
        if (t && t.length <= 45 && !seen.has(t.toLowerCase())) {
          seen.add(t.toLowerCase());
          out.push(t);
        }
      });
      if (out.length >= limit) break;
    }
    return out.slice(0, limit);
  }

  function extractCardsGeneric(doc, cfg, limit = 25) {
    const seenUrls = new Set();
    const cards = [];
    let nodes = [];
    for (const sel of cfg.cardSelectors) {
      const found = Array.from(doc.querySelectorAll(sel));
      if (found.length > 0) {
        nodes = found;
        break;
      }
    }

    for (const card of nodes) {
      if (cards.length >= limit) break;
      let linkEl = null;
      for (const sel of cfg.linkSelectors) {
        const candidate = card.querySelector(sel);
        if (candidate && candidate.getAttribute("href")) {
          linkEl = candidate;
          break;
        }
      }
      const rawHref = linkEl?.getAttribute("href") || "";
      const url = resolveHttpUrl(rawHref, doc.location?.href);
      if (!url || seenUrls.has(url)) continue;
      if (cfg.urlMustMatch && !cfg.urlMustMatch.test(url)) continue;

      const title = firstText(card, cfg.titleSelectors) || cleanText(linkEl);
      if (!title || title.length < 2) continue;

      seenUrls.add(url);
      cards.push({
        url,
        site: cfg.key,
        title: title.slice(0, 240),
        company: firstText(card, cfg.companySelectors).slice(0, 180),
        location: firstText(card, cfg.locationSelectors).slice(0, 150),
        experience: firstText(card, cfg.experienceSelectors).slice(0, 70),
        salary: firstText(card, cfg.salarySelectors).slice(0, 90),
        posted: firstText(card, cfg.postedSelectors).slice(0, 70),
        skills: collectSkills(card, cfg.skillSelectors, 10),
        snippet: firstText(card, cfg.snippetSelectors).slice(0, 500),
      });
    }
    return cards;
  }

  const ADAPTERS = {
    naukri: {
      key: "naukri",
      label: "Naukri",
      hostPatterns: ["naukri.com"],
      filterContainerSelectors: [
        "[class*='filter']",
        "[class*='Filter']",
        "aside",
        "[data-filter-id]",
      ],
      filterGroupSelectors: [
        "[data-filter-id]",
        "[class*='filter-section']",
        "[class*='filterOptns']",
        "[class*='styles_filter']",
        "section",
      ],
      filterHeadingSelectors: ["h3", "h4", "[class*='heading']", "[class*='title']", "span[class*='label']"],
      viewMorePattern: /^view\s+more|\+\s*\d+\s*more/i,
      cardSelectors: [
        "div.srp-jobtuple-wrapper",
        "article.jobTuple",
        "[class*='cust-job-tuple']",
        "[class*='srp-jobtuple']",
      ],
      linkSelectors: ["a.title", "a[href*='job-listings-']", "h2 a", "a[title]"],
      titleSelectors: ["a.title", "h2 a", "[class*='row1'] a"],
      companySelectors: ["a.comp-name", "[class*='comp-name']", "a[class*='subTitle']"],
      locationSelectors: ["span.locWdth", "[class*='loc-wrap']", "[class*='location']"],
      experienceSelectors: ["span.expwdth", "[class*='exp-wrap']", "[class*='experience']"],
      salarySelectors: ["span.sal-wrap", "[class*='sal-wrap']", "[class*='salary']"],
      postedSelectors: ["span.job-post-day", "[class*='job-post-day']", "[class*='freshness']"],
      skillSelectors: ["ul.tags-gt li", "[class*='tag-li']", "[class*='dot-gt']"],
      snippetSelectors: ["span.job-desc", "[class*='job-desc']", "[class*='row4']"],
    },
    linkedin: {
      key: "linkedin",
      label: "LinkedIn",
      hostPatterns: ["linkedin.com"],
      filterContainerSelectors: [".search-reusables__filters-bar-grouping", "header", ".artdeco-modal"],
      filterGroupSelectors: ["fieldset", ".search-reusables__filter-pill-button", "li.search-reusables__primary-filter"],
      filterHeadingSelectors: ["legend", "button", "h3"],
      viewMorePattern: /all filters|show more/i,
      cardSelectors: [
        "li.jobs-search-results__list-item",
        "li.scaffold-layout__list-item",
        "div.job-card-container",
        "div.base-card",
      ],
      linkSelectors: [
        "a.job-card-list__title--link",
        "a.job-card-container__link",
        "a.base-card__full-link",
        "a[href*='/jobs/view/']",
      ],
      urlMustMatch: /linkedin\.com\/jobs\/view\//i,
      titleSelectors: ["a.job-card-list__title--link", ".job-card-list__title", ".base-search-card__title"],
      companySelectors: [".artdeco-entity-lockup__subtitle", ".job-card-container__primary-description", ".base-search-card__subtitle"],
      locationSelectors: [".job-card-container__metadata-wrapper li", ".artdeco-entity-lockup__caption", ".job-search-card__location"],
      experienceSelectors: [],
      salarySelectors: [".job-card-container__metadata-item--salary"],
      postedSelectors: ["time", ".job-search-card__listdate"],
      skillSelectors: [".job-card-list__insight"],
      snippetSelectors: [".job-card-list__footer-wrapper", ".job-card-container__job-insight-text"],
    },
    indeed: {
      key: "indeed",
      label: "Indeed",
      hostPatterns: ["indeed.com"],
      filterContainerSelectors: ["#filter-form", ".yosegi-FilterPill-dropdownList", "nav[aria-label*='filter' i]"],
      filterGroupSelectors: [".yosegi-FilterPill-pillList", "fieldset", "[data-testid*='filter']"],
      filterHeadingSelectors: ["button", "legend", "h3"],
      viewMorePattern: /more|all filters/i,
      cardSelectors: ["div.job_seen_beacon", "li.css-5lfssm", "div.slider_container", "td.resultContent"],
      linkSelectors: ["a.jcs-JobTitle", "h2.jobTitle a", "a[data-jk]"],
      titleSelectors: ["h2.jobTitle span[title]", "a.jcs-JobTitle", "h2.jobTitle"],
      companySelectors: ["[data-testid='company-name']", "span.companyName"],
      locationSelectors: ["[data-testid='text-location']", "div.companyLocation"],
      experienceSelectors: [],
      salarySelectors: ["[data-testid='attribute_snippet_testid']", ".salary-snippet-container"],
      postedSelectors: ["span.date", "[data-testid='myJobsStateDate']"],
      skillSelectors: [".metadataContainer li"],
      snippetSelectors: [".job-snippet", "div[class*='jobMetaDataGroup']"],
    },
    foundit: {
      key: "foundit",
      label: "Foundit",
      hostPatterns: ["foundit.in"],
      filterContainerSelectors: ["aside", "[class*='filter']", "[id*='filter']"],
      filterGroupSelectors: ["[class*='filterSection']", "[class*='accordion']", "section"],
      filterHeadingSelectors: ["h3", "h4", "[class*='filterHeading']", "button"],
      viewMorePattern: /view\s+more|show\s+more|\+\s*\d+/i,
      cardSelectors: ["div.srpResultCardContainer", "[class*='cardContainer']", "article"],
      linkSelectors: ["a[href*='/job/']", "div.jobTitle a", "h3 a"],
      titleSelectors: ["div.jobTitle", "h3 a", "a[href*='/job/']"],
      companySelectors: ["span.companyName", "[class*='companyName']"],
      locationSelectors: ["[class*='details'] [class*='location']", "[class*='location']"],
      experienceSelectors: ["[class*='experience']"],
      salarySelectors: ["[class*='salary']"],
      postedSelectors: ["[class*='timeText']", "[class*='posted']"],
      skillSelectors: ["[class*='skill'] a", "[class*='skillTag']"],
      snippetSelectors: ["[class*='jobDesc']", "p"],
    },
    wellfound: {
      key: "wellfound",
      label: "Wellfound",
      hostPatterns: ["wellfound.com"],
      filterContainerSelectors: ["aside", "[class*='Filter']", "form"],
      filterGroupSelectors: ["fieldset", "section", "[class*='filterGroup']"],
      filterHeadingSelectors: ["legend", "h3", "h4", "label"],
      viewMorePattern: /more|show all/i,
      cardSelectors: ["div[data-test='StartupResult']", "div[class*='JobListing']", "article"],
      linkSelectors: ["a[href*='/jobs/']", "a[data-test='JobListingTitle']"],
      urlMustMatch: /wellfound\.com\/jobs\//i,
      titleSelectors: ["a[data-test='JobListingTitle']", "a[href*='/jobs/']", "h2"],
      companySelectors: ["h2 a", "[data-test='StartupName']", "[class*='company']"],
      locationSelectors: ["[class*='location']", "span[class*='tag']"],
      experienceSelectors: [],
      salarySelectors: ["[class*='compensation']", "[class*='salary']"],
      postedSelectors: ["time", "[class*='posted']"],
      skillSelectors: ["[class*='pill']", "[class*='tag']"],
      snippetSelectors: ["p", "[class*='description']"],
    },
    instahyre: {
      key: "instahyre",
      label: "Instahyre",
      hostPatterns: ["instahyre.com"],
      filterContainerSelectors: ["#search-filters", ".filters-container", "aside"],
      filterGroupSelectors: [".filter-group", "section", "fieldset"],
      filterHeadingSelectors: ["h3", "h4", "label"],
      viewMorePattern: /more|show all/i,
      cardSelectors: ["div.employer-block", "div.opportunity-card", "article"],
      linkSelectors: ["a.employer-job-name", "a[href*='/job-']", "a[href*='opportunity']"],
      titleSelectors: [".employer-job-name", "h3", "h4"],
      companySelectors: [".company-name", ".employer-name"],
      locationSelectors: [".job-locations", ".location"],
      experienceSelectors: [".job-experience", ".experience"],
      salarySelectors: [".salary"],
      postedSelectors: [".posted-on", "time"],
      skillSelectors: [".tags li", ".skill-tag"],
      snippetSelectors: [".job-description", "p"],
    },
  };

  function detectSiteFromUrl(rawUrl) {
    const lower = (rawUrl || window.location.href || "").toLowerCase();
    for (const adapter of Object.values(ADAPTERS)) {
      if (adapter.hostPatterns.some((host) => lower.includes(host))) {
        return adapter;
      }
    }
    return null;
  }

  global.__CLIFF_SEARCH_ADAPTERS__ = {
    ADAPTERS,
    detectSiteFromUrl,
    extractCards(doc, siteKey, limit = 25) {
      const adapter = (siteKey && ADAPTERS[siteKey]) || detectSiteFromUrl(doc?.location?.href);
      if (!adapter) return [];
      return extractCardsGeneric(doc || document, adapter, limit);
    },
  };
})(window);
