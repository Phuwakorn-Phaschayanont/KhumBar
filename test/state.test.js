import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Monitor } from '../src/state.js';
import { ActivityTracker } from '../src/activity.js';
import { AlertTracker } from '../src/alerts.js';
import { normalizeUsage } from '../src/usage.js';
import { demoUsageBody } from '../src/demo.js';
import { HOUR } from '../src/forecast.js';

function make(now) {
  const clock = () => now.t;
  return new Monitor({
    activity: new ActivityTracker(),
    alerts: new AlertTracker({ thresholds: [80, 95] }),
    thresholds: [80, 95],
    pollMs: 60_000,
    clock,
  });
}

test('snapshot is stale until the first success, then fresh', () => {
  const now = { t: Date.parse('2026-05-14T09:24:00Z') };
  const m = make(now);
  assert.equal(m.snapshot().status.stale, true);
  m.onUsageResult({ ok: true, at: now.t, ...normalizeUsage(demoUsageBody(now.t), now.t) });
  const s = m.snapshot();
  assert.equal(s.status.stale, false);
  assert.equal(s.windows[0].label, 'Current');
  assert.equal(Math.round(s.windows[0].projected), 44);
  now.t += 4 * 60_000;
  assert.equal(m.snapshot().status.stale, true);
});

test('failed poll keeps last windows and reports the error', () => {
  const now = { t: 1_000_000 };
  const m = make(now);
  m.onUsageResult({ ok: true, at: now.t, ...normalizeUsage(demoUsageBody(now.t), now.t) });
  m.onUsageResult({ ok: false, error: 'token_expired', at: now.t + 1 });
  const s = m.snapshot();
  assert.equal(s.windows.length, 3);
  assert.equal(s.status.error, 'token_expired');
});

test('window rolls over to 0% once its reset time passes', () => {
  const now = { t: Date.parse('2026-05-14T09:24:00Z') };
  const m = make(now);
  m.onUsageResult({ ok: true, at: now.t, ...normalizeUsage(demoUsageBody(now.t), now.t) });
  now.t += 3 * HOUR;
  const cur = m.snapshot().windows[0];
  assert.equal(cur.rolledOver, true);
  assert.equal(cur.utilization, 0);
});

test('alerts are emitted and kept in the snapshot', () => {
  const now = { t: Date.parse('2026-05-14T09:24:00Z') };
  const m = make(now);
  const seen = [];
  m.on('alert', (a) => seen.push(a));
  m.onUsageResult({ ok: true, at: now.t, ...normalizeUsage(demoUsageBody(now.t, { DEMO_FIVE: 96 }), now.t) });
  assert.ok(seen.some((a) => a.kind === 'threshold' && a.threshold === 95));
  assert.equal(m.snapshot().windows[0].level, 'critical');
  assert.ok(m.snapshot().alerts.length >= 1);
});

test('statusline samples override older API samples', () => {
  const now = { t: Date.parse('2026-05-14T09:24:00Z') };
  const m = make(now);
  m.onUsageResult({ ok: true, at: now.t, ...normalizeUsage(demoUsageBody(now.t), now.t) });
  now.t += 1000;
  m.onStatusline({ five_hour: { used_percentage: 30, resets_at: Math.floor((now.t + HOUR) / 1000) } });
  assert.equal(m.snapshot().windows[0].utilization, 30);
});

test('org snapshot carries gateway, quota windows and local totals; org windows feed alerts', async () => {
  const { normalizeQuota } = await import('../src/bifrost.js');
  const { demoQuotaBody, demoLedger } = await import('../src/demo.js');
  const now = { t: Date.parse('2026-12-03T03:20:00Z') };
  const m = new Monitor({
    activity: new ActivityTracker(), alerts: new AlertTracker({ thresholds: [20, 95] }), thresholds: [20, 95],
    pollMs: 60_000, clock: () => now.t, ledger: demoLedger, orgEnabled: true,
  });
  const seen = [];
  m.on('alert', (a) => seen.push(a.key));
  m.setOrgGateway({ online: true, version: 'v1.6.1', checkedAt: now.t });
  m.onOrgQuota({ ok: true, at: now.t, quota: normalizeQuota(demoQuotaBody(now.t), now.t) });
  const o = m.snapshot().org;
  assert.equal(o.gateway.online, true);
  assert.equal(o.quota.ok, true);
  assert.equal(o.quota.windows.length, 2);
  assert.equal(o.quota.perModel[0].model, 'qwen3-coder-next-nvfp4-gb10');
  assert.equal(o.local.org.today.total, 2_854_235);
  assert.ok(seen.some((k) => k.startsWith('org_')));

  m.onOrgQuota({ ok: false, error: 'unauthorized', at: now.t });
  assert.equal(m.snapshot().org.quota.error, 'unauthorized');
  assert.equal(m.snapshot().org.quota.windows.length, 0);
});

function localLedger(todayTotal) {
  const bucket = (total) => ({ total, input: total, output: 0, cacheRead: 0, cacheWrite: 0, requests: 1 });
  const side = { today: bucket(todayTotal), last5h: bucket(todayTotal), week: bucket(todayTotal), month: bucket(todayTotal), byModel: [] };
  const starts = [];
  return {
    starts,
    summary: () => ({ org: side, claude: { ...side, byModel: [] }, updatedAt: 1 }),
    orgTotalSince: (start) => (starts.push(start), todayTotal),
  };
}

function makeOrg(now, { todayTotal, dailyTokenLimit, dailyResetMinutes }) {
  const ledger = localLedger(todayTotal);
  const m = new Monitor({
    activity: new ActivityTracker(), alerts: new AlertTracker({ thresholds: [80, 95] }), thresholds: [80, 95],
    pollMs: 60_000, clock: () => now.t, ledger, orgEnabled: true, orgDailyTokenLimit: dailyTokenLimit, orgDailyResetMinutes: dailyResetMinutes,
  });
  m.ledgerStarts = ledger.starts;
  return m;
}

test('a self-set daily token limit adds a local window from this PC\'s count, resetting at local midnight', () => {
  const now = { t: new Date(2026, 11, 8, 12, 0).getTime() };
  const m = makeOrg(now, { todayTotal: 6_000_000, dailyTokenLimit: 8_000_000 });
  const seen = [];
  m.on('alert', (a) => seen.push(a.key));
  // No gateway limits, and even a failed gateway poll keeps the local window.
  m.onOrgQuota({ ok: true, at: now.t, quota: { name: 'k', isActive: true, windows: [], perModel: [], spend: null } });
  m.onOrgQuota({ ok: false, error: 'network', at: now.t });
  const [w, ...rest] = m.snapshot().org.quota.windows;
  assert.equal(rest.length, 0);
  assert.equal(w.source, 'local');
  assert.equal(w.label, 'This PC / 1d');
  assert.equal(w.used, 6_000_000);
  assert.equal(w.limit, 8_000_000);
  assert.equal(w.utilization, 75);
  assert.equal(w.resetsAt, new Date(2026, 11, 9).getTime());
  assert.equal(m.ledgerStarts.at(-1), new Date(2026, 11, 8).getTime());
  assert.equal(w.approxReset, false);
  assert.equal(Math.round(w.projected), 150, '75% at noon is on pace for 150%');
  assert.equal(w.level, 'ok');

  const hot = makeOrg(now, { todayTotal: 8_020_000, dailyTokenLimit: 8_000_000 });
  hot.on('alert', (a) => seen.push(a.key));
  hot.onLedgerChanged();
  assert.equal(hot.snapshot().org.quota.windows[0].level, 'critical');
  assert.ok(seen.includes('org_local_tokens_1d'));
});

test('a daily reset time of day moves the window: before 12:04 it started yesterday at 12:04', () => {
  const now = { t: new Date(2026, 11, 3, 11, 32).getTime() };
  const m = makeOrg(now, { todayTotal: 1_000, dailyTokenLimit: 8_000_000, dailyResetMinutes: 12 * 60 + 4 });
  let w = m.snapshot().org.quota.windows[0];
  assert.equal(w.resetsAt, new Date(2026, 11, 3, 12, 4).getTime());
  assert.equal(m.ledgerStarts.at(-1), new Date(2026, 11, 2, 12, 4).getTime());
  assert.equal(w.windowMs, 24 * HOUR);

  now.t = new Date(2026, 11, 3, 12, 30).getTime();
  w = m.snapshot().org.quota.windows[0];
  assert.equal(w.resetsAt, new Date(2026, 11, 4, 12, 4).getTime());
  assert.equal(m.ledgerStarts.at(-1), new Date(2026, 11, 3, 12, 4).getTime());
});

test('no daily token limit means no local window', () => {
  const now = { t: new Date(2026, 11, 8, 12, 0).getTime() };
  for (const limit of [null, 0, undefined]) {
    assert.equal(makeOrg(now, { todayTotal: 1_000, dailyTokenLimit: limit }).snapshot().org.quota.windows.length, 0);
  }
});

test('org snapshot is null when disabled', () => {
  const now = { t: 0 };
  assert.equal(make(now).snapshot().org, null);
});

test('restoreUsage shows the saved reading as stale until a fresh poll', async () => {
  const { saveUsageCache, loadUsageCache } = await import('../src/usageCache.js');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const now = { t: Date.parse('2026-05-14T09:24:00Z') };
  const usage = normalizeUsage(demoUsageBody(now.t), now.t);
  const path = join(mkdtempSync(join(tmpdir(), 'cache-')), 'usage-cache.json');
  await saveUsageCache({ at: now.t, ...usage }, path);
  const cache = await loadUsageCache(path);
  assert.equal(await loadUsageCache(path + '.missing'), null);

  now.t += 10 * 60_000;
  const m = make(now);
  m.restoreUsage(cache);
  const s = m.snapshot();
  assert.equal(s.windows[0].utilization, 18);
  assert.equal(s.status.updatedAt, cache.at);
  assert.equal(s.status.stale, true);

  m.onUsageResult({ ok: false, error: 'rate_limited', at: now.t }, now.t + 120_000);
  assert.equal(m.snapshot().windows.length, 3, 'a 429 keeps the restored numbers');
  assert.equal(m.snapshot().status.updatedAt, cache.at);
});
