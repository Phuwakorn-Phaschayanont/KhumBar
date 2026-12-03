// Fetches and normalises Claude usage limits.
// Primary source: GET https://api.anthropic.com/api/oauth/usage (undocumented,
// used by Claude Code's own /usage view). Secondary: the documented
// `rate_limits` object Claude Code passes to statusLine commands.
import { projectUtilization, windowLengthFor, MINUTE } from './forecast.js';

export const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';

const LABELS = {
  five_hour: 'Current',
  seven_day: 'Weekly',
  seven_day_sonnet: 'Sonnet',
  seven_day_opus: 'Opus',
  seven_day_cowork: 'Cowork',
  seven_day_oauth_apps: 'Apps',
  // Inferred: the weekly Claude Design limit appears under this codename.
  seven_day_omelette: 'Design',
};
const ORDER = Object.keys(LABELS);

function prettify(key) {
  return key
    .replace(/^seven_day_/, '')
    .split('_')
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join(' ');
}

function orderOf(key) {
  const i = ORDER.indexOf(key);
  return i === -1 ? ORDER.length : i;
}

function makeWindow(key, utilization, resetsAt, source, fetchedAt) {
  const windowMs = windowLengthFor(key);
  return {
    key,
    label: LABELS[key] ?? prettify(key),
    utilization,
    resetsAt,
    windowMs,
    projected: projectUtilization({ utilization, resetsAt, windowMs, now: fetchedAt }),
    source,
    fetchedAt,
  };
}

function parseIso(value) {
  if (typeof value !== 'string') return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

/** Normalise the /api/oauth/usage body. Any top-level object with a numeric utilization is a window. */
export function normalizeUsage(body, now) {
  const windows = [];
  for (const [key, value] of Object.entries(body ?? {})) {
    if (key === 'extra_usage' || !value || typeof value !== 'object') continue;
    if (typeof value.utilization !== 'number') continue;
    windows.push(makeWindow(key, value.utilization, parseIso(value.resets_at), 'api', now));
  }
  windows.sort((a, b) => orderOf(a.key) - orderOf(b.key));

  const ex = body?.extra_usage;
  const extra = ex?.is_enabled
    ? { utilization: ex.utilization ?? null, usedCredits: ex.used_credits ?? null, monthlyLimit: ex.monthly_limit ?? null }
    : null;
  return { windows, extra };
}

/** Normalise statusLine `rate_limits` ({five_hour:{used_percentage, resets_at(epoch s)}}). */
export function normalizeStatusline(rateLimits, now) {
  const out = [];
  for (const [key, value] of Object.entries(rateLimits ?? {})) {
    if (!value || typeof value.used_percentage !== 'number') continue;
    const resetsAt = typeof value.resets_at === 'number' ? value.resets_at * 1000 : parseIso(value.resets_at);
    out.push(makeWindow(key, value.used_percentage, resetsAt, 'statusline', now));
  }
  return out;
}

/** Per key, keep whichever sample is newest. Keeps API ordering, appends new keys. */
export function mergeWindows(...lists) {
  const byKey = new Map();
  for (const list of lists) {
    for (const w of list ?? []) {
      const cur = byKey.get(w.key);
      if (!cur || w.fetchedAt > cur.fetchedAt) byKey.set(w.key, w);
    }
  }
  return [...byKey.values()].sort((a, b) => orderOf(a.key) - orderOf(b.key));
}

/** Recompute projections against the current clock (samples age between polls). */
export function refreshProjections(windows, now) {
  return windows.map((w) => ({ ...w, projected: projectUtilization({ ...w, now }) }));
}

const MAX_BACKOFF = 10 * MINUTE;

export class UsagePoller {
  constructor({ fetchFn = fetch, readCredentials, pollMs = MINUTE, clock = Date.now } = {}) {
    this.fetchFn = fetchFn;
    this.readCredentials = readCredentials;
    this.pollMs = pollMs;
    this.clock = clock;
    this.delay = pollMs;
    this.failures = 0;
  }

  nextDelay() {
    return this.delay;
  }

  #fail(error, delay = this.pollMs) {
    this.delay = delay;
    return { ok: false, error, at: this.clock() };
  }

  async poll() {
    const now = this.clock();
    const creds = await this.readCredentials();
    if (creds.error) return this.#fail(creds.error);
    if (creds.expiresAt && creds.expiresAt <= now) return this.#fail('token_expired');

    let res;
    try {
      res = await this.fetchFn(USAGE_URL, {
        headers: {
          Authorization: `Bearer ${creds.accessToken}`,
          'anthropic-beta': 'oauth-2025-04-20',
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      this.failures++;
      return this.#fail('network', Math.min(this.pollMs * 2 ** this.failures, MAX_BACKOFF));
    }

    if (res.status === 401 || res.status === 403) return this.#fail('unauthorized');
    if (res.status === 429) {
      this.failures++;
      const retryAfter = Number(res.headers.get('retry-after'));
      const backoff = Math.min(this.pollMs * 2 ** this.failures, MAX_BACKOFF);
      return this.#fail('rate_limited', Math.min(Math.max(backoff, (retryAfter || 0) * 1000), MAX_BACKOFF));
    }
    if (!res.ok) {
      this.failures++;
      return this.#fail(`http_${res.status}`, Math.min(this.pollMs * 2 ** this.failures, MAX_BACKOFF));
    }

    let body;
    try {
      body = await res.json();
    } catch {
      return this.#fail('bad_json');
    }
    this.failures = 0;
    this.delay = this.pollMs;
    return { ok: true, at: now, ...normalizeUsage(body, now) };
  }
}
