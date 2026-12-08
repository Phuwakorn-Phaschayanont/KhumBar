import { readFileSync } from 'node:fs';

export const DEFAULTS = {
  host: '127.0.0.1',
  port: 4545,
  pollSeconds: 60,
  alertThresholds: [80, 95],
  // Used only for sunrise/sunset and temperature (Open-Meteo). Default: Bangkok.
  location: { latitude: 13.7563, longitude: 100.5018 },
  weather: true,
  // Org LLM gateway (Bifrost). The virtual key is read from the Claude Code
  // settings that already hold it (or env BIFROST_VK); it is never stored here.
  org: {
    enabled: true,
    baseUrl: 'http://10.2.1.6:18082',
    pollSeconds: 60,
    modelPattern: '^(?!claude-|<synthetic>)',
    settingsFile: null,
    // Optional token limit per day, counted from this PC's transcripts. The
    // day starts at dailyResetAt, local "HH:MM". Shown as a card; the gateway
    // does not enforce it.
    dailyTokenLimit: null,
    dailyResetAt: '00:00',
  },
};

/** "HH:MM" (24 h) to minutes after midnight, or null when malformed. */
export function parseTimeOfDay(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s ?? '').trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function loadConfig(path = new URL('../config.json', import.meta.url)) {
  let user = {};
  try {
    user = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn('[config] ignoring config.json:', err.message);
  }
  const cfg = {
    ...DEFAULTS,
    ...user,
    location: { ...DEFAULTS.location, ...(user.location ?? {}) },
    org: { ...DEFAULTS.org, ...(user.org ?? {}) },
  };
  cfg.org.pollSeconds = Math.max(30, Number(cfg.org.pollSeconds) || DEFAULTS.org.pollSeconds);
  cfg.org.dailyResetMinutes = parseTimeOfDay(cfg.org.dailyResetAt);
  if (cfg.org.dailyResetMinutes == null) {
    console.warn(`[config] org.dailyResetAt "${cfg.org.dailyResetAt}" is not HH:MM; using 00:00`);
    cfg.org.dailyResetMinutes = 0;
  }
  if (process.env.PORT) cfg.port = Number(process.env.PORT);
  if (process.env.HOST) cfg.host = process.env.HOST;
  cfg.pollSeconds = Math.max(30, Number(cfg.pollSeconds) || DEFAULTS.pollSeconds);
  return cfg;
}
