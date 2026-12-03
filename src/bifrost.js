// Org LLM gateway (Bifrost) quota for the user's own virtual key.
// GET {baseUrl}/api/governance/virtual-keys/quota authenticated by the key itself
// (x-bf-vk). Budgets are in USD; rate limits count tokens or requests.
// Reset times are approximate: the response does not say whether the owner
// aligned windows to the calendar, so we assume rolling windows from last_reset.
import { projectUtilization, MINUTE } from './forecast.js';

const UNIT_MS = { ms: 1, s: 1000, m: MINUTE, h: 60 * MINUTE, d: 24 * 60 * MINUTE, w: 7 * 24 * 60 * MINUTE };
const UNIT_MONTHS = { M: 1, Q: 3, Y: 12 };

/** Add a Go-style duration ("1h30m", "1d", "1w") or calendar unit ("1M", "1Q", "1Y"). */
export function addDuration(t, dur) {
  if (!Number.isFinite(t) || typeof dur !== 'string' || !dur) return null;
  const parts = [...dur.matchAll(/(\d+)(ms|s|m|h|d|w|M|Q|Y)/g)];
  if (!parts.length || parts.map((p) => p[0]).join('') !== dur) return null;
  const d = new Date(t);
  let ms = 0;
  for (const [, n, unit] of parts) {
    if (UNIT_MONTHS[unit]) d.setUTCMonth(d.getUTCMonth() + Number(n) * UNIT_MONTHS[unit]);
    else ms += Number(n) * UNIT_MS[unit];
  }
  return d.getTime() + ms;
}

function windowFor({ key, label, kind, unit, used, limit, lastReset, duration, now }) {
  const start = Date.parse(lastReset);
  let resetsAt = addDuration(start, duration);
  let windowStart = start;
  // Bifrost resets lazily on the next request; a passed reset means usage is really 0.
  let guard = 0;
  while (resetsAt != null && resetsAt <= now && guard++ < 1000) {
    windowStart = resetsAt;
    resetsAt = addDuration(resetsAt, duration);
    used = 0;
  }
  const windowMs = resetsAt != null && Number.isFinite(windowStart) ? resetsAt - windowStart : null;
  const utilization = (used / limit) * 100;
  return {
    key, label, kind, unit, used, limit, utilization, resetsAt, windowMs,
    approxReset: true,
    projected: projectUtilization({ utilization, resetsAt, windowMs, now }),
    source: 'bifrost',
    fetchedAt: now,
  };
}

function rateLimitWindows(r, prefix, labelPrefix, now) {
  const out = [];
  if (r?.token_max_limit > 0) {
    out.push(windowFor({
      key: `${prefix}_tokens_${r.id ?? ''}`, label: `${labelPrefix}Tokens / ${r.token_reset_duration}`, kind: 'tokens', unit: 'tokens',
      used: r.token_current_usage ?? 0, limit: r.token_max_limit, lastReset: r.token_last_reset, duration: r.token_reset_duration, now,
    }));
  }
  if (r?.request_max_limit > 0) {
    out.push(windowFor({
      key: `${prefix}_requests_${r.id ?? ''}`, label: `${labelPrefix}Requests / ${r.request_reset_duration}`, kind: 'requests', unit: 'requests',
      used: r.request_current_usage ?? 0, limit: r.request_max_limit, lastReset: r.request_last_reset, duration: r.request_reset_duration, now,
    }));
  }
  return out;
}

function budgetLimit(b) {
  return (b.max_limit ?? 0) + (b.override_amount ?? 0);
}

function durationMs(dur) {
  const t = Date.UTC(2026, 0, 1);
  const end = addDuration(t, dur);
  return end == null ? Infinity : end - t;
}

export function normalizeQuota(body, now = Date.now()) {
  const budgets = [...(body?.budgets ?? [])].sort((a, b) => durationMs(a.reset_duration) - durationMs(b.reset_duration));
  const windows = [];

  for (const b of budgets) {
    const limit = budgetLimit(b);
    if (!(limit > 0)) continue;
    windows.push(windowFor({
      key: `org_budget_${b.id}`, label: `Budget / ${b.reset_duration}`, kind: 'budget', unit: 'usd',
      used: b.current_usage ?? 0, limit, lastReset: b.last_reset, duration: b.reset_duration, now,
    }));
  }

  const rls = body?.rate_limits?.length ? body.rate_limits : body?.rate_limit ? [body.rate_limit] : [];
  for (const r of rls) windows.push(...rateLimitWindows(r, 'org_rl', '', now));

  for (const mc of body?.model_configs ?? []) {
    const name = mc.model_name;
    for (const b of mc.budgets ?? []) {
      const limit = budgetLimit(b);
      if (limit > 0) {
        windows.push(windowFor({
          key: `org_mbudget_${name}_${b.id}`, label: `${name} $ / ${b.reset_duration}`, kind: 'budget', unit: 'usd',
          used: b.current_usage ?? 0, limit, lastReset: b.last_reset, duration: b.reset_duration, now,
        }));
      }
    }
    if (mc.rate_limit) windows.push(...rateLimitWindows(mc.rate_limit, `org_mrl_${name}`, `${name} `, now));
  }

  windows.sort((a, b) => (a.windowMs ?? Infinity) - (b.windowMs ?? Infinity));

  const withModels = budgets.find((b) => b.per_model_usage?.length);
  const perModel = (withModels?.per_model_usage ?? [])
    .map((m) => ({ model: m.model, provider: m.provider ?? null, tokens: m.total_tokens ?? 0, requests: m.total_requests ?? 0, cost: m.total_cost ?? 0 }))
    .sort((a, b) => b.tokens - a.tokens);
  const primary = budgets[0];
  const spend = primary ? { amount: primary.current_usage ?? 0, period: primary.reset_duration } : null;

  return { name: body?.virtual_key_name ?? null, isActive: body?.is_active !== false, windows, perModel, spend, perModelPeriod: withModels?.reset_duration ?? null };
}

export async function checkHealth(baseUrl, fetchFn = fetch, now = Date.now()) {
  const base = baseUrl.replace(/\/+$/, '');
  try {
    const res = await fetchFn(`${base}/health`, { signal: AbortSignal.timeout(5000) });
    let version = null;
    try {
      const v = await fetchFn(`${base}/api/version`, { signal: AbortSignal.timeout(5000) });
      if (v.ok) version = await v.json();
    } catch {
      // version is optional
    }
    return { online: res.ok, version: typeof version === 'string' ? version : null, checkedAt: now };
  } catch {
    return { online: false, version: null, checkedAt: now };
  }
}

const MAX_BACKOFF = 10 * MINUTE;

export class BifrostPoller {
  constructor({ baseUrl, readKey, fetchFn = fetch, pollMs = MINUTE, clock = Date.now }) {
    this.url = `${baseUrl.replace(/\/+$/, '')}/api/governance/virtual-keys/quota`;
    this.readKey = readKey;
    this.fetchFn = fetchFn;
    this.pollMs = pollMs;
    this.clock = clock;
    this.delay = pollMs;
    this.failures = 0;
  }

  nextDelay() {
    return this.delay;
  }

  #fail(error, backoff = false) {
    if (backoff) this.failures++;
    this.delay = backoff ? Math.min(this.pollMs * 2 ** this.failures, MAX_BACKOFF) : this.pollMs;
    return { ok: false, error, at: this.clock() };
  }

  async poll() {
    const now = this.clock();
    const k = await this.readKey();
    if (k.error) return this.#fail(k.error);
    let res;
    try {
      res = await this.fetchFn(this.url, { headers: { 'x-bf-vk': k.key }, signal: AbortSignal.timeout(10_000) });
    } catch {
      return this.#fail('network', true);
    }
    if (res.status === 401) return this.#fail('unauthorized');
    if (res.status === 403) return this.#fail('key_expired');
    if (res.status === 404) return this.#fail('not_supported');
    if (res.status === 429) return this.#fail('rate_limited', true);
    if (!res.ok) return this.#fail(`http_${res.status}`, true);
    let body;
    try {
      body = await res.json();
    } catch {
      return this.#fail('bad_json');
    }
    this.failures = 0;
    this.delay = this.pollMs;
    return { ok: true, at: now, keySource: k.source, quota: normalizeQuota(body, now) };
  }
}
