#!/usr/bin/env node
// Claude Code hook: forwards the hook event JSON (stdin) to the local monitor.
// Must never slow down or break Claude Code: short timeout, always exit 0, no output.
const PORT = process.env.CLAUDE_MONITOR_PORT || 4545;

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', async () => {
  try {
    const event = JSON.parse(input || '{}');
    // Keep the payload small: only what the monitor uses.
    const slim = {
      hook_event_name: event.hook_event_name,
      session_id: event.session_id,
      cwd: event.cwd,
      tool_name: event.tool_name,
      message: event.message,
      source: event.source,
    };
    await fetch(`http://127.0.0.1:${PORT}/hook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(slim),
      signal: AbortSignal.timeout(500),
    });
  } catch {
    // Monitor not running or slow: ignore.
  }
  process.exit(0);
});
