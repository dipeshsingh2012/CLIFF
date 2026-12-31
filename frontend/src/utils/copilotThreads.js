/**
 * Shared helpers for DB-persisted Co-Pilot chat threads and automatic localStorage -> DB migration.
 */

export function threadHasPendingDraft(thread) {
  if (!thread || typeof thread !== "object") return false;
  return Boolean(
    thread.liveDraft ||
    thread.liveSummary ||
    (Array.isArray(thread.suggestedExperience) && thread.suggestedExperience.length > 0) ||
    (Array.isArray(thread.suggestedSkills) && thread.suggestedSkills.length > 0)
  );
}

export function pickRicherThread(localThread, dbThread) {
  if (!localThread && !dbThread) return null;
  if (!localThread) return dbThread;
  if (!dbThread) return localThread;
  const localCount = Array.isArray(localThread.messages) ? localThread.messages.length : 0;
  const dbCount = Array.isArray(dbThread.messages) ? dbThread.messages.length : 0;
  if (localCount !== dbCount) return localCount > dbCount ? localThread : dbThread;
  const localDraft = threadHasPendingDraft(localThread);
  const dbDraft = threadHasPendingDraft(dbThread);
  if (localDraft !== dbDraft) return localDraft ? localThread : dbThread;
  const localTs = String(localThread.updated_at || "");
  const dbTs = String(dbThread.updated_at || "");
  return localTs > dbTs ? localThread : dbThread;
}

export function collectLocalResumeThreads(resumeId) {
  if (!resumeId || typeof window === "undefined") return {};
  const kwPrefix = `cliff.resumeCopilot.v1.${resumeId}.`;
  const kwBulkKey = `cliff.resumeCopilot.v1.${resumeId}`;
  const qcPrefix = `cliff.qualityCopilot.v1.${resumeId}.`;
  const qcLegacyKey = `cliff.qualityCopilot.v1.${resumeId}`;
  const found = {};

  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const storageKey = window.localStorage.key(i);
      if (!storageKey) continue;
      let threadKey = null;
      if (storageKey === kwBulkKey) {
        threadKey = "keyword:__bulk__";
      } else if (storageKey.startsWith(kwPrefix)) {
        const suffix = storageKey.slice(kwPrefix.length).trim().toLowerCase();
        if (suffix) threadKey = `keyword:${suffix}`;
      } else if (storageKey === qcLegacyKey) {
        threadKey = "quality:__all__";
      } else if (storageKey.startsWith(qcPrefix)) {
        const suffix = storageKey.slice(qcPrefix.length).trim().toLowerCase();
        if (suffix) threadKey = `quality:${suffix}`;
      }
      if (!threadKey) continue;
      const parsed = JSON.parse(window.localStorage.getItem(storageKey) || "null");
      if (parsed && typeof parsed === "object" && (Array.isArray(parsed.messages) && parsed.messages.length > 0 || threadHasPendingDraft(parsed))) {
        found[threadKey] = parsed;
      }
    }
  } catch {
    // Ignore localStorage read errors
  }
  return found;
}

export function mergeAndDiffThreadsForSync(dbThreads, localThreads) {
  const safeDb = dbThreads && typeof dbThreads === "object" ? dbThreads : {};
  const safeLocal = localThreads && typeof localThreads === "object" ? localThreads : {};
  const merged = { ...safeDb };
  const toSync = {};

  for (const [key, localThread] of Object.entries(safeLocal)) {
    const existingDb = safeDb[key] || null;
    const winner = pickRicherThread(localThread, existingDb);
    merged[key] = winner;
    if (winner === localThread && (!existingDb || JSON.stringify(localThread) !== JSON.stringify(existingDb))) {
      toSync[key] = localThread;
    }
  }
  return { mergedThreads: merged, threadsToSync: toSync };
}
