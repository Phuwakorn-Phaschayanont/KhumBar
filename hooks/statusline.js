#!/usr/bin/env node
// Claude Code statusLine command: prints a compact usage line and forwards the
// documented `rate_limits` field to the local monitor as a secondary source.
const PORT = process.env.CLAUDE_MONITOR_PORT || 4545;

function fmtLeft(ms) {
  if (!(ms > 0)) return '';
  const m = Math.floor(ms / 60_000);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  if (d) return `${d}d${h}h`;
  return h ? `${h}h${String(m % 60).padStart(2, '0')}m` : `${m}m`;
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', async () => {
  let data = {};
  try {
    data = JSON.parse(input || '{}');
  } catch {
    // fall through with empty data
  }
  const rl = data.rate_limits;
  const parts = [];
  if (data.model?.display_name) parts.push(data.model.display_name);
  const five = rl?.five_hour;
  const week = rl?.seven_day;
  if (five?.used_percentage != null) {
    const left = fmtLeft(five.resets_at * 1000 - Date.now());
    parts.push(`5h ${Math.round(five.used_percentage)}%${left ? ` ↻${left}` : ''}`);
  }
  if (week?.used_percentage != null) parts.push(`7d ${Math.round(week.used_percentage)}%`);
  process.stdout.write(parts.join(' · ') || 'Claude');

  if (rl) {
    try {
      await fetch(`http://127.0.0.1:${PORT}/statusline`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rate_limits: rl }),
        signal: AbortSignal.timeout(400),
      });
    } catch {
      // Monitor not running: the status line still prints.
    }
  }
  process.exit(0);
});
