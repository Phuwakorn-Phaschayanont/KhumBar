import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeUsage, normalizeStatusline, mergeWindows, UsagePoller } from '../src/usage.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/usage.json', import.meta.url)));
const now = Date.parse('2026-05-14T09:24:00Z');

test('normalizeUsage keeps non-null windows in display order with labels', () => {
  const { windows } = normalizeUsage(fixture, now);
  assert.deepEqual(windows.map((w) => w.key), ['five_hour', 'seven_day', 'seven_day_sonnet', 'seven_day_omelette']);
  const [cur, week] = windows;
  assert.equal(cur.label, 'Current');
  assert.equal(cur.utilization, 18);
  assert.equal(cur.resetsAt, Date.parse('2026-05-14T12:20:00Z'));
  assert.equal(cur.source, 'api');
  assert.equal(week.label, 'Weekly');
  assert.equal(Math.round(cur.projected), 44);
});

test('normalizeUsage tolerates null resets_at and unknown keys', () => {
  const { windows } = normalizeUsage({ tangelo: { utilization: 7, resets_at: null }, foo: 'bar', five_hour: null }, now);
  assert.equal(windows.length, 1);
  assert.equal(windows[0].label, 'Tangelo');
  assert.equal(windows[0].resetsAt, null);
  assert.equal(windows[0].projected, null);
});

test('normalizeUsage reports extra usage only when enabled', () => {
  assert.equal(normalizeUsage(fixture, now).extra, null);
  const { extra } = normalizeUsage({ extra_usage: { is_enabled: true, monthly_limit: 20000, used_credits: 6195, utilization: 30.975 } }, now);
  assert.deepEqual(extra, { utilization: 30.975, usedCredits: 6195, monthlyLimit: 20000 });
});

test('normalizeStatusline converts epoch seconds and used_percentage', () => {
  const resets = Math.floor(now / 1000) + 3600;
  const ws = normalizeStatusline({ five_hour: { used_percentage: 21, resets_at: resets }, seven_day: null }, now);
  assert.equal(ws.length, 1);
  assert.equal(ws[0].key, 'five_hour');
  assert.equal(ws[0].utilization, 21);
  assert.equal(ws[0].resetsAt, resets * 1000);
  assert.equal(ws[0].source, 'statusline');
});

test('mergeWindows prefers the most recent sample per key and keeps order', () => {
  const api = normalizeUsage(fixture, now).windows;
  const sl = normalizeStatusline({ five_hour: { used_percentage: 25, resets_at: Math.floor(now / 1000) + 3600 } }, now + 1000);
  const merged = mergeWindows(api, sl);
  assert.equal(merged[0].key, 'five_hour');
  assert.equal(merged[0].utilization, 25);
  assert.equal(merged[1].key, 'seven_day');
  const older = normalizeStatusline({ five_hour: { used_percentage: 1, resets_at: 1 } }, now - 1000);
  assert.equal(mergeWindows(api, older)[0].utilization, 18);
});

function fakeResponse(status, body, headers = {}) {
  return { ok: status >= 200 && status < 300, status, headers: new Headers(headers), json: async () => body };
}

test('UsagePoller success, 401, 429 backoff', async () => {
  const creds = async () => ({ accessToken: 'tok', expiresAt: now + 3600_000 });
  let next = fakeResponse(200, fixture);
  let seenAuth;
  const fetchFn = async (_url, opts) => { seenAuth = opts.headers.Authorization; return next; };
  const p = new UsagePoller({ fetchFn, readCredentials: creds, pollMs: 60_000, clock: () => now });

  let r = await p.poll();
  assert.equal(r.ok, true);
  assert.equal(seenAuth, 'Bearer tok');
  assert.equal(p.nextDelay(), 60_000);

  next = fakeResponse(401, {});
  r = await p.poll();
  assert.equal(r.ok, false);
  assert.equal(r.error, 'unauthorized');

  next = fakeResponse(429, {}, { 'retry-after': '120' });
  r = await p.poll();
  assert.equal(r.error, 'rate_limited');
  assert.equal(p.nextDelay(), 120_000);
  r = await p.poll();
  assert.ok(p.nextDelay() >= 120_000 && p.nextDelay() <= 600_000);
});

test('UsagePoller reports expired token without calling the API', async () => {
  let called = false;
  const p = new UsagePoller({
    fetchFn: async () => { called = true; },
    readCredentials: async () => ({ accessToken: 'tok', expiresAt: now - 1 }),
    clock: () => now,
  });
  const r = await p.poll();
  assert.equal(r.error, 'token_expired');
  assert.equal(called, false);
});
