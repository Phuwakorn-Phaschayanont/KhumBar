// Claude Monitor dashboard. Renders /events snapshots; ticks clocks locally.
import { createMascot } from './mascot.js';

const $ = (sel, root = document) => root.querySelector(sel);
const mascot = createMascot(document.getElementById('mascot'));

const els = {
  time: $('#clock-time'),
  date: $('#clock-date'),
  windows: $('#windows'),
  template: $('#window-card'),
  activity: $('#activity'),
  freshness: $('#freshness'),
  notify: $('#notify'),
  sunrise: $('#meta-sunrise'),
  sunset: $('#meta-sunset'),
  temp: $('#meta-temp'),
  battery: $('#meta-battery'),
  gateway: $('#meta-gateway'),
  tabs: $('#tabs'),
  pages: $('#pages'),
  orgTokens: $('#org-tokens'),
  orgWindows: $('#org-windows'),
  orgModels: $('#org-models'),
  modelsScope: $('[data-models-scope]'),
};

let snapshot = null;
let skew = 0; // server clock minus browser clock
let connected = false;
let activePage = localStorage.getItem('page') === 'org' ? 'org' : 'claude';

const ERRORS = {
  starting: 'Connecting to usage',
  token_expired: 'Login expired. Open Claude Code to renew it.',
  unauthorized: 'Login rejected. Open Claude Code to sign in.',
  no_credentials_file: 'Not signed in to Claude Code.',
  no_oauth_token: 'Not signed in to Claude Code.',
  credentials_unreadable: 'Cannot read the Claude Code login.',
  rate_limited: 'Anthropic is limiting usage requests. Retrying automatically.',
  network: 'Offline. Retrying.',
};

const ORG_ERRORS = {
  starting: 'Checking the gateway quota',
  no_key: 'No Bifrost key found. Set BIFROST_VK or org.settingsFile.',
  unauthorized: 'Bifrost rejected your key.',
  key_expired: 'Your Bifrost key has expired.',
  not_supported: 'This Bifrost has no quota API.',
  network: 'Gateway unreachable. Retrying.',
  rate_limited: 'Gateway busy. Retrying.',
};

// ---- formatting -------------------------------------------------------------
const fmtTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
const fmtDate = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const fmtWeekdayTime = new Intl.DateTimeFormat('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
const fmtShortDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });

function fmtLeft(ms) {
  if (ms <= 0) return 'now';
  const totalMin = Math.ceil(ms / 60_000);
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  if (totalMin > 1) return `${m}m`;
  return `${Math.max(1, Math.ceil(ms / 1000))}s`;
}

function fmtAt(t, now) {
  const d = new Date(t);
  if (new Date(now).toDateString() === d.toDateString()) return fmtTime.format(d);
  return t - now < 6 * 86_400_000 ? fmtWeekdayTime.format(d) : fmtShortDate.format(d);
}

function fmtAgo(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`;
}

function fmtTokens(n) {
  if (n == null) return '0';
  if (n < 1000) return String(Math.round(n));
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)}k`;
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e8 ? 2 : 0)}M`;
  return `${(n / 1e9).toFixed(2)}B`;
}

const fmtUsd = (n) => `$${(n ?? 0).toFixed(n >= 100 ? 0 : 2)}`;

function fmtAmount(w, v) {
  if (w.unit === 'usd') return fmtUsd(v);
  if (w.unit === 'tokens') return fmtTokens(v);
  return Math.round(v).toLocaleString();
}

const now = () => Date.now() + skew;

// ---- pages ------------------------------------------------------------------
function setPage(page, focus = false) {
  activePage = page;
  localStorage.setItem('page', page);
  document.body.dataset.page = page;
  for (const tab of els.tabs.querySelectorAll('[role="tab"]')) {
    const on = tab.dataset.page === page;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    if (on && focus) tab.focus();
  }
  for (const p of els.pages.querySelectorAll('.page')) p.classList.toggle('is-active', p.dataset.page === page);
  tickFreshness();
}

els.tabs.addEventListener('click', (e) => {
  const tab = e.target.closest('[role="tab"]');
  if (tab) setPage(tab.dataset.page);
});
els.tabs.addEventListener('keydown', (e) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  setPage(activePage === 'claude' ? 'org' : 'claude', true);
});

let touchX = null;
els.pages.addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; }, { passive: true });
els.pages.addEventListener('touchend', (e) => {
  if (touchX == null || els.tabs.hidden) return;
  const dx = e.changedTouches[0].clientX - touchX;
  touchX = null;
  if (Math.abs(dx) > 60) setPage(dx < 0 ? 'org' : 'claude');
});

// ---- rendering --------------------------------------------------------------
function renderMeta(weather) {
  const set = (el, value) => {
    el.hidden = value == null;
    if (value != null) $('[data-v]', el).textContent = value;
  };
  set(els.sunrise, weather?.sunrise ?? null);
  set(els.sunset, weather?.sunset ?? null);
  set(els.temp, weather?.temperature != null ? `${weather.temperature.toFixed(1)} ${weather.unit ?? '°C'}` : null);
}

function cardFor(container, key) {
  let card = container.querySelector(`.card[data-key="${CSS.escape(key)}"]`);
  if (!card) {
    card = els.template.content.firstElementChild.cloneNode(true);
    card.dataset.key = key;
    card.dataset.window = '';
  }
  return card;
}

function emptyBox(container, title, reason) {
  container.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'empty';
  const strong = document.createElement('strong');
  strong.textContent = title;
  box.append(strong, reason);
  container.append(box);
}

function renderWindows(container, windows, emptyTitle, emptyReason) {
  if (!windows.length) {
    if (emptyTitle) emptyBox(container, emptyTitle, emptyReason);
    else container.innerHTML = '';
    return;
  }
  container.querySelector('.empty')?.remove();

  const keep = new Set();
  windows.forEach((w, i) => {
    const card = cardFor(container, w.key);
    keep.add(card);
    card.dataset.level = w.level ?? 'ok';
    if (w.source === 'bifrost' || w.source === 'local') card.dataset.source = 'org';
    card._window = w;

    $('[data-pct]', card).textContent = w.utilization.toFixed(1);
    $('[data-label]', card).textContent = w.label;

    const current = Math.min(100, Math.max(0, w.utilization));
    const projected = w.projected != null ? Math.min(100, w.projected) : current;
    $('.bar-current', card).style.width = `${current}%`;
    $('.bar-projected', card).style.width = `${projected}%`;
    const bar = $('.bar', card);
    bar.setAttribute('aria-valuenow', String(current));
    bar.setAttribute('aria-label', `${w.label} usage`);
    bar.setAttribute('aria-valuetext', `${w.utilization.toFixed(1)} percent used`);

    const proj = $('[data-projection]', card);
    const showProj = w.projected != null && Math.round(w.projected) > Math.round(w.utilization);
    proj.hidden = !showProj;
    if (showProj) {
      $('[data-projected]', card).textContent = w.projected >= 100 ? '100%+' : `${Math.round(w.projected)}%`;
      proj.classList.toggle('is-over', w.projected >= 100);
      proj.title = `On pace for ${Math.round(w.projected)}% by reset`;
    }

    const level = $('[data-level]', card);
    level.hidden = w.level === 'ok' || !w.level;
    $('[data-level-text]', card).textContent = w.level === 'critical' ? 'Almost full' : 'Near limit';

    if (container.children[i] !== card) container.insertBefore(card, container.children[i] ?? null);
  });
  for (const card of [...container.querySelectorAll('.card')]) if (!keep.has(card)) card.remove();
}

function tickCountdowns() {
  const t = now();
  for (const card of document.querySelectorAll('.card[data-window]')) {
    const w = card._window;
    const el = $('[data-reset]', card);
    const amount = w.limit != null ? `${fmtAmount(w, w.used)} of ${fmtAmount(w, w.limit)} · ` : '';
    if (w.rolledOver || (w.resetsAt != null && w.resetsAt <= t)) {
      el.textContent = `${amount}Reset. Refreshing numbers.`;
    } else if (w.resetsAt == null) {
      el.textContent = amount + (w.utilization > 0 ? 'Reset time not reported' : 'Not used this week');
    } else {
      el.innerHTML = '';
      el.append(`${amount}Resets in ${w.approxReset ? '~' : ''}${fmtLeft(w.resetsAt - t)}`);
      const at = document.createElement('span');
      at.className = 'reset-at';
      at.textContent = `  at ${fmtAt(w.resetsAt, t)}`;
      el.append(at);
    }
  }
}

// ---- org page ---------------------------------------------------------------
const ROLE = /^(Opus|Sonnet|Haiku)\d*\//i;

function modelRow(label, value, max) {
  const li = document.createElement('li');
  li.className = 'model';
  const role = label.match(ROLE)?.[1];
  const name = document.createElement('span');
  name.className = 'model-name';
  if (role) {
    const tag = document.createElement('span');
    tag.className = 'model-role';
    tag.textContent = role;
    name.append(tag);
  }
  name.append(label.replace(ROLE, ''));
  name.title = label;
  const num = document.createElement('span');
  num.className = 'model-num';
  num.textContent = fmtTokens(value);
  const bar = document.createElement('span');
  bar.className = 'model-bar';
  bar.setAttribute('aria-hidden', 'true');
  const fill = document.createElement('span');
  fill.style.width = `${max ? Math.max(2, (value / max) * 100) : 0}%`;
  bar.append(fill);
  li.append(name, num, bar);
  return li;
}

function renderOrg(org) {
  els.tabs.hidden = !org;
  document.body.classList.toggle('has-org', Boolean(org));
  if (!org) {
    els.gateway.hidden = true;
    if (activePage === 'org') setPage('claude');
    return;
  }

  const g = org.gateway;
  els.gateway.hidden = !g;
  if (g) {
    els.gateway.dataset.state = g.online ? 'online' : 'offline';
    $('[data-v]', els.gateway).textContent = g.online ? `Gateway ${g.version ?? 'online'}` : 'Gateway offline';
  }

  // Tokens counted locally from transcripts.
  const local = org.local?.org;
  $('[data-org-today]', els.orgTokens).textContent = fmtTokens(local?.today.total);
  for (const dd of els.orgTokens.querySelectorAll('[data-org-period]')) {
    dd.textContent = fmtTokens(local?.[dd.dataset.orgPeriod]?.total);
  }
  const t = local?.today;
  $('[data-org-split]', els.orgTokens).textContent = t && t.requests
    ? `in ${fmtTokens(t.input + t.cacheRead + t.cacheWrite)} · out ${fmtTokens(t.output)} · ${t.requests} requests`
    : 'No org model requests yet today';

  // Gateway quota windows, most used first.
  const q = org.quota;
  const windows = [...(q?.windows ?? [])].sort((a, b) => b.utilization - a.utilization);
  if (!windows.length) {
    let title;
    let reason;
    if (q?.ok) {
      title = q.isActive === false ? 'Key inactive' : 'No limit on your key';
      reason = q.spend ? `Spent ${fmtUsd(q.spend.amount)} this ${q.spend.period} period.` : 'Bifrost reports no budget or rate limit.';
    } else {
      title = 'Gateway quota unavailable';
      reason = ORG_ERRORS[q?.error] ?? `Error: ${q?.error ?? 'unknown'}`;
    }
    renderWindows(els.orgWindows, [], title, reason);
    els.orgWindows.firstElementChild?.classList.add('empty-compact');
  } else {
    renderWindows(els.orgWindows, windows);
  }

  // Top models: gateway numbers (all your clients) when present, else this PC.
  const fromGateway = q?.perModel?.length;
  const rows = fromGateway
    ? q.perModel.map((m) => ({ label: m.model, value: m.tokens }))
    : (local?.byModel ?? []).map((m) => ({ label: m.label, value: m.total }));
  els.modelsScope.textContent = fromGateway ? `Gateway · ${q.perModelPeriod ?? 'period'}` : 'This PC · month';
  els.orgModels.innerHTML = '';
  const top = rows.slice(0, 3);
  const max = top[0]?.value ?? 0;
  if (!top.length) {
    const li = document.createElement('li');
    li.className = 'model model-empty';
    li.textContent = 'No org model usage this month';
    els.orgModels.append(li);
  }
  for (const r of top) els.orgModels.append(modelRow(r.label, r.value, max));
}

function renderActivity(activity) {
  const text = $('[data-text]', els.activity);
  if (!connected) {
    els.activity.dataset.state = 'offline';
    text.textContent = 'Monitor offline';
    return;
  }
  const a = activity ?? { state: 'idle', sessions: 0 };
  els.activity.dataset.state = a.state;
  if (a.state === 'working') {
    const extra = a.working > 1 ? ` (${a.working} sessions)` : '';
    text.textContent = `${a.verb ?? 'Working'}${a.tool ? ` · ${a.tool}` : '...'}${extra}`;
  } else if (a.state === 'waiting') {
    text.textContent = 'Waiting for you';
  } else {
    text.textContent = a.sessions ? 'Idle' : 'No local session';
  }
}

function freshnessFor(page) {
  if (page === 'org' && snapshot?.org) {
    const q = snapshot.org.quota;
    const local = snapshot.org.local?.updatedAt;
    if (q?.lastSuccessAt && !q.stale) return { stale: false, text: `Quota ${fmtAgo(now() - q.lastSuccessAt)}` };
    if (local) return { stale: false, text: `Counted ${fmtAgo(now() - local)}` };
    return { stale: true, text: ORG_ERRORS[q?.error] ?? '' };
  }
  const s = snapshot?.status;
  if (!s) return null;
  if ((s.error === 'rate_limited' || s.error === 'network') && s.nextPollAt) {
    const retry = `${s.error === 'network' ? 'Offline' : 'Rate-limited'}, retry in ${fmtLeft(s.nextPollAt - now())}`;
    return { stale: true, text: s.updatedAt ? `${retry} · data ${fmtAgo(now() - s.updatedAt)}` : retry };
  }
  const errorText = s.error && ERRORS[s.error];
  if (s.stale && errorText) return { stale: true, text: errorText };
  if (s.updatedAt) return { stale: s.stale, text: `${s.stale ? 'Stale, updated' : 'Updated'} ${fmtAgo(now() - s.updatedAt)}` };
  return { stale: false, text: errorText ?? '' };
}

function tickFreshness() {
  const wide = window.matchMedia('(min-width: 960px)').matches;
  const f = freshnessFor(wide ? 'claude' : activePage);
  if (!f) return;
  els.freshness.classList.toggle('is-stale', Boolean(f.stale));
  els.freshness.textContent = f.text;
}

function render(next) {
  snapshot = next;
  skew = next.now - Date.now();
  renderMeta(next.weather);
  renderWindows(els.windows, next.windows, 'No usage data yet', ERRORS[next.status?.error] ?? 'Waiting for the first reading.');
  renderOrg(next.org);
  tickCountdowns();
  renderActivity(next.activity);
  mascot.update({ connected, snapshot: next });
  tickFreshness();
}

function tickClock() {
  const d = new Date();
  els.time.textContent = fmtTime.format(d);
  els.time.dateTime = d.toISOString();
  els.date.textContent = fmtDate.format(d).replace(',', '');
}

// ---- alerts -----------------------------------------------------------------
function updateNotifyButton() {
  const supported = 'Notification' in window;
  const on = supported && Notification.permission === 'granted' && localStorage.getItem('notify') !== 'off';
  els.notify.disabled = !supported || Notification.permission === 'denied';
  els.notify.setAttribute('aria-pressed', String(on));
  const label = !supported ? 'Alerts not supported in this browser'
    : Notification.permission === 'denied' ? 'Alerts blocked in browser settings'
    : on ? 'Turn off limit alerts' : 'Turn on limit alerts';
  els.notify.title = label;
  $('[data-label]', els.notify).textContent = label;
}

els.notify.addEventListener('click', async () => {
  if (!('Notification' in window)) return;
  if (Notification.permission === 'granted') {
    localStorage.setItem('notify', localStorage.getItem('notify') === 'off' ? 'on' : 'off');
  } else {
    await Notification.requestPermission();
    localStorage.setItem('notify', 'on');
  }
  updateNotifyButton();
});

function onAlert(a) {
  const card = document.querySelector(`.card[data-key="${CSS.escape(a.key)}"]`);
  if (card) {
    card.classList.remove('is-pulsing');
    void card.offsetWidth;
    card.classList.add('is-pulsing');
  }
  if ('Notification' in window && Notification.permission === 'granted' && localStorage.getItem('notify') !== 'off') {
    const who = a.key.startsWith('org_') ? 'Org LLM' : 'Claude';
    const body = a.kind === 'pace'
      ? `${a.label} is on pace for ${Math.round(a.projected)}% before it resets (now ${a.utilization.toFixed(0)}%).`
      : `${a.label} usage passed ${a.threshold}% (now ${a.utilization.toFixed(0)}%).`;
    new Notification(`${who} usage`, { body, icon: 'mascot.svg', tag: `${a.key}-${a.kind}` });
  }
}

// ---- battery (only where the browser exposes it) -----------------------------
async function watchBattery() {
  if (!navigator.getBattery) return;
  try {
    const b = await navigator.getBattery();
    const show = () => {
      els.battery.hidden = false;
      $('[data-v]', els.battery).textContent = `${Math.round(b.level * 100)}%`;
      $('.battery-fill', els.battery).style.transform = `scaleX(${Math.max(0.08, b.level)})`;
    };
    show();
    b.addEventListener('levelchange', show);
  } catch {
    // not available
  }
}

// ---- connection -------------------------------------------------------------
function connect() {
  const es = new EventSource('events');
  es.addEventListener('state', (e) => {
    connected = true;
    render(JSON.parse(e.data));
  });
  es.addEventListener('alert', (e) => onAlert(JSON.parse(e.data)));
  es.addEventListener('error', () => {
    connected = false;
    renderActivity(null);
    mascot.update({ connected, snapshot });
  });
}

setPage(activePage);
tickClock();
updateNotifyButton();
watchBattery();
connect();
setInterval(() => {
  tickClock();
  if (snapshot) {
    tickCountdowns();
    tickFreshness();
    mascot.update({ connected, snapshot });
  }
}, 1000);
