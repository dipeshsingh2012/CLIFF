// CLIFF Background Service Worker - Session Sync & Periodic Alarms
console.log("[CLIFF Background Worker] Initialized");

const SYNC_ALARM_NAME = "cliff_background_sync_alarm";
const LOCAL_API_BASE = "http://localhost:8000/api";
const PROD_API_BASE = "https://cliff-backend-prod-gimnyg4ehq-uc.a.run.app/api";
const DISCOVERY_STORAGE_KEY = "cliff_discovery_state";
const MAX_BATCH_INGEST = 10;

async function resolveApiBase() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(`${LOCAL_API_BASE}/health`, { signal: controller.signal });
    if (res.ok) return LOCAL_API_BASE;
  } catch (err) {
    console.debug("[CLIFF Background] Local backend unavailable, falling back to Cloud Run:", err?.message || err);
  } finally {
    clearTimeout(timeout);
  }
  return PROD_API_BASE;
}

// Set up periodic alarm on extension installation or startup
chrome.runtime.onInstalled.addListener(() => {
  console.log("[CLIFF] Extension installed. Setting up sync alarm...");
  chrome.alarms.create(SYNC_ALARM_NAME, {
    periodInMinutes: 15
  });
  syncActiveApplications();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SYNC_ALARM_NAME) {
    console.log("[CLIFF] Sync alarm triggered. Running sync routine...");
    syncActiveApplications();
  }
});

// Sync active applications with open browser sessions
async function syncActiveApplications() {
  try {
    const apiBase = await resolveApiBase();
    // 1. Fetch active application URLs from CLIFF backend
    const res = await fetch(`${apiBase}/jobs/active-urls`);
    if (!res.ok) {
      console.log("[CLIFF Sync] Backend unreachable at", apiBase);
      return { success: false, reason: "Backend unreachable" };
    }
    const activeJobs = await res.json();
    console.log(`[CLIFF Sync] Found ${activeJobs.length} active jobs to monitor`);

    if (activeJobs.length === 0) return { success: true, updated: 0 };

    // 2. Query all open tabs to check for matching ATS / Workday tabs
    const tabs = await chrome.tabs.query({});
    let updatedCount = 0;

    for (const job of activeJobs) {
      const matchingTab = tabs.find(tab => 
        tab.url && (
          tab.url.includes(job.url) || 
          (job.company && tab.url.toLowerCase().includes(job.company.toLowerCase().replace(/[^a-z0-9]/g, ""))) ||
          tab.url.includes("myworkdayjobs.com") ||
          tab.url.includes("greenhouse.io") ||
          tab.url.includes("lever.co")
        )
      );

      if (matchingTab && matchingTab.id) {
        try {
          // Ask tab's content script for application status
          const response = await chrome.tabs.sendMessage(matchingTab.id, { action: "get_workday_status" });
          if (response && response.applications && response.applications.length > 0) {
            const detected = response.applications[0];
            if (detected.cliff_status && detected.cliff_status !== job.status) {
              console.log(`[CLIFF Sync] Status change detected for ${job.title}: ${job.status} -> ${detected.cliff_status}`);
              
              // Push status update to FastAPI backend
              await fetch(`${apiBase}/jobs/${job.id}/status`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  status: detected.cliff_status,
                  notes: `Auto-synced via active browser session: ${detected.raw_status || detected.cliff_status}`
                })
              });
              updatedCount++;
            }
          }
        } catch (tabErr) {
          // Content script not ready on this tab, ignore gracefully
        }
      }
    }

    const lastSyncTime = new Date().toISOString();
    await chrome.storage.local.set({ last_sync_time: lastSyncTime, last_updated_count: updatedCount });
    console.log(`[CLIFF Sync] Complete. ${updatedCount} status updates synced.`);
    return { success: true, updated: updatedCount, timestamp: lastSyncTime };
  } catch (err) {
    console.warn("[CLIFF Sync] Routine error:", err);
    return { success: false, error: err.message };
  }
}

// Message Router
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "trigger_sync") {
    syncActiveApplications().then(result => sendResponse(result));
    return true; // Keep message channel open for async response
  }

  if (request.action === "get_sync_status") {
    chrome.storage.local.get(["last_sync_time", "last_updated_count"]).then(data => {
      sendResponse(data);
    });
    return true;
  }

  if (request.action === "ingest_job") {
    resolveApiBase()
      .then((apiBase) =>
        fetch(`${apiBase}/jobs`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request.jobData)
        })
      )
      .then(async res => {
        if (!res.ok) {
          const errText = await res.text();
          throw new Error(`HTTP ${res.status}: ${errText}`);
        }
        const data = await res.json();
        sendResponse({ success: true, data });
      })
      .catch(err => {
        console.warn("[CLIFF Background] Ingest error:", err);
        sendResponse({ success: false, error: err.message });
      });
    return true; // Keep message channel open for async response
  }

  if (request.action === "fetch_profile") {
    resolveApiBase()
      .then((apiBase) => fetch(`${apiBase}/profile`))
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        sendResponse({ success: true, data });
      })
      .catch((err) => {
        console.warn("[CLIFF Background] Fetch profile error:", err);
        sendResponse({ success: false, error: err?.message || String(err) });
      });
    return true;
  }

  if (request.action === "draft_answer") {
    resolveApiBase()
      .then((apiBase) =>
        fetch(`${apiBase}/ai/draft-answer`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request.payload || {})
        })
      )
      .then(async (res) => {
        const rawText = await res.text();
        let parsed = null;
        try {
          parsed = rawText ? JSON.parse(rawText) : null;
        } catch {
          parsed = null;
        }
        if (!res.ok) {
          const msg = parsed?.message || parsed?.detail || rawText || `HTTP ${res.status}`;
          sendResponse({
            success: false,
            status: res.status,
            error: msg,
            errorData: parsed,
          });
          return;
        }
        sendResponse({ success: true, data: parsed });
      })
      .catch((err) => {
        console.warn("[CLIFF Background] Draft answer error:", err);
        sendResponse({ success: false, status: 0, error: err.message, errorData: null });
      });
    return true;
  }

  if (request.action === "send_draft_feedback") {
    const traceId = encodeURIComponent(request.traceId || "");
    resolveApiBase()
      .then((apiBase) =>
        fetch(`${apiBase}/logs/${traceId}/feedback`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request.payload || {})
        })
      )
      .then((res) => sendResponse({ success: res.ok }))
      .catch((err) => {
        console.warn("[CLIFF Background] Feedback error:", err);
        sendResponse({ success: false, error: err.message });
      });
    return true;
  }

  if (request.action === "get_discovery_state") {
    chrome.storage.local.get([DISCOVERY_STORAGE_KEY]).then((res) => {
      sendResponse({ success: true, state: res?.[DISCOVERY_STORAGE_KEY] || null });
    });
    return true;
  }

  if (request.action === "clear_discovery_state") {
    chrome.storage.local.remove([DISCOVERY_STORAGE_KEY]).then(() => {
      sendResponse({ success: true });
    });
    return true;
  }

  if (request.action === "plan_and_discover") {
    runPlanAndDiscover(request.payload || {})
      .then((state) => sendResponse({ success: true, state }))
      .catch((err) => {
        console.warn("[CLIFF Discovery] plan_and_discover failed:", err);
        sendResponse({ success: false, error: err?.message || String(err) });
      });
    return true;
  }

  if (request.action === "batch_ingest_jobs") {
    runBatchIngest(request.jobs || [])
      .then((state) => sendResponse({ success: true, state }))
      .catch((err) => {
        console.warn("[CLIFF Discovery] batch_ingest_jobs failed:", err);
        sendResponse({ success: false, error: err?.message || String(err) });
      });
    return true;
  }
});

async function saveDiscoveryState(patch) {
  const existing = (await chrome.storage.local.get([DISCOVERY_STORAGE_KEY]))?.[DISCOVERY_STORAGE_KEY] || {};
  const next = { ...existing, ...patch, updatedAt: new Date().toISOString() };
  await chrome.storage.local.set({ [DISCOVERY_STORAGE_KEY]: next });
  return next;
}

function waitForTabComplete(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      resolve();
    };
    const onUpdated = (updatedId, changeInfo) => {
      if (updatedId === tabId && changeInfo.status === "complete") {
        setTimeout(finish, 900);
      }
    };
    const timer = setTimeout(finish, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.get(tabId).then((tab) => {
      if (tab?.status === "complete") {
        setTimeout(finish, 700);
      }
    }).catch(finish);
  });
}

async function sendTabMessageSafe(tabId, message, retries = 3) {
  for (let i = 0; i < retries; i += 1) {
    try {
      return await chrome.tabs.sendMessage(tabId, message);
    } catch (err) {
      if (i === retries - 1) throw err;
      await new Promise((r) => setTimeout(r, 600));
    }
  }
  return null;
}

async function runPlanAndDiscover({ query, sites, useProfileContext = true }) {
  const cleanedQuery = (query || "").trim();
  const targetSites = Array.isArray(sites) && sites.length > 0 ? sites : ["naukri", "linkedin"];
  await saveDiscoveryState({
    status: "planning",
    statusMessage: "Asking CLIFF AI to plan search filters...",
    query: cleanedQuery,
    sites: targetSites,
    intentSummary: "",
    sitePlans: [],
    appliedFilters: [],
    missedFilters: [],
    results: [],
    batchProgress: null,
    error: null,
  });

  const apiBase = await resolveApiBase();
  const planRes = await fetch(`${apiBase}/ai/plan-job-search`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: cleanedQuery,
      sites: targetSites,
      use_profile_context: Boolean(useProfileContext),
    }),
  });
  const planBody = await planRes.json().catch(() => ({}));
  if (!planRes.ok) {
    const errMsg = planBody?.detail || planBody?.error || `HTTP ${planRes.status}`;
    return saveDiscoveryState({ status: "error", statusMessage: "Search planning failed", error: errMsg });
  }

  const sitePlans = Array.isArray(planBody.site_plans) ? planBody.site_plans : [];
  await saveDiscoveryState({
    status: "searching",
    statusMessage: `Opening ${sitePlans.length} job board${sitePlans.length === 1 ? "" : "s"} & applying filters...`,
    intentSummary: planBody.intent_summary || "",
    sitePlans,
  });

  const collectedCards = [];
  const appliedFilters = [];
  const missedFilters = [];
  const perSiteLimit = Math.max(5, Math.floor(25 / Math.max(1, sitePlans.length)));

  for (let idx = 0; idx < sitePlans.length; idx += 1) {
    const plan = sitePlans[idx];
    await saveDiscoveryState({
      status: "searching",
      statusMessage: `Searching ${plan.label} (${idx + 1}/${sitePlans.length})...`,
    });
    let tab = null;
    try {
      tab = await chrome.tabs.create({ url: plan.search_url, active: idx === 0 });
      await waitForTabComplete(tab.id, 15000);
      if (Array.isArray(plan.dom_filters) && plan.dom_filters.length > 0) {
        const filterRes = await sendTabMessageSafe(tab.id, {
          action: "apply_search_filters",
          domFilters: plan.dom_filters,
        }).catch(() => ({ applied: [], missed: [] }));
        (filterRes?.applied || []).forEach((item) => appliedFilters.push(`${plan.label} • ${item}`));
        (filterRes?.missed || []).forEach((item) => missedFilters.push(`${plan.label} • ${item}`));
      }
      const extractRes = await sendTabMessageSafe(tab.id, {
        action: "extract_search_results",
        limit: perSiteLimit,
      }).catch(() => ({ cards: [] }));
      const cards = Array.isArray(extractRes?.cards) ? extractRes.cards : [];
      cards.forEach((c) => {
        if (collectedCards.length < 25) collectedCards.push(c);
      });
    } catch (err) {
      console.warn(`[CLIFF Discovery] Site ${plan.site} scan warning:`, err?.message || err);
    }
  }

  if (collectedCards.length === 0) {
    return saveDiscoveryState({
      status: "ready",
      statusMessage: "Search tabs opened — no cards extracted automatically (try scrolling or signing in).",
      appliedFilters,
      missedFilters,
      results: [],
    });
  }

  await saveDiscoveryState({
    status: "ranking",
    statusMessage: `Ranking ${collectedCards.length} discovered jobs with CLIFF AI...`,
    appliedFilters,
    missedFilters,
  });

  const rankRes = await fetch(`${apiBase}/ai/rank-discovered-jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: cleanedQuery,
      use_profile_context: Boolean(useProfileContext),
      cards: collectedCards,
    }),
  });
  const rankBody = await rankRes.json().catch(() => ({}));
  if (!rankRes.ok) {
    const errMsg = rankBody?.detail || rankBody?.error || `HTTP ${rankRes.status}`;
    return saveDiscoveryState({
      status: "ready",
      statusMessage: `Found ${collectedCards.length} jobs (AI ranking unavailable: ${errMsg})`,
      appliedFilters,
      missedFilters,
      results: collectedCards.map((c) => ({ ...c, relevance_score: null, recommended: true, already_tracked: false, fit_reason: "" })),
    });
  }

  const cardByUrl = new Map(collectedCards.map((c) => [c.url, c]));
  const merged = (rankBody.ranked_jobs || []).map((ranked) => {
    const card = cardByUrl.get(ranked.url) || {};
    return {
      ...card,
      url: ranked.url,
      canonical_url: ranked.canonical_url,
      relevance_score: ranked.relevance_score,
      recommended: ranked.recommended,
      already_tracked: ranked.already_tracked,
      fit_reason: ranked.fit_reason,
    };
  });

  return saveDiscoveryState({
    status: "ready",
    statusMessage: `Found & ranked ${merged.length} relevant jobs.`,
    appliedFilters,
    missedFilters,
    results: merged,
    error: null,
  });
}

async function runBatchIngest(selectedJobs) {
  const jobs = (Array.isArray(selectedJobs) ? selectedJobs : []).slice(0, MAX_BATCH_INGEST);
  if (jobs.length === 0) {
    return saveDiscoveryState({ batchProgress: null });
  }

  const apiBase = await resolveApiBase();
  const progress = {
    running: true,
    completed: 0,
    total: jobs.length,
    ingestedUrls: [],
    failedItems: [],
  };
  await saveDiscoveryState({ batchProgress: progress });

  let workerTab = null;
  try {
    workerTab = await chrome.tabs.create({ url: "about:blank", active: false });
    for (const job of jobs) {
      let payload = null;
      try {
        await chrome.tabs.update(workerTab.id, { url: job.url });
        await waitForTabComplete(workerTab.id, 12000);
        const scraped = await sendTabMessageSafe(workerTab.id, { action: "scrape_job" }, 2).catch(() => null);
        if (scraped?.job && (scraped.job.rawDescription || "").length > 40) {
          payload = scraped.job;
        }
      } catch (err) {
        console.warn("[CLIFF Discovery] Worker tab scrape fallback for", job.url, err?.message || err);
      }

      if (!payload) {
        payload = {
          title: job.title || "Untitled Position",
          company: job.company || "Unknown Company",
          location: job.location || "",
          url: job.url,
          rawDescription: job.snippet || `${job.title || ""} at ${job.company || ""}`,
          salaryRange: job.salary || "",
          sourcePlatform: job.site || "Discovery",
        };
      }

      try {
        const res = await fetch(`${apiBase}/jobs`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const errText = await res.text();
          throw new Error(`HTTP ${res.status}: ${errText.slice(0, 120)}`);
        }
        progress.ingestedUrls.push(job.url);
      } catch (err) {
        progress.failedItems.push({ url: job.url, title: job.title || job.url, error: err?.message || String(err) });
      }

      progress.completed += 1;
      await saveDiscoveryState({ batchProgress: { ...progress } });
    }
  } finally {
    if (workerTab?.id) {
      chrome.tabs.remove(workerTab.id).catch(() => {});
    }
  }

  progress.running = false;
  const current = (await chrome.storage.local.get([DISCOVERY_STORAGE_KEY]))?.[DISCOVERY_STORAGE_KEY] || {};
  const ingestedSet = new Set(progress.ingestedUrls);
  const updatedResults = (current.results || []).map((r) =>
    ingestedSet.has(r.url) ? { ...r, already_tracked: true } : r
  );
  return saveDiscoveryState({
    results: updatedResults,
    batchProgress: { ...progress },
  });
}


