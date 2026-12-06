// Rabbit Ears TV front end.
const $ = (id) => document.getElementById(id);
const video = $('video');
const tvEl = $('tv');

const state = {
  channels: [],
  index: 0,
  skew: 0, // serverTime - local time
  now: null, // last /now response
  tuneSeq: 0,
  guideOpen: false,
  guideSel: 0,
  digits: '',
  failures: 0,
};

const serverNow = () => Date.now() + state.skew;
const pad = (n) => String(n).padStart(2, '0');

function fmtClock(ms) {
  const d = new Date(ms);
  let h = d.getHours();
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${pad(d.getMinutes())} ${ampm}`;
}
function fmtLeft(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h ? `${h}:${pad(m)}` : `0:${pad(m)}`;
}

async function api(path, opts) {
  const res = await fetch(path, opts);
  const body = await res.json().catch(() => ({}));
  if (body.serverTime) state.skew = body.serverTime - Date.now();
  return { status: res.status, body };
}

// ---------- static (picture + sound) ----------
const staticCanvas = $('static');
const sctx = staticCanvas.getContext('2d');
const img = sctx.createImageData(staticCanvas.width, staticCanvas.height);
let staticRaf = null;
let audio = null;
let hiss = null;

function drawStatic() {
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const v = (Math.random() * 255) | 0;
    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 255;
  }
  sctx.putImageData(img, 0, 0);
  staticRaf = requestAnimationFrame(drawStatic);
}
function staticOn() {
  staticCanvas.classList.add('on');
  if (!staticRaf) drawStatic();
  if (audio && !hiss) {
    const buf = audio.createBuffer(1, audio.sampleRate, audio.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
    const src = audio.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const gain = audio.createGain();
    gain.gain.value = 0.06;
    src.connect(gain).connect(audio.destination);
    src.start();
    hiss = src;
  }
}
function staticOff() {
  staticCanvas.classList.remove('on');
  if (staticRaf) cancelAnimationFrame(staticRaf);
  staticRaf = null;
  if (hiss) {
    hiss.stop();
    hiss = null;
  }
}

// ---------- on-screen display ----------
const timers = {};
function flash(el, ms) {
  el.classList.add('show');
  clearTimeout(timers[el.id]);
  if (ms) timers[el.id] = setTimeout(() => el.classList.remove('show'), ms);
}
function showOsd(ms = 4000) {
  const ch = state.channels[state.index];
  $('osd-num').textContent = ch ? ch.num : '--';
  $('osd-call').textContent = ch ? ch.call : '';
  flash($('osd'), ms);
  flash($('onair'), ms);
}
function showInfo(ms = 7000) {
  renderInfo();
  flash($('info'), ms);
}
function renderInfo() {
  const ch = state.channels[state.index];
  const n = state.now;
  $('info-channel').textContent = ch ? ch.name : '';
  if (!n || !n.current) {
    $('info-title').textContent = ch?.blurb || '';
    $('info-sub').textContent = '';
    $('info-next').textContent = '';
    $('info-left').textContent = '';
    $('info-bar').style.width = '0';
    return;
  }
  const cur = n.current;
  const t = serverNow();
  $('info-title').textContent = n.showing;
  $('info-sub').textContent =
    cur.kind === 'break' ? 'Commercial break' : n.showingBlurb || `From the Internet Archive · ${cur.itemId}`;
  const pct = Math.min(100, Math.max(0, ((t - cur.startMs) / (cur.endMs - cur.startMs)) * 100));
  $('info-bar').style.width = `${pct}%`;
  $('info-left').textContent = `${fmtLeft((cur.endMs - t) / 1000)} LEFT`;
  const next = n.next?.[0];
  $('info-next').textContent = next ? `Up next · ${fmtClock(next.startMs)} · ${next.title}` : '';
}
setInterval(() => {
  const c = fmtClock(serverNow());
  $('clock').textContent = c;
  $('guide-clock').textContent = c;
  if ($('info').classList.contains('show')) renderInfo();
}, 1000);

// ---------- tuning ----------
function noSignal(msg) {
  $('nosignal').hidden = !msg;
  $('nosignal-msg').textContent = msg || '';
}

async function tune(index, { quiet = false } = {}) {
  const n = state.channels.length;
  if (!n) return;
  state.index = ((index % n) + n) % n;
  const seq = ++state.tuneSeq;
  const ch = state.channels[state.index];
  try { localStorage.setItem('rabbitears.channel', ch.id); } catch {}

  if (!quiet) {
    staticOn();
    showOsd();
  }
  video.pause();
  noSignal(null);
  const started = performance.now();

  let res;
  try {
    res = await api(`/api/channels/${encodeURIComponent(ch.id)}/now`);
  } catch {
    res = { status: 0, body: {} };
  }
  if (seq !== state.tuneSeq) return; // flipped again meanwhile

  if (res.status !== 200) {
    staticOn();
    state.now = null;
    noSignal(res.status === 503 ? 'Gathering tapes from the Archive…' : 'Can’t reach the box');
    showInfo(0);
    setTimeout(() => seq === state.tuneSeq && tune(state.index, { quiet: true }), 5000);
    return;
  }

  state.now = res.body;
  // Keep the static on for a beat, like a real tuner.
  const wait = Math.max(0, 350 - (performance.now() - started));
  await new Promise((r) => setTimeout(r, wait));
  if (seq !== state.tuneSeq) return;

  const cur = res.body.current;
  video.src = cur.url;
  video.addEventListener(
    'loadedmetadata',
    () => {
      if (seq !== state.tuneSeq) return;
      const target = (serverNow() - cur.startMs) / 1000;
      if (target > 1) video.currentTime = Math.min(target, Math.max(0, (video.duration || target) - 1));
      video.play().catch(() => {
        // No click yet (autostart): browsers only allow silent autoplay.
        video.muted = true;
        video.play().catch(() => {});
      });
    },
    { once: true }
  );
  video.addEventListener(
    'playing',
    () => {
      if (seq !== state.tuneSeq) return;
      state.failures = 0;
      staticOff();
      noSignal(null);
    },
    { once: true }
  );
  if (!quiet) showInfo();
}

video.addEventListener('ended', () => {
  // The file can end a moment before the schedule says it does; wait for the schedule.
  const seq = state.tuneSeq;
  const end = state.now?.current?.endMs ?? 0;
  const wait = Math.min(10000, Math.max(0, end - serverNow() + 300));
  setTimeout(() => seq === state.tuneSeq && tune(state.index, { quiet: true }), wait);
});
video.addEventListener('error', () => {
  const seq = state.tuneSeq;
  state.failures++;
  staticOn();
  noSignal('Signal lost');
  // Try again; after a few failures wait for this programme to finish instead.
  const cur = state.now?.current;
  const delay = state.failures < 3 || !cur ? 4000 : Math.max(4000, cur.endMs - serverNow() + 500);
  setTimeout(() => seq === state.tuneSeq && tune(state.index, { quiet: true }), delay);
});
// Stalled tapes: if nothing plays for a while, re-sync.
let lastTime = 0;
let stuckFor = 0;
setInterval(() => {
  if (!state.now || video.paused || state.guideOpen) return;
  if (video.currentTime === lastTime) stuckFor += 5;
  else stuckFor = 0;
  lastTime = video.currentTime;
  if (stuckFor >= 20) {
    stuckFor = 0;
    tune(state.index, { quiet: true });
  }
}, 5000);

// ---------- guide ----------
async function openGuide() {
  state.guideOpen = true;
  state.guideSel = state.index;
  $('guide').hidden = false;
  const from = Math.floor(serverNow() / 1800e3) * 1800e3;
  const to = from + 90 * 60e3;
  const times = $('grid-times');
  times.innerHTML = '';
  for (let t = from; t < to; t += 1800e3) {
    const d = document.createElement('div');
    d.textContent = fmtClock(t).replace(/ (AM|PM)$/, '');
    times.appendChild(d);
  }
  const { body } = await api(`/api/guide?from=${from}&to=${to}`).catch(() => ({ body: { rows: [] } }));
  if (!state.guideOpen) return;
  state.guideRows = body.rows || [];
  renderGuide(from, to);
}
function renderGuide(from, to) {
  const rows = $('grid-rows');
  rows.innerHTML = '';
  const span = to - from;
  const t = serverNow();
  state.guideRows.forEach((r, i) => {
    const row = document.createElement('div');
    row.className = 'row' + (i === state.guideSel ? ' sel' : '');
    const label = document.createElement('div');
    label.className = 'row-label';
    label.innerHTML = `<span class="mono"></span><span class="call"></span>`;
    label.children[0].textContent = r.num;
    label.children[1].textContent = r.call;
    const slots = document.createElement('div');
    slots.className = 'row-slots';
    if (!r.slots.length) {
      const s = document.createElement('div');
      s.className = 'slot empty';
      s.style.left = '0';
      s.style.right = '0';
      s.textContent = r.building ? 'Gathering tapes…' : 'No signal';
      slots.appendChild(s);
    }
    for (const s of r.slots) {
      const a = Math.max(0, (s.startMs - from) / span);
      const b = Math.min(1, (s.endMs - from) / span);
      if (b <= a) continue;
      const el = document.createElement('div');
      el.className = 'slot' + (s.startMs <= t && s.endMs > t ? ' now' : '');
      el.style.left = `${a * 100}%`;
      el.style.width = `${(b - a) * 100}%`;
      el.textContent = s.title;
      el.title = s.title;
      slots.appendChild(el);
    }
    row.append(label, slots);
    row.addEventListener('click', () => {
      state.guideSel = i;
      closeGuide();
      tune(i);
    });
    rows.appendChild(row);
  });
  const line = document.createElement('div');
  line.className = 'now-line';
  line.style.left = `calc(200px + (100% - 200px) * ${(t - from) / span})`;
  rows.appendChild(line);

  const sel = state.guideRows[state.guideSel];
  const nowSlot = sel?.slots.find((s) => s.startMs <= t && s.endMs > t);
  $('guide-eyebrow').textContent = sel ? `Now · Channel ${sel.num}` : '';
  $('guide-prev-num').textContent = sel ? sel.num : '--';
  $('guide-title').textContent = nowSlot ? nowSlot.title : sel?.name || '';
  $('guide-blurb').textContent = sel ? nowSlot?.blurb || `${sel.name}. ${sel.blurb}` : '';
  state.guideRange = [from, to];
}
function moveGuide(d) {
  if (!state.guideRows?.length) return;
  state.guideSel = (state.guideSel + d + state.guideRows.length) % state.guideRows.length;
  renderGuide(...state.guideRange);
}
function closeGuide() {
  state.guideOpen = false;
  $('guide').hidden = true;
}

// ---------- input ----------
function channelUp() { tune(state.index + 1); }
function channelDown() { tune(state.index - 1); }

function enterDigit(d) {
  state.digits = (state.digits + d).slice(-2);
  $('osd-num').textContent = state.digits.padStart(2, '-');
  $('osd-call').textContent = '';
  flash($('osd'), 2500);
  clearTimeout(timers.digits);
  const go = () => {
    const want = Number(state.digits);
    state.digits = '';
    const i = state.channels.findIndex((c) => Number(c.num) === want);
    if (i >= 0) tune(i);
    else showOsd(1500);
  };
  if (state.digits.length === 2) go();
  else timers.digits = setTimeout(go, 1500);
}

function powerOn() {
  if ($('power').hidden) return;
  $('power').hidden = true;
  try {
    audio = new (window.AudioContext || window.webkitAudioContext)();
  } catch {}
  document.documentElement.requestFullscreen?.().catch(() => {});
  tune(state.index);
}

document.addEventListener('keydown', (e) => {
  if (!$('power').hidden) {
    e.preventDefault();
    return powerOn();
  }
  const k = e.key;
  if (state.guideOpen) {
    if (k === 'ArrowDown') moveGuide(1);
    else if (k === 'ArrowUp') moveGuide(-1);
    else if (k === 'Enter' || k === ' ') { closeGuide(); tune(state.guideSel); }
    else if (k === 'Escape' || k === 'g' || k === 'G' || k === 'Backspace') closeGuide();
    else return;
    e.preventDefault();
    return;
  }
  if (k === 'ArrowUp' || k === 'PageUp' || k === 'ChannelUp') channelUp();
  else if (k === 'ArrowDown' || k === 'PageDown' || k === 'ChannelDown') channelDown();
  else if (/^[0-9]$/.test(k)) enterDigit(k);
  else if (k === 'g' || k === 'G' || k === 'Enter') openGuide();
  else if (k === 'i' || k === 'I' || k === ' ') { showOsd(); showInfo(); }
  else if (k === 'f' || k === 'F') document.fullscreenElement ? document.exitFullscreen() : tvEl.requestFullscreen?.();
  else if (k === 'm' || k === 'M') video.muted = !video.muted;
  else return;
  e.preventDefault();
});

$('power-btn').addEventListener('click', powerOn);
$('btn-up').addEventListener('click', channelUp);
$('btn-down').addEventListener('click', channelDown);
$('btn-guide').addEventListener('click', openGuide);

// Show the info bar when the mouse moves or the screen is tapped; hide the cursor when idle.
let idleTimer;
function wake() {
  tvEl.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => tvEl.classList.add('idle'), 3000);
  if ($('power').hidden && !state.guideOpen) {
    showOsd(4000);
    showInfo(4000);
  }
}
tvEl.addEventListener('mousemove', wake);
tvEl.addEventListener('touchstart', wake, { passive: true });

// ---------- start ----------
(async function start() {
  try {
    const { body } = await api('/api/channels');
    state.channels = body.channels || [];
  } catch {
    state.channels = [];
  }
  let saved = null;
  try { saved = localStorage.getItem('rabbitears.channel'); } catch {}
  const i = state.channels.findIndex((c) => c.id === saved);
  state.index = i >= 0 ? i : 0;
  if (new URLSearchParams(location.search).has('autostart')) powerOn();
})();
