// Counts tokens from Claude Code's own transcripts (~/.claude/projects/**/*.jsonl).
// Works for any backend, including an org gateway that exposes no usage API.
// Each assistant message can be written several times while it streams (the
// first copy often has zero usage), so records are de-duplicated by message id
// with the last copy winning.
import { open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

const HOUR = 3_600_000;
const CHUNK = 4 * 1024 * 1024;

export function orgMatcher(pattern = '^(?!claude-|<synthetic>)') {
  const re = new RegExp(pattern);
  return (model) => re.test(model);
}

export function parseLine(raw) {
  if (!raw.includes('"type":"assistant"') || !raw.includes('"usage"')) return null;
  let j;
  try {
    j = JSON.parse(raw);
  } catch {
    return null;
  }
  const m = j?.message;
  if (j.type !== 'assistant' || !m?.id || !m.usage || !m.model || m.model === '<synthetic>') return null;
  const u = m.usage;
  return {
    id: m.id,
    ts: Date.parse(j.timestamp),
    model: m.model,
    alias: j.requestedModel || m.model,
    input: u.input_tokens || 0,
    output: u.output_tokens || 0,
    cacheRead: u.cache_read_input_tokens || 0,
    cacheWrite: u.cache_creation_input_tokens || 0,
  };
}

/** Local-time period boundaries. Weeks start on Monday. */
export function periodStarts(now = Date.now()) {
  const d = new Date(now);
  const today = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dow = (d.getDay() + 6) % 7; // Monday = 0
  const week = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dow).getTime();
  const month = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  return { today, last5h: now - 5 * HOUR, week, month };
}

const emptyBucket = () => ({ total: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0 });

function add(bucket, r) {
  bucket.input += r.input;
  bucket.output += r.output;
  bucket.cacheRead += r.cacheRead;
  bucket.cacheWrite += r.cacheWrite;
  bucket.total += r.input + r.output + r.cacheRead + r.cacheWrite;
  bucket.requests += 1;
}

async function listJsonl(dir, out = []) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) await listJsonl(p, out);
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

export class TranscriptLedger {
  constructor({ root, isOrg = orgMatcher(), clock = Date.now }) {
    this.root = root;
    this.isOrg = isOrg;
    this.clock = clock;
    this.files = new Map(); // path -> { offset, carry }
    this.records = new Map(); // message id -> record
    this.updatedAt = null;
  }

  #earliest(now) {
    const s = periodStarts(now);
    // The last 24 h is kept for a daily window that starts at any time of day.
    return Math.min(s.week, s.month, now - 24 * HOUR);
  }

  /** Org tokens (all kinds) from start to now, for a window with its own start. */
  orgTotalSince(start, now = this.clock()) {
    let total = 0;
    for (const r of this.records.values()) {
      if (r.ts >= start && r.ts <= now + 60_000 && this.isOrg(r.model)) {
        total += r.input + r.output + r.cacheRead + r.cacheWrite;
      }
    }
    return total;
  }

  /** @returns {Promise<boolean>} whether any record changed. */
  async scan() {
    const now = this.clock();
    const earliest = this.#earliest(now);
    let changed = false;
    for (const path of await listJsonl(this.root)) {
      let st;
      try {
        st = await stat(path);
      } catch {
        continue;
      }
      let f = this.files.get(path);
      if (!f) {
        if (st.mtimeMs < earliest) continue;
        f = { offset: 0, carry: '' };
        this.files.set(path, f);
      }
      if (st.size < f.offset) Object.assign(f, { offset: 0, carry: '' }); // truncated or replaced
      if (st.size === f.offset) continue;
      if (await this.#readFrom(path, f, st.size)) changed = true;
    }
    if (this.#prune(earliest)) changed = true;
    if (changed) this.updatedAt = now;
    return changed;
  }

  async #readFrom(path, f, size) {
    let changed = false;
    let fh;
    try {
      fh = await open(path, 'r');
      const buf = Buffer.alloc(Math.min(CHUNK, size - f.offset));
      while (f.offset < size) {
        const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, size - f.offset), f.offset);
        if (!bytesRead) break;
        f.offset += bytesRead;
        const text = f.carry + buf.toString('utf8', 0, bytesRead);
        const lines = text.split('\n');
        f.carry = lines.pop(); // incomplete last line, finished by a later read
        for (const l of lines) {
          const r = parseLine(l);
          if (r && Number.isFinite(r.ts)) {
            this.records.set(r.id, r);
            changed = true;
          }
        }
      }
    } catch {
      // File vanished or is locked; try again next scan.
    } finally {
      await fh?.close();
    }
    return changed;
  }

  #prune(earliest) {
    let removed = false;
    for (const [id, r] of this.records) {
      if (r.ts < earliest) {
        this.records.delete(id);
        removed = true;
      }
    }
    return removed;
  }

  summary(now = this.clock()) {
    const starts = periodStarts(now);
    const make = () => ({ today: emptyBucket(), last5h: emptyBucket(), week: emptyBucket(), month: emptyBucket(), byModel: new Map() });
    const out = { org: make(), claude: make() };
    for (const r of this.records.values()) {
      const side = this.isOrg(r.model) ? out.org : out.claude;
      for (const p of ['today', 'last5h', 'week', 'month']) {
        if (r.ts >= starts[p] && r.ts <= now + 60_000) add(side[p], r);
      }
      if (r.ts >= starts.month) {
        let m = side.byModel.get(r.alias);
        if (!m) side.byModel.set(r.alias, (m = { label: r.alias, model: r.model, ...emptyBucket() }));
        add(m, r);
      }
    }
    for (const side of [out.org, out.claude]) {
      side.byModel = [...side.byModel.values()].sort((a, b) => b.total - a.total);
    }
    return { ...out, updatedAt: this.updatedAt };
  }
}
