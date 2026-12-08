# Claude Monitor (KhumBar)

A live display of your Claude usage limits: the 5-hour session window, the weekly window, any per-model weekly limits, a countdown to each reset, and a pace forecast. It also shows what your local Claude Code sessions are doing right now.

A second page, **Org LLM**, covers Claude Code sessions that run through your organisation's LLM gateway (Bifrost). It shows how many tokens you used and any budget or rate limit on your virtual key.

Limits belong to your account, so the numbers count Claude Code on this machine **and** Claude Code on the web (and claude.ai chat).

```
Claude Code (local) --hooks/statusline--> bridge (Node, this repo) <--poll-- api.anthropic.com/api/oauth/usage
                                             |
                                    /api/state + /events (SSE)
                                             |
                       browser dashboard (now)   ESP32 panel (later)
```

## Quick start

Requires Node 20 or newer. There are no dependencies to install.

```bash
npm test            # unit tests
npm run demo        # dashboard with synthetic data, does not read your login
npm start           # real data from your Claude Code login
npm run setup       # add hooks + statusLine to ~/.claude/settings.json (backs it up first)
npm run unsetup     # remove them again
npm run probe       # print the raw usage API response (token is never printed)
npm run probe:org   # print your Bifrost key's quota response (key is never printed)
```

Open http://127.0.0.1:4545. The bell button turns on browser notifications for limit alerts.

## What it shows

| On screen | Source |
|---|---|
| Current / Weekly / Sonnet / Opus / Design cards | `five_hour`, `seven_day`, `seven_day_*` from the usage API |
| Solid bar | used so far |
| Faded bar and `> 44%` | forecast at reset: `used x window / elapsed` (shown once 15 min of a 5h window, or 6 h of a weekly window, has passed) |
| Resets in 2h 56m at 19:20 | `resets_at`, counted down every second in the browser |
| Near limit / Almost full | 80% / 95% (`alertThresholds`), plus a one-time alert when the forecast passes 100% |
| Whispering... / Waiting for you / Idle | Claude Code hooks from local sessions |
| Sunrise, sunset, temperature | Open-Meteo for `location` in config |
| Battery | the viewing device's battery, where the browser exposes it |

## Where the data comes from

1. **Usage API (primary).** `GET https://api.anthropic.com/api/oauth/usage` with the OAuth token Claude Code keeps in `~/.claude/.credentials.json`. It is polled every `pollSeconds` (min 30) and again a few seconds after each Claude Code turn ends. A 429 response backs off up to 10 minutes. This endpoint is undocumented and may change. The endpoint is rate-limited per login, and Claude Code uses the same login. The monitor therefore spaces turn-end refreshes at least 60 s apart. It saves the last good reading to `data/usage-cache.json` (percentages and reset times only, never the token). After a restart it shows the saved numbers as stale, and it waits for the normal poll interval before calling the API again.
2. **statusLine `rate_limits` (fallback).** This is documented. `hooks/statusline.js` prints `Opus · 5h 22% ↻49m · 7d 44%` in Claude Code and forwards the numbers. It only updates while a local session is active. The newest sample for each window wins.
3. **Hooks.** `hooks/monitor-hook.js` forwards SessionStart, UserPromptSubmit, PreToolUse, Notification, Stop, SubagentStop and SessionEnd. It has a 500 ms timeout and always exits 0, so a stopped monitor never slows Claude Code down.

**The monitor never refreshes your token.** Refresh tokens rotate, so a second process refreshing them would sign Claude Code out. If the token expires while Claude Code is closed, the dashboard marks the data as stale ("Login expired. Open Claude Code to renew it.") until Claude Code renews it. Countdowns keep running in the meantime.

**Cloud sessions:** their usage appears in the limits. Their live activity (the "Whispering..." line) does not, because cloud sessions cannot reach this machine's hooks.

## Org LLM page (Bifrost gateway)

Projects that set `ANTHROPIC_BASE_URL` to the org gateway (for example `http://10.2.1.6:18082/anthropic`) bypass your Claude subscription, so the Claude page cannot see them. The Org LLM page uses two sources.

| On screen | Source |
|---|---|
| `2.85M tokens today`, 5 h / Week / Month | Counted from Claude Code transcripts on this computer (`~/.claude/projects/**/*.jsonl`). Covers every model that does not start with `claude-` (`org.modelPattern`). Messages are de-duplicated by id. Needs no key. |
| Budget / Tokens / Requests cards | `GET /api/governance/virtual-keys/quota` on the gateway, authenticated with your own virtual key (`x-bf-vk`). Only limits greater than 0 get a card. The one closest to full is shown on the 480 panel. |
| `~` before a reset time | Bifrost does not say whether a window is calendar-aligned, so the reset is estimated as `last_reset + reset_duration`. |
| Top models | Gateway `per_model_usage`, which covers every client using your key, when present. Otherwise this computer's transcripts for the month. |
| Gateway v1.6.1 dot | `GET /health` and `/api/version`. These need no key. |

**Where the key comes from:** env `BIFROST_VK`, otherwise `org.settingsFile`, otherwise the first `~/<project>/.claude/settings*.json` whose `env.ANTHROPIC_BASE_URL` starts with `org.baseUrl`. The monitor reads its `ANTHROPIC_AUTH_TOKEN` (or `ANTHROPIC_API_KEY`) fresh on each poll. The key is never stored, logged, or sent to the browser. It goes only to `org.baseUrl`.

**Your own daily limit:** if your key has no limit on the gateway, set `org.dailyTokenLimit` (for example `8000000`) to get a `This PC / 1d` card. It compares this PC's transcript count since the last reset with your number. The day starts at `org.dailyResetAt`, local `HH:MM` (default `00:00`), so `"12:04"` counts from 12:04 yesterday until 12:04 today. It also triggers the usual 80% and 95% alerts. The gateway does not enforce it.

**Limits of the transcript count:** it only sees Claude Code on this computer. Gateway numbers include every client and machine that uses your key.

## Configuration

Copy `config.example.json` to `config.json`:

```json
{
  "host": "127.0.0.1",
  "port": 4545,
  "pollSeconds": 60,
  "alertThresholds": [80, 95],
  "location": { "latitude": 13.7563, "longitude": 100.5018 },
  "weather": true,
  "org": {
    "enabled": true,
    "baseUrl": "http://10.2.1.6:18082",
    "pollSeconds": 60,
    "modelPattern": "^(?!claude-|<synthetic>)",
    "settingsFile": null,
    "dailyTokenLimit": null,
    "dailyResetAt": "00:00"
  }
}
```

To view the dashboard on a tablet or phone, or to feed an ESP32, set `"host": "0.0.0.0"` and open `http://<pc-ip>:4545`. The hook endpoints (`/hook`, `/statusline`, `/api/refresh`) still accept localhost only.

## Run at login (Windows)

```powershell
$action  = New-ScheduledTaskAction -Execute "node.exe" -Argument "src\server.js" -WorkingDirectory "C:\Users\User\KhumBar"
$trigger = New-ScheduledTaskTrigger -AtLogOn
Register-ScheduledTask -TaskName "Claude Monitor" -Action $action -Trigger $trigger -Settings (New-ScheduledTaskSettingsSet -ExecutionTimeLimit 0)
```

## `/api/state` contract (for the ESP32 firmware)

`GET /api/state` returns one snapshot. `GET /events` streams the same object as SSE `state` events, plus `alert` events.

```jsonc
{
  "v": 1,
  "now": 1778750640000,                 // server epoch ms; use it to correct the device clock
  "windows": [
    {
      "key": "five_hour", "label": "Current",
      "utilization": 18.0,              // percent, can exceed 100
      "projected": 43.6,                // percent at reset, or null
      "resetsAt": 1778761200000,        // epoch ms, or null
      "windowMs": 18000000,
      "level": "ok",                    // ok | warn | critical
      "rolledOver": true,               // present only after resetsAt passed, before the next poll
      "source": "api",                  // api | statusline
      "fetchedAt": 1778750640000
    }
  ],
  "extra": null,                        // { utilization, usedCredits, monthlyLimit } when extra usage is on
  "status": { "ok": true, "error": null, "stale": false, "updatedAt": 1778750640000, "nextPollAt": 1778750700000 },
  "activity": { "state": "working", "verb": "Whispering", "tool": "Bash", "sessions": 1, "working": 1, "waiting": 0 },
  "weather": { "temperature": 21.6, "unit": "°C", "sunrise": "06:59", "sunset": "21:23" },
  "alerts": [ { "kind": "threshold", "key": "five_hour", "label": "Current", "threshold": 80, "utilization": 81, "at": 0 } ],
  "thresholds": [80, 95],
  "org": {                              // null when org.enabled is false
    "gateway": { "online": true, "version": "v1.6.1", "checkedAt": 0 },
    "quota": {
      "ok": true, "error": null,        // no_key | unauthorized | key_expired | not_supported | network | ...
      "stale": false, "lastSuccessAt": 0,
      "name": "dev-user", "isActive": true,
      "windows": [                      // same shape as Claude windows, plus:
        { "key": "org_rl_tokens_rl-1", "label": "Tokens / 1h", "kind": "tokens", "unit": "tokens",
          "used": 250000, "limit": 1000000, "utilization": 25, "resetsAt": 0, "approxReset": true, "level": "ok" }
      ],
      "perModel": [ { "model": "qwen3-coder-next-nvfp4-gb10", "tokens": 2400000, "requests": 120, "cost": 0.9 } ],
      "perModelPeriod": "1d",
      "spend": { "amount": 1.2, "period": "1d" }
    },
    "local": {                          // transcripts on this computer
      "org":    { "today": { "total": 0, "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "requests": 0 },
                  "last5h": {}, "week": {}, "month": {}, "byModel": [ { "label": "Opus/qwen3-...", "total": 0 } ] },
      "claude": { "today": {}, "last5h": {}, "week": {}, "month": {}, "byModel": [] },
      "updatedAt": 0
    }
  }
}
```

`status.error` is one of `token_expired`, `unauthorized`, `no_credentials_file`, `no_oauth_token`, `rate_limited`, `network`, `http_<code>`, `bad_json`, or `null`.

An ESP32 can poll `/api/state` every 15 to 30 s and count down locally from `resetsAt`. It never needs your token.

## Layout

```
src/        server, usage poller + normaliser, forecast, activity, alerts, weather, config, demo,
            transcripts (token ledger), bifrost (gateway quota), orgKey (virtual key lookup)
hooks/      monitor-hook.js (hooks), statusline.js (statusLine)
scripts/    setup.js (install/uninstall), probe-usage.js, probe-bifrost.js
web/        index.html, styles.css, app.js, mascot.svg
test/       node:test suites + fixtures
```
