// One-off diagnostic: calls the usage endpoint with the local Claude Code login
// and prints the response body. The token itself is never printed.
// Usage: node scripts/probe-usage.js [--save test/fixtures/usage.json]
import { writeFile } from 'node:fs/promises';
import { readCredentials } from '../src/credentials.js';

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';

const creds = await readCredentials();
if (creds.error) {
  console.error('credentials:', creds.error);
  process.exit(1);
}
if (creds.expiresAt) {
  console.error('token expires at', new Date(creds.expiresAt).toISOString());
}

const res = await fetch(USAGE_URL, {
  headers: {
    Authorization: `Bearer ${creds.accessToken}`,
    'anthropic-beta': 'oauth-2025-04-20',
    'Content-Type': 'application/json',
  },
});
const text = await res.text();
console.error('status', res.status);
let body;
try {
  body = JSON.parse(text);
} catch {
  console.log(text.slice(0, 2000));
  process.exit(res.ok ? 0 : 1);
}
console.log(JSON.stringify(body, null, 2));

const saveIdx = process.argv.indexOf('--save');
if (saveIdx !== -1 && res.ok) {
  await writeFile(process.argv[saveIdx + 1], JSON.stringify(body, null, 2) + '\n');
  console.error('saved', process.argv[saveIdx + 1]);
}
