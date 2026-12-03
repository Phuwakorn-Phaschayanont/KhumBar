import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AlertTracker, levelFor } from '../src/alerts.js';

const w = (utilization, extra = {}) => ({ key: 'five_hour', label: 'Current', utilization, resetsAt: 1000, projected: null, ...extra });

test('levelFor maps thresholds', () => {
  assert.equal(levelFor(10, [80, 95]), 'ok');
  assert.equal(levelFor(80, [80, 95]), 'warn');
  assert.equal(levelFor(96, [80, 95]), 'critical');
});

test('fires once per threshold crossing per window cycle', () => {
  const a = new AlertTracker({ thresholds: [80, 95] });
  assert.deepEqual(a.evaluate([w(50)]), []);
  let fired = a.evaluate([w(81)]);
  assert.equal(fired.length, 1);
  assert.equal(fired[0].threshold, 80);
  assert.deepEqual(a.evaluate([w(85)]), []);
  fired = a.evaluate([w(97)]);
  assert.deepEqual(fired.map((f) => f.threshold), [95]);
  assert.deepEqual(a.evaluate([w(99)]), []);
});

test('new reset cycle re-arms alerts', () => {
  const a = new AlertTracker({ thresholds: [80] });
  a.evaluate([w(90)]);
  assert.equal(a.evaluate([w(90, { resetsAt: 2000 })]).length, 1);
});

test('jumping past several thresholds reports only the highest', () => {
  const a = new AlertTracker({ thresholds: [80, 95] });
  const fired = a.evaluate([w(99)]);
  assert.deepEqual(fired.map((f) => f.threshold), [95]);
});

test('forecast over 100% fires a pace alert once', () => {
  const a = new AlertTracker({ thresholds: [80, 95] });
  const fired = a.evaluate([w(40, { projected: 120 })]);
  assert.deepEqual(fired.map((f) => f.kind), ['pace']);
  assert.deepEqual(a.evaluate([w(42, { projected: 125 })]), []);
});
