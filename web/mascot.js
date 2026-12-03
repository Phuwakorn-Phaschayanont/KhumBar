// The pixel mascot: picks a mood from the monitor state and adds small,
// random signs of life (blinks, glances) plus reactions to taps and events.
//
// Moods (data-mood):  idle | working | waiting | sleeping | worried | offline
// Reactions (data-react, one-shot): heart | wave | done | wake

const SLEEP_AFTER_MS = 3 * 60_000;
const REACT_MS = 1300;

const LABELS = {
  idle: 'Mascot is relaxing',
  working: 'Mascot is working with Claude',
  waiting: 'Mascot is waiting for you',
  sleeping: 'Mascot is asleep',
  worried: 'Mascot is worried: a usage limit is almost full',
  offline: 'Mascot cannot reach the monitor',
};

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const rand = (min, max) => min + Math.random() * (max - min);

export function pickMood({ connected, activity, windows = [], lastActiveAt, now = Date.now() }) {
  if (!connected) return 'offline';
  if (activity?.state === 'working') return 'working';
  if (activity?.state === 'waiting') return 'waiting';
  if (windows.some((w) => w.level === 'critical' && !w.rolledOver)) return 'worried';
  if (now - lastActiveAt > SLEEP_AFTER_MS) return 'sleeping';
  return 'idle';
}

export function createMascot(el) {
  let mood = el.dataset.mood || 'idle';
  let lastActiveAt = Date.now();
  let reactTimer = null;
  let tapCount = 0;

  function label() {
    el.setAttribute('aria-label', `${LABELS[mood] ?? 'Mascot'}. Tap to say hi`);
  }

  function react(kind) {
    if (reducedMotion() && kind !== 'heart') return;
    clearTimeout(reactTimer);
    delete el.dataset.react;
    void el.offsetWidth; // restart the animation if the same reaction repeats
    el.dataset.react = kind;
    reactTimer = setTimeout(() => delete el.dataset.react, REACT_MS);
  }

  function setMood(next) {
    if (next === mood) return;
    const prev = mood;
    mood = next;
    el.dataset.mood = next;
    label();
    if (prev === 'working' && (next === 'idle' || next === 'sleeping')) react('done');
  }

  // Blink every few seconds; sometimes glance left or right while idle.
  function scheduleBlink() {
    setTimeout(() => {
      if (!reducedMotion() && mood !== 'sleeping' && mood !== 'offline') {
        el.classList.add('is-blinking');
        setTimeout(() => el.classList.remove('is-blinking'), 140);
        if (Math.random() < 0.25) setTimeout(() => {
          el.classList.add('is-blinking');
          setTimeout(() => el.classList.remove('is-blinking'), 120);
        }, 260);
      }
      scheduleBlink();
    }, rand(2500, 6000));
  }

  function scheduleGlance() {
    setTimeout(() => {
      if (!reducedMotion() && mood === 'idle' && !el.dataset.react) {
        const side = Math.random() < 0.5 ? 'look-left' : 'look-right';
        el.classList.add(side);
        setTimeout(() => el.classList.remove(side), rand(900, 1600));
      }
      scheduleGlance();
    }, rand(5000, 11000));
  }

  el.addEventListener('click', () => {
    lastActiveAt = Date.now();
    if (mood === 'sleeping') {
      setMood('idle');
      react('wake');
      return;
    }
    // Alternate so repeated taps feel playful rather than identical.
    tapCount++;
    react(tapCount % 3 === 2 ? 'wave' : 'heart');
  });

  label();
  scheduleBlink();
  scheduleGlance();

  return {
    update({ connected, snapshot }) {
      const activity = snapshot?.activity;
      if (activity && (activity.state === 'working' || activity.state === 'waiting')) lastActiveAt = Date.now();
      const windows = [...(snapshot?.windows ?? []), ...(snapshot?.org?.quota?.windows ?? [])];
      setMood(pickMood({ connected, activity, windows, lastActiveAt }));
    },
    react,
  };
}
