// Finds the user's Bifrost virtual key without copying it anywhere: it is read
// fresh on every poll from the Claude Code settings that already hold it.
// Order: env BIFROST_VK, then config org.settingsFile, then the first
// ~/<project>/.claude/settings*.json whose ANTHROPIC_BASE_URL points at the gateway.
import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const SETTINGS = ['settings.local.json', 'settings.json'];

async function readEnv(path) {
  try {
    const j = JSON.parse(await readFile(path, 'utf8'));
    return j?.env && typeof j.env === 'object' ? j.env : null;
  } catch {
    return null;
  }
}

const tokenOf = (env) => env?.ANTHROPIC_AUTH_TOKEN || env?.ANTHROPIC_API_KEY || null;

async function candidates(home) {
  const out = SETTINGS.map((f) => join(home, '.claude', f));
  let dirs = [];
  try {
    dirs = await readdir(home, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const d of dirs) {
    if (!d.isDirectory() || d.name.startsWith('.') || d.name === 'AppData') continue;
    for (const f of SETTINGS) out.push(join(home, d.name, '.claude', f));
  }
  return out;
}

export async function findVirtualKey({ baseUrl, settingsFile = null, env = process.env, home = homedir() }) {
  if (env.BIFROST_VK) return { key: env.BIFROST_VK, source: 'env:BIFROST_VK' };
  if (settingsFile) {
    const key = tokenOf(await readEnv(settingsFile));
    return key ? { key, source: settingsFile } : { error: 'no_key' };
  }
  const base = baseUrl.replace(/\/+$/, '');
  for (const path of await candidates(home)) {
    const e = await readEnv(path);
    if (typeof e?.ANTHROPIC_BASE_URL === 'string' && e.ANTHROPIC_BASE_URL.startsWith(base) && tokenOf(e)) {
      return { key: tokenOf(e), source: path };
    }
  }
  return { error: 'no_key' };
}
