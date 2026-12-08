// Claude Monitor bridge: polls usage, collects hook/statusline events from
// local Claude Code sessions, and serves the dashboard + JSON + SSE.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { readCredentials, claudeConfigDir } from './credentials.js';
import { UsagePoller } from './usage.js';
import { ActivityTracker } from './activity.js';
import { AlertTracker } from './alerts.js';
import { Weather } from './weather.js';
import { Monitor } from './state.js';
import { demoFetch, demoCredentials, demoQuotaFetch, demoVirtualKey, demoLedger } from './demo.js';
import { TranscriptLedger, orgMatcher } from './transcripts.js';
import { BifrostPoller, checkHealth } from './bifrost.js';
import { findVirtualKey } from './orgKey.js';
import { loadUsageCache, saveUsageCache } from './usageCache.js';

const config = loadConfig();
const pollMs = config.pollSeconds * 1000;
const WEB_DIR = fileURLToPath(new URL('../web/', import.meta.url));
// The usage API rate-limits per token (Claude Code shares it), so turn-end
// refreshes are spaced out.
const MIN_POLL_GAP = 60_000;
const REFRESH_DEBOUNCE = 5_000;

const demo = Boolean(process.env.MONITOR_DEMO) || process.argv.includes('--demo');
const org = config.org;
const orgPollMs = org.pollSeconds * 1000;
const ledger = !org.enabled ? null : demo
  ? demoLedger
  : new TranscriptLedger({ root: join(claudeConfigDir(), 'projects'), isOrg: orgMatcher(org.modelPattern) });

const monitor = new Monitor({
  activity: new ActivityTracker(),
  alerts: new AlertTracker({ thresholds: config.alertThresholds }),
  thresholds: config.alertThresholds,
  pollMs,
  ledger,
  orgEnabled: org.enabled,
  orgPollMs,
  orgDailyTokenLimit: Number(org.dailyTokenLimit) > 0 ? Number(org.dailyTokenLimit) : null,
  orgDailyResetMinutes: org.dailyResetMinutes,
});
const poller = demo
  ? new UsagePoller({ fetchFn: demoFetch, readCredentials: demoCredentials, pollMs })
  : new UsagePoller({ readCredentials, pollMs });
if (demo) console.log('[demo] serving synthetic usage data; your login is not read.');
const weather = config.weather ? new Weather(config.location) : null;

// ---- usage poll loop -------------------------------------------------------
let pollTimer = null;
let polling = false;
let lastPollAt = 0;

async function pollNow() {
  if (polling) return;
  polling = true;
  clearTimeout(pollTimer);
  lastPollAt = Date.now();
  let result;
  try {
    result = await poller.poll();
  } catch (err) {
    result = { ok: false, error: 'internal', at: Date.now() };
    console.error('[usage] poll crashed:', err.message);
  }
  polling = false;
  const delay = poller.nextDelay();
  monitor.onUsageResult(result, Date.now() + delay);
  if (result.ok && !demo) {
    saveUsageCache({ at: result.at, windows: result.windows, extra: result.extra })
      .catch((err) => console.warn('[usage] could not save cache:', err.message));
  }
  if (!result.ok) console.warn(`[usage] ${result.error}; retry in ${Math.round(delay / 1000)}s`);
  pollTimer = setTimeout(pollNow, delay);
}

let refreshTimer = null;
function refreshSoon() {
  clearTimeout(refreshTimer);
  const wait = Math.max(REFRESH_DEBOUNCE, MIN_POLL_GAP - (Date.now() - lastPollAt));
  // Never pull a scheduled backoff forward.
  if (poller.nextDelay() > pollMs) return;
  refreshTimer = setTimeout(pollNow, wait);
}

// ---- org LLM gateway ---------------------------------------------------------
const bifrost = !org.enabled ? null : new BifrostPoller({
  baseUrl: org.baseUrl,
  pollMs: orgPollMs,
  fetchFn: demo ? demoQuotaFetch : fetch,
  readKey: demo ? demoVirtualKey : () => findVirtualKey({ baseUrl: org.baseUrl, settingsFile: org.settingsFile }),
});

async function pollOrg() {
  let result;
  try {
    result = await bifrost.poll();
  } catch (err) {
    result = { ok: false, error: 'internal', at: Date.now() };
    console.error('[org] poll crashed:', err.message);
  }
  if (!result.ok) console.warn(`[org] quota: ${result.error}`);
  monitor.onOrgQuota(result);
  setTimeout(pollOrg, bifrost.nextDelay());
}

async function pollOrgHealth() {
  const g = demo ? { online: true, version: 'v1.6.1', checkedAt: Date.now() } : await checkHealth(org.baseUrl);
  monitor.setOrgGateway(g);
}

let scanning = null;
function scanLedger() {
  scanning ??= ledger.scan()
    .then((changed) => changed && monitor.onLedgerChanged())
    .catch((err) => console.error('[org] transcript scan failed:', err.message))
    .finally(() => { scanning = null; });
  return scanning;
}

async function refreshWeather() {
  if (weather) monitor.setWeather(await weather.get());
}

// ---- SSE -------------------------------------------------------------------
const clients = new Set();
function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(payload);
}
let broadcastQueued = false;
monitor.on('change', () => {
  if (broadcastQueued) return;
  broadcastQueued = true;
  setImmediate(() => {
    broadcastQueued = false;
    broadcast('state', monitor.snapshot());
  });
});
monitor.on('alert', (a) => {
  broadcast('alert', a);
  const what = a.kind === 'pace' ? `on pace for ${Math.round(a.projected)}%` : `passed ${a.threshold}%`;
  console.log(`[alert] ${a.label} ${what}`);
});

// ---- HTTP ------------------------------------------------------------------
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const isLoopback = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('too_large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function serveStatic(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
  const full = normalize(join(WEB_DIR, rel));
  if (!full.startsWith(WEB_DIR.endsWith(sep) ? WEB_DIR : WEB_DIR + sep)) return sendJson(res, 403, { error: 'forbidden' });
  try {
    const data = await readFile(full);
    res.writeHead(200, { 'Content-Type': TYPES[extname(full)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch {
    sendJson(res, 404, { error: 'not_found' });
  }
}

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && pathname === '/api/state') return sendJson(res, 200, monitor.snapshot());

    if (req.method === 'GET' && pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`retry: 3000\nevent: state\ndata: ${JSON.stringify(monitor.snapshot())}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }

    if (req.method === 'POST' && (pathname === '/hook' || pathname === '/statusline')) {
      if (!isLoopback(req)) return sendJson(res, 403, { error: 'local_only' });
      const body = JSON.parse((await readBody(req)) || '{}');
      if (pathname === '/hook') {
        if (monitor.onHook(body)) {
          refreshSoon();
          if (ledger) setTimeout(scanLedger, 1500);
        }
      } else {
        monitor.onStatusline(body.rate_limits ?? body);
      }
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && pathname === '/api/refresh') {
      if (!isLoopback(req)) return sendJson(res, 403, { error: 'local_only' });
      refreshSoon();
      return sendJson(res, 202, { ok: true });
    }

    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(res, pathname);
    sendJson(res, 405, { error: 'method_not_allowed' });
  } catch (err) {
    sendJson(res, 400, { error: err.message === 'too_large' ? 'too_large' : 'bad_request' });
  }
});

server.listen(config.port, config.host, () => {
  console.log(`Claude Monitor on http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`);
  if (config.host === '0.0.0.0') console.log('Listening on all interfaces (LAN). Hook endpoints still accept localhost only.');
});

// Start from the last saved reading; only call the API right away if it is old,
// so restarting the monitor does not add to the usage API's rate limit.
const cached = demo ? null : await loadUsageCache();
if (cached) {
  monitor.restoreUsage(cached);
  const age = Date.now() - cached.at;
  const wait = Math.max(0, pollMs - age);
  if (wait > 0) console.log(`[usage] showing saved reading from ${Math.round(age / 1000)}s ago; next poll in ${Math.round(wait / 1000)}s`);
  lastPollAt = cached.at;
  pollTimer = setTimeout(pollNow, wait);
} else {
  pollNow();
}
refreshWeather();
if (org.enabled) {
  pollOrg();
  pollOrgHealth();
  setInterval(pollOrgHealth, 60_000).unref();
  scanLedger();
  setInterval(scanLedger, 10_000).unref();
}
setInterval(refreshWeather, 15 * 60_000).unref();
// Heartbeat: keeps SSE alive and lets activity time out / windows roll over on screen.
setInterval(() => broadcast('state', monitor.snapshot()), 30_000).unref();

function shutdown() {
  for (const res of clients) res.end();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
