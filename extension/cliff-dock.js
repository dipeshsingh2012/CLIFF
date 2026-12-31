// CLIFF Unified Floating Dock - Single collapsible pill shared across all CLIFF content scripts
(function () {
  if (window.__CLIFF_DOCK__) return;

  const HOST_ID = "cliff-unified-dock-host";
  const STORAGE_KEY_COLLAPSED = "cliff_dock_collapsed";

  const state = {
    actions: new Map(),
    collapsed: false,
    syncIndicator: { active: false, tooltip: "" },
    toastTimer: null,
  };

  let shadowRoot = null;
  let pillEl = null;
  let actionsEl = null;
  let toastEl = null;
  let dotEl = null;
  let toggleBtn = null;

  function loadCollapsedPref() {
    try {
      if (chrome?.storage?.local) {
        chrome.storage.local.get([STORAGE_KEY_COLLAPSED], (res) => {
          if (chrome.runtime?.lastError) {
            console.warn("[CLIFF Dock] Storage read failed:", chrome.runtime.lastError.message);
            return;
          }
          state.collapsed = Boolean(res?.[STORAGE_KEY_COLLAPSED]);
          renderVisibility();
        });
      }
    } catch (err) {
      console.warn("[CLIFF Dock] Failed to load collapsed preference:", err?.message || err);
    }
  }

  function saveCollapsedPref(value) {
    try {
      if (chrome?.storage?.local) {
        chrome.storage.local.set({ [STORAGE_KEY_COLLAPSED]: Boolean(value) });
      }
    } catch (err) {
      console.warn("[CLIFF Dock] Failed to save collapsed preference:", err?.message || err);
    }
  }

  function buildStyles() {
    const style = document.createElement("style");
    style.textContent = `
      :host {
        all: initial;
        position: fixed;
        bottom: 20px;
        right: 20px;
        z-index: 2147483646;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      .dock {
        display: flex;
        align-items: center;
        gap: 8px;
        background: #0f172a;
        color: #f8fafc;
        border: 1px solid #14b8a6;
        border-radius: 999px;
        padding: 6px 10px 6px 8px;
        box-shadow: 0 10px 25px -5px rgba(15, 23, 42, 0.45), 0 4px 12px rgba(20, 184, 166, 0.22);
        transition: border-color 0.2s ease, transform 0.15s ease;
        max-width: 92vw;
      }
      .dock.collapsed {
        padding: 6px;
        gap: 0;
      }
      .brand {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        background: transparent;
        border: none;
        padding: 0;
        color: #f8fafc;
        cursor: pointer;
        font-family: inherit;
      }
      .badge {
        width: 24px;
        height: 24px;
        border-radius: 999px;
        background: #14b8a6;
        color: #022c22;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 13px;
        font-weight: 800;
        flex-shrink: 0;
      }
      .title {
        font-size: 12px;
        font-weight: 700;
        letter-spacing: 0.02em;
        color: #f8fafc;
      }
      .dot {
        width: 7px;
        height: 7px;
        border-radius: 999px;
        background: #34d399;
        display: none;
        flex-shrink: 0;
      }
      .dot.active {
        display: inline-block;
      }
      .divider {
        width: 1px;
        height: 18px;
        background: rgba(148, 163, 184, 0.3);
        flex-shrink: 0;
      }
      .actions {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .btn {
        appearance: none;
        border: 1px solid rgba(45, 212, 191, 0.4);
        background: #1e293b;
        color: #e2e8f0;
        border-radius: 999px;
        padding: 5px 11px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        font-family: inherit;
        white-space: nowrap;
        transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
      }
      .btn:hover:not(:disabled) {
        background: #0f766e;
        border-color: #2dd4bf;
        color: #ffffff;
      }
      .btn.primary {
        background: #14b8a6;
        border-color: #14b8a6;
        color: #042f2e;
        font-weight: 700;
      }
      .btn.primary:hover:not(:disabled) {
        background: #2dd4bf;
        border-color: #2dd4bf;
        color: #022c22;
      }
      .btn.success {
        background: rgba(16, 185, 129, 0.16);
        border-color: rgba(52, 211, 153, 0.65);
        color: #6ee7b7;
        font-weight: 700;
      }
      .btn.success:hover:not(:disabled) {
        background: rgba(16, 185, 129, 0.28);
        border-color: #34d399;
        color: #ecfdf5;
      }
      .btn.link-btn {
        display: inline-flex;
        align-items: center;
        text-decoration: none;
        background: rgba(56, 189, 248, 0.14);
        border-color: rgba(56, 189, 248, 0.55);
        color: #7dd3fc;
        font-weight: 700;
      }
      .btn.link-btn:hover {
        background: rgba(56, 189, 248, 0.28);
        border-color: #38bdf8;
        color: #f0f9ff;
      }
      .btn:disabled {
        opacity: 0.7;
        cursor: wait;
      }
      .toast {
        display: none;
        align-items: center;
        gap: 8px;
        font-size: 11px;
        font-weight: 600;
        padding: 0 4px;
        white-space: nowrap;
      }
      .toast.visible {
        display: flex;
      }
      .toast a {
        color: #38bdf8;
        text-decoration: underline;
        font-size: 11px;
      }
      .toggle {
        appearance: none;
        background: transparent;
        border: none;
        color: #94a3b8;
        width: 22px;
        height: 22px;
        border-radius: 999px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 14px;
        line-height: 1;
        cursor: pointer;
        padding: 0;
        font-family: inherit;
      }
      .toggle:hover {
        background: rgba(148, 163, 184, 0.18);
        color: #f8fafc;
      }
      .hidden {
        display: none !important;
      }
    `;
    return style;
  }

  function ensureMounted() {
    if (document.getElementById(HOST_ID)) return true;
    if (!document.body) return false;

    const host = document.createElement("div");
    host.id = HOST_ID;
    shadowRoot = host.attachShadow({ mode: "open" });
    shadowRoot.appendChild(buildStyles());

    pillEl = document.createElement("div");
    pillEl.className = "dock";
    pillEl.setAttribute("role", "region");
    pillEl.setAttribute("aria-label", "CLIFF Assistant");

    const brandBtn = document.createElement("button");
    brandBtn.type = "button";
    brandBtn.className = "brand";
    brandBtn.title = "Toggle CLIFF actions";
    brandBtn.addEventListener("click", () => {
      if (state.collapsed) {
        state.collapsed = false;
        saveCollapsedPref(false);
        renderVisibility();
      }
    });

    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = "⚡";

    const title = document.createElement("span");
    title.className = "title";
    title.dataset.role = "collapsible";
    title.textContent = "CLIFF";

    dotEl = document.createElement("span");
    dotEl.className = "dot";

    brandBtn.append(badge, title, dotEl);

    const divider = document.createElement("span");
    divider.className = "divider";
    divider.dataset.role = "collapsible";

    actionsEl = document.createElement("div");
    actionsEl.className = "actions";
    actionsEl.dataset.role = "collapsible";

    toastEl = document.createElement("div");
    toastEl.className = "toast";

    toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "toggle";
    toggleBtn.dataset.role = "collapsible";
    toggleBtn.setAttribute("aria-label", "Minimize CLIFF bar");
    toggleBtn.title = "Minimize CLIFF bar";
    toggleBtn.textContent = "–";
    toggleBtn.addEventListener("click", () => {
      state.collapsed = true;
      saveCollapsedPref(true);
      renderVisibility();
    });

    pillEl.append(brandBtn, divider, actionsEl, toastEl, toggleBtn);
    shadowRoot.appendChild(pillEl);
    document.body.appendChild(host);

    loadCollapsedPref();
    renderSyncIndicator();
    renderActions();
    renderVisibility();
    return true;
  }

  function renderVisibility() {
    if (!pillEl) return;
    pillEl.classList.toggle("collapsed", state.collapsed);
    const collapsibles = pillEl.querySelectorAll('[data-role="collapsible"]');
    collapsibles.forEach((el) => {
      el.classList.toggle("hidden", state.collapsed);
    });
    if (state.collapsed && toastEl) {
      toastEl.classList.remove("visible");
    }
  }

  function renderSyncIndicator() {
    if (!dotEl) return;
    dotEl.classList.toggle("active", Boolean(state.syncIndicator.active));
    dotEl.title = state.syncIndicator.tooltip || "";
  }

  function renderActions() {
    if (!actionsEl) return;
    actionsEl.replaceChildren();
    const sorted = Array.from(state.actions.values()).sort((a, b) => (a.order || 0) - (b.order || 0));
    sorted.forEach((action) => {
      if (action.href && /^https?:\/\//i.test(action.href)) {
        const link = document.createElement("a");
        link.className = "btn link-btn";
        link.href = action.href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = action.label;
        link.dataset.actionId = action.id;
        actionsEl.appendChild(link);
        return;
      }
      const btn = document.createElement("button");
      btn.type = "button";
      const variantClass = action.variant ? ` ${action.variant}` : action.primary ? " primary" : "";
      btn.className = `btn${variantClass}`;
      btn.textContent = action.busyLabel || action.label;
      btn.disabled = Boolean(action.busyLabel);
      btn.dataset.actionId = action.id;
      btn.addEventListener("click", () => {
        if (typeof action.onClick === "function") action.onClick();
      });
      actionsEl.appendChild(btn);
    });
  }

  function registerAction({ id, label, primary = false, variant = "", href = "", order = 10, onClick }) {
    if (!id || !label) return;
    state.actions.set(id, { id, label, primary, variant, href, order, onClick, busyLabel: "" });
    if (ensureMounted()) {
      renderActions();
    }
  }

  function updateAction(id, patch = {}) {
    const action = state.actions.get(id);
    if (!action) return;
    Object.assign(action, patch);
    renderActions();
  }

  function removeAction(id) {
    if (!state.actions.delete(id)) return;
    renderActions();
  }

  function setActionBusy(id, busyLabel) {
    const action = state.actions.get(id);
    if (!action) return;
    action.busyLabel = busyLabel || "";
    renderActions();
  }

  function setStatusIndicator({ active, tooltip = "" }) {
    state.syncIndicator = { active: Boolean(active), tooltip };
    if (ensureMounted()) {
      renderSyncIndicator();
    }
  }

  function showToast(message, { color = "#34d399", linkHref = "", linkText = "", durationMs = 3500 } = {}) {
    if (!ensureMounted()) return;
    if (state.collapsed) {
      state.collapsed = false;
      renderVisibility();
    }
    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
      state.toastTimer = null;
    }

    toastEl.replaceChildren();
    const msgSpan = document.createElement("span");
    msgSpan.style.color = color;
    msgSpan.textContent = message;
    toastEl.appendChild(msgSpan);

    if (linkHref && /^https?:\/\//i.test(linkHref)) {
      const link = document.createElement("a");
      link.href = linkHref;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = linkText || "Open";
      toastEl.appendChild(link);
    }

    actionsEl.classList.add("hidden");
    toastEl.classList.add("visible");
    pillEl.style.borderColor = color;

    if (durationMs > 0) {
      state.toastTimer = setTimeout(() => {
        toastEl.classList.remove("visible");
        if (!state.collapsed) {
          actionsEl.classList.remove("hidden");
        }
        pillEl.style.borderColor = "#14b8a6";
        state.toastTimer = null;
      }, durationMs);
    }
  }

  window.__CLIFF_DOCK__ = {
    ensureMounted,
    registerAction,
    updateAction,
    removeAction,
    setActionBusy,
    setStatusIndicator,
    showToast,
  };
})();
