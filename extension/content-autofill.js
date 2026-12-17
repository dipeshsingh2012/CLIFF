// CLIFF Content Autofill - ATS Form Ingestion & AI Question Drafter
(function () {
  console.log("[CLIFF] ATS Autofill initialized on", window.location.href);

  const API_BASE = "https://cliff-backend-prod-gimnyg4ehq-uc.a.run.app/api";
  let cachedProfile = null;

  async function fetchProfile() {
    if (cachedProfile) return cachedProfile;
    if (chrome?.runtime?.sendMessage) {
      try {
        const bgData = await new Promise((resolve, reject) => {
          chrome.runtime.sendMessage({ action: "fetch_profile" }, (response) => {
            if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
            if (!response?.success) return reject(new Error(response?.error || "Profile fetch failed"));
            resolve(response.data);
          });
        });
        cachedProfile = bgData;
        return cachedProfile;
      } catch (bgErr) {
        console.warn("[CLIFF Autofill] Background profile fetch failed, attempting direct fallback:", bgErr);
      }
    }
    try {
      const res = await fetch(`${API_BASE}/profile`);
      if (res.ok) {
        cachedProfile = await res.json();
        return cachedProfile;
      }
      console.warn("[CLIFF Autofill] Direct profile fetch returned HTTP", res.status);
    } catch (err) {
      console.warn("[CLIFF Autofill] Failed to fetch master profile from backend:", err);
    }
    return null;
  }

  // Set input value cleanly using native value setter + InputEvent so React/Vue ATS forms register it
  function setInputValue(input, value) {
    if (!input || value === undefined || value === null || value === "") return false;
    const strVal = String(value);
    input.focus();
    const proto =
      input.tagName === "TEXTAREA"
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const nativeSetter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (nativeSetter) {
      nativeSetter.call(input, strVal);
    } else {
      input.value = strVal;
    }
    try {
      input.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true, inputType: "insertText", data: strVal }));
    } catch (err) {
      console.warn("[CLIFF Autofill] InputEvent unsupported, falling back to Event('input'):", err?.message || err);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    input.dispatchEvent(new Event("change", { bubbles: true }));
    input.dispatchEvent(new Event("blur", { bubbles: true }));
    return input.value === strVal;
  }

  function getAssociatedLabelText(el) {
    const parts = [];
    if (el.id) {
      try {
        const forLabel = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (forLabel?.innerText) parts.push(forLabel.innerText);
      } catch (err) {
        console.warn("[CLIFF Autofill] Invalid label[for] selector for id:", el.id, err?.message || err);
      }
    }
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      labelledBy.split(/\s+/).forEach((id) => {
        const ref = document.getElementById(id);
        if (ref?.innerText) parts.push(ref.innerText);
      });
    }
    if (el.closest("label")?.innerText) parts.push(el.closest("label").innerText);
    if (el.parentElement?.innerText) parts.push(el.parentElement.innerText);
    return parts.join(" ");
  }

  // Detect form field semantics and fill matching master profile values
  async function performAutofill() {
    const profile = await fetchProfile();
    if (!profile) {
      alert(`CLIFF: Could not connect to backend at ${API_BASE}. Please ensure the CLIFF service is accessible.`);
      return;
    }

    const nameParts = (profile.full_name || "").trim().split(/\s+/).filter(Boolean);
    const firstName = nameParts[0] || "";
    const lastName = nameParts.slice(1).join(" ") || "";
    const std = profile.standard_answers || {};

    const inputs = Array.from(document.querySelectorAll("input, textarea, select"));
    let filledCount = 0;

    inputs.forEach((el) => {
      if (el.type === "hidden" || el.type === "submit" || el.type === "button") return;

      const descriptor = (
        (el.name || "") + " " +
        (el.id || "") + " " +
        (el.placeholder || "") + " " +
        (el.getAttribute("aria-label") || "") + " " +
        getAssociatedLabelText(el)
      ).toLowerCase();

      // First Name
      if (descriptor.includes("first name") || descriptor.includes("given name") || el.name === "first_name" || el.name === "firstName") {
        setInputValue(el, firstName);
        filledCount++;
      }
      // Last Name
      else if (descriptor.includes("last name") || descriptor.includes("family name") || descriptor.includes("surname") || el.name === "last_name" || el.name === "lastName") {
        setInputValue(el, lastName);
        filledCount++;
      }
      // Full Name
      else if (descriptor.includes("full name") || descriptor.includes("your name") || el.name === "name" || el.name === "_systemfield_name" || el.id === "_systemfield_name") {
        setInputValue(el, profile.full_name);
        filledCount++;
      }
      // Email
      else if (el.type === "email" || descriptor.includes("email") || el.name === "email") {
        setInputValue(el, profile.email);
        filledCount++;
      }
      // Phone
      else if (el.type === "tel" || descriptor.includes("phone") || descriptor.includes("mobile") || el.name === "phone") {
        setInputValue(el, profile.phone);
        filledCount++;
      }
      // LinkedIn
      else if (descriptor.includes("linkedin") || descriptor.includes("linked_in")) {
        setInputValue(el, profile.linkedin_url);
        filledCount++;
      }
      // GitHub
      else if (descriptor.includes("github") || descriptor.includes("git_hub")) {
        setInputValue(el, profile.github_url);
        filledCount++;
      }
      // Portfolio / Website
      else if (descriptor.includes("website") || descriptor.includes("portfolio") || descriptor.includes("personal url")) {
        setInputValue(el, profile.portfolio_url || profile.github_url);
        filledCount++;
      }
      // Location / Address / City
      else if (
        descriptor.includes("location") ||
        descriptor.includes("city") ||
        descriptor.includes("address") ||
        descriptor.includes("where are you based") ||
        descriptor.includes("where are you located") ||
        descriptor.includes("reside")
      ) {
        setInputValue(el, profile.location);
        filledCount++;
      }
      // Work Authorization
      else if (descriptor.includes("authorized") || descriptor.includes("authorization") || descriptor.includes("legal right")) {
        if (el.tagName === "SELECT") {
          for (const opt of el.options) {
            if (opt.text.toLowerCase().includes("yes") || opt.value.toLowerCase().includes("yes")) {
              el.value = opt.value;
              el.dispatchEvent(new Event("change", { bubbles: true }));
              filledCount++;
              break;
            }
          }
        } else {
          setInputValue(el, std.work_authorization || "Yes, authorized to work in the US");
          filledCount++;
        }
      }
      // Sponsorship
      else if (descriptor.includes("sponsor") || descriptor.includes("visa")) {
        if (el.tagName === "SELECT") {
          for (const opt of el.options) {
            if (opt.text.toLowerCase().includes("no") || opt.value.toLowerCase().includes("no")) {
              el.value = opt.value;
              el.dispatchEvent(new Event("change", { bubbles: true }));
              filledCount++;
              break;
            }
          }
        } else {
          setInputValue(el, std.requires_sponsorship || "No");
          filledCount++;
        }
      }
      // Compensation / Salary
      else if (descriptor.includes("salary") || descriptor.includes("compensation") || descriptor.includes("expected pay")) {
        setInputValue(el, std.expected_salary || "$180,000");
        filledCount++;
      }
      // Notice Period
      else if (descriptor.includes("notice period") || descriptor.includes("availability") || descriptor.includes("start date")) {
        setInputValue(el, std.notice_period || "2 weeks");
        filledCount++;
      }
    });

    return filledCount;
  }

  const usedStoriesOnPage = new Set();

  function canonicalizeCurrentUrl() {
    try {
      const u = new URL(window.location.href);
      const cleanPath = u.pathname.replace(/\/(?:application|apply)\/?$/i, "").replace(/\/+$/, "");
      return `${u.origin}${cleanPath}`;
    } catch (err) {
      console.warn("[CLIFF Autofill] URL canonicalization failed:", err?.message || err);
      return window.location.href.split("?")[0].split("#")[0];
    }
  }

  function extractQuestionLabel(textarea) {
    const candidates = [];
    if (textarea.id) {
      try {
        const forLbl = document.querySelector(`label[for="${CSS.escape(textarea.id)}"]`);
        if (forLbl?.innerText?.trim()) candidates.push(forLbl.innerText.trim());
      } catch (err) {
        console.warn("[CLIFF Autofill] label[for] lookup failed:", err?.message || err);
      }
    }
    const labelledBy = textarea.getAttribute("aria-labelledby");
    if (labelledBy) {
      const joined = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.innerText?.trim() || "")
        .filter(Boolean)
        .join(" ");
      if (joined) candidates.push(joined);
    }
    const aria = textarea.getAttribute("aria-label")?.trim();
    if (aria) candidates.push(aria);

    const platform = window.__CLIFF_ATS_SELECTORS__?.detectPlatform(window.location.hostname);
    const containerSel = (platform?.fieldContainerSelectors || ["fieldset", ".field", ".form-group"]).join(", ");
    const container = textarea.closest(containerSel) || textarea.parentElement;
    if (container) {
      const legendOrLabel = container.querySelector("legend, label, .label, h2, h3, h4, p");
      if (legendOrLabel?.innerText?.trim()) candidates.push(legendOrLabel.innerText.trim());
    }
    if (textarea.placeholder?.trim()) candidates.push(textarea.placeholder.trim());

    const unique = candidates.filter((c) => c && c.length > 2);
    if (unique.length === 0) return "Custom application question";
    return unique.sort((a, b) => b.length - a.length)[0].slice(0, 1200);
  }

  function collectSiblingQuestions(targetTextarea) {
    const siblings = [];
    document.querySelectorAll("textarea").forEach((el) => {
      if (el === targetTextarea || el.offsetParent === null) return;
      const lbl = extractQuestionLabel(el);
      if (lbl && lbl !== "Custom application question" && !siblings.includes(lbl)) {
        siblings.push(lbl);
      }
    });
    return siblings.slice(0, 15);
  }

  function extractMaxChars(textarea) {
    if (textarea.maxLength && textarea.maxLength > 0 && textarea.maxLength < 100000) {
      return textarea.maxLength;
    }
    const platform = window.__CLIFF_ATS_SELECTORS__?.detectPlatform(window.location.hostname);
    const containerSel = (platform?.fieldContainerSelectors || ["fieldset", ".field", ".form-group"]).join(", ");
    const container = textarea.closest(containerSel) || textarea.parentElement;
    const hintText = container?.innerText || "";
    const charMatch = hintText.match(/\b(\d{2,5})\s*(?:char(?:acter)?s?)\b/i);
    if (charMatch) return Math.min(10000, Math.max(50, parseInt(charMatch[1], 10)));
    const wordMatch = hintText.match(/\b(\d{2,4})\s*words?\b/i);
    if (wordMatch) return Math.min(10000, Math.max(80, parseInt(wordMatch[1], 10) * 6));
    const rows = parseInt(textarea.getAttribute("rows") || "0", 10);
    if (rows > 0 && rows <= 2) return 300;
    return null;
  }

  function resolveJobContext() {
    const live = window.__CLIFF_ATS_SELECTORS__
      ? window.__CLIFF_ATS_SELECTORS__.extractJdFromDom(window.location.hostname)
      : { title: document.title, company: "", jd_text: "", selector_warnings: ["ats_selectors_not_loaded"] };
    const canonicalUrl = canonicalizeCurrentUrl();
    return new Promise((resolve) => {
      if (!chrome?.storage?.local) {
        const jdSource = live.jd_text ? "live_dom" : "missing";
        if (jdSource === "missing") {
          console.warn("[CLIFF Autofill] Missing JD context (chrome.storage unavailable):", live.selector_warnings);
        }
        return resolve({
          job_id: null,
          title: live.title,
          company_name: live.company,
          jd_text: live.jd_text,
          jd_source: jdSource,
          selector_warnings: live.selector_warnings || [],
          job_url: canonicalUrl,
          ats_domain: window.location.hostname,
          quality_mode: "balanced",
        });
      }
      chrome.storage.local.get(["cliff_cached_jds", "cliff_manual_jds", "cliff_quality_mode"], (res) => {
        if (chrome.runtime?.lastError) {
          console.warn("[CLIFF Autofill] chrome.storage.local read error:", chrome.runtime.lastError.message);
          return resolve({
            job_id: null,
            title: live.title,
            company_name: live.company,
            jd_text: live.jd_text,
            jd_source: live.jd_text ? "live_dom" : "missing",
            selector_warnings: [...(live.selector_warnings || []), "storage_read_failed"],
            job_url: canonicalUrl,
            ats_domain: window.location.hostname,
            quality_mode: "balanced",
          });
        }
        const manualMap = res?.cliff_manual_jds || {};
        const cachedMap = res?.cliff_cached_jds || {};
        const manualJd = String(manualMap[canonicalUrl] || manualMap[window.location.href] || "").trim();
        let cached = cachedMap[canonicalUrl];
        if (!cached) {
          cached = Object.values(cachedMap).find(
            (item) => item?.ats_domain === window.location.hostname && live.company && String(item.company || "").toLowerCase() === live.company.toLowerCase()
          );
        }
        const savedJobId = typeof cached?.job_id === "number" ? cached.job_id : null;
        let jdText = "";
        let jdSource = "missing";
        if (savedJobId) {
          jdSource = "saved_job_db";
        } else if (manualJd) {
          jdText = manualJd;
          jdSource = "dom_scrape";
        } else if (live.jd_text) {
          jdText = live.jd_text;
          jdSource = "dom_scrape";
        } else if (cached?.jd_text) {
          jdText = cached.jd_text;
          jdSource = "dom_scrape";
        }
        if (jdSource === "missing") {
          console.warn("[CLIFF Autofill] No saved job_id or scraped JD found:", {
            url: canonicalUrl,
            warnings: live.selector_warnings,
          });
        }
        resolve({
          job_id: savedJobId,
          title: live.title || cached?.title || "",
          company_name: live.company || cached?.company || "",
          jd_text: jdText,
          jd_source: jdSource,
          selector_warnings: live.selector_warnings || [],
          job_url: canonicalUrl,
          ats_domain: window.location.hostname,
          quality_mode: res?.cliff_quality_mode === "pro" ? "pro" : "balanced",
        });
      });
    });
  }

  function appendActivityLog(entry) {
    try {
      if (!chrome?.storage?.local) return;
      chrome.storage.local.get(["cliff_draft_activity_logs"], (res) => {
        if (chrome.runtime?.lastError) {
          console.warn("[CLIFF Autofill] Activity log read failed:", chrome.runtime.lastError.message);
          return;
        }
        const logs = Array.isArray(res?.cliff_draft_activity_logs) ? res.cliff_draft_activity_logs : [];
        logs.unshift(entry);
        chrome.storage.local.set({ cliff_draft_activity_logs: logs.slice(0, 50) });
      });
    } catch (err) {
      console.warn("[CLIFF Autofill] Failed to persist activity log:", err?.message || err);
    }
  }

  function sendDraftFeedback(traceId, action, editedText = null) {
    if (!traceId || !chrome?.runtime?.sendMessage) return;
    const payload = editedText !== null ? { action, edited_text: editedText } : { action };
    chrome.runtime.sendMessage({ action: "send_draft_feedback", traceId, payload }, () => {
      void chrome.runtime?.lastError;
    });
  }

  async function requestDraftAnswer(payload) {
    if (chrome?.runtime?.sendMessage) {
      const response = await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({ action: "draft_answer", payload }, (res) => {
          if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
          resolve(res);
        });
      });
      if (response?.success) {
        return response.data;
      }
      const err = new Error(response?.error || "Draft request failed");
      err.status = response?.status || 0;
      err.errorData = response?.errorData || null;
      throw err;
    }
    const res = await fetch(`${API_BASE}/ai/draft-answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const parsed = await res.json().catch(() => null);
    if (!res.ok) {
      const err = new Error(parsed?.message || parsed?.detail || `HTTP ${res.status}`);
      err.status = res.status;
      err.errorData = parsed;
      throw err;
    }
    return parsed;
  }

  // Inject AI Assistant button next to all textareas (open-ended questions)
  function injectAiTextareaDrafters() {
    const textareas = document.querySelectorAll("textarea");

    textareas.forEach((textarea) => {
      if (textarea.dataset.cliffInjected) return;
      textarea.dataset.cliffInjected = "true";

      const aiBtn = document.createElement("button");
      aiBtn.type = "button";
      aiBtn.className = "cliff-ai-draft-btn";
      aiBtn.style.cssText = `
        display: inline-flex;
        align-items: center;
        gap: 6px;
        background: #0f172a;
        color: #2dd4bf;
        border: 1px solid #14b8a6;
        border-radius: 8px;
        padding: 4px 10px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        margin: 6px 0;
        transition: all 0.2s;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      `;
      aiBtn.textContent = "⚡ Draft Answer with CLIFF AI";

      aiBtn.onmouseenter = () => {
        aiBtn.style.background = "#14b8a6";
        aiBtn.style.color = "#042f2e";
      };
      aiBtn.onmouseleave = () => {
        aiBtn.style.background = "#0f172a";
        aiBtn.style.color = "#2dd4bf";
      };

      aiBtn.onclick = async () => {
        const prevTraceId = textarea.dataset.cliffLastTraceId || "";
        if (prevTraceId) {
          sendDraftFeedback(prevTraceId, "regenerate");
        }

        aiBtn.disabled = true;
        aiBtn.textContent = "⏳ CLIFF Drafting Answer...";
        const questionLabel = extractQuestionLabel(textarea);
        const siblingQuestions = collectSiblingQuestions(textarea);
        const maxChars = extractMaxChars(textarea);
        const ctx = await resolveJobContext();

        const payload = {
          question_label: questionLabel,
          sibling_questions: siblingQuestions,
          max_chars: maxChars,
          job_url: ctx.job_url || window.location.href,
          ats_domain: ctx.ats_domain || window.location.hostname,
          quality_mode: ctx.quality_mode || "balanced",
          used_stories: Array.from(usedStoriesOnPage).slice(0, 8),
        };
        if (ctx.job_id) {
          payload.job_id = ctx.job_id;
        } else if (ctx.jd_text) {
          payload.jd_text = ctx.jd_text;
          payload.company_name = ctx.company_name || "";
          payload.jd_source = "dom_scrape";
        }

        try {
          const data = await requestDraftAnswer(payload);
          const injectedOk = setInputValue(textarea, data.answer || "");
          const tel = data.telemetry || {};
          const topMatch = (data.matched_experiences || [])[0];
          const matchedProject = topMatch
            ? (topMatch.role_and_context || `${topMatch.project_or_role || ""}${topMatch.company ? " @ " + topMatch.company : ""}`).trim()
            : "";
          if (matchedProject) usedStoriesOnPage.add(matchedProject);

          const injectionStatus = !injectedOk
            ? "dom_injection_failed"
            : (tel.jd_char_count || 0) === 0
              ? "missing_jd"
              : "success";

          textarea.dataset.cliffLastTraceId = data.trace_id || "";
          textarea.dataset.cliffInjectedText = data.answer || "";
          if (!textarea.dataset.cliffEditListener) {
            textarea.dataset.cliffEditListener = "true";
            textarea.addEventListener("change", () => {
              const tId = textarea.dataset.cliffLastTraceId;
              const orig = textarea.dataset.cliffInjectedText || "";
              if (tId && textarea.value && textarea.value !== orig) {
                sendDraftFeedback(tId, "edited", textarea.value);
                textarea.dataset.cliffInjectedText = textarea.value;
              }
            });
          }

          appendActivityLog({
            timestamp: new Date().toISOString(),
            trace_id: data.trace_id || "",
            job_id: data.job_id ?? ctx.job_id ?? null,
            provider: tel.provider || "vertex_gemini",
            error_message: null,
            question_label: questionLabel,
            company_name: ctx.company_name || "",
            job_url: ctx.job_url || window.location.href,
            ats_domain: ctx.ats_domain || window.location.hostname,
            jd_char_count: tel.jd_char_count ?? (ctx.jd_text || "").length,
            jd_source: tel.jd_source || ctx.jd_source || "missing",
            selector_warnings: ctx.selector_warnings || [],
            resume_char_count: tel.resume_char_count ?? 0,
            sibling_questions_count: siblingQuestions.length,
            max_chars: maxChars,
            matched_project: matchedProject,
            company_hook: data.company_hook || "",
            actual_extract_model: tel.actual_extract_model ?? tel.extract_model ?? null,
            actual_draft_model: tel.actual_draft_model ?? tel.draft_model ?? null,
            extract_model: tel.actual_extract_model ?? tel.extract_model ?? null,
            draft_model: tel.actual_draft_model ?? tel.draft_model ?? null,
            extract_latency_ms: tel.extract_latency_ms ?? 0,
            draft_latency_ms: tel.draft_latency_ms ?? 0,
            match_cache_hit: Boolean(tel.match_cache_hit),
            lint_warnings: data.lint_warnings || [],
            injection_status: injectionStatus,
            quality_mode: ctx.quality_mode || "balanced",
          });

          aiBtn.textContent = injectedOk ? "✓ Answer Injected!" : "⚠️ Injection Warning";
          setTimeout(() => {
            aiBtn.textContent = "⚡ Re-Draft with CLIFF";
            aiBtn.disabled = false;
          }, 2200);
        } catch (err) {
          console.warn("[CLIFF] Draft error:", err);
          const errData = err?.errorData || {};
          const errTel = errData?.telemetry || {};
          const errProvider = errData?.provider || "vertex_error";
          const errMsg = errData?.message || err?.message || "Vertex AI draft request failed";

          appendActivityLog({
            timestamp: new Date().toISOString(),
            trace_id: errData?.trace_id || "",
            job_id: ctx.job_id ?? null,
            provider: errProvider,
            error_message: errMsg,
            question_label: questionLabel,
            company_name: ctx.company_name || "",
            job_url: ctx.job_url || window.location.href,
            ats_domain: ctx.ats_domain || window.location.hostname,
            jd_char_count: errTel.jd_char_count ?? (ctx.jd_text || "").length,
            jd_source: errTel.jd_source || ctx.jd_source || "missing",
            resume_char_count: errTel.resume_char_count ?? 0,
            matched_project: "",
            company_hook: "",
            actual_extract_model: errTel.actual_extract_model ?? null,
            actual_draft_model: errTel.actual_draft_model ?? null,
            extract_model: errTel.actual_extract_model ?? null,
            draft_model: errTel.actual_draft_model ?? null,
            extract_latency_ms: errTel.extract_latency_ms ?? 0,
            draft_latency_ms: errTel.draft_latency_ms ?? 0,
            match_cache_hit: Boolean(errTel.match_cache_hit),
            lint_warnings: [],
            injection_status: "vertex_error",
            quality_mode: ctx.quality_mode || "balanced",
          });

          window.__CLIFF_DOCK__?.showToast(`⚠️ AI Draft Error: ${errMsg.slice(0, 120)}`, {
            color: "#f87171",
            durationMs: 5500,
          });
          aiBtn.textContent = `⚠️ AI Error: ${errMsg.slice(0, 42)}`;
          setTimeout(() => {
            aiBtn.textContent = "⚡ Draft Answer with CLIFF AI";
            aiBtn.disabled = false;
          }, 4000);
        }
      };

      textarea.parentNode.insertBefore(aiBtn, textarea.nextSibling);
    });
  }

  // Register "Autofill" action inside the single unified CLIFF floating dock
  function registerDockAutofillAction() {
    if (!window.__CLIFF_DOCK__) return;
    window.__CLIFF_DOCK__.registerAction({
      id: "autofill",
      label: "Autofill",
      primary: false,
      order: 2,
      onClick: async () => {
        const dock = window.__CLIFF_DOCK__;
        dock?.setActionBusy("autofill", "Filling...");
        const count = await performAutofill();
        dock?.setActionBusy("autofill", "");
        if (typeof count === "number") {
          dock?.showToast(`✓ Filled ${count} field${count === 1 ? "" : "s"}`, {
            color: "#34d399",
            durationMs: 3000,
          });
        }
      },
    });
  }

  // Initialization
  function init() {
    registerDockAutofillAction();
    injectAiTextareaDrafters();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  // Observe dynamically loaded ATS forms
  new MutationObserver(() => {
    injectAiTextareaDrafters();
  }).observe(document.body, { childList: true, subtree: true });

  // Handle messages from popup
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "autofill_form") {
      performAutofill().then((count) => {
        sendResponse({ success: true, count });
      });
      return true;
    }
  });
})();

