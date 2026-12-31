/**
 * Formats an AI response duration in milliseconds into a concise human-readable label.
 * Examples: 420 -> "420ms", 2450 -> "2.5s", 72000 -> "1m 12s".
 */
export function formatDurationMs(ms) {
  const num = Number(ms);
  if (ms === null || ms === undefined || ms === "" || Number.isNaN(num) || num < 0) {
    return "";
  }
  if (num < 1000) {
    return `${Math.round(num)}ms`;
  }
  if (num < 60000) {
    return `${(num / 1000).toFixed(1)}s`;
  }
  const totalSeconds = Math.round(num / 1000);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}
