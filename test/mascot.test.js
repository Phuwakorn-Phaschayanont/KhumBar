import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickMood } from '../web/mascot.js';

const now = 10_000_000;
const base = { connected: true, activity: { state: 'idle' }, windows: [], lastActiveAt: now, now };

test('mood priority: offline > working > waiting > worried > sleeping > idle', () => {
  assert.equal(pickMood({ ...base, connected: false, activity: { state: 'working' } }), 'offline');
  assert.equal(pickMood({ ...base, activity: { state: 'working' }, windows: [{ level: 'critical' }] }), 'working');
  assert.equal(pickMood({ ...base, activity: { state: 'waiting' } }), 'waiting');
  assert.equal(pickMood({ ...base, windows: [{ level: 'critical' }] }), 'worried');
  assert.equal(pickMood({ ...base, windows: [{ level: 'critical', rolledOver: true }] }), 'idle');
  assert.equal(pickMood({ ...base, lastActiveAt: now - 4 * 60_000 }), 'sleeping');
  assert.equal(pickMood(base), 'idle');
});
