// Reads the Claude Code OAuth credentials that Claude Code itself maintains.
// We never refresh the token here: refresh tokens rotate, and refreshing from a
// second process would log Claude Code out. We only re-read the file each time.
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function claudeConfigDir() {
  return process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
}

export function credentialsPath() {
  return join(claudeConfigDir(), '.credentials.json');
}

/**
 * @returns {Promise<{accessToken: string, expiresAt: number|null, subscriptionType: string|null} | {error: string}>}
 */
export async function readCredentials(path = credentialsPath()) {
  let raw;
  try {
    raw = await readFile(path, 'utf8');
  } catch (err) {
    return { error: err.code === 'ENOENT' ? 'no_credentials_file' : 'credentials_unreadable' };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { error: 'credentials_invalid_json' };
  }
  const oauth = parsed?.claudeAiOauth;
  if (!oauth?.accessToken) return { error: 'no_oauth_token' };
  return {
    accessToken: oauth.accessToken,
    expiresAt: typeof oauth.expiresAt === 'number' ? oauth.expiresAt : null,
    subscriptionType: oauth.subscriptionType ?? null,
  };
}
