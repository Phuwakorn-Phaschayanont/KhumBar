// Current temperature plus today's sunrise/sunset from Open-Meteo (no API key).
const CACHE_MS = 15 * 60_000;

export function parseOpenMeteo(body) {
  const hhmm = (s) => (typeof s === 'string' && s.includes('T') ? s.split('T')[1].slice(0, 5) : null);
  return {
    temperature: body?.current?.temperature_2m ?? null,
    unit: body?.current_units?.temperature_2m ?? '°C',
    sunrise: hhmm(body?.daily?.sunrise?.[0]),
    sunset: hhmm(body?.daily?.sunset?.[0]),
  };
}

export class Weather {
  constructor({ latitude, longitude, fetchFn = fetch, clock = Date.now }) {
    this.url =
      `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}` +
      '&current=temperature_2m&daily=sunrise,sunset&timezone=auto&forecast_days=1';
    this.fetchFn = fetchFn;
    this.clock = clock;
    this.value = null;
    this.fetchedAt = 0;
  }

  async get() {
    if (this.value && this.clock() - this.fetchedAt < CACHE_MS) return this.value;
    try {
      const res = await this.fetchFn(this.url, { signal: AbortSignal.timeout(10_000) });
      if (res.ok) {
        this.value = parseOpenMeteo(await res.json());
        this.fetchedAt = this.clock();
      }
    } catch {
      // Keep the last good value; weather is decorative.
    }
    return this.value;
  }
}
