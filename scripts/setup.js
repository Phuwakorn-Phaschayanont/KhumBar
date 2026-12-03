// Installs (or removes) the Claude Monitor hooks and statusLine in the user's
// Claude Code settings. Backs up settings.json before every change.
// Usage: node scripts/setup.js install|uninstall [--dry-run]
import { readFile, writeFile, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeConfigDir } from '../src/credentials.js';

const MARK = 'claude-monitor';
const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\\/g, '/').replace(/\/$/, '');
const hookCmd = `node "${root}/hooks/monitor-hook.js" # ${MARK}`;
const statusCmd = `node "${root}/hooks/statusline.js" # ${MARK}`;
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'Notification', 'Stop', 'SubagentStop', 'SessionEnd'];

const isOurs = (h) => typeof h?.command === 'string' && h.command.includes(MARK);

export function install(settings) {
  const s = uninstall(structuredClone(settings));
  s.hooks ??= {};
  for (const ev of EVENTS) {
    s.hooks[ev] ??= [];
    s.hooks[ev].push({ ...(ev === 'PreToolUse' ? { matcher: '*' } : {}), hooks: [{ type: 'command', command: hookCmd, timeout: 5 }] });
  }
  if (s.statusLine && !isOurs(s.statusLine)) {
    console.log('Keeping your existing statusLine; the monitor still works via the usage API.');
  } else {
    s.statusLine = { type: 'command', command: statusCmd, padding: 0 };
  }
  return s;
}

export function uninstall(settings) {
  const s = structuredClone(settings);
  for (const [ev, groups] of Object.entries(s.hooks ?? {})) {
    const kept = groups
      .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isOurs(h)) }))
      .filter((g) => g.hooks.length);
    if (kept.length) s.hooks[ev] = kept;
    else delete s.hooks[ev];
  }
  if (s.hooks && !Object.keys(s.hooks).length) delete s.hooks;
  if (isOurs(s.statusLine)) delete s.statusLine;
  return s;
}

async function main() {
  const [action, flag] = process.argv.slice(2);
  if (!['install', 'uninstall'].includes(action)) {
    console.error('usage: node scripts/setup.js install|uninstall [--dry-run]');
    process.exit(2);
  }
  const path = join(claudeConfigDir(), 'settings.json');
  const current = existsSync(path) ? JSON.parse(await readFile(path, 'utf8')) : {};
  const next = action === 'install' ? install(current) : uninstall(current);
  const text = JSON.stringify(next, null, 2) + '\n';
  if (flag === '--dry-run') {
    console.log(text);
    return;
  }
  if (existsSync(path)) {
    const backup = `${path}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    await copyFile(path, backup);
    console.log('Backup:', backup);
  }
  await writeFile(path, text);
  console.log(action === 'install' ? `Installed hooks + statusLine in ${path}` : `Removed Claude Monitor entries from ${path}`);
  console.log('Restart open Claude Code sessions (or run /hooks) to pick up the change.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
