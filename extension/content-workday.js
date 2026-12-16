// CLIFF Workday Application Status Monitor
(function () {
  console.log("[CLIFF] Workday Status Monitor initialized on", window.location.href);

  function mapWorkdayStatusToCliff(statusText) {
    const s = (statusText || "").toLowerCase();
    if (s.includes("offer")) return "Offer";
    if (s.includes("interview") || s.includes("phone screen") || s.includes("assessment")) return "Interviewing";
    if (s.includes("review") || s.includes("consideration") || s.includes("submitted") || s.includes("in progress")) return "Applied";
    if (s.includes("declined") || s.includes("not selected") || s.includes("unsuccessful") || s.includes("closed") || s.includes("archive")) return "Rejected";
    return "Applied";
  }

  function parseWorkdayApplications() {
    const applications = [];
    const wdCfg = window.__CLIFF_ATS_SELECTORS__?.ATS_SELECTORS?.workday;
    const rowSel = (wdCfg?.applicationRowSelectors || ['[data-automation-id="applicationRow"]']).join(", ");
    const titleSel = (wdCfg?.applicationTitleSelectors || ['[data-automation-id="jobTitle"]', "h3", "a"]).join(", ");
    const statusSel = (wdCfg?.applicationStatusSelectors || ['[data-automation-id="applicationStatus"]']).join(", ");

    const appRows = document.querySelectorAll(rowSel);
    if (appRows.length > 0) {
      appRows.forEach((row) => {
        const titleEl = row.querySelector(titleSel);
        const statusEl = row.querySelector(statusSel);
        if (titleEl && statusEl) {
          applications.push({
            title: titleEl.innerText.trim(),
            raw_status: statusEl.innerText.trim(),
            cliff_status: mapWorkdayStatusToCliff(statusEl.innerText.trim()),
            url: window.location.href
          });
        }
      });
    } else {
      const statusElement = document.querySelector(statusSel);
      if (statusElement) {
        applications.push({
          title: document.title,
          raw_status: statusElement.innerText.trim(),
          cliff_status: mapWorkdayStatusToCliff(statusElement.innerText.trim()),
          url: window.location.href
        });
      }
    }

    return applications;
  }

  // Show subtle green sync indicator on the unified CLIFF floating dock (no separate pill)
  function registerWorkdaySyncIndicator() {
    if (!window.__CLIFF_DOCK__) return;
    window.__CLIFF_DOCK__.setStatusIndicator({
      active: true,
      tooltip: "CLIFF Workday Session Sync Active",
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", registerWorkdaySyncIndicator);
  } else {
    registerWorkdaySyncIndicator();
  }

  // Handle messages from background worker
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "get_workday_status") {
      const apps = parseWorkdayApplications();
      sendResponse({ success: true, applications: apps });
    }
    return true;
  });
})();

