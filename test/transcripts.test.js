import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseLine, periodStarts, TranscriptLedger, orgMatcher } from '../src/transcripts.js';

const line = (id, model, ts, usage, extra = {}) =>
  JSON.stringify({ type: 'assistant', timestamp: ts, requestedModel: extra.alias, message: { id, model, usage } }) + '\n';
const U = (input, output, cacheRead = 0, cacheWrite = 0) => ({
  input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite,
});

test('parseLine extracts usage and skips non-assistant / synthetic lines', () => {
  const r = parseLine(line('m1', 'qwen3', '2026-12-03T01:00:00Z', U(100, 20, 5, 7), { alias: 'Opus/qwen3' }));
  assert.deepEqual(r, { id: 'm1', ts: Date.parse('2026-12-03T01:00:00Z'), model: 'qwen3', alias: 'Opus/qwen3', input: 100, output: 20, cacheRead: 5, cacheWrite: 7 });
  assert.equal(parseLine('{"type":"user","message":{"content":"usage"}}'), null);
  assert.equal(parseLine(line('m2', '<synthetic>', '2026-12-03T01:00:00Z', U(0, 0))), null);
  assert.equal(parseLine('{"type":"assistant","usage" broken'), null);
});

test('orgMatcher default treats non-claude models as org', () => {
  const isOrg = orgMatcher();
  assert.equal(isOrg('qwen3-coder-next-nvfp4-gb10'), true);
  assert.equal(isOrg('nvidia/Gemma-4-31B-IT-NVFP4'), true);
  assert.equal(isOrg('claude-opus-5-5'), false);
});

test('periodStarts uses local midnight, Monday and the 1st', () => {
  const now = new Date(2026, 11, 3, 15, 30).getTime(); // Thu 3 Dec 2026, local
  const s = periodStarts(now);
  assert.equal(s.today, new Date(2026, 11, 3).getTime());
  assert.equal(s.week, new Date(2026, 10, 30).getTime()); // Mon 30 Nov
  assert.equal(s.month, new Date(2026, 11, 1).getTime());
  assert.equal(s.last5h, now - 5 * 3_600_000);
});

function tmpProjects() {
  const root = mkdtempSync(join(tmpdir(), 'ledger-'));
  mkdirSync(join(root, 'proj', 'sess', 'subagents'), { recursive: true });
  return root;
}

test('ledger dedupes by message id (last write wins) and splits org vs claude', async () => {
  const root = tmpProjects();
  const now = new Date(2026, 11, 3, 15, 0).getTime();
  const iso = (t) => new Date(t).toISOString();
  const f = join(root, 'proj', 'a.jsonl');
  writeFileSync(f,
    line('m1', 'qwen3', iso(now - 1000), U(0, 0), { alias: 'Opus/qwen3' }) +
    line('m1', 'qwen3', iso(now - 1000), U(28000, 85), { alias: 'Opus/qwen3' }) +
    line('c1', 'claude-opus-5-5', iso(now - 2000), U(2, 1000, 500, 300)) +
    '{"type":"user"}\n');
  writeFileSync(join(root, 'proj', 'sess', 'subagents', 'agent.jsonl'),
    line('m2', 'GLM', iso(now - 2 * 86_400_000), U(1000, 10), { alias: 'Haiku/GLM' })); // Tue 1 Dec

  const ledger = new TranscriptLedger({ root, clock: () => now });
  assert.equal(await ledger.scan(), true);
  const s = ledger.summary(now);
  assert.equal(s.org.today.total, 28085);
  assert.equal(s.org.today.input, 28000);
  assert.equal(s.org.today.output, 85);
  assert.equal(s.org.today.requests, 1);
  assert.equal(s.org.month.total, 29095);
  assert.equal(s.org.week.total, 29095);
  assert.equal(s.claude.today.total, 1802);
  assert.equal(s.claude.today.cacheRead, 500);
  assert.deepEqual(s.org.byModel.map((m) => [m.label, m.total]), [['Opus/qwen3', 28085], ['Haiku/GLM', 1010]]);
});

test('ledger reads only appended bytes and holds back a partial last line', async () => {
  const root = tmpProjects();
  const now = new Date(2026, 11, 3, 15, 0).getTime();
  const iso = new Date(now - 1000).toISOString();
  const f = join(root, 'proj', 'b.jsonl');
  const full = line('m1', 'qwen3', iso, U(10, 5));
  writeFileSync(f, full.slice(0, 40));
  const ledger = new TranscriptLedger({ root, clock: () => now });
  await ledger.scan();
  assert.equal(ledger.summary(now).org.today.total, 0);
  appendFileSync(f, full.slice(40));
  assert.equal(await ledger.scan(), true);
  assert.equal(ledger.summary(now).org.today.total, 15);
  assert.equal(await ledger.scan(), false);
  appendFileSync(f, line('m2', 'qwen3', iso, U(1, 1)));
  await ledger.scan();
  assert.equal(ledger.summary(now).org.today.total, 17);
});

test('ledger skips files untouched since before the earliest period', async () => {
  const root = tmpProjects();
  const now = new Date(2026, 11, 3, 15, 0).getTime();
  const f = join(root, 'proj', 'old.jsonl');
  writeFileSync(f, line('old', 'qwen3', '2026-10-01T00:00:00Z', U(5, 5)));
  const { utimesSync } = await import('node:fs');
  const t = new Date(2026, 9, 1);
  utimesSync(f, t, t);
  const ledger = new TranscriptLedger({ root, clock: () => now });
  await ledger.scan();
  assert.equal(ledger.summary(now).org.month.total, 0);
});

test('orgTotalSince sums org tokens from any start, and the last 24 h is kept even on the 1st of a Monday', async () => {
  const root = tmpProjects();
  const now = new Date(2027, 1, 1, 10, 0).getTime(); // Mon 1 Feb 2027 10:00: week and month both start at 00:00
  const iso = (t) => new Date(t).toISOString();
  const f = join(root, 'proj', 'c.jsonl');
  writeFileSync(f,
    line('y1', 'qwen3', iso(new Date(2027, 0, 31, 12, 0).getTime()), U(100, 0)) + // Sun 12:00, before a 12:04 start
    line('y2', 'qwen3', iso(new Date(2027, 0, 31, 13, 0).getTime()), U(200, 0)) + // Sun 13:00
    line('t1', 'qwen3', iso(now - 1000), U(40, 2)) +
    line('c1', 'claude-opus-5-5', iso(now - 1000), U(9, 9)));
  const { utimesSync } = await import('node:fs');
  utimesSync(f, new Date(now), new Date(now)); // the ledger skips files older than its earliest period
  const ledger = new TranscriptLedger({ root, clock: () => now });
  await ledger.scan();
  assert.equal(ledger.orgTotalSince(new Date(2027, 0, 31, 12, 4).getTime(), now), 242);
  assert.equal(ledger.orgTotalSince(new Date(2027, 1, 1).getTime(), now), 42);
});

test('missing root is not an error', async () => {
  const ledger = new TranscriptLedger({ root: join(tmpdir(), 'nope-' + Date.now()) });
  assert.equal(await ledger.scan(), false);
  assert.equal(ledger.summary().org.today.total, 0);
});
