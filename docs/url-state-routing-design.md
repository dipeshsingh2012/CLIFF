# Design Doc: URL-Backed Routes, Tabs, Modals & Resumable Task State

## 1. Problem & Goals

Currently, all navigation state in CLIFF lives in ephemeral React `useState` hooks (`currentTab`, `studioJobId`, `studioSubTab`, `activeJobModal`, `isAddModalOpen`, Kanban filters, LMS `activeModuleId`/`activeTab`, `InAppBrowser` URL/mode, and async resume upload `task_id`). Refreshing the page or clicking the browser **Back / Forward** buttons resets the user back to the default Pipeline view and loses active context or in-flight upload tracking.

### Goals
1. **Every top-level route, sub-tab, modal, filter, and active task is backed by the browser URL** (History API `pushState` / `replaceState` + `popstate`, zero external router dependencies).
2. **Browser Back / Forward navigation works naturally** across tabs, Studio jobs/sub-tabs, LMS modules, and modals (`JobDetailModal`, `AddJobModal`).
3. **Hard refresh (`F5`) restores exact UI state**, including:
   - Pipeline filters (`q`, `minScore`, `mode`) and open job modal (`job`, `view=intel|browser`) or add modal (`add=1`).
   - Studio target job (`/studio/:jobId/:subTab`), Cover Letter tone (`tone`), and CLIFF Academy active module + reading/quiz tab (`module`, `lmsTab`).
   - Profile active async resume upload task (`?task=<task_id>`) — automatically resuming status polling on `GET /api/profile/upload-status/{task_id}` after a reload!
   - Browser/Reader tab ingest mode and URL (`?mode=url|text&url=...`).
4. **Clean SPA compatibility:** Both Vite dev server and existing [vercel.json](file:///home/dipes/projects/CLIFF/vercel.json) (`/(.*) -> /`) already support clean History API paths.

### Non-Goals
- Adding `react-router-dom` (a lightweight ~110-line `frontend/src/router.js` hook gives full control over push vs. replace semantics with zero bundle bloat).
- Changing any backend API contracts (reuses existing `GET /api/profile/upload-status/{task_id}`, `GET /api/jobs`, `GET /api/lms/jobs/{id}/modules`, and `GET /api/jobs/{id}/tailored-resume`).

---

## 2. Canonical URL Schema

```mermaid
flowchart TD
    ROOT["/ -> replace /pipeline"]
    PIPE["/pipeline?q=&minScore=&mode=&job=&view=intel|browser&add=1"]
    STUDIO["/studio/:jobId/:subTab\n(resume | cover_letter | roadmap)"]
    LMS["/studio/:jobId/roadmap?module=:moduleId&lmsTab=reading|quiz"]
    PROF["/profile?task=:taskId&block=:index"]
    BROW["/browser?mode=url|text&url=:encodedUrl"]

    ROOT --> PIPE
    PIPE --> STUDIO
    STUDIO --> LMS
    PIPE --> PROF
    PIPE --> BROW
```

| View / Feature | Path | Query Parameters | History Mode |
| :--- | :--- | :--- | :--- |
| **Pipeline** | `/pipeline` | `q` (search), `minScore` (0–100), `mode` (`ALL`\|`Remote`\|`Hybrid`\|`On-site`) | `replaceState` for typing/filters |
| **Job Detail Modal** | *(current path)* | `job=<id>`, `view=intel\|browser` | `pushState` on open/close, `replaceState` on `view` toggle |
| **Add Job Modal** | *(current path)* | `add=1` | `pushState` on open/close |
| **AI Studio** | `/studio/:jobId/:subTab` | `subTab` ∈ `{resume, cover_letter, roadmap}` | `pushState` on job or sub-tab switch |
| **Cover Letter** | `/studio/:jobId/cover_letter` | `tone=<persona>` | `replaceState` on tone change |
| **CLIFF Academy (LMS)** | `/studio/:jobId/roadmap` | `module=<moduleId>`, `lmsTab=reading\|quiz` | `pushState` on module switch, `replaceState` on `lmsTab` |
| **Profile & Master ATS** | `/profile` | `task=<resumeUploadTaskId>`, `block=<expIndex>` | `replaceState` when upload task starts/completes or block expands |
| **URL Parser / Browser** | `/browser` | `mode=url\|text`, `url=<encodedUrl>` | `replaceState` on mode/url change |

---

## 3. Architecture (`frontend/src/router.js`)

Create a focused, reusable hook module `frontend/src/router.js` (≤ 130 lines):
- `parseRoute(pathname, search)` → structured `{ tab, studioJobId, studioSubTab, params: URLSearchParams }` with safe fallbacks for invalid/unknown paths (defaults to `tab: "pipeline"`).
- `buildUrl({ tab, studioJobId, studioSubTab, params })` → canonical path + query string (omits empty/default params so URLs stay clean).
- `useAppRoute()` → subscribes to `window.addEventListener("popstate", ...)` and exposes:
  - `route` (parsed current state)
  - `navigate({ tab, studioJobId, studioSubTab, params, replace = false })`
  - `updateParams(patchObj, { replace = true })` (merges/deletes query params on the current path without losing other params).
- Guard against redundant `pushState` calls when the target URL equals `window.location.pathname + window.location.search`.

---

## 4. Component Wiring & Edge Cases

1. **`App.jsx`:**
   - Derives `currentTab`, `studioJobId`, `studioSubTab`, `activeJobId` (`params.get("job")`), `isAddModalOpen` (`params.get("add") === "1"`) directly from `useAppRoute()`.
   - Resolves `activeJobModal` from `jobs.find(j => j.id === activeJobId)` once `jobs` finish loading (and clears stale `?job=` if the job was deleted).
   - If navigating to `/studio` with no `:jobId` and jobs are loaded, replaces URL with `/studio/${jobs[0].id}/resume`.
2. **`KanbanBoard.jsx`:** Reads/writes `q`, `minScore`, `mode` via `replaceState` so Back doesn't get polluted by every keystroke, while Refresh preserves active filters.
3. **`JobDetailModal.jsx`:** Syncs `viewTab` (`intel` | `browser`) to `?view=` via `replaceState`; closing modal or pressing `Escape` removes `job` & `view`.
4. **`StudioView.jsx` & `MiniLmsAcademy.jsx`:**
   - `StudioView` becomes fully URL-controlled (`selectedJobId`, `activeSubTab`, `tone`) — also fixing the pre-existing `set-state-in-effect` warnings in `StudioView.jsx`!
   - `MiniLmsAcademy` reads/writes `module` and `lmsTab` (`reading` | `quiz`) via URL params; if `?module=` matches a loaded module, it selects it automatically after refresh.
5. **`ProfileManager.jsx`:**
   - Stores active GCS upload `task_id` in `?task=<task_id>` when upload starts, clears it on completion/error dismissal, and on mount automatically resumes polling `getResumeUploadStatus(taskId)` if `?task=` is present in the URL.
   - Syncs `expandedBlockIndex` to `?block=`.
6. **`InAppBrowser.jsx`:**
   - When mounted as the `/browser` tab, syncs `ingestMode` (`?mode=`) and `activeUrl` (`?url=`) to the URL.

---

## 5. Verification Plan
- `cd frontend && npx oxlint src/router.js src/App.jsx src/components/StudioView.jsx src/components/KanbanBoard.jsx src/components/JobDetailModal.jsx src/components/MiniLmsAcademy.jsx src/components/ProfileManager.jsx`
- `cd frontend && npm run build` to verify clean Vite production bundle.
- Manual verification matrix:
  1. Switch tabs (`Pipeline` → `AI Studio` → `Profile`) → hit Browser Back/Forward → verify exact view restores.
  2. Open `/studio/12/roadmap?module=...&lmsTab=quiz` → hard refresh → verify same job, module, and quiz tab remain active.
  3. Open a job modal on `/pipeline?mode=Remote&job=12&view=browser` → hard refresh → verify filter + modal + browser tab restore; press Back → modal closes while filter stays.
  4. Start a resume upload on `/profile` → `?task=<uuid>` appears in URL → refresh mid-upload → polling resumes seamlessly.
