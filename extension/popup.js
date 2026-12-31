// CLIFF Extension Popup Controller
document.addEventListener("DOMContentLoaded", async () => {
  const statusDot = document.getElementById("status-dot");
  const statusText = document.getElementById("status-text");
  const detectionPill = document.getElementById("detection-pill");
  const linkedinSection = document.getElementById("linkedin-section");
  const atsSection = document.getElementById("ats-section");
  const genericSection = document.getElementById("generic-section");
  const btnScrape = document.getElementById("btn-scrape");
  const btnScrapeAts = document.getElementById("btn-scrape-ats");
  const btnAutofill = document.getElementById("btn-autofill");
  const btnScrapeGeneric = document.getElementById("btn-scrape-generic");
  const btnSyncNow = document.getElementById("btn-sync-now");
  const lastSyncLabel = document.getElementById("last-sync-label");
  const jobPreview = document.getElementById("job-preview");
  const previewTitle = document.getElementById("preview-title");
  const previewCompany = document.getElementById("preview-company");

  let API_BASE = "http://localhost:8000/api";

  function logPopup(level, message, data = null) {
    const ts = new Date().toISOString();
    const prefix = `[CLIFF Popup ${ts}]`;
    if (level === "error") {
      console.error(`${prefix} ❌ ${message}`, data !== null ? data : "");
    } else if (level === "warn") {
      console.warn(`${prefix} ⚠️ ${message}`, data !== null ? data : "");
    } else {
      console.info(`${prefix} ℹ️ ${message}`, data !== null ? data : "");
    }
  }

  logPopup("info", "DOM loaded. Initializing CLIFF popup controller...");

  // 1. Check Backend Status (Try Localhost:8000 first, fallback to Cloud Run)
  async function checkBackend() {
    logPopup("info", "Starting backend health verification...");
    const t0 = performance.now();
    try {
      logPopup("info", "Probing local API at http://localhost:8000/api/health...");
      const localRes = await fetch("http://localhost:8000/api/health");
      const dur = (performance.now() - t0).toFixed(1);
      if (localRes.ok) {
        API_BASE = "http://localhost:8000/api";
        statusDot.className = "status-dot status-online";
        statusText.innerText = "API Live (Localhost:8000)";
        logPopup("info", `Local backend is ONLINE (${dur}ms, HTTP ${localRes.status}). API Base set to: ${API_BASE}`);
        return true;
      } else {
        logPopup("warn", `Local backend probe returned HTTP ${localRes.status} in ${dur}ms`);
      }
    } catch (e) {
      logPopup("warn", `Local backend unreachable at http://localhost:8000 (${e.message}). Falling back to Cloud Run...`);
    }

    const t1 = performance.now();
    try {
      logPopup("info", "Probing Cloud Run API at https://cliff-backend-prod-gimnyg4ehq-uc.a.run.app/api/health...");
      const prodRes = await fetch("https://cliff-backend-prod-gimnyg4ehq-uc.a.run.app/api/health");
      const dur = (performance.now() - t1).toFixed(1);
      if (prodRes.ok) {
        API_BASE = "https://cliff-backend-prod-gimnyg4ehq-uc.a.run.app/api";
        statusDot.className = "status-dot status-online";
        statusText.innerText = "API Live (Cloud Run)";
        logPopup("info", `Cloud Run backend is ONLINE (${dur}ms, HTTP ${prodRes.status}). API Base set to: ${API_BASE}`);
        return true;
      } else {
        logPopup("warn", `Cloud Run probe returned HTTP ${prodRes.status} in ${dur}ms`);
      }
    } catch (e) {
      logPopup("error", `Cloud Run backend also unreachable: ${e.message}`);
    }

    statusDot.className = "status-dot status-offline";
    statusText.innerText = "API Offline";
    logPopup("error", "All backend probes failed. Popup running in offline mode.");
    return false;
  }
  await checkBackend();

  // 2. Query Current Tab & Context Detection
  logPopup("info", "Querying active browser tab...");
  let [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const currentUrl = activeTab?.url || "";
  const tabTitle = activeTab?.title || "Untitled";
  logPopup("info", `Active tab resolved: id=${activeTab?.id}, title="${tabTitle}", url="${currentUrl}"`);

  if (currentUrl.includes("linkedin.com")) {
    detectionPill.innerText = "LinkedIn Job";
    linkedinSection.style.display = "block";
    atsSection.style.display = "none";
    genericSection.style.display = "none";
    logPopup("info", "Context detected: LinkedIn Job page. Displaying LinkedIn ingest controls.");
  } else if (currentUrl.includes("naukri.com")) {
    detectionPill.innerText = "Naukri Job";
    linkedinSection.style.display = "block";
    atsSection.style.display = "none";
    genericSection.style.display = "none";
    logPopup("info", "Context detected: Naukri Job page. Displaying Naukri ingest controls.");
  } else if (
    currentUrl.includes("ashbyhq.com") ||
    currentUrl.includes("greenhouse.io") ||
    currentUrl.includes("lever.co") ||
    currentUrl.includes("myworkdayjobs.com") ||
    currentUrl.includes("myworkday.com") ||
    currentUrl.includes("ats.rippling.com") ||
    currentUrl.includes("apply") ||
    currentUrl.includes("application")
  ) {
    if (currentUrl.includes("ashbyhq.com")) {
      detectionPill.innerText = "Ashby Job";
    } else if (currentUrl.includes("greenhouse.io")) {
      detectionPill.innerText = "Greenhouse ATS";
    } else if (currentUrl.includes("lever.co")) {
      detectionPill.innerText = "Lever ATS";
    } else if (currentUrl.includes("myworkday")) {
      detectionPill.innerText = "Workday ATS";
    } else if (currentUrl.includes("ats.rippling.com")) {
      detectionPill.innerText = "Rippling Job";
    } else {
      detectionPill.innerText = "ATS Form Detected";
    }
    atsSection.style.display = "block";
    linkedinSection.style.display = "none";
    genericSection.style.display = "none";
    logPopup("info", `Context detected: ${detectionPill.innerText}. Displaying ingest & autofill controls.`);
  } else {
    detectionPill.innerText = "Generic Page";
    genericSection.style.display = "block";
    linkedinSection.style.display = "none";
    atsSection.style.display = "none";
    logPopup("info", "Context detected: Generic Web Page. Displaying generic extraction controls.");
  }

  // 3. Handle Scraping and Ingestion
  async function handleScrape(buttonEl) {
    const tStart = performance.now();
    logPopup("info", `Scrape requested by user via button: "${buttonEl.innerText.trim()}"`);
    buttonEl.innerText = "Scraping page...";
    buttonEl.disabled = true;

    try {
      logPopup("info", `Sending 'scrape_job' message to content script on tab id=${activeTab?.id}...`);
      const response = await chrome.tabs.sendMessage(activeTab.id, { action: "scrape_job" });
      if (!response || !response.job) {
        throw new Error("Could not extract job from page (content script returned empty)");
      }

      const jobData = response.job;
      logPopup("info", "Job extraction response received from content script:", {
        title: jobData.title,
        company: jobData.company,
        location: jobData.location,
        salaryRange: jobData.salaryRange,
        workplaceType: jobData.workplaceType,
        descLength: jobData.rawDescription ? jobData.rawDescription.length : 0
      });

      buttonEl.innerText = "Analyzing with AI...";
      logPopup("info", `Posting extracted job data to backend ${API_BASE}/jobs...`);
      const postStart = performance.now();

      const res = await fetch(`${API_BASE}/jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(jobData),
      });

      const postDur = (performance.now() - postStart).toFixed(1);
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Backend save failed: HTTP ${res.status} (${errText})`);
      }

      const savedResult = await res.json();
      const score = savedResult.job?.match_score || savedResult.intelligence?.match_score || 80;
      const totalDur = (performance.now() - tStart).toFixed(1);

      logPopup("info", `Job successfully ingested & analyzed in ${totalDur}ms (API ${postDur}ms). Match Score: ${score}%`, savedResult);

      buttonEl.textContent = `✓ Saved (${score}% Match!)`;
      buttonEl.style.background = "#10b981";

      jobPreview.style.display = "block";
      previewTitle.innerText = jobData.title || "Position";
      previewCompany.innerText = `${jobData.company || "Company"} • ${score}% match`;
      setTimeout(() => {
        buttonEl.disabled = false;
      }, 2000);
    } catch (err) {
      const totalDur = (performance.now() - tStart).toFixed(1);
      logPopup("error", `Scrape/Ingest failed after ${totalDur}ms: ${err.message}`, err);
      buttonEl.innerText = "Ingest Failed (Check backend)";
      buttonEl.style.background = "#ef4444";
      setTimeout(() => {
        buttonEl.innerText = "⚡ Ingest Job to CLIFF";
        buttonEl.style.background = "";
        buttonEl.disabled = false;
      }, 3000);
    }
  }

  if (btnScrape) {
    btnScrape.addEventListener("click", () => handleScrape(btnScrape));
  }
  if (btnScrapeAts) {
    btnScrapeAts.addEventListener("click", () => handleScrape(btnScrapeAts));
  }
  if (btnScrapeGeneric) {
    btnScrapeGeneric.addEventListener("click", () => handleScrape(btnScrapeGeneric));
  }

  // 4. Handle Autofill
  if (btnAutofill) {
    btnAutofill.addEventListener("click", async () => {
      const tStart = performance.now();
      logPopup("info", `Autofill requested on tab id=${activeTab?.id}...`);
      btnAutofill.innerText = "Autofilling...";
      btnAutofill.disabled = true;

      try {
        logPopup("info", "Sending 'autofill_form' message to content script...");
        const response = await chrome.tabs.sendMessage(activeTab.id, { action: "autofill_form" });
        const count = response?.count || 0;
        const dur = (performance.now() - tStart).toFixed(1);
        logPopup("info", `Autofill completed in ${dur}ms: Injected ${count} form fields`, response);

        btnAutofill.textContent = `✓ Injected ${count} Fields!`;
        btnAutofill.style.background = "#10b981";
      } catch (err) {
        const dur = (performance.now() - tStart).toFixed(1);
        logPopup("error", `Autofill failed after ${dur}ms: ${err.message}`, err);
        btnAutofill.innerText = "Fill Failed";
        btnAutofill.style.background = "#ef4444";
      }
      setTimeout(() => {
        btnAutofill.innerText = "⚡ Autofill Form Fields";
        btnAutofill.style.background = "";
        btnAutofill.disabled = false;
      }, 3000);
    });
  }

  // 5. Handle Background Sync
  async function updateSyncStatus() {
    logPopup("info", "Querying background sync status from chrome.runtime...");
    chrome.runtime.sendMessage({ action: "get_sync_status" }, (data) => {
      logPopup("info", "Received background sync status response:", data);
      if (data && data.last_sync_time) {
        const date = new Date(data.last_sync_time);
        lastSyncLabel.innerText = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      }
    });
  }
  updateSyncStatus();

  if (btnSyncNow) {
    btnSyncNow.addEventListener("click", () => {
      const tStart = performance.now();
      logPopup("info", "Manual sync triggered by user via 'btnSyncNow'...");
      btnSyncNow.innerText = "Syncing Active Tabs...";
      btnSyncNow.disabled = true;

      chrome.runtime.sendMessage({ action: "trigger_sync" }, (res) => {
        const dur = (performance.now() - tStart).toFixed(1);
        logPopup("info", `Sync routine completed in ${dur}ms:`, res);
        if (res && res.success) {
          btnSyncNow.innerText = `✓ Synced (${res.updated || 0} updated)`;
        } else {
          btnSyncNow.innerText = "Sync Complete (0 changes)";
        }
        updateSyncStatus();
        setTimeout(() => {
          btnSyncNow.innerText = "🔄 Sync Active Tabs Now";
          btnSyncNow.disabled = false;
        }, 2500);
      });
    });
  }

  // 6. Draft Quality Mode Toggle (Balanced vs Pro)
  const btnQualityBalanced = document.getElementById("btn-quality-balanced");
  const btnQualityPro = document.getElementById("btn-quality-pro");

  function renderQualityMode(mode) {
    const isPro = mode === "pro";
    btnQualityBalanced?.classList.toggle("active", !isPro);
    btnQualityPro?.classList.toggle("active", isPro);
  }

  chrome.storage.local.get(["cliff_quality_mode"], (res) => {
    renderQualityMode(res?.cliff_quality_mode === "pro" ? "pro" : "balanced");
  });

  btnQualityBalanced?.addEventListener("click", () => {
    chrome.storage.local.set({ cliff_quality_mode: "balanced" });
    renderQualityMode("balanced");
  });
  btnQualityPro?.addEventListener("click", () => {
    chrome.storage.local.set({ cliff_quality_mode: "pro" });
    renderQualityMode("pro");
  });

  // 7. Activity / Debug Logs Drawer + Manual JD Fallback
  const debugCountPill = document.getElementById("debug-count-pill");
  const missingJdWarning = document.getElementById("missing-jd-warning");
  const manualJdInput = document.getElementById("manual-jd-input");
  const btnSaveManualJd = document.getElementById("btn-save-manual-jd");
  const debugLogList = document.getElementById("debug-log-list");
  const btnCopyDebugJson = document.getElementById("btn-copy-debug-json");

  let latestLogsCache = [];

  function canonicalizePopupUrl(rawUrl) {
    try {
      const u = new URL(rawUrl);
      const cleanPath = u.pathname.replace(/\/application\/?$/i, "").replace(/\/+$/, "");
      return `${u.origin}${cleanPath}`;
    } catch (err) {
      logPopup("warn", "Failed to canonicalize popup URL", err?.message || err);
      return (rawUrl || "").split("?")[0].split("#")[0];
    }
  }

  function renderActivityLogs(logs, manualMap) {
    latestLogsCache = Array.isArray(logs) ? logs : [];
    const canonicalTabUrl = canonicalizePopupUrl(currentUrl);
    const hasManualJd = Boolean(manualMap && manualMap[canonicalTabUrl]);
    const latest = latestLogsCache[0];
    const shouldWarnMissingJd =
      !hasManualJd && ((latest && latest.jd_char_count === 0) || (latestLogsCache.length === 0 && atsSection.style.display === "block"));

    if (missingJdWarning) {
      missingJdWarning.style.display = shouldWarnMissingJd ? "block" : "none";
    }
    if (debugCountPill) {
      const latestIsErr = latest && (latest.provider === "vertex_error" || latest.injection_status === "vertex_error");
      const warnSuffix = latestIsErr
        ? " • ⚠️ Error"
        : latest && latest.jd_char_count === 0
          ? " • ⚠️ 0 JD"
          : "";
      debugCountPill.textContent = `${latestLogsCache.length} event${latestLogsCache.length === 1 ? "" : "s"}${warnSuffix}`;
    }
    if (!debugLogList) return;
    debugLogList.replaceChildren();

    if (latestLogsCache.length === 0) {
      const empty = document.createElement("div");
      empty.className = "debug-meta";
      empty.textContent = "No AI drafts recorded yet. Click 'Draft Answer with CLIFF AI' on an ATS form.";
      debugLogList.appendChild(empty);
      return;
    }

    latestLogsCache.slice(0, 15).forEach((entry) => {
      const card = document.createElement("div");
      card.className = "debug-item";

      const top = document.createElement("div");
      top.className = "debug-item-top";

      const qSpan = document.createElement("span");
      qSpan.style.cssText = "color:#f8fafc;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:190px;";
      qSpan.textContent = entry.question_label || "Question";

      const isErr = entry.provider === "vertex_error" || entry.injection_status === "vertex_error";
      const statusBadge = document.createElement("span");
      const status = isErr ? "vertex_error" : (entry.injection_status || "success");
      statusBadge.className = `debug-badge ${
        status === "success" ? "badge-ok" : status === "missing_jd" ? "badge-warn" : "badge-err"
      }`;
      statusBadge.textContent = status;
      top.append(qSpan, statusBadge);

      const meta1 = document.createElement("div");
      meta1.className = "debug-meta";
      const totalMs = Math.round((entry.extract_latency_ms || 0) + (entry.draft_latency_ms || 0));
      const actualModel = entry.actual_draft_model || entry.draft_model || (isErr ? "vertex_error" : "unknown");
      const srcTag = entry.jd_source ? ` (${entry.jd_source})` : "";
      meta1.textContent = `${actualModel} • ${totalMs}ms • JD ${entry.jd_char_count ?? 0}c${srcTag}${entry.match_cache_hit ? " • cache hit" : ""}`;

      card.append(top, meta1);

      if (isErr && entry.error_message) {
        const errLine = document.createElement("div");
        errLine.className = "debug-meta";
        errLine.style.color = "#f87171";
        errLine.textContent = `Error: ${entry.error_message}`;
        card.appendChild(errLine);
      } else {
        const meta2 = document.createElement("div");
        meta2.className = "debug-meta";
        meta2.style.color = "#2dd4bf";
        meta2.textContent = entry.matched_project ? `Matched: ${entry.matched_project}` : (entry.company_hook || "Grounded in resume");
        card.appendChild(meta2);
      }

      if (Array.isArray(entry.lint_warnings) && entry.lint_warnings.length > 0) {
        const warnLine = document.createElement("div");
        warnLine.className = "debug-meta";
        warnLine.style.color = "#fbbf24";
        warnLine.textContent = `Lint: ${entry.lint_warnings.join("; ")}`;
        card.appendChild(warnLine);
      }
      if (Array.isArray(entry.selector_warnings) && entry.selector_warnings.length > 0) {
        const selWarn = document.createElement("div");
        selWarn.className = "debug-meta";
        selWarn.style.color = "#f59e0b";
        selWarn.textContent = `Selectors: ${entry.selector_warnings.join(", ")}`;
        card.appendChild(selWarn);
      }
      debugLogList.appendChild(card);
    });
  }

  chrome.storage.local.get(["cliff_draft_activity_logs", "cliff_manual_jds"], (res) => {
    renderActivityLogs(res?.cliff_draft_activity_logs || [], res?.cliff_manual_jds || {});
  });

  btnSaveManualJd?.addEventListener("click", () => {
    const pasted = (manualJdInput?.value || "").trim();
    if (pasted.length < 20) return;
    const key = canonicalizePopupUrl(currentUrl);
    chrome.storage.local.get(["cliff_manual_jds"], (res) => {
      const map = (res && typeof res.cliff_manual_jds === "object" && res.cliff_manual_jds) || {};
      map[key] = pasted.slice(0, 12000);
      chrome.storage.local.set({ cliff_manual_jds: map }, () => {
        btnSaveManualJd.textContent = "✓ JD Saved for Active Tab";
        setTimeout(() => {
          btnSaveManualJd.textContent = "Save JD for Active Tab";
        }, 2000);
      });
    });
  });

  btnCopyDebugJson?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(latestLogsCache, null, 2));
      btnCopyDebugJson.textContent = "✓ Copied Debug JSON";
      setTimeout(() => {
        btnCopyDebugJson.textContent = "📋 Copy Debug JSON";
      }, 2000);
    } catch (err) {
      logPopup("warn", "Clipboard copy failed", err?.message || err);
      btnCopyDebugJson.textContent = "Copy Failed";
    }
  });

  // 8. Multi-Site AI Job Discovery & Batch Ingest Controller
  const tabAiSearch = document.getElementById("tab-ai-search");
  const tabCurrentPage = document.getElementById("tab-current-page");
  const panelAiSearch = document.getElementById("panel-ai-search");
  const panelCurrentPage = document.getElementById("panel-current-page");
  const discoveryQuery = document.getElementById("discovery-query");
  const sitePillsWrap = document.getElementById("discovery-site-pills");
  const discoveryUseProfile = document.getElementById("discovery-use-profile");
  const btnRunDiscovery = document.getElementById("btn-run-discovery");
  const btnClearDiscovery = document.getElementById("btn-clear-discovery");
  const discoveryStatus = document.getElementById("discovery-status");
  const discoveryError = document.getElementById("discovery-error");
  const discoveryChips = document.getElementById("discovery-chips");
  const resultsCard = document.getElementById("discovery-results-card");
  const resultsHeading = document.getElementById("discovery-results-heading");
  const selectedCountEl = document.getElementById("discovery-selected-count");
  const resultsListEl = document.getElementById("discovery-results-list");
  const btnSelectTop = document.getElementById("btn-select-top");
  const btnSelectAll = document.getElementById("btn-select-all");
  const btnBatchIngest = document.getElementById("btn-batch-ingest");
  const batchProgressBanner = document.getElementById("batch-progress-banner");

  const selectedUrls = new Set();
  let currentDiscoveryResults = [];

  function setActivePopupTab(tab) {
    const isAi = tab === "ai";
    tabAiSearch?.classList.toggle("active", isAi);
    tabCurrentPage?.classList.toggle("active", !isAi);
    tabAiSearch?.setAttribute("aria-selected", String(isAi));
    tabCurrentPage?.setAttribute("aria-selected", String(!isAi));
    if (panelAiSearch) panelAiSearch.style.display = isAi ? "block" : "none";
    if (panelCurrentPage) panelCurrentPage.style.display = isAi ? "none" : "block";
  }

  tabAiSearch?.addEventListener("click", () => setActivePopupTab("ai"));
  tabCurrentPage?.addEventListener("click", () => setActivePopupTab("page"));

  function getSelectedSites() {
    const active = [];
    sitePillsWrap?.querySelectorAll(".site-pill.active").forEach((btn) => {
      const site = btn.getAttribute("data-site");
      if (site) active.push(site);
    });
    return active.length > 0 ? active : ["naukri"];
  }

  sitePillsWrap?.querySelectorAll(".site-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      const isActive = btn.classList.contains("active");
      if (isActive && getSelectedSites().length <= 1) return;
      btn.classList.toggle("active");
    });
  });

  function updateSelectionUi() {
    const count = selectedUrls.size;
    if (selectedCountEl) selectedCountEl.textContent = `${count} selected`;
    if (btnBatchIngest) {
      btnBatchIngest.textContent = count > 0 ? `⚡ Ingest Selected (${count})` : "⚡ Ingest Selected";
      btnBatchIngest.disabled = count === 0;
    }
  }

  function safeExternalUrl(rawUrl) {
    try {
      const u = new URL(rawUrl);
      return u.protocol === "http:" || u.protocol === "https:" ? u.href : "#";
    } catch {
      return "#";
    }
  }

  function renderDiscoveryState(state) {
    if (!state) {
      if (discoveryStatus) discoveryStatus.style.display = "none";
      if (discoveryError) discoveryError.style.display = "none";
      if (discoveryChips) discoveryChips.replaceChildren();
      if (resultsCard) resultsCard.style.display = "none";
      if (btnClearDiscovery) btnClearDiscovery.style.display = "none";
      currentDiscoveryResults = [];
      selectedUrls.clear();
      updateSelectionUi();
      return;
    }

    if (discoveryQuery && !discoveryQuery.value && state.query) {
      discoveryQuery.value = state.query;
    }
    if (btnClearDiscovery) btnClearDiscovery.style.display = "inline-block";

    const busy = ["planning", "searching", "ranking"].includes(state.status);
    if (btnRunDiscovery) {
      btnRunDiscovery.disabled = busy;
      btnRunDiscovery.textContent = busy ? "⏳ Working..." : "🔍 Find & Rank Jobs";
    }

    if (discoveryStatus) {
      const msg = [state.statusMessage, state.intentSummary].filter(Boolean).join(" — ");
      discoveryStatus.style.display = msg ? "block" : "none";
      discoveryStatus.textContent = msg;
    }

    if (discoveryError) {
      discoveryError.style.display = state.error ? "block" : "none";
      discoveryError.textContent = state.error ? `⚠️ ${state.error}` : "";
    }

    if (discoveryChips) {
      discoveryChips.replaceChildren();
      (state.appliedFilters || []).slice(0, 8).forEach((lbl) => {
        const chip = document.createElement("span");
        chip.className = "filter-chip";
        chip.textContent = `✓ ${lbl}`;
        discoveryChips.appendChild(chip);
      });
      (state.missedFilters || []).slice(0, 4).forEach((lbl) => {
        const chip = document.createElement("span");
        chip.className = "filter-chip filter-chip-miss";
        chip.textContent = `! ${lbl}`;
        discoveryChips.appendChild(chip);
      });
    }

    if (batchProgressBanner) {
      const bp = state.batchProgress;
      if (bp) {
        batchProgressBanner.style.display = "block";
        const failSuffix = bp.failedItems?.length ? ` • ${bp.failedItems.length} failed` : "";
        batchProgressBanner.textContent = bp.running
          ? `⏳ Ingesting ${bp.completed}/${bp.total} selected jobs...`
          : `✓ Batch ingest done: ${bp.ingestedUrls?.length || 0}/${bp.total} saved${failSuffix}`;
      } else {
        batchProgressBanner.style.display = "none";
      }
    }

    currentDiscoveryResults = Array.isArray(state.results) ? state.results : [];
    if (resultsCard) {
      resultsCard.style.display = currentDiscoveryResults.length > 0 ? "block" : "none";
    }
    if (resultsHeading) {
      resultsHeading.textContent = `Discovered Jobs (${currentDiscoveryResults.length})`;
    }
    if (!resultsListEl) return;
    resultsListEl.replaceChildren();

    currentDiscoveryResults.forEach((job) => {
      const row = document.createElement("div");
      row.className = "job-row";

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.disabled = Boolean(job.already_tracked);
      cb.checked = !job.already_tracked && selectedUrls.has(job.url);
      cb.setAttribute("aria-label", `Select ${job.title || "job"}`);
      cb.addEventListener("change", () => {
        if (cb.checked) selectedUrls.add(job.url);
        else selectedUrls.delete(job.url);
        updateSelectionUi();
      });

      const body = document.createElement("div");
      body.className = "job-row-body";

      const top = document.createElement("div");
      top.className = "debug-item-top";

      const link = document.createElement("a");
      link.className = "job-row-title";
      link.href = safeExternalUrl(job.url);
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = job.title || "Untitled Role";

      const badge = document.createElement("span");
      badge.className = `debug-badge ${
        job.already_tracked ? "badge-warn" : (job.relevance_score ?? 0) >= 75 ? "badge-ok" : "badge-warn"
      }`;
      badge.textContent = job.already_tracked
        ? "Tracked"
        : job.relevance_score !== null && job.relevance_score !== undefined
          ? `${job.relevance_score}%`
          : (job.site || "Job");

      top.append(link, badge);

      const meta = document.createElement("div");
      meta.className = "job-row-meta";
      meta.textContent = [job.company, job.location, job.experience, job.site].filter(Boolean).join(" • ");

      body.append(top, meta);
      if (job.fit_reason) {
        const reason = document.createElement("div");
        reason.className = "job-row-reason";
        reason.textContent = job.fit_reason;
        body.appendChild(reason);
      }

      row.append(cb, body);
      resultsListEl.appendChild(row);
    });
    updateSelectionUi();
  }

  btnRunDiscovery?.addEventListener("click", () => {
    const query = (discoveryQuery?.value || "").trim();
    if (query.length < 3) {
      if (discoveryError) {
        discoveryError.style.display = "block";
        discoveryError.textContent = "⚠️ Enter at least a short description (e.g. 'Healthcare data analyst in Bengaluru').";
      }
      return;
    }
    selectedUrls.clear();
    chrome.runtime.sendMessage({
      action: "plan_and_discover",
      payload: {
        query,
        sites: getSelectedSites(),
        useProfileContext: Boolean(discoveryUseProfile?.checked),
      },
    });
  });

  btnClearDiscovery?.addEventListener("click", () => {
    selectedUrls.clear();
    chrome.runtime.sendMessage({ action: "clear_discovery_state" }, () => {
      renderDiscoveryState(null);
    });
  });

  btnSelectTop?.addEventListener("click", () => {
    selectedUrls.clear();
    currentDiscoveryResults
      .filter((j) => !j.already_tracked && (j.recommended || (j.relevance_score ?? 0) >= 75))
      .slice(0, 10)
      .forEach((j) => selectedUrls.add(j.url));
    chrome.runtime.sendMessage({ action: "get_discovery_state" }, (res) => renderDiscoveryState(res?.state));
  });

  btnSelectAll?.addEventListener("click", () => {
    selectedUrls.clear();
    currentDiscoveryResults
      .filter((j) => !j.already_tracked)
      .slice(0, 10)
      .forEach((j) => selectedUrls.add(j.url));
    chrome.runtime.sendMessage({ action: "get_discovery_state" }, (res) => renderDiscoveryState(res?.state));
  });

  btnBatchIngest?.addEventListener("click", () => {
    const chosen = currentDiscoveryResults.filter((j) => selectedUrls.has(j.url));
    if (chosen.length === 0) return;
    chrome.runtime.sendMessage({ action: "batch_ingest_jobs", jobs: chosen });
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.cliff_discovery_state) {
      renderDiscoveryState(changes.cliff_discovery_state.newValue || null);
    }
  });

  chrome.runtime.sendMessage({ action: "get_discovery_state" }, (res) => {
    renderDiscoveryState(res?.state || null);
  });
});

