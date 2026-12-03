import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findVirtualKey } from '../src/orgKey.js';

function home(files) {
  const dir = mkdtempSync(join(tmpdir(), 'home-'));
  for (const [rel, obj] of Object.entries(files)) {
    const p = join(dir, rel);
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, typeof obj === 'string' ? obj : JSON.stringify(obj));
  }
  return dir;
}

const base = 'http://10.2.1.70:8081';

test('finds ANTHROPIC_AUTH_TOKEN in a project whose base URL points at the gateway', async () => {
  const h = home({
    'other/.claude/settings.local.json': { env: { ANTHROPIC_BASE_URL: 'https://elsewhere', ANTHROPIC_AUTH_TOKEN: 'wrong' } },
    'broken/.claude/settings.local.json': '{not json',
    'proj/.claude/settings.local.json': { env: { ANTHROPIC_BASE_URL: `${base}/anthropic`, ANTHROPIC_AUTH_TOKEN: 'vk-good' } },
  });
  const r = await findVirtualKey({ baseUrl: `${base}/`, home: h, env: {} });
  assert.equal(r.key, 'vk-good');
  assert.ok(r.source.endsWith('settings.local.json'));
});

test('env BIFROST_VK wins; explicit settingsFile is honoured; nothing found is an error', async () => {
  assert.equal((await findVirtualKey({ baseUrl: base, home: tmpdir(), env: { BIFROST_VK: 'vk-env' } })).key, 'vk-env');
  const h = home({ 'x/s.json': { env: { ANTHROPIC_API_KEY: 'vk-file' } } });
  assert.equal((await findVirtualKey({ baseUrl: base, settingsFile: join(h, 'x/s.json'), env: {} })).key, 'vk-file');
  const empty = home({});
  assert.deepEqual(await findVirtualKey({ baseUrl: base, home: empty, env: {} }), { error: 'no_key' });
});
