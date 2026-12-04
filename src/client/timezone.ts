import type { EpgEntry } from './types';

export interface LocalTimezoneInfo {
  /** IANA timezone identifier, e.g. "Asia/Dhaka" */
  timeZone: string;
  /** Short city/region label, e.g. "Dhaka" */
  cityLabel: string;
  /** UTC offset badge, e.g. "GMT+6" or "UTC+06:00" */
  offsetLabel: string;
}

let cachedTzInfo: LocalTimezoneInfo | null = null;

export function getLocalTimezoneInfo(): LocalTimezoneInfo {
  if (cachedTzInfo) return cachedTzInfo;

  let timeZone = 'Local';
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (resolved) timeZone = resolved;
  } catch {
    // ignore
  }

  const offsetMin = -new Date().getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const absMin = Math.abs(offsetMin);
  const hrs = Math.floor(absMin / 60);
  const mins = absMin % 60;
  const offsetLabel =
    mins === 0
      ? `GMT${sign}${hrs}`
      : `GMT${sign}${hrs}:${String(mins).padStart(2, '0')}`;

  const parts = timeZone.split('/');
  const cityLabel = (parts[parts.length - 1] || timeZone).replace(/_/g, ' ');

  cachedTzInfo = { timeZone, cityLabel, offsetLabel };
  return cachedTzInfo;
}

export function formatLocalClock(date: Date = new Date(), withSeconds = false): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: 'numeric',
      minute: '2-digit',
      ...(withSeconds ? { second: '2-digit' } : {}),
      hour12: true,
    }).format(date);
  } catch {
    return date.toLocaleTimeString();
  }
}

export function formatEpochInLocalTz(epochSeconds: number): string {
  if (!epochSeconds || !Number.isFinite(epochSeconds) || epochSeconds <= 0) {
    return '';
  }
  return formatLocalClock(new Date(epochSeconds * 1000), false);
}

/**
 * Formats an EPG program start time in the user's exact local timezone.
 * Prefers Unix epoch `startTimestamp` (timezone-exact), falling back to GMT HH:MM conversion.
 */
export function formatEpgStartLocal(prog: Pick<EpgEntry, 'startTimestamp' | 'time'>): string {
  if (prog.startTimestamp && prog.startTimestamp > 0) {
    return formatEpochInLocalTz(prog.startTimestamp);
  }
  return convertRawGmtClockToLocal(prog.time);
}

export function formatEpgRangeLocal(
  prog: Pick<EpgEntry, 'startTimestamp' | 'stopTimestamp' | 'time' | 'timeTo'>
): string {
  const start =
    prog.startTimestamp && prog.startTimestamp > 0
      ? formatEpochInLocalTz(prog.startTimestamp)
      : convertRawGmtClockToLocal(prog.time);
  const stop =
    prog.stopTimestamp && prog.stopTimestamp > 0
      ? formatEpochInLocalTz(prog.stopTimestamp)
      : convertRawGmtClockToLocal(prog.timeTo);

  if (start && stop) return `${start} – ${stop}`;
  return start || stop || '';
}

function convertRawGmtClockToLocal(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  // Already formatted with AM/PM by local formatter
  if (/\b(am|pm)\b/i.test(trimmed)) return trimmed;

  // Full datetime "YYYY-MM-DD HH:MM(:SS)" in GMT
  const fullMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)$/);
  if (fullMatch) {
    const ms = Date.parse(`${fullMatch[1]}T${fullMatch[2].length === 5 ? `${fullMatch[2]}:00` : fullMatch[2]}Z`);
    if (!Number.isNaN(ms)) {
      return formatLocalClock(new Date(ms), false);
    }
  }

  // Short "HH:MM" in GMT from Stalker `t_time`
  const hmMatch = trimmed.match(/^(\d{1,2}):(\d{2})$/);
  if (hmMatch) {
    const now = new Date();
    const utcDate = new Date(
      Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate(),
        Number(hmMatch[1]),
        Number(hmMatch[2]),
        0
      )
    );
    return formatLocalClock(utcDate, false);
  }

  return trimmed;
}

/**
 * Formats an ISO timestamp (e.g. portal `lastSyncedAt` or `fetched_at`) in the user's local timezone.
 */
export function formatIsoInLocalTz(iso?: string | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;

  const { offsetLabel } = getLocalTimezoneInfo();
  const now = new Date();
  const sameLocalDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();

  const timeStr = formatLocalClock(d, false);
  if (sameLocalDay) {
    return `Today, ${timeStr} (${offsetLabel})`;
  }

  try {
    const dateStr = new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
    }).format(d);
    return `${dateStr}, ${timeStr} (${offsetLabel})`;
  } catch {
    return `${d.toLocaleDateString()} ${timeStr}`;
  }
}
