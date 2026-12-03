import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ActivityTracker } from '../src/activity.js';

const t0 = Date.parse('2026-05-14T09:00:00Z');

test('prompt -> tool -> waiting -> stop -> end lifecycle', () => {
  const a = new ActivityTracker({ random: () => 0 });
  a.handle({ hook_event_name: 'SessionStart', session_id: 's1', cwd: 'C:\\proj' }, t0);
  assert.equal(a.snapshot(t0).state, 'idle');

  a.handle({ hook_event_name: 'UserPromptSubmit', session_id: 's1' }, t0 + 1);
  let s = a.snapshot(t0 + 1);
  assert.equal(s.state, 'working');
  assert.equal(typeof s.verb, 'string');
  assert.equal(s.working, 1);

  a.handle({ hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'Bash' }, t0 + 2);
  s = a.snapshot(t0 + 2);
  assert.equal(s.state, 'working');
  assert.equal(s.tool, 'Bash');

  a.handle({ hook_event_name: 'Notification', session_id: 's1', message: 'Claude needs your permission' }, t0 + 3);
  assert.equal(a.snapshot(t0 + 3).state, 'waiting');

  a.handle({ hook_event_name: 'Stop', session_id: 's1' }, t0 + 4);
  s = a.snapshot(t0 + 4);
  assert.equal(s.state, 'idle');
  assert.equal(s.sessions, 1);

  a.handle({ hook_event_name: 'SessionEnd', session_id: 's1' }, t0 + 5);
  assert.equal(a.snapshot(t0 + 5).sessions, 0);
});

test('working beats waiting beats idle across sessions; counts working sessions', () => {
  const a = new ActivityTracker();
  a.handle({ hook_event_name: 'Notification', session_id: 'a' }, t0);
  a.handle({ hook_event_name: 'UserPromptSubmit', session_id: 'b' }, t0);
  a.handle({ hook_event_name: 'UserPromptSubmit', session_id: 'c' }, t0);
  const s = a.snapshot(t0);
  assert.equal(s.state, 'working');
  assert.equal(s.working, 2);
  assert.equal(s.waiting, 1);
});

test('sessions silent for 30 minutes are dropped', () => {
  const a = new ActivityTracker();
  a.handle({ hook_event_name: 'UserPromptSubmit', session_id: 'x' }, t0);
  assert.equal(a.snapshot(t0 + 29 * 60_000).state, 'working');
  const s = a.snapshot(t0 + 31 * 60_000);
  assert.equal(s.state, 'idle');
  assert.equal(s.sessions, 0);
});

test('handle returns true for Stop so the server can refresh usage', () => {
  const a = new ActivityTracker();
  assert.equal(a.handle({ hook_event_name: 'Stop', session_id: 'x' }, t0), true);
  assert.equal(a.handle({ hook_event_name: 'PreToolUse', session_id: 'x' }, t0), false);
  assert.equal(a.handle({ hook_event_name: 'PreToolUse' }, t0), false);
});
