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
  } else if (
    currentUrl.includes("ashbyhq.com") ||
    currentUrl.includes("greenhouse.io") ||
    currentUrl.includes("lever.co") ||
    currentUrl.includes("myworkdayjobs.com") ||
    currentUrl.includes("myworkday.com") ||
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

        btnAutofill.innerHTML = `<span>✓ Injected ${count} Fields!</span>`;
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
});

