import { useState, useEffect, useCallback } from "react";

const VALID_TABS = new Set(["pipeline", "studio", "resume", "profile", "browser"]);
const VALID_STUDIO_SUBTABS = new Set(["resume", "cover_letter", "roadmap"]);

export function parseRoute(pathname = window.location.pathname, search = window.location.search) {
  const params = new URLSearchParams(search || "");
  const segments = (pathname || "/").split("/").filter(Boolean);
  const first = (segments[0] || "pipeline").toLowerCase();
  let tab = VALID_TABS.has(first) ? first : "pipeline";
  // Legacy /profile route seamlessly opens the unified Master Resume & ATS tab on the ATS sub-tab
  if (tab === "profile") {
    tab = "resume";
    if (!params.get("view")) {
      params.set("view", "ats");
    }
  }

  let studioJobId = null;
  let studioSubTab = "resume";

  if (tab === "studio") {
    const rawId = segments[1] ? Number(segments[1]) : null;
    if (Number.isInteger(rawId) && rawId > 0) {
      studioJobId = rawId;
    }
    const rawSub = (segments[2] || "").toLowerCase();
    if (VALID_STUDIO_SUBTABS.has(rawSub)) {
      studioSubTab = rawSub;
    } else if (segments[1] && VALID_STUDIO_SUBTABS.has(segments[1].toLowerCase())) {
      studioSubTab = segments[1].toLowerCase();
    }
  }

  return { tab, studioJobId, studioSubTab, params };
}

export function buildUrl({ tab = "pipeline", studioJobId = null, studioSubTab = "resume", params = null }) {
  const safeTab = VALID_TABS.has(tab) ? tab : "pipeline";
  let path = `/${safeTab}`;
  if (safeTab === "studio") {
    const safeSub = VALID_STUDIO_SUBTABS.has(studioSubTab) ? studioSubTab : "resume";
    path = studioJobId ? `/studio/${studioJobId}/${safeSub}` : `/studio/${safeSub}`;
  }

  const cleanParams = new URLSearchParams();
  if (params) {
    const entries = params instanceof URLSearchParams ? Array.from(params.entries()) : Object.entries(params);
    for (const [k, v] of entries) {
      if (v !== null && v !== undefined && String(v).trim() !== "") {
        cleanParams.set(k, String(v));
      }
    }
  }
  const qs = cleanParams.toString();
  return qs ? `${path}?${qs}` : path;
}

export function useAppRoute() {
  const [route, setRoute] = useState(() => parseRoute());

  useEffect(() => {
    // Normalize bare "/" to "/pipeline" without adding an extra history entry
    if (window.location.pathname === "/" || window.location.pathname === "") {
      const normalized = buildUrl({ tab: "pipeline", params: new URLSearchParams(window.location.search) });
      window.history.replaceState(null, "", normalized);
    }

    const handlePopState = () => {
      setRoute(parseRoute(window.location.pathname, window.location.search));
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const navigate = useCallback(({ tab, studioJobId, studioSubTab, params, replace = false }) => {
    const current = parseRoute(window.location.pathname, window.location.search);
    const nextUrl = buildUrl({
      tab: tab ?? current.tab,
      studioJobId: studioJobId !== undefined ? studioJobId : current.studioJobId,
      studioSubTab: studioSubTab ?? current.studioSubTab,
      params: params !== undefined ? params : null,
    });
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (nextUrl !== currentUrl) {
      if (replace) {
        window.history.replaceState(null, "", nextUrl);
      } else {
        window.history.pushState(null, "", nextUrl);
      }
    }
    setRoute(parseRoute(window.location.pathname, window.location.search));
  }, []);

  const updateParams = useCallback((patch, { replace = true } = {}) => {
    const current = parseRoute(window.location.pathname, window.location.search);
    const nextParams = new URLSearchParams(current.params.toString());
    for (const [key, value] of Object.entries(patch || {})) {
      if (value === null || value === undefined || value === "" || value === false) {
        nextParams.delete(key);
      } else {
        nextParams.set(key, String(value));
      }
    }
    const nextUrl = buildUrl({
      tab: current.tab,
      studioJobId: current.studioJobId,
      studioSubTab: current.studioSubTab,
      params: nextParams,
    });
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (nextUrl !== currentUrl) {
      if (replace) {
        window.history.replaceState(null, "", nextUrl);
      } else {
        window.history.pushState(null, "", nextUrl);
      }
    }
    setRoute(parseRoute(window.location.pathname, window.location.search));
  }, []);

  return { route, navigate, updateParams };
}
