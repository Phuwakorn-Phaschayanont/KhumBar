import { test } from 'node:test';
import assert from 'node:assert/strict';
import { install, uninstall } from '../scripts/setup.js';

const existing = {
  model: 'opus',
  hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] },
};

test('install adds hooks and statusLine without touching other settings', () => {
  const s = install(existing);
  assert.equal(s.model, 'opus');
  assert.equal(s.hooks.Stop.length, 2);
  assert.equal(s.hooks.Stop[0].hooks[0].command, 'echo mine');
  assert.ok(s.hooks.UserPromptSubmit[0].hooks[0].command.includes('monitor-hook.js'));
  assert.ok(s.statusLine.command.includes('statusline.js'));
});

test('install is idempotent', () => {
  const twice = install(install(existing));
  assert.equal(twice.hooks.Stop.length, 2);
  assert.equal(twice.hooks.PreToolUse.length, 1);
});

test('uninstall restores the original settings', () => {
  assert.deepEqual(uninstall(install(existing)), existing);
});

test('an existing third-party statusLine is kept', () => {
  const mine = { statusLine: { type: 'command', command: 'my-line' } };
  assert.equal(install(mine).statusLine.command, 'my-line');
});
