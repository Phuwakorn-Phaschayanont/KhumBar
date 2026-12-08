// Demo data source: lets the dashboard run without touching your login.
// MONITOR_DEMO=1 npm start   (DEMO_FIVE / DEMO_WEEK set the percentages)
import { HOUR, DAY, MINUTE } from './forecast.js';

export function demoUsageBody(now = Date.now(), env = process.env) {
  const iso = (t) => new Date(t).toISOString();
  return {
    five_hour: { utilization: Number(env.DEMO_FIVE ?? 18), resets_at: iso(now + 2 * HOUR + 56 * MINUTE) },
    seven_day: { utilization: Number(env.DEMO_WEEK ?? 43), resets_at: iso(now + 3 * DAY + 17 * HOUR + 40 * MINUTE) },
    seven_day_sonnet: null,
    seven_day_omelette: { utilization: 0, resets_at: iso(now + 3 * DAY + 17 * HOUR + 40 * MINUTE) },
    extra_usage: { is_enabled: false },
  };
}

export const demoFetch = async () => ({
  ok: true,
  status: 200,
  headers: new Headers(),
  json: async () => demoUsageBody(),
});

export const demoCredentials = async () => ({ accessToken: 'demo', expiresAt: null });

// ---- org LLM gateway (Bifrost) demo data --------------------------------------
export function demoQuotaBody(now = Date.now()) {
  const d = new Date(now);
  const dayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const hourStart = Math.floor(now / HOUR) * HOUR;
  const iso = (t) => new Date(t).toISOString();
  return {
    virtual_key_name: 'demo-key',
    is_active: true,
    budgets: [
      {
        id: 'demo-day', max_limit: 5, reset_duration: '1d', last_reset: iso(dayStart), current_usage: 1.2,
        per_model_usage: [
          { model: 'qwen3-coder-next-nvfp4-gb10', total_requests: 120, total_tokens: 2_400_000, total_cost: 0.9 },
          { model: 'nvidia/Gemma-4-31B-IT-NVFP4', total_requests: 30, total_tokens: 410_000, total_cost: 0.2 },
          { model: 'GLM-5.3-Flash-EXL3', total_requests: 12, total_tokens: 95_000, total_cost: 0.1 },
        ],
      },
    ],
    rate_limits: [
      { id: 'demo-rl', token_max_limit: 1_000_000, token_reset_duration: '1h', token_current_usage: 250_000, token_last_reset: iso(hourStart), request_current_usage: 9 },
    ],
    model_configs: [],
  };
}

export const demoQuotaFetch = async () => ({ ok: true, status: 200, headers: new Headers(), json: async () => demoQuotaBody() });
export const demoVirtualKey = async () => ({ key: 'demo', source: 'demo' });

const bucket = (total, output, requests) => ({ total, input: total - output, output, cacheRead: 0, cacheWrite: 0, requests });
export const demoLedger = {
  async scan() { return false; },
  orgTotalSince() { return this.summary().org.today.total; },
  summary() {
    return {
      org: {
        today: bucket(2_854_235, 3_058, 33),
        last5h: bucket(1_204_000, 1_900, 14),
        week: bucket(9_602_961, 67_061, 146),
        month: bucket(9_423_470, 64_148, 139),
        byModel: [
          { label: 'Opus/qwen3-coder-next-nvfp4-gb10', model: 'qwen3-coder-next-nvfp4-gb10', ...bucket(9_217_936, 60_000, 134) },
          { label: 'Sonnet/nvidia/Gemma-4-31B-IT-NVFP4', model: 'nvidia/Gemma-4-31B-IT-NVFP4', ...bucket(120_228, 3_000, 4) },
          { label: 'Haiku61/GLM-5.3-Flash-EXL3', model: 'GLM-5.3-Flash-EXL3', ...bucket(85_306, 1_148, 1) },
        ],
      },
      claude: { today: bucket(14_646_663, 143_837, 98), last5h: bucket(0, 0, 0), week: bucket(0, 0, 0), month: bucket(0, 0, 0), byModel: [] },
      updatedAt: Date.now(),
    };
  },
};
