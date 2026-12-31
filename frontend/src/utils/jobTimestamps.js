/**
 * Shared job timestamp parsing and formatting helpers for Job Pipeline and Detail views.
 *
 * Uses Temporal when natively available and falls back to timezone-safe Intl formatting
 * so naive UTC ISO timestamps (e.g. SQLite) and YYYY-MM-DD calendar dates never drift.
 */

const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const SECONDS_PER_DAY = 86400;
const RELATIVE_WINDOW_DAYS = 7;
const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const HAS_TZ_OFFSET_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * Normalizes an ISO timestamp string so naive UTC strings from SQLite include a trailing 'Z'.
 */
export function normalizeUtcIso(isoString) {
  if (typeof isoString !== "string") return null;
  const trimmed = isoString.trim();
  if (!trimmed) return null;
  if (trimmed.includes("T") && !HAS_TZ_OFFSET_RE.test(trimmed)) {
    return `${trimmed}Z`;
  }
  return trimmed;
}

/**
 * Parses an ISO timestamp string into UTC epoch milliseconds, or null if invalid.
 */
export function parseUtcInstantMs(isoString) {
  const normalized = normalizeUtcIso(isoString);
  if (!normalized) return null;

  if (typeof globalThis.Temporal !== "undefined") {
    try {
      return globalThis.Temporal.Instant.from(normalized).epochMilliseconds;
    } catch {
      // Fall through to Date.parse for non-strict ISO variants.
    }
  }

  const parsed = Date.parse(normalized);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Formats an ISO timestamp as a full local date and time string for tooltips.
 */
export function formatFullTimestamp(isoString, locale) {
  const ms = parseUtcInstantMs(isoString);
  if (ms === null) return null;

  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(ms));
}

/**
 * Formats an ISO timestamp as compact relative time ("Just now", "2h ago", "3d ago")
 * within 7 days, or a short calendar date ("Dec 28" / "Dec 28, 2025") when older.
 */
export function formatRelativeTimestamp(isoString, nowMs = Date.now(), locale) {
  const ms = parseUtcInstantMs(isoString);
  if (ms === null) return null;

  const diffSeconds = Math.floor((nowMs - ms) / 1000);
  if (diffSeconds >= -SECONDS_PER_MINUTE && diffSeconds < SECONDS_PER_MINUTE) {
    return "Just now";
  }
  if (diffSeconds >= SECONDS_PER_MINUTE && diffSeconds < SECONDS_PER_HOUR) {
    return `${Math.floor(diffSeconds / SECONDS_PER_MINUTE)}m ago`;
  }
  if (diffSeconds >= SECONDS_PER_HOUR && diffSeconds < SECONDS_PER_DAY) {
    return `${Math.floor(diffSeconds / SECONDS_PER_HOUR)}h ago`;
  }
  if (diffSeconds >= SECONDS_PER_DAY && diffSeconds < RELATIVE_WINDOW_DAYS * SECONDS_PER_DAY) {
    return `${Math.floor(diffSeconds / SECONDS_PER_DAY)}d ago`;
  }

  const targetDate = new Date(ms);
  const currentYear = new Date(nowMs).getFullYear();
  const options =
    targetDate.getFullYear() === currentYear
      ? { month: "short", day: "numeric" }
      : { month: "short", day: "numeric", year: "numeric" };

  return new Intl.DateTimeFormat(locale, options).format(targetDate);
}

/**
 * Formats a location-agnostic YYYY-MM-DD calendar date without UTC timezone drift.
 */
export function formatCalendarDate(dateStr, nowMs = Date.now(), locale) {
  if (typeof dateStr !== "string") return null;
  const trimmed = dateStr.trim();
  if (!trimmed) return null;

  const match = ISO_DATE_ONLY_RE.exec(trimmed);
  if (!match) {
    const fallbackFull = formatFullTimestamp(trimmed, locale);
    if (!fallbackFull) return null;
    return {
      label: formatRelativeTimestamp(trimmed, nowMs, locale) || fallbackFull,
      full: fallbackFull,
      iso: normalizeUtcIso(trimmed) || trimmed,
    };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const currentYear = new Date(nowMs).getFullYear();
  const shortOpts =
    year === currentYear
      ? { month: "short", day: "numeric" }
      : { month: "short", day: "numeric", year: "numeric" };
  const fullOpts = { month: "short", day: "numeric", year: "numeric" };

  if (typeof globalThis.Temporal !== "undefined") {
    try {
      const plainDate = globalThis.Temporal.PlainDate.from(trimmed);
      return {
        label: plainDate.toLocaleString(locale, shortOpts),
        full: plainDate.toLocaleString(locale, fullOpts),
        iso: plainDate.toString(),
      };
    } catch {
      return null;
    }
  }

  const localDate = new Date(year, month - 1, day);
  if (
    localDate.getFullYear() !== year ||
    localDate.getMonth() !== month - 1 ||
    localDate.getDate() !== day
  ) {
    return null;
  }

  return {
    label: new Intl.DateTimeFormat(locale, shortOpts).format(localDate),
    full: new Intl.DateTimeFormat(locale, fullOpts).format(localDate),
    iso: trimmed,
  };
}

/**
 * Returns formatted timestamp metadata for a Job object's added (`created_at`)
 * and applied (`applied_date`) timestamps.
 */
export function getJobTimestamps(job, nowMs = Date.now(), locale) {
  const addedIso = normalizeUtcIso(job?.created_at);
  const addedLabel = addedIso ? formatRelativeTimestamp(addedIso, nowMs, locale) : null;
  const addedFull = addedIso ? formatFullTimestamp(addedIso, locale) : null;

  const added =
    addedIso && addedLabel && addedFull
      ? { label: addedLabel, full: addedFull, iso: addedIso }
      : null;

  const applied = job?.applied_date ? formatCalendarDate(job.applied_date, nowMs, locale) : null;

  return { added, applied };
}
