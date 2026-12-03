// Keeps the last good usage reading on disk so a restart (or a stretch of 429s
// from the usage API) shows the last known numbers instead of an empty screen.
// Only percentages and reset times are stored; never the token.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_CACHE_PATH = fileURLToPath(new URL('../data/usage-cache.json', import.meta.url));

export async function loadUsageCache(path = DEFAULT_CACHE_PATH) {
  try {
    const j = JSON.parse(await readFile(path, 'utf8'));
    if (!Number.isFinite(j?.at) || !Array.isArray(j.windows)) return null;
    return { at: j.at, windows: j.windows, extra: j.extra ?? null };
  } catch {
    return null;
  }
}

export async function saveUsageCache({ at, windows, extra }, path = DEFAULT_CACHE_PATH) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify({ v: 1, at, windows, extra: extra ?? null }));
  await rename(tmp, path);
}
