// CLIFF Multi-Site Search Page Content Script
// Applies LLM-planned DOM filters and extracts search-result job cards safely.
(function () {
  if (window.__CLIFF_CONTENT_SEARCH__) return;
  window.__CLIFF_CONTENT_SEARCH__ = true;

  const registry = window.__CLIFF_SEARCH_ADAPTERS__;

  function normalizeLabel(text) {
    return (text || "")
      .replace(/\(\s*\d+\s*\)/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function tokenOverlapScore(target, candidate) {
    const a = normalizeLabel(target);
    const b = normalizeLabel(candidate);
    if (!a || !b) return 0;
    if (a === b) return 1.0;
    if (b.includes(a) || a.includes(b)) return 0.85;
    const tokA = new Set(a.split(/[^a-z0-9]+/).filter((t) => t.length > 2));
    const tokB = new Set(b.split(/[^a-z0-9]+/).filter((t) => t.length > 2));
    if (tokA.size === 0 || tokB.size === 0) return 0;
    let hits = 0;
    tokA.forEach((t) => {
      if (tokB.has(t)) hits += 1;
    });
    return hits / Math.max(tokA.size, tokB.size);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function collectFilterElements(adapter) {
    const groups = [];
    const seen = new Set();
    for (const sel of adapter.filterGroupSelectors || []) {
      document.querySelectorAll(sel).forEach((el) => {
        if (!seen.has(el) && el.offsetParent !== null) {
          seen.add(el);
          groups.push(el);
        }
      });
    }
    return groups;
  }

  function getGroupTitle(groupEl, adapter) {
    for (const sel of adapter.filterHeadingSelectors || []) {
      const h = groupEl.querySelector(sel);
      const txt = (h?.innerText || h?.textContent || "").replace(/\s+/g, " ").trim();
      if (txt && txt.length <= 60) return txt;
    }
    return (groupEl.getAttribute("data-filter-id") || "").trim();
  }

  function getAvailableFilters(adapter) {
    const result = {};
    const groups = collectFilterElements(adapter);
    for (const grp of groups) {
      const title = getGroupTitle(grp, adapter);
      if (!title) continue;
      const labels = [];
      grp.querySelectorAll("label, button, a, input[type='checkbox']").forEach((el) => {
        const txt = (el.innerText || el.getAttribute("aria-label") || el.getAttribute("title") || "")
          .replace(/\(\s*\d+\s*\)/g, "")
          .replace(/\s+/g, " ")
          .trim();
        if (txt && txt.length >= 2 && txt.length <= 70 && !labels.includes(txt)) {
          labels.push(txt);
        }
      });
      if (labels.length > 0) {
        result[title] = labels.slice(0, 40);
      }
    }
    return result;
  }

  function expandViewMoreInGroup(groupEl, adapter) {
    const pattern = adapter.viewMorePattern || /view\s+more|show\s+more/i;
    const triggers = groupEl.querySelectorAll("a, button, span");
    for (const el of triggers) {
      const txt = (el.innerText || el.textContent || "").trim();
      if (txt && txt.length <= 30 && pattern.test(txt)) {
        try {
          el.click();
          return true;
        } catch {
          return false;
        }
      }
    }
    return false;
  }

  function findClickableOption(rootEl, targetLabel) {
    let best = null;
    let bestScore = 0;
    const candidates = rootEl.querySelectorAll("label, input[type='checkbox'], button, a[role='option'], [role='checkbox']");
    for (const el of candidates) {
      const raw =
        el.innerText ||
        el.getAttribute("aria-label") ||
        el.getAttribute("title") ||
        el.getAttribute("value") ||
        "";
      const score = tokenOverlapScore(targetLabel, raw);
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
    return bestScore >= 0.6 ? best : null;
  }

  async function applySearchFilters(domFilters) {
    const adapter = registry?.detectSiteFromUrl(window.location.href);
    if (!adapter || !Array.isArray(domFilters) || domFilters.length === 0) {
      return { applied: [], missed: [] };
    }

    const applied = [];
    const missed = [];
    const groups = collectFilterElements(adapter);

    for (const filterSpec of domFilters) {
      const targetGroup = filterSpec?.group || "";
      const labels = Array.isArray(filterSpec?.labels) ? filterSpec.labels : [];
      if (labels.length === 0) continue;

      let matchedGroupEl = null;
      let bestGroupScore = 0;
      for (const grp of groups) {
        const score = tokenOverlapScore(targetGroup, getGroupTitle(grp, adapter));
        if (score > bestGroupScore) {
          bestGroupScore = score;
          matchedGroupEl = grp;
        }
      }

      const searchScope = bestGroupScore >= 0.5 && matchedGroupEl ? matchedGroupEl : document;
      if (matchedGroupEl && expandViewMoreInGroup(matchedGroupEl, adapter)) {
        await sleep(450);
      }

      for (const label of labels) {
        const optionEl = findClickableOption(searchScope, label);
        if (!optionEl) {
          missed.push(`${targetGroup}: ${label}`);
          continue;
        }
        const checkbox =
          optionEl.tagName === "INPUT"
            ? optionEl
            : optionEl.querySelector("input[type='checkbox']");
        if (checkbox && checkbox.checked) {
          applied.push(`${targetGroup}: ${label}`);
          continue;
        }
        try {
          optionEl.click();
          applied.push(`${targetGroup}: ${label}`);
          await sleep(350);
        } catch {
          missed.push(`${targetGroup}: ${label}`);
        }
      }
    }

    if (applied.length > 0) {
      await sleep(1200);
    }
    return { applied, missed };
  }

  async function extractSearchResultsWithWait(limit = 25) {
    const adapter = registry?.detectSiteFromUrl(window.location.href);
    if (!adapter) return { site: "unknown", cards: [] };

    for (let attempt = 0; attempt < 8; attempt += 1) {
      const cards = registry.extractCards(document, adapter.key, limit);
      if (cards.length > 0) {
        return { site: adapter.key, cards };
      }
      await sleep(500);
    }
    return { site: adapter.key, cards: [] };
  }

  chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
    if (!request || !request.action) return false;

    if (request.action === "get_available_filters") {
      const adapter = registry?.detectSiteFromUrl(window.location.href);
      sendResponse({
        site: adapter?.key || "unknown",
        filters: adapter ? getAvailableFilters(adapter) : {},
      });
      return false;
    }

    if (request.action === "apply_search_filters") {
      applySearchFilters(request.domFilters || [])
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ applied: [], missed: [], error: err?.message || String(err) }));
      return true;
    }

    if (request.action === "extract_search_results") {
      extractSearchResultsWithWait(request.limit || 25)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ site: "unknown", cards: [], error: err?.message || String(err) }));
      return true;
    }

    return false;
  });
})();
