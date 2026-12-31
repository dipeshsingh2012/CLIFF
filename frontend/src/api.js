export function getApiBase() {
  if (import.meta.env.VITE_API_BASE) {
    return import.meta.env.VITE_API_BASE;
  }
  // Automatically route to local FastAPI if accessing from localhost / local network
  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host === "localhost" || host === "127.0.0.1" || host.startsWith("192.168.") || host.startsWith("10.")) {
      return "http://localhost:8000/api";
    }
  }
  return "https://cliff-backend-prod-gimnyg4ehq-uc.a.run.app/api";
}

const API_BASE = getApiBase();

function logApi(action, path, data = null) {
  const time = new Date().toLocaleTimeString();
  console.log(`[CLIFF API ${time}] [${action}] ${path}`, data !== null ? data : "");
}

export async function checkHealth() {
  const start = performance.now();
  try {
    const res = await fetch(`${API_BASE}/health`);
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("HEALTH", `/health -> ${res.status} (${elapsed}ms)`);
    return res.ok;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.warn(`[CLIFF API] Health check failed (${elapsed}ms):`, err);
    return false;
  }
}

export async function getJobs(status = null) {
  const start = performance.now();
  const url = status ? `${API_BASE}/jobs?status=${encodeURIComponent(status)}` : `${API_BASE}/jobs`;
  logApi("REQUEST", `GET /jobs ${status ? `(filter=${status})` : ""}`);
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to fetch jobs`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `GET /jobs -> ${data.length} jobs retrieved (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] GET /jobs error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function getJobDetail(jobId) {
  const start = performance.now();
  logApi("REQUEST", `GET /jobs/${jobId}`);
  try {
    const res = await fetch(`${API_BASE}/jobs/${jobId}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to fetch job detail`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `GET /jobs/${jobId} -> '${data.title}' @ '${data.company}' (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] GET /jobs/${jobId} error (${elapsed}ms):`, err);
    throw err;
  }
}

const _inFlightGapScans = new Map();

export function getCachedGapOpportunities(jobId) {
  if (!jobId) return null;
  try {
    const raw = window.sessionStorage.getItem(`cliff.gapScanCache.${jobId}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function prefetchJobGapOpportunities(jobId, { force = false } = {}) {
  if (!jobId) return Promise.resolve(null);
  if (!force) {
    const cached = getCachedGapOpportunities(jobId);
    if (cached) return Promise.resolve(cached);
    if (_inFlightGapScans.has(jobId)) return _inFlightGapScans.get(jobId);
  }
  const promise = analyzeJobGapOpportunities(jobId)
    .then((data) => {
      try {
        window.sessionStorage.setItem(`cliff.gapScanCache.${jobId}`, JSON.stringify(data));
      } catch {
        // Ignore storage quota errors
      }
      return data;
    })
    .finally(() => {
      _inFlightGapScans.delete(jobId);
    });
  _inFlightGapScans.set(jobId, promise);
  return promise;
}

export async function analyzeJobGapOpportunities(jobId, skills = null) {
  const start = performance.now();
  logApi("REQUEST", `POST /jobs/${jobId}/gap-opportunities`);
  try {
    const body = Array.isArray(skills) ? { skills } : {};
    const res = await fetch(`${API_BASE}/jobs/${jobId}/gap-opportunities`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatApiErrorDetail(err, `HTTP ${res.status}: Failed to analyze gap opportunities`));
    }
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi(
      "RESPONSE",
      `POST /jobs/${jobId}/gap-opportunities -> ${data.opportunities?.length || 0} opportunities, ${data.genuine_gaps?.length || 0} genuine gaps (${elapsed}ms)`
    );
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] POST /jobs/${jobId}/gap-opportunities error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function createJob(jobData) {
  const start = performance.now();
  logApi("REQUEST", `POST /jobs ('${jobData.title}' @ '${jobData.company}')`, jobData);
  try {
    const res = await fetch(`${API_BASE}/jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(jobData),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to create job`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `POST /jobs -> created Job ID=${data.job?.id} (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] POST /jobs error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function ingestJobFromUrl({ url, auto_save = true }) {
  const start = performance.now();
  logApi("REQUEST", `POST /jobs/from-url (${url}, auto_save=${auto_save})`);
  try {
    const res = await fetch(`${API_BASE}/jobs/from-url`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, auto_save }),
    });
    if (!res.ok) {
      const errorData = await res.json().catch(() => ({}));
      throw new Error(errorData.detail || "Failed to fetch and parse URL");
    }
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `POST /jobs/from-url -> ${data.action} Job ID=${data.job?.id || 'preview'} (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] POST /jobs/from-url error (${elapsed}ms):`, err);
    throw err;
  }
}

export function getProxyUrl(url, mode = "live") {
  const proxyUrl = `${API_BASE}/proxy?url=${encodeURIComponent(url)}&mode=${mode}`;
  logApi("URL_BUILDER", `getProxyUrl(${url}, mode=${mode}) -> ${proxyUrl}`);
  return proxyUrl;
}

export async function updateJobStatus(jobId, status, notes = null) {
  const start = performance.now();
  logApi("REQUEST", `PUT /jobs/${jobId}/status -> ${status}`);
  try {
    const res = await fetch(`${API_BASE}/jobs/${jobId}/status`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status, notes }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to update status`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `PUT /jobs/${jobId}/status -> ${status} confirmed (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] PUT /jobs/${jobId}/status error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function deleteJob(jobId) {
  const start = performance.now();
  logApi("REQUEST", `DELETE /jobs/${jobId}`);
  try {
    const res = await fetch(`${API_BASE}/jobs/${jobId}`, {
      method: "DELETE",
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to delete job`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `DELETE /jobs/${jobId} -> deleted successfully (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] DELETE /jobs/${jobId} error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function getUserProfile() {
  const start = performance.now();
  logApi("REQUEST", "GET /profile");
  try {
    const res = await fetch(`${API_BASE}/profile`);
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to fetch user profile`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `GET /profile -> '${data.full_name}' (${data.skills?.length || 0} skills, ${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] GET /profile error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function updateUserProfile(profileData) {
  const start = performance.now();
  logApi("REQUEST", "PUT /profile", Object.keys(profileData));
  try {
    const res = await fetch(`${API_BASE}/profile`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(profileData),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to update profile`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `PUT /profile -> updated profile '${data.full_name}' (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] PUT /profile error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function tailorResume(payload) {
  const start = performance.now();
  logApi("REQUEST", `POST /ai/tailor-resume (job_id=${payload.job_id ?? "ad-hoc"})`);
  try {
    const res = await fetch(`${API_BASE}/ai/tailor-resume`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to tailor resume`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `POST /ai/tailor-resume -> ats=${data.tailored_match_score ?? "?"}% (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] POST /ai/tailor-resume error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function getTailoredResume(jobId) {
  const start = performance.now();
  logApi("REQUEST", `GET /jobs/${jobId}/tailored-resume`);
  try {
    const res = await fetch(`${API_BASE}/jobs/${jobId}/tailored-resume`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to fetch tailored resume`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `GET /jobs/${jobId}/tailored-resume -> v${data.version} (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] GET /jobs/${jobId}/tailored-resume error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function updateTailoredResume(resumeId, payload) {
  const start = performance.now();
  logApi("REQUEST", `PUT /resumes/${resumeId}`);
  try {
    const res = await fetch(`${API_BASE}/resumes/${resumeId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to save resume edits`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `PUT /resumes/${resumeId} -> ats=${data.tailored_match_score}% (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] PUT /resumes/${resumeId} error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function refineResumeBullet(resumeId, payload) {
  const start = performance.now();
  logApi("REQUEST", `POST /resumes/${resumeId}/refine-bullet`, payload);
  try {
    const res = await fetch(`${API_BASE}/resumes/${resumeId}/refine-bullet`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to refine bullet`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `POST /resumes/${resumeId}/refine-bullet -> ats=${data.resume?.tailored_match_score}% (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] POST /resumes/${resumeId}/refine-bullet error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function askResumeCopilot(resumeId, payload) {
  const start = performance.now();
  logApi("REQUEST", `POST /resumes/${resumeId}/copilot`, payload);
  try {
    const res = await fetch(`${API_BASE}/resumes/${resumeId}/copilot`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      const detail = Array.isArray(errBody.detail)
        ? errBody.detail.map((d) => `${(d.loc || []).join(".")}: ${d.msg}`).join("; ")
        : errBody.detail;
      throw new Error(detail || `HTTP ${res.status}: Co-Pilot request failed`);
    }
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `POST /resumes/${resumeId}/copilot -> summary=${Boolean(data.suggested_summary)} (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] POST /resumes/${resumeId}/copilot error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function saveResumeCopilotThreads(resumeId, threads) {
  const start = performance.now();
  logApi("REQUEST", `PUT /resumes/${resumeId}/copilot-threads`, { keys: Object.keys(threads || {}) });
  try {
    const res = await fetch(`${API_BASE}/resumes/${resumeId}/copilot-threads`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ threads: threads || {} }),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.detail || `HTTP ${res.status}: Failed to persist Co-Pilot threads`);
    }
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `PUT /resumes/${resumeId}/copilot-threads -> total=${Object.keys(data.copilot_threads || {}).length} (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] PUT /resumes/${resumeId}/copilot-threads error (${elapsed}ms):`, err);
    throw err;
  }
}

export function getResumeExportUrl(resumeId, format = "docx") {
  return `${getApiBase()}/resumes/${resumeId}/export?format=${encodeURIComponent(format)}`;
}

// Standalone Master Resume Builder
export async function getMasterResume() {
  const start = performance.now();
  logApi("REQUEST", "GET /master-resume");
  const res = await fetch(`${API_BASE}/master-resume`);
  if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to load master resume`);
  const data = await res.json();
  logApi("RESPONSE", `GET /master-resume -> ${data.experience_blocks?.length || 0} roles (${(performance.now() - start).toFixed(1)}ms)`);
  return data;
}

function formatApiErrorDetail(err, fallback) {
  if (!err?.detail) return fallback;
  if (typeof err.detail === "string") return err.detail;
  if (Array.isArray(err.detail)) {
    return err.detail.map((d) => d?.msg || JSON.stringify(d)).join("; ");
  }
  return fallback;
}

export async function saveMasterResume(payload) {
  const start = performance.now();
  logApi("REQUEST", "PUT /master-resume");
  const res = await fetch(`${API_BASE}/master-resume`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(formatApiErrorDetail(err, `HTTP ${res.status}: Failed to save master resume`));
  }
  const data = await res.json();
  logApi("RESPONSE", `PUT /master-resume -> health=${data.health?.score ?? "?"}% (${(performance.now() - start).toFixed(1)}ms)`);
  return data;
}

export async function refineMasterBullet(payload) {
  const start = performance.now();
  logApi("REQUEST", "POST /master-resume/refine-bullet", payload.instruction);
  const res = await fetch(`${API_BASE}/master-resume/refine-bullet`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || `HTTP ${res.status}: Failed to refine bullet`);
  }
  const data = await res.json();
  logApi("RESPONSE", `POST /master-resume/refine-bullet (${(performance.now() - start).toFixed(1)}ms)`);
  return data;
}

export async function intakeMasterNotes(payload) {
  const start = performance.now();
  logApi("REQUEST", `POST /master-resume/intake-notes (${payload.target_section})`);
  const res = await fetch(`${API_BASE}/master-resume/intake-notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || `HTTP ${res.status}: Failed to synthesize notes`);
  }
  const data = await res.json();
  logApi("RESPONSE", `POST /master-resume/intake-notes (${(performance.now() - start).toFixed(1)}ms)`);
  return data;
}

export async function coachMasterResumeChat(payload) {
  const start = performance.now();
  logApi("REQUEST", `POST /master-resume/coach-chat (turns=${payload.messages?.length || 0}, target=${payload.target_section})`);
  const res = await fetch(`${API_BASE}/master-resume/coach-chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(formatApiErrorDetail(err, `HTTP ${res.status}: AI coach request failed`));
  }
  const data = await res.json();
  logApi("RESPONSE", `POST /master-resume/coach-chat (${(performance.now() - start).toFixed(1)}ms)`);
  return data;
}

export async function reviewMasterResume(payload = {}) {
  const start = performance.now();
  logApi("REQUEST", "POST /master-resume/review");
  const res = await fetch(`${API_BASE}/master-resume/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(formatApiErrorDetail(err, `HTTP ${res.status}: Resume review failed`));
  }
  const data = await res.json();
  logApi("RESPONSE", `POST /master-resume/review -> score=${data.overall_score}%, issues=${data.issues?.length || 0} (${(performance.now() - start).toFixed(1)}ms)`);
  return data;
}

export async function syncMasterFromText(rawText = null) {
  const start = performance.now();
  logApi("REQUEST", "POST /master-resume/sync-from-text");
  const res = await fetch(`${API_BASE}/master-resume/sync-from-text`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(rawText ? { raw_text: rawText } : {}),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || `HTTP ${res.status}: Failed to sync from text`);
  }
  const data = await res.json();
  logApi("RESPONSE", `POST /master-resume/sync-from-text (${(performance.now() - start).toFixed(1)}ms)`);
  return data;
}

export function getMasterResumeExportUrl(format = "docx") {
  return `${getApiBase()}/master-resume/export?format=${encodeURIComponent(format)}`;
}

export async function getCoverLetter(jobId) {
  const start = performance.now();
  logApi("REQUEST", `GET /jobs/${jobId}/cover-letter`);
  try {
    const res = await fetch(`${API_BASE}/jobs/${jobId}/cover-letter`);
    if (res.status === 404) {
      return null;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to fetch cover letter`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `GET /jobs/${jobId}/cover-letter -> v${data.version || 1} (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] GET /jobs/${jobId}/cover-letter error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function updateCoverLetter(jobId, payload) {
  const start = performance.now();
  logApi("REQUEST", `PUT /jobs/${jobId}/cover-letter`);
  try {
    const res = await fetch(`${API_BASE}/jobs/${jobId}/cover-letter`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to update cover letter`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `PUT /jobs/${jobId}/cover-letter -> v${data.version || 1} (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] PUT /jobs/${jobId}/cover-letter error (${elapsed}ms):`, err);
    throw err;
  }
}

export function getCoverLetterExportUrl(jobId, format = "docx") {
  return `${getApiBase()}/jobs/${jobId}/cover-letter/export?format=${encodeURIComponent(format)}`;
}

export async function generateCoverLetter(payload) {
  const start = performance.now();
  logApi("REQUEST", `POST /ai/cover-letter ('${payload.job_title}' @ '${payload.company}')`);
  try {
    const res = await fetch(`${API_BASE}/ai/cover-letter`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to generate cover letter`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `POST /ai/cover-letter -> letter generated (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] POST /ai/cover-letter error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function generateLearningRoadmap(jobIdOrPayload) {
  const start = performance.now();
  const payload = typeof jobIdOrPayload === "object" 
    ? jobIdOrPayload 
    : { job_id: jobIdOrPayload };
  logApi("REQUEST", "POST /ai/learning-roadmap", payload);
  try {
    const res = await fetch(`${API_BASE}/ai/learning-roadmap`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to generate learning roadmap`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `POST /ai/learning-roadmap -> ${data.key_topics?.length || 0} topics (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] POST /ai/learning-roadmap error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function draftAnswer(question, jobContext = "") {
  const start = performance.now();
  logApi("REQUEST", `POST /ai/draft-answer ('${question.slice(0, 40)}...')`);
  try {
    const res = await fetch(`${API_BASE}/ai/draft-answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, job_context: jobContext }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to draft answer`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `POST /ai/draft-answer -> answer drafted (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] POST /ai/draft-answer error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function uploadResume(file) {
  const start = performance.now();
  logApi("REQUEST", `POST /profile/upload-resume (filename='${file.name}', size=${file.size} bytes)`);
  const formData = new FormData();
  formData.append("file", file);

  try {
    const res = await fetch(`${API_BASE}/profile/upload-resume`, {
      method: "POST",
      body: formData,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: "Upload failed" }));
      throw new Error(err.detail || "Failed to upload and parse resume");
    }
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `POST /profile/upload-resume -> parsed ${data.profile?.skills?.length || 0} skills (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] POST /profile/upload-resume error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function getSignedUploadUrl(filename, contentType = "application/pdf") {
  const start = performance.now();
  logApi("REQUEST", `POST /storage/signed-upload-url (file='${filename}', type='${contentType}')`);
  try {
    const res = await fetch(`${API_BASE}/storage/signed-upload-url`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename, content_type: contentType }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to request storage upload URL`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `POST /storage/signed-upload-url -> mode='${data.mode}', task_id=${data.task_id} (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] POST /storage/signed-upload-url error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function uploadDirectToStorage(signedUrl, file, signedContentType = null) {
  const start = performance.now();
  const contentType = signedContentType || file.type || "application/pdf";
  logApi("REQUEST", `PUT direct storage (${file.name}, ${file.size} bytes, type='${contentType}')`);
  const headers = {};
  if (contentType) {
    headers["Content-Type"] = contentType;
  }
  try {
    const res = await fetch(signedUrl, {
      method: "PUT",
      headers,
      body: file
    });
    if (!res.ok) {
      const errorBody = await res.text().catch(() => "");
      throw new Error(`Direct storage upload failed (HTTP ${res.status}): ${errorBody || res.statusText}`);
    }
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `PUT direct storage -> complete (${elapsed}ms)`);
    return true;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] PUT direct storage error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function processUploadedResume(objectName, bucketName = null, taskId = null) {
  const start = performance.now();
  logApi("REQUEST", `POST /profile/process-uploaded-resume (object='${objectName}', task_id=${taskId})`);
  try {
    const res = await fetch(`${API_BASE}/profile/process-uploaded-resume`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ object_name: objectName, bucket_name: bucketName, task_id: taskId }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: "Processing failed" }));
      throw new Error(err.detail || "Failed to process uploaded resume from storage");
    }
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `POST /profile/process-uploaded-resume -> ${data.rescored_jobs_count} jobs rescored (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] POST /profile/process-uploaded-resume error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function getResumeUploadStatus(taskId) {
  const start = performance.now();
  try {
    const res = await fetch(`${API_BASE}/profile/upload-status/${taskId}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to fetch upload task status`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("POLL", `GET /profile/upload-status/${taskId} -> status='${data.status}' (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] GET /profile/upload-status/${taskId} error (${elapsed}ms):`, err);
    throw err;
  }
}

// CLIFF Academy / Mini-LMS
export async function getLmsModules(jobId) {
  const start = performance.now();
  logApi("REQUEST", `GET /lms/jobs/${jobId}/modules`);
  try {
    const res = await fetch(`${API_BASE}/lms/jobs/${jobId}/modules`);
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to fetch learning modules`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `GET /lms/jobs/${jobId}/modules -> ${data.total_modules} modules (${data.mastered_modules} mastered, ${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] GET /lms/jobs/${jobId}/modules error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function generateLmsTrack(jobId) {
  const start = performance.now();
  logApi("REQUEST", `POST /lms/jobs/${jobId}/generate-track`);
  try {
    const res = await fetch(`${API_BASE}/lms/jobs/${jobId}/generate-track`, {
      method: "POST"
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to generate learning track`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `POST /lms/jobs/${jobId}/generate-track -> ${data.total_modules} modules synthesized (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] POST /lms/jobs/${jobId}/generate-track error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function getLmsModuleDetail(moduleId) {
  const start = performance.now();
  logApi("REQUEST", `GET /lms/modules/${moduleId}`);
  try {
    const res = await fetch(`${API_BASE}/lms/modules/${moduleId}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to fetch module details`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `GET /lms/modules/${moduleId} -> '${data.module_title}' (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] GET /lms/modules/${moduleId} error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function submitLmsQuiz(moduleId, answers) {
  const start = performance.now();
  logApi("REQUEST", `POST /lms/modules/${moduleId}/submit-quiz (answers=${JSON.stringify(answers)})`);
  try {
    const res = await fetch(`${API_BASE}/lms/modules/${moduleId}/submit-quiz`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answers })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to submit quiz`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `POST /lms/modules/${moduleId}/submit-quiz -> score=${data.score}%, passed=${data.passed} (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] POST /lms/modules/${moduleId}/submit-quiz error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function graduateLmsSkill(moduleId) {
  const start = performance.now();
  logApi("REQUEST", `POST /lms/modules/${moduleId}/graduate`);
  try {
    const res = await fetch(`${API_BASE}/lms/modules/${moduleId}/graduate`, {
      method: "POST"
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to graduate skill`);
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi("RESPONSE", `POST /lms/modules/${moduleId}/graduate -> graduated '${data.graduated_skill}' (${elapsed}ms)`);
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] POST /lms/modules/${moduleId}/graduate error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function rebaseMasterResumeFromFile(file) {
  const start = performance.now();
  logApi("REQUEST", `POST /master-resume/rebase-from-file (${file?.name || "file"})`);
  try {
    const formData = new FormData();
    formData.append("file", file);
    const res = await fetch(`${API_BASE}/master-resume/rebase-from-file`, {
      method: "POST",
      body: formData,
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.detail || `HTTP ${res.status}: Failed to rebase resume`);
    }
    const data = await res.json();
    const elapsed = (performance.now() - start).toFixed(1);
    logApi(
      "RESPONSE",
      `POST /master-resume/rebase-from-file -> cats=${data.merge_summary?.restored_categories_count ?? 0}, preserved=${data.merge_summary?.preserved_roles?.length ?? 0} (${elapsed}ms)`
    );
    return data;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(1);
    console.error(`[CLIFF API] POST /master-resume/rebase-from-file error (${elapsed}ms):`, err);
    throw err;
  }
}

export async function getTailoredMasterDiff(resumeId) {
  const start = performance.now();
  logApi("REQUEST", `GET /resumes/${resumeId}/master-diff`);
  const res = await fetch(`${API_BASE}/resumes/${resumeId}/master-diff`);
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.detail || `HTTP ${res.status}: Failed to compute Master Resume diff`);
  }
  const data = await res.json();
  logApi("RESPONSE", `GET /resumes/${resumeId}/master-diff (${(performance.now() - start).toFixed(1)}ms)`);
  return data;
}

export async function promoteTailoredToMaster(resumeId, payload) {
  const start = performance.now();
  logApi("REQUEST", `POST /resumes/${resumeId}/promote-to-master`);
  const res = await fetch(`${API_BASE}/resumes/${resumeId}/promote-to-master`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.detail || `HTTP ${res.status}: Failed to promote to Master Resume`);
  }
  const data = await res.json();
  logApi("RESPONSE", `POST /resumes/${resumeId}/promote-to-master (${(performance.now() - start).toFixed(1)}ms)`);
  return data;
}

export async function getSkillBacklog(status = "") {
  const qs = status ? `?status=${encodeURIComponent(status)}` : "";
  const res = await fetch(`${API_BASE}/skill-backlog${qs}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to fetch skill reading list`);
  return res.json();
}

export async function saveSkillToBacklog(payload) {
  const res = await fetch(`${API_BASE}/skill-backlog`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.detail || `HTTP ${res.status}: Failed to save skill to reading list`);
  }
  return res.json();
}

export async function updateSkillBacklogItem(itemId, payload) {
  const res = await fetch(`${API_BASE}/skill-backlog/${itemId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.detail || `HTTP ${res.status}: Failed to update saved skill`);
  }
  return res.json();
}

export async function deleteSkillBacklogItem(itemId) {
  const res = await fetch(`${API_BASE}/skill-backlog/${itemId}`, { method: "DELETE" });
  if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to delete saved skill`);
  return res.json();
}

export async function graduateSkillBacklogItem(itemId) {
  const res = await fetch(`${API_BASE}/skill-backlog/${itemId}/graduate`, { method: "POST" });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.detail || `HTTP ${res.status}: Failed to graduate skill`);
  }
  return res.json();
}
