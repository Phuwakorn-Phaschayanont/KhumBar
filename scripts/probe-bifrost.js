// Diagnostic: calls the org gateway's quota endpoint with your virtual key and
// prints the raw response plus how the monitor reads it. The key is never printed.
// Usage: node scripts/probe-bifrost.js [--save test/fixtures/bifrost-quota.live.json]
import { writeFile } from 'node:fs/promises';
import { loadConfig } from '../src/config.js';
import { findVirtualKey } from '../src/orgKey.js';
import { checkHealth, normalizeQuota } from '../src/bifrost.js';

const { org } = loadConfig();
const base = org.baseUrl.replace(/\/+$/, '');

const health = await checkHealth(base);
console.error(`gateway ${base}: ${health.online ? 'online' : 'OFFLINE'} ${health.version ?? ''}`);

const k = await findVirtualKey({ baseUrl: base, settingsFile: org.settingsFile });
if (k.error) {
  console.error('virtual key: not found. Set BIFROST_VK, or org.settingsFile in config.json.');
  process.exit(1);
}
console.error('virtual key from:', k.source);

const res = await fetch(`${base}/api/governance/virtual-keys/quota`, { headers: { 'x-bf-vk': k.key } });
console.error('status', res.status);
const text = await res.text();
let body;
try {
  body = JSON.parse(text);
} catch {
  console.log(text.slice(0, 2000));
  process.exit(res.ok ? 0 : 1);
}
console.log(JSON.stringify(body, null, 2));
if (res.ok) {
  const q = normalizeQuota(body);
  console.error('\nmonitor reads:');
  for (const w of q.windows) console.error(`  ${w.label}: ${w.utilization.toFixed(1)}% (${w.used} / ${w.limit} ${w.unit}), resets ~${new Date(w.resetsAt).toLocaleString()}`);
  if (!q.windows.length) console.error('  no limits set on this key');
  if (q.spend) console.error(`  spend: $${q.spend.amount} per ${q.spend.period}`);
  for (const m of q.perModel) console.error(`  ${m.model}: ${m.tokens} tokens, ${m.requests} requests`);
}

const saveIdx = process.argv.indexOf('--save');
if (saveIdx !== -1 && res.ok) {
  await writeFile(process.argv[saveIdx + 1], JSON.stringify(body, null, 2) + '\n');
  console.error('saved', process.argv[saveIdx + 1]);
}
