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
    baseUrl: 'http://10.2.1.70:8081',
    pollSeconds: 60,
    modelPattern: '^(?!claude-|<synthetic>)',
    settingsFile: null,
  },
};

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
  if (process.env.PORT) cfg.port = Number(process.env.PORT);
  if (process.env.HOST) cfg.host = process.env.HOST;
  cfg.pollSeconds = Math.max(30, Number(cfg.pollSeconds) || DEFAULTS.pollSeconds);
  return cfg;
}
