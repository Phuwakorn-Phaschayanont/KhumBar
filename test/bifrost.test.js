import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addDuration, normalizeQuota, BifrostPoller } from '../src/bifrost.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/bifrost-quota.json', import.meta.url)));
const now = Date.parse('2026-12-03T03:20:00Z');
const H = 3_600_000;

test('addDuration handles Go-style and calendar units', () => {
  const t = Date.parse('2026-01-31T00:00:00Z');
  assert.equal(addDuration(t, '1h30m'), t + 1.5 * H);
  assert.equal(addDuration(t, '30s'), t + 30_000);
  assert.equal(addDuration(t, '1d'), t + 24 * H);
  assert.equal(addDuration(t, '1w'), t + 7 * 24 * H);
  assert.equal(new Date(addDuration(Date.parse('2026-12-01T00:00:00Z'), '1M')).toISOString(), '2027-01-01T00:00:00.000Z');
  assert.equal(new Date(addDuration(Date.parse('2026-01-01T00:00:00Z'), '1Q')).toISOString(), '2026-04-01T00:00:00.000Z');
  assert.equal(new Date(addDuration(Date.parse('2026-01-01T00:00:00Z'), '1Y')).toISOString(), '2027-01-01T00:00:00.000Z');
  assert.equal(addDuration(t, 'bogus'), null);
  assert.equal(addDuration(t, ''), null);
  assert.equal(addDuration(NaN, '1d'), null);
});

test('normalizeQuota builds budget and token windows, shortest reset first', () => {
  const q = normalizeQuota(fixture, now);
  assert.equal(q.name, 'dev-user');
  assert.equal(q.isActive, true);
  assert.deepEqual(q.windows.map((w) => w.kind), ['tokens', 'budget', 'budget']);
  const [tok, day, month] = q.windows;
  assert.equal(tok.utilization, 25);
  assert.equal(tok.resetsAt, Date.parse('2026-12-03T04:00:00Z'));
  assert.equal(tok.used, 250000);
  assert.equal(tok.limit, 1000000);
  assert.equal(day.utilization, 24);
  assert.equal(day.unit, 'usd');
  assert.equal(day.resetsAt, Date.parse('2026-12-04T00:00:00Z'));
  assert.equal(day.approxReset, true);
  assert.equal(month.utilization, 25);
  assert.ok(day.key.startsWith('org_'));
});

test('normalizeQuota takes per-model usage from the shortest key-wide budget that has it', () => {
  const q = normalizeQuota(fixture, now);
  assert.equal(q.perModel.length, 3);
  assert.equal(q.perModel[0].model, 'qwen3-coder-next-nvfp4-gb10');
  assert.equal(q.perModel[0].tokens, 8200000);
  assert.deepEqual(q.spend, { amount: 1.2, period: '1d' });
});

test('unlimited budgets produce no window but keep spend', () => {
  const q = normalizeQuota({
    virtual_key_name: 'k', is_active: true,
    budgets: [{ id: 'b', max_limit: 0, reset_duration: '1M', last_reset: '2026-12-01T00:00:00Z', current_usage: 3.3, per_model_usage: [] }],
    rate_limits: [], model_configs: [],
  }, now);
  assert.equal(q.windows.length, 0);
  assert.deepEqual(q.spend, { amount: 3.3, period: '1M' });
});

test('an expired window rolls forward with zero usage', () => {
  const q = normalizeQuota({
    is_active: true,
    budgets: [{ id: 'b', max_limit: 10, reset_duration: '1d', last_reset: '2026-12-01T00:00:00Z', current_usage: 9 }],
    rate_limits: [],
  }, now);
  assert.equal(q.windows[0].used, 0);
  assert.equal(q.windows[0].utilization, 0);
  assert.equal(q.windows[0].resetsAt, Date.parse('2026-12-04T00:00:00Z'));
});

test('singular rate_limit is used when rate_limits is empty; override amount raises the limit', () => {
  const q = normalizeQuota({
    is_active: false,
    budgets: [{ id: 'b', max_limit: 10, override_amount: 10, reset_duration: '1w', last_reset: '2026-12-01T00:00:00Z', current_usage: 5 }],
    rate_limit: { id: 'r', request_max_limit: 100, request_current_usage: 50, request_reset_duration: '1h', request_last_reset: '2026-12-03T03:00:00Z', token_current_usage: 0 },
    rate_limits: [],
  }, now);
  assert.equal(q.isActive, false);
  const req = q.windows.find((w) => w.kind === 'requests');
  assert.equal(req.utilization, 50);
  const bud = q.windows.find((w) => w.kind === 'budget');
  assert.equal(bud.limit, 20);
  assert.equal(bud.utilization, 25);
});

function res(status, body) {
  return { ok: status >= 200 && status < 300, status, headers: new Headers(), json: async () => body };
}

test('BifrostPoller sends x-bf-vk and maps errors', async () => {
  let next = res(200, fixture);
  let seen;
  const p = new BifrostPoller({
    baseUrl: 'http://gw:8081/',
    readKey: async () => ({ key: 'vk-123', source: 'test' }),
    fetchFn: async (url, opts) => { seen = { url, vk: opts.headers['x-bf-vk'] }; return next; },
    clock: () => now,
  });
  let r = await p.poll();
  assert.equal(r.ok, true);
  assert.equal(seen.url, 'http://gw:8081/api/governance/virtual-keys/quota');
  assert.equal(seen.vk, 'vk-123');
  assert.equal(r.quota.windows.length, 3);
  assert.equal(JSON.stringify(r).includes('vk-123'), false);

  for (const [status, error] of [[401, 'unauthorized'], [403, 'key_expired'], [404, 'not_supported']]) {
    next = res(status, {});
    r = await p.poll();
    assert.equal(r.error, error);
  }
});

test('BifrostPoller reports a missing key without calling the gateway', async () => {
  let called = false;
  const p = new BifrostPoller({ baseUrl: 'http://gw', readKey: async () => ({ error: 'no_key' }), fetchFn: async () => { called = true; } });
  const r = await p.poll();
  assert.equal(r.error, 'no_key');
  assert.equal(called, false);
});
