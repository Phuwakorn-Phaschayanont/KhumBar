import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectUtilization, windowLengthFor, HOUR, DAY, MINUTE } from '../src/forecast.js';

const now = Date.parse('2026-05-14T09:24:00Z');

test('5h window: 18% with 2h56m left projects to ~44% (reference image)', () => {
  const p = projectUtilization({ utilization: 18, resetsAt: now + 2 * HOUR + 56 * MINUTE, windowMs: 5 * HOUR, now });
  assert.equal(Math.round(p), 44);
});

test('7d window: 43% with 3d17h40m left projects to ~92% (reference image)', () => {
  const p = projectUtilization({ utilization: 43, resetsAt: now + 3 * DAY + 17 * HOUR + 40 * MINUTE, windowMs: 7 * DAY, now });
  assert.equal(Math.round(p), 92);
});

test('too early in the window gives no projection', () => {
  assert.equal(projectUtilization({ utilization: 5, resetsAt: now + 5 * HOUR - 10 * MINUTE, windowMs: 5 * HOUR, now }), null);
  assert.equal(projectUtilization({ utilization: 5, resetsAt: now + 7 * DAY - 3 * HOUR, windowMs: 7 * DAY, now }), null);
});

test('missing reset time, unknown window, or reset already passed gives no projection', () => {
  assert.equal(projectUtilization({ utilization: 5, resetsAt: null, windowMs: 5 * HOUR, now }), null);
  assert.equal(projectUtilization({ utilization: 5, resetsAt: now + HOUR, windowMs: null, now }), null);
  assert.equal(projectUtilization({ utilization: 5, resetsAt: now - MINUTE, windowMs: 5 * HOUR, now }), null);
});

test('projection never goes below current utilization', () => {
  const p = projectUtilization({ utilization: 30, resetsAt: now + MINUTE, windowMs: 5 * HOUR, now });
  assert.ok(p >= 30);
});

test('window lengths by key', () => {
  assert.equal(windowLengthFor('five_hour'), 5 * HOUR);
  assert.equal(windowLengthFor('seven_day'), 7 * DAY);
  assert.equal(windowLengthFor('seven_day_sonnet'), 7 * DAY);
  assert.equal(windowLengthFor('tangelo'), null);
});
