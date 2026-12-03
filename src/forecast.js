// Linear "average pace" projection: if usage keeps growing at the same average
// rate it has so far in this window, where will it be when the window resets?
// projected = utilization * windowLength / elapsed
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export function windowLengthFor(key) {
  if (key.startsWith('five_hour')) return 5 * HOUR;
  if (key.startsWith('seven_day')) return 7 * DAY;
  return null;
}

// Too early in a window the rate is noise (1% in 2 minutes would "project" 150%).
function minElapsedFor(windowMs) {
  return windowMs <= 5 * HOUR ? 15 * MINUTE : 6 * HOUR;
}

export function projectUtilization({ utilization, resetsAt, windowMs, now }) {
  if (resetsAt == null || windowMs == null || !Number.isFinite(utilization)) return null;
  const remaining = resetsAt - now;
  if (remaining <= 0) return null;
  const elapsed = windowMs - remaining;
  if (elapsed < minElapsedFor(windowMs)) return null;
  return Math.max(utilization, (utilization * windowMs) / elapsed);
}
