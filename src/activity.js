// Tracks local Claude Code sessions from hook events.
const STALE_MS = 30 * 60_000;

// Our own whimsical working verbs for the status line.
export const VERBS = [
  'Whispering', 'Pondering', 'Tinkering', 'Brewing', 'Sketching', 'Untangling',
  'Mulling', 'Weaving', 'Polishing', 'Noodling', 'Conjuring', 'Simmering',
  'Sifting', 'Puzzling', 'Crafting', 'Humming', 'Percolating', 'Kneading',
];

const PRIORITY = { working: 2, waiting: 1, idle: 0 };

export class ActivityTracker {
  constructor({ random = Math.random } = {}) {
    this.random = random;
    this.sessions = new Map();
  }

  #pickVerb() {
    return VERBS[Math.floor(this.random() * VERBS.length) % VERBS.length];
  }

  /** @returns {boolean} true when the event marks the end of a turn (usage likely changed). */
  handle(event, now = Date.now()) {
    const id = event?.session_id;
    if (!id) return false;
    const name = event.hook_event_name;
    if (name === 'SessionEnd') {
      this.sessions.delete(id);
      return true;
    }
    const s = this.sessions.get(id) ?? { id, state: 'idle', verb: null, tool: null, cwd: null, since: now };
    s.lastSeen = now;
    if (event.cwd) s.cwd = event.cwd;

    switch (name) {
      case 'UserPromptSubmit':
        s.state = 'working';
        s.verb = this.#pickVerb();
        s.tool = null;
        s.since = now;
        break;
      case 'PreToolUse':
        if (s.state !== 'working') s.since = now;
        s.state = 'working';
        s.verb ??= this.#pickVerb();
        s.tool = event.tool_name ?? null;
        break;
      case 'PostToolUse':
        s.state = 'working';
        s.verb ??= this.#pickVerb();
        break;
      case 'Notification':
        s.state = 'waiting';
        s.message = event.message ?? null;
        break;
      case 'Stop':
      case 'SubagentStop':
        if (name === 'Stop' || s.state !== 'working') {
          s.state = 'idle';
          s.tool = null;
          s.verb = null;
        }
        break;
      default:
        break;
    }
    this.sessions.set(id, s);
    return name === 'Stop' || name === 'SubagentStop';
  }

  snapshot(now = Date.now()) {
    for (const [id, s] of this.sessions) {
      if (now - s.lastSeen > STALE_MS) this.sessions.delete(id);
    }
    const list = [...this.sessions.values()];
    const lead = list.reduce(
      (best, s) => (!best || PRIORITY[s.state] > PRIORITY[best.state] || (PRIORITY[s.state] === PRIORITY[best.state] && s.lastSeen > best.lastSeen) ? s : best),
      null,
    );
    return {
      state: lead?.state ?? 'idle',
      verb: lead?.state === 'working' ? lead.verb : null,
      tool: lead?.state === 'working' ? lead.tool : null,
      since: lead?.since ?? null,
      sessions: list.length,
      working: list.filter((s) => s.state === 'working').length,
      waiting: list.filter((s) => s.state === 'waiting').length,
    };
  }
}
