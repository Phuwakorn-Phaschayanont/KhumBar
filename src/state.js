// Combines every source into one snapshot. The snapshot is the JSON contract
// served at /api/state and pushed over /events (and later read by an ESP32).
import { EventEmitter } from 'node:events';
import { mergeWindows, normalizeStatusline, refreshProjections } from './usage.js';
import { levelFor } from './alerts.js';
import { projectUtilization } from './forecast.js';
import { periodStarts } from './transcripts.js';

const MAX_ALERTS = 10;

export class Monitor extends EventEmitter {
  constructor({ activity, alerts, thresholds, pollMs, clock = Date.now, ledger = null, orgEnabled = false, orgPollMs = pollMs, orgDailyTokenLimit = null, orgDailyResetMinutes = 0 }) {
    super();
    this.activity = activity;
    this.alerts = alerts;
    this.thresholds = thresholds;
    this.pollMs = pollMs;
    this.clock = clock;
    this.apiWindows = [];
    this.slWindows = [];
    this.extra = null;
    this.status = { ok: false, error: 'starting', lastSuccessAt: null, lastAttemptAt: null, nextPollAt: null };
    this.weather = null;
    this.recentAlerts = [];
    // Org LLM gateway
    this.orgEnabled = orgEnabled;
    this.orgPollMs = orgPollMs;
    this.orgDailyTokenLimit = orgDailyTokenLimit;
    this.orgDailyResetMinutes = orgDailyResetMinutes ?? 0;
    this.ledger = ledger;
    this.orgGateway = null;
    this.orgQuota = null;
    this.orgStatus = { ok: false, error: 'starting', lastSuccessAt: null };
  }

  onUsageResult(result, nextPollAt = null) {
    this.status = {
      ok: result.ok,
      error: result.ok ? null : result.error,
      lastSuccessAt: result.ok ? result.at : this.status.lastSuccessAt,
      lastAttemptAt: result.at,
      nextPollAt,
    };
    if (result.ok) {
      this.apiWindows = result.windows;
      this.extra = result.extra;
    }
    this.#changed();
  }

  /** Seed with the last good reading saved before a restart. */
  restoreUsage(cache) {
    if (!cache?.windows?.length) return;
    this.apiWindows = cache.windows;
    this.extra = cache.extra ?? null;
    this.status = { ...this.status, ok: false, error: 'restored', lastSuccessAt: cache.at };
    this.#changed();
  }

  onStatusline(rateLimits) {
    const windows = normalizeStatusline(rateLimits, this.clock());
    if (!windows.length) return;
    this.slWindows = windows;
    this.#changed();
  }

  /** @returns {boolean} whether usage should be refreshed soon. */
  onHook(event) {
    const turnEnded = this.activity.handle(event, this.clock());
    this.#changed();
    return turnEnded;
  }

  setWeather(weather) {
    if (!weather) return;
    this.weather = weather;
    this.#changed();
  }

  setOrgGateway(gateway) {
    this.orgGateway = gateway;
    this.#changed();
  }

  onOrgQuota(result) {
    this.orgStatus = {
      ok: result.ok,
      error: result.ok ? null : result.error,
      lastSuccessAt: result.ok ? result.at : this.orgStatus.lastSuccessAt,
    };
    if (result.ok) this.orgQuota = result.quota;
    else if (['unauthorized', 'key_expired', 'no_key', 'not_supported'].includes(result.error)) this.orgQuota = null;
    this.#changed();
  }

  /** Call after the transcript ledger picked up new lines. */
  onLedgerChanged() {
    this.#changed();
  }

  orgWindows(local = this.ledger?.summary(this.clock())) {
    const now = this.clock();
    const gateway = refreshProjections(this.orgQuota?.windows ?? [], now).map((w) => {
      if (w.resetsAt != null && w.resetsAt <= now) {
        return { ...w, used: 0, utilization: 0, projected: null, rolledOver: true, level: 'ok' };
      }
      return { ...w, level: levelFor(w.utilization, this.thresholds) };
    });
    const daily = this.#localDailyWindow(now, local);
    return daily ? [...gateway, daily] : gateway;
  }

  // A limit the user set themselves (config org.dailyTokenLimit), measured
  // against this PC's transcript count for a day that starts at
  // org.dailyResetAt local time. The gateway does not enforce it.
  #localDailyWindow(now, local) {
    const limit = this.orgDailyTokenLimit;
    if (!(limit > 0) || !local || typeof this.ledger?.orgTotalSince !== 'function') return null;
    const midnight = new Date(periodStarts(now).today);
    const at = (dayOffset) => new Date(midnight.getFullYear(), midnight.getMonth(), midnight.getDate() + dayOffset, 0, this.orgDailyResetMinutes).getTime();
    const start = at(0) <= now ? at(0) : at(-1);
    const resetsAt = at(0) <= now ? at(1) : at(0);
    const windowMs = resetsAt - start;
    const used = this.ledger.orgTotalSince(start, now);
    const utilization = (used / limit) * 100;
    return {
      key: 'org_local_tokens_1d', label: 'This PC / 1d', kind: 'tokens', unit: 'tokens',
      used, limit, utilization, resetsAt, windowMs, approxReset: false,
      projected: projectUtilization({ utilization, resetsAt, windowMs, now }),
      source: 'local', fetchedAt: local.updatedAt ?? now,
      level: levelFor(utilization, this.thresholds),
    };
  }

  #orgSnapshot(now) {
    if (!this.orgEnabled) return null;
    const trim = (side) => side && { ...side, byModel: side.byModel.slice(0, 5) };
    const local = this.ledger ? this.ledger.summary(now) : null;
    const q = this.orgQuota;
    return {
      gateway: this.orgGateway,
      quota: {
        ...this.orgStatus,
        stale: !this.orgStatus.lastSuccessAt || now - this.orgStatus.lastSuccessAt > 3 * this.orgPollMs,
        name: q?.name ?? null,
        isActive: q?.isActive ?? null,
        windows: this.orgWindows(local),
        perModel: q?.perModel ?? [],
        perModelPeriod: q?.perModelPeriod ?? null,
        spend: q?.spend ?? null,
      },
      local: local && { org: trim(local.org), claude: trim(local.claude), updatedAt: local.updatedAt },
    };
  }

  windows() {
    const now = this.clock();
    return refreshProjections(mergeWindows(this.apiWindows, this.slWindows), now).map((w) => {
      // Reset time passed since the last sample: the window has rolled over.
      if (w.resetsAt != null && w.resetsAt <= now) {
        return { ...w, utilization: 0, projected: null, resetsAt: null, rolledOver: true, level: 'ok' };
      }
      return { ...w, level: levelFor(w.utilization, this.thresholds) };
    });
  }

  snapshot() {
    const now = this.clock();
    const freshest = Math.max(this.status.lastSuccessAt ?? 0, ...this.slWindows.map((w) => w.fetchedAt));
    return {
      v: 1,
      now,
      windows: this.windows(),
      extra: this.extra,
      status: {
        ...this.status,
        updatedAt: freshest || null,
        stale: !freshest || now - freshest > 3 * this.pollMs,
      },
      activity: this.activity.snapshot(now),
      weather: this.weather,
      alerts: this.recentAlerts,
      thresholds: this.thresholds,
      org: this.#orgSnapshot(now),
    };
  }

  #changed() {
    const all = [...this.windows(), ...this.orgWindows()].filter((w) => !w.rolledOver);
    const fired = this.alerts.evaluate(all, this.clock());
    for (const a of fired) {
      this.recentAlerts = [a, ...this.recentAlerts].slice(0, MAX_ALERTS);
      this.emit('alert', a);
    }
    this.emit('change');
  }
}
