import { startWeather, stopWeather } from './weather.js';
// Rabbit Ears TV front end.
const $ = (id) => document.getElementById(id);
const video = $('video');
const tvEl = $('tv');
const params = new URLSearchParams(location.search);

const store = {
  get(k, d = null) { try { return localStorage.getItem(`rabbitears.${k}`) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`rabbitears.${k}`, v); } catch {} },
};

const state = {
  power: false,
  sounds: true,
  profiles: [],
  profile: store.get('profile', ''),
  channels: [],
  index: 0,
  skew: 0,
  now: null,
  tuneSeq: 0,
  guideOpen: false,
  guideSel: 0,
  digits: '',
  failures: 0,
  shifted: false, // VCR: watching behind live
  crt: store.get('crt') === '1',
  facts: store.get('facts') === '1',
  announcer: store.get('announcer') !== '0',
  bugs: store.get('bugs') !== '0',
  lastBlocks: {},
  goodnightFor: 0,
  screenId: store.get('screen') || `tv-${Math.random().toString(36).slice(2, 8)}`,
  name: params.get('name') || store.get('name') || 'TV',
};
store.set('screen', state.screenId);
store.set('name', state.name);

const serverNow = () => Date.now() + state.skew;
const pad = (n) => String(n).padStart(2, '0');
const current = () => state.channels[state.index];

function fmtClock(ms, withAmPm = true) {
  const d = new Date(ms);
  let h = d.getHours();
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${pad(d.getMinutes())}${withAmPm ? ` ${ampm}` : ''}`;
}
function fmtLeft(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h ? `${h}:${pad(m)}` : `0:${pad(m)}`;
}
function fmtMmSs(sec) {
  sec = Math.max(0, Math.round(sec));
  return `${Math.floor(sec / 60)}:${pad(sec % 60)}`;
}

async function api(path, opts) {
  const res = await fetch(path, opts);
  const body = await res.json().catch(() => ({}));
  if (body.serverTime) state.skew = body.serverTime - Date.now();
  return { status: res.status, body };
}
const post = (path, body) =>
  api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
const profileQuery = () => (state.profile ? `?profile=${encodeURIComponent(state.profile)}` : '');

// ---------- static, hiss and test tone ----------
const staticCanvas = $('static');
const sctx = staticCanvas.getContext('2d');
const img = sctx.createImageData(staticCanvas.width, staticCanvas.height);
let staticRaf = null;
let audio = null;
let hiss = null;
let tone = null;

// A quick vertical roll: when the channel changes, and again as the picture locks in.
function roll() {
  tvEl.classList.remove('flipping');
  void tvEl.offsetWidth;
  tvEl.classList.add('flipping');
  clearTimeout(roll.t);
  roll.t = setTimeout(() => tvEl.classList.remove('flipping'), 400);
}
video.addEventListener('playing', () => {
  if (state.rolledSeq === state.tuneSeq || state.vod) return;
  state.rolledSeq = state.tuneSeq;
  roll();
});

// ---------- TV sounds ----------
// Small synthesized sounds, so the box feels like a set: a relay click when the
// channel changes, a soft tick in the menus, a thump and hum at power on.
const sfx = {
  ok() { return audio && state.sounds && !video.muted && audio.state !== 'closed'; },
  env(node, peak, attack, decay, at = audio.currentTime) {
    const g = audio.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(peak * Math.max(0.15, video.volume), at + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, at + attack + decay);
    node.connect(g).connect(audio.destination);
    return g;
  },
  noise(dur) {
    const buf = audio.createBuffer(1, Math.ceil(audio.sampleRate * dur), audio.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = audio.createBufferSource();
    src.buffer = buf;
    return src;
  },
  tone(freq, type = 'sine') {
    const o = audio.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    return o;
  },
  click() {
    if (!sfx.ok()) return;
    audio.resume?.();
    const t = audio.currentTime;
    const n = sfx.noise(0.03);
    const bp = audio.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = 2600; bp.Q.value = 0.9;
    n.connect(bp); sfx.env(bp, 0.35, 0.001, 0.025, t); n.start(t);
    const th = sfx.tone(110, 'triangle');
    th.frequency.exponentialRampToValueAtTime(55, t + 0.06);
    sfx.env(th, 0.25, 0.002, 0.07, t); th.start(t); th.stop(t + 0.1);
  },
  tick() {
    if (!sfx.ok()) return;
    const t = audio.currentTime;
    const o = sfx.tone(1750);
    sfx.env(o, 0.035, 0.002, 0.03, t); o.start(t); o.stop(t + 0.05);
  },
  select() {
    if (!sfx.ok()) return;
    const t = audio.currentTime;
    for (const [f, d] of [[880, 0], [1320, 0.06]]) {
      const o = sfx.tone(f, 'triangle');
      sfx.env(o, 0.05, 0.004, 0.09, t + d); o.start(t + d); o.stop(t + d + 0.12);
    }
  },
  back() {
    if (!sfx.ok()) return;
    const t = audio.currentTime;
    const o = sfx.tone(660, 'triangle');
    o.frequency.exponentialRampToValueAtTime(440, t + 0.08);
    sfx.env(o, 0.045, 0.004, 0.09, t); o.start(t); o.stop(t + 0.12);
  },
  powerOn() {
    if (!sfx.ok()) return;
    const t = audio.currentTime;
    const th = sfx.tone(70, 'sine');
    th.frequency.exponentialRampToValueAtTime(38, t + 0.25);
    sfx.env(th, 0.45, 0.005, 0.3, t); th.start(t); th.stop(t + 0.4);
    const n = sfx.noise(0.6);
    const lp = audio.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 900;
    n.connect(lp); sfx.env(lp, 0.12, 0.02, 0.5, t); n.start(t);
    const hum = sfx.tone(15700); // the flyback whine, faint and gone in a second
    sfx.env(hum, 0.006, 0.05, 1.2, t + 0.1); hum.start(t + 0.1); hum.stop(t + 1.5);
  },
  powerOff() {
    if (!sfx.ok()) return;
    const t = audio.currentTime;
    const o = sfx.tone(1200, 'sine');
    o.frequency.exponentialRampToValueAtTime(70, t + 0.3);
    sfx.env(o, 0.05, 0.003, 0.32, t); o.start(t); o.stop(t + 0.4);
    const th = sfx.tone(60, 'sine');
    sfx.env(th, 0.3, 0.004, 0.2, t + 0.02); th.start(t + 0.02); th.stop(t + 0.3);
  },
};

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
  if (audio && !hiss && !video.muted) {
    const buf = audio.createBuffer(1, audio.sampleRate, audio.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
    const src = audio.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.05 * Math.max(0.05, video.volume), audio.currentTime + 0.06);
    src.connect(gain).connect(audio.destination);
    src.start();
    hiss = src;
    hiss.gainNode = gain;
  }
}
// While a channel loads: a still of the moment you're tuning into fades in
// through the static, like the signal locking in.
const tuneFrame = $('tuneframe');
function frameIn(url, seq) {
  frameOut(true);
  if (!url) return;
  tuneFrame.onload = () => {
    if (seq !== state.tuneSeq || !staticCanvas.classList.contains('on')) return;
    tuneFrame.classList.add('in');
    staticCanvas.classList.add('ghost');
  };
  tuneFrame.onerror = () => frameOut(true);
  tuneFrame.src = url;
}
function frameOut(now = false) {
  staticCanvas.classList.remove('ghost');
  if (!tuneFrame.classList.contains('in')) return;
  tuneFrame.classList.remove('in');
  if (now) tuneFrame.removeAttribute('src');
}

function staticOff() {
  frameOut();
  staticCanvas.classList.remove('on');
  if (staticRaf) cancelAnimationFrame(staticRaf);
  staticRaf = null;
  if (hiss) {
    const h = hiss;
    hiss = null;
    try {
      h.gainNode.gain.setTargetAtTime(0.0001, audio.currentTime, 0.08);
      h.stop(audio.currentTime + 0.4);
    } catch { try { h.stop(); } catch {} }
  }
}
// The sign-off tone: 1 kHz, quiet, fades after ten seconds.
function toneOn() {
  if (!audio || tone || video.muted) return;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.frequency.value = 1000;
  gain.gain.setValueAtTime(0.03 * video.volume, audio.currentTime);
  gain.gain.linearRampToValueAtTime(0, audio.currentTime + 10);
  osc.connect(gain).connect(audio.destination);
  osc.start();
  osc.stop(audio.currentTime + 10.5);
  tone = osc;
}
function toneOff() {
  if (tone) { try { tone.stop(); } catch {} tone = null; }
}

// ---------- on-screen display ----------
const timers = {};
function flash(el, ms) {
  el.classList.add('show');
  clearTimeout(timers[el.id]);
  if (ms) timers[el.id] = setTimeout(() => el.classList.remove('show'), ms);
}
function toast(text, ms = 3000) {
  $('toast').textContent = text;
  flash($('toast'), ms);
}
function showOsd(ms = 4000) {
  const ch = current();
  $('osd-num').textContent = ch ? ch.num : '--';
  $('osd-call').textContent = ch ? ch.call : '';
  const icon = $('osd-icon');
  if (ch?.icon) { icon.src = ch.icon; icon.hidden = false; } else icon.hidden = true;
  flash($('osd'), ms);
  flash($('onair'), ms);
}
function showInfo(ms = 7000) {
  renderInfo();
  if (isPhone()) return showPhone(ms || 5000);
  flash($('info'), ms);
}
// The phone overlay mirrors the info bar.
const isPhone = () => matchMedia('(pointer: coarse) and (max-width: 950px)').matches;
function renderPhone() {
  const ch = current();
  $('m-icon').src = ch?.icon || '/icon.svg';
  $('m-chan').textContent = state.vod ? 'On Demand' : ch ? `${ch.num}  ${ch.name}` : '';
  $('m-title').textContent = $('info-title').textContent;
  $('m-sub').textContent = [$('info-sub').textContent, $('info-left').textContent].filter(Boolean).join(' · ');
}
function showPhone(ms = 4000) {
  if (!isPhone() || state.guideOpen || vod.open || !state.power) return;
  renderPhone();
  flash($('m-ui'), ms);
}

function renderInfo() {
  const ch = current();
  const n = state.now;
  $('info-channel').textContent = ch ? ch.name + (n?.block ? ` · ${n.block}` : '') : '';
  const set = (title, sub, pct, left, next) => {
    $('info-title').textContent = title || '';
    $('info-sub').textContent = sub || '';
    $('info-bar').style.width = `${pct || 0}%`;
    $('info-left').textContent = left || '';
    $('info-next').textContent = next || '';
  };
  if (state.vod) {
    const v = state.vod;
    $('info-channel').textContent = `On Demand${v.channel ? ` · ${v.channel.name}` : ''}`;
    const d = video.duration || v.duration || 0;
    return set(v.title, v.blurb, d ? (video.currentTime / d) * 100 : 0, d ? `${fmtLeft(d - video.currentTime)} LEFT` : '', 'BACK returns to On Demand');
  }
  if (!n) return set(ch?.blurb);
  const t = serverNow();
  if (n.mode === 'offair') return set('Off the air', `Back on at ${fmtClock(n.offAirUntil)}`);
  if (n.mode === 'cableguide') return set('Cable Guide', 'Listings for every channel, with a preview up top.');
  if (n.mode === 'weather') return set(n.showing, n.current ? `Music · ${n.current.title}` : ch?.blurb);
  if (n.mode === 'empty') return set('Nothing taped yet', 'Press R (or Y on a controller) on any channel to tape what’s on.');
  if (!n.current) return set(ch?.blurb);
  const cur = n.current;
  const pct = Math.min(100, Math.max(0, ((t - cur.startMs) / (cur.endMs - cur.startMs)) * 100));
  const sub =
    cur.kind === 'break' ? 'Commercial break'
    : cur.kind === 'upnext' ? `Starts at ${fmtClock(cur.endMs)}`
    : cur.kind === 'signoff' ? 'Good night'
    : [n.episode, n.showingBlurb].filter(Boolean).join(' · ') || `From the Internet Archive · ${cur.itemId}`;
  const next = n.next?.[0];
  set(
    n.showing,
    sub,
    pct,
    cur.endMs - t >= 60e3 ? `${fmtLeft((cur.endMs - t) / 1000)} LEFT` : 'ENDING',
    next ? `Up next · ${fmtClock(next.startMs)} · ${next.title}` : ''
  );
}
setInterval(() => {
  const c = fmtClock(serverNow());
  $('clock').textContent = c;
  $('guide-clock').textContent = c;
  $('cg-clock').textContent = c;
  $('vod-clock').textContent = c;
  if ($('info').classList.contains('show')) renderInfo();
  renderVcr();
  if (!$('upnext').hidden) renderUpNext();
}, 1000);

// ---------- layers ----------
function noSignal(msg) {
  $('nosignal').hidden = !msg;
  $('nosignal-msg').textContent = msg || '';
}
function hideLayers() {
  $('upnext').hidden = true;
  $('offair').hidden = true;
  $('weather').hidden = true;
  $('cableguide').hidden = true;
  tvEl.classList.remove('cg');
  clearTimeout(timers.end);
  clearBubbles();
  clearOtd();
  $('bug').hidden = true;
  stopWeather();
  toneOff();
  clearTimeout(timers.mode);
  noSignal(null);
}

function renderUpNext() {
  const cur = state.now?.current;
  if (!cur || cur.kind !== 'upnext') return;
  $('upnext-time').textContent = fmtClock(cur.endMs);
  $('upnext-title').textContent = cur.nextTitle || '';
  $('upnext-blurb').textContent = cur.nextBlurb || '';
  const left = (cur.endMs - serverNow()) / 1000;
  $('upnext-count').textContent = left > 0 ? `Starting in ${fmtMmSs(left)}` : '';
}

// ---------- weather channel (see weather.js) ----------
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
let lastForecastRead = 0;

// ---------- station bug ----------
function showBug(ch) {
  const bug = $('bug');
  if (!state.bugs || !ch?.icon || ch.bug === false) return (bug.hidden = true);
  bug.src = ch.icon;
  bug.hidden = false;
}

// ---------- on this day (channel 02) ----------
let otdCache = { date: '', events: [] };
let otdTimers = [];
function clearOtd() {
  otdTimers.forEach(clearTimeout);
  otdTimers = [];
  $('otd').hidden = true;
}
async function scheduleOnThisDay(ch, seq) {
  if (!ch?.daily) return;
  const today = new Date().toDateString();
  if (otdCache.date !== today) {
    const { body } = await api('/api/onthisday').catch(() => ({ body: {} }));
    otdCache = { date: today, events: body.events || [] };
  }
  if (seq !== state.tuneSeq || !otdCache.events.length) return;
  // Every three minutes, the same fact on every TV.
  const show = () => {
    if (seq !== state.tuneSeq) return;
    const ev = otdCache.events[Math.floor(serverNow() / 180e3) % otdCache.events.length];
    $('otd-year').textContent = ev.year;
    $('otd-text').textContent = ev.text;
    $('otd').hidden = false;
    otdTimers.push(setTimeout(() => ($('otd').hidden = true), 14000));
    otdTimers.push(setTimeout(show, 180e3 - (serverNow() % 180e3) + 500));
  };
  otdTimers.push(setTimeout(show, 15000));
}

// ---------- pop-up facts ----------
let bubbleTimers = [];
function clearBubbles() {
  bubbleTimers.forEach(clearTimeout);
  bubbleTimers = [];
  $('bubbles').innerHTML = '';
}
const SPOTS = [
  { left: '6vw', top: '14vh' }, { right: '6vw', top: '22vh' }, { left: '10vw', top: '52vh' }, { right: '9vw', top: '46vh' },
];
async function scheduleFacts(cur, seq) {
  if (!state.facts || !cur || cur.kind !== 'tape') return;
  const { body } = await api(`/api/facts?channelId=${encodeURIComponent(current().id)}`).catch(() => ({ body: {} }));
  if (seq !== state.tuneSeq || body.url !== cur.url || !body.facts?.length) return;
  // First one 40 seconds after tuning in (or after the tape starts), then every
  // four minutes, as long as the tape lasts.
  const first = Math.max(serverNow(), cur.startMs) + 40e3;
  body.facts.forEach((text, i) => {
    const at = first + i * 240e3;
    if (at < cur.endMs - 15e3) bubbleTimers.push(setTimeout(() => showBubble(text, i), at - serverNow()));
  });
}
function showBubble(text, i) {
  if (state.guideOpen) return;
  const b = document.createElement('div');
  b.className = 'bubble';
  b.textContent = text;
  Object.assign(b.style, SPOTS[i % SPOTS.length]);
  $('bubbles').appendChild(b);
  bubbleTimers.push(setTimeout(() => b.classList.add('out'), 9000));
  bubbleTimers.push(setTimeout(() => b.remove(), 9400));
}

// ---------- announcer ----------
const booth = new Audio();
async function announce(kind, seq, { after } = {}) {
  if (!state.announcer) return after?.();
  const { body } = await api(`/api/announce?channelId=${encodeURIComponent(current().id)}&kind=${kind}${state.profile ? `&profile=${encodeURIComponent(state.profile)}` : ''}`).catch(() => ({ body: {} }));
  if (seq !== state.tuneSeq) return;
  if (kind === 'upnext' && body.text) $('upnext-line').textContent = `“${body.text}”`;
  if (!body.audio || video.muted) return after?.();
  const before = video.volume;
  booth.src = body.audio;
  booth.volume = Math.min(1, before + 0.1);
  video.volume = before * 0.3; // duck the programme under the voice
  const done = () => {
    video.volume = before;
    after?.();
  };
  booth.onended = done;
  booth.onerror = done;
  booth.play().catch(done);
}

// ---------- cable guide channel ----------
async function startCableGuide(now, seq) {
  $('cableguide').hidden = false;
  tvEl.classList.add('cg');
  const t = serverNow();
  const q = state.profile ? `&profile=${encodeURIComponent(state.profile)}` : '';
  const [{ body: guide }, preview] = await Promise.all([
    api(`/api/guide?from=${t}&to=${t + 3 * 3600e3}${q}`).catch(() => ({ body: { rows: [] } })),
    now.preview ? api(`/api/channels/${encodeURIComponent(now.preview)}/now${profileQuery()}`).catch(() => null) : null,
  ]);
  if (seq !== state.tuneSeq) return;

  const rows = (guide.rows || []).filter((r) => r.type !== 'cableguide');
  const html = rows
    .map((r) => {
      const cur = r.slots.find((s) => s.startMs <= t && s.endMs > t);
      const nxt = r.slots.find((s) => s.startMs > t);
      const title = cur ? cur.title : r.type === 'tapes' ? 'Nothing taped yet' : r.name;
      return `<div class="cg-row"><div class="n">${esc(r.num)}${r.icon ? `<img src="${esc(r.icon)}" alt="">` : `<small>${esc(r.call)}</small>`}</div><div class="t">${esc(title)}</div>
        <div class="nx">${cur?.kind === 'offair' ? `Back on at <span class="mono">${fmtClock(cur.endMs)}</span>` : nxt ? `<span class="mono">${fmtClock(nxt.startMs)}</span>${esc(nxt.title)}` : ''}</div></div>`;
    })
    .join('');
  const list = $('cg-list');
  list.innerHTML = html + html; // twice, so the scroll loops seamlessly
  list.style.setProperty('--cg-time', `${Math.max(20, rows.length * 4)}s`);
  $('cg-clock').textContent = fmtClock(t);

  api(`/api/picks${profileQuery()}`)
    .then(({ body }) => {
      if (seq !== state.tuneSeq) return;
      const picks = body.picks || [];
      $('cg-picks').innerHTML = picks.length
        ? `<div class="eyebrow">Tonight's picks</div>${picks
            .slice(0, 4)
            .map((x) => `<div><span class="mono">${fmtClock(x.startMs, false)}</span>${esc(x.num)} · ${esc(x.title)}</div>`)
            .join('')}`
        : '';
    })
    .catch(() => {});

  const p = preview?.body;
  if (p?.channel) {
    $('cg-preview-label').innerHTML = `<b>${esc(p.channel.num)}</b>${esc(p.channel.name)}<br>${esc(p.showing || '')}`;
    const cur = p.current;
    if (p.mode === 'tv' && cur?.url && cur.kind !== 'upnext') playAt(cur, seq, { endTimer: false });
  } else {
    $('cg-preview-label').textContent = '';
  }
  retuneAt(now.previewUntil, seq);
}

// ---------- weather alert crawl ----------
let alertKey = '';
let lastCrawl = 0;
async function pollAlerts() {
  if (!state.power) return;
  const { body } = await api('/api/alerts').catch(() => ({ body: {} }));
  const list = body.alerts || [];
  const key = list.map((a) => a.title).join('|');
  const every = (body.everyMinutes ?? 15) * 60e3;
  if (list.length && (key !== alertKey || Date.now() - lastCrawl > every)) runCrawl(list);
  alertKey = key;
}
function runCrawl(list) {
  const text = list.map((a) => `${a.title}${a.summary ? ` — ${a.summary}` : ''}`).join('     ◆     ');
  const el = $('crawl-text');
  el.textContent = text;
  const secs = Math.max(20, Math.round(text.length * 0.13));
  el.style.setProperty('--crawl-time', `${secs}s`);
  el.style.animation = 'none';
  void el.offsetWidth; // restart the animation
  el.style.animation = '';
  $('crawl').hidden = false;
  lastCrawl = Date.now();
  clearTimeout(timers.crawl);
  timers.crawl = setTimeout(() => ($('crawl').hidden = true), secs * 2 * 1000 + 500);
}
setInterval(pollAlerts, 60e3);

// ---------- tuning ----------
function playAt(cur, seq, { music = false, endTimer = true } = {}) {
  video.src = cur.url;
  // Stations cut programmes at block changes, so don't rely on the file ending.
  clearTimeout(timers.end);
  if (endTimer && cur.endMs) {
    timers.end = setTimeout(() => {
      if (seq === state.tuneSeq && !state.shifted) tune(state.index, { quiet: true });
    }, Math.max(1000, cur.endMs - serverNow() + 400));
  }
  video.style.visibility = music ? 'hidden' : 'visible';
  video.addEventListener(
    'loadedmetadata',
    () => {
      if (seq !== state.tuneSeq) return;
      const target = (serverNow() - cur.startMs) / 1000;
      if (target > 1) video.currentTime = Math.min(target, Math.max(0, (video.duration || target) - 1));
      video.play().catch(() => {
        video.muted = true; // autostart without a click: browsers only allow silent autoplay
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
}

// The sign-off happened in the last ten minutes (so "goodnight" isn't said at 3 AM).
function isFreshOffAir(now) {
  const startedAgo = now.offAirStarted ? serverNow() - now.offAirStarted : Infinity;
  return startedAgo < 10 * 60e3;
}

function retuneAt(ms, seq) {
  clearTimeout(timers.mode);
  timers.mode = setTimeout(() => seq === state.tuneSeq && tune(state.index, { quiet: true }), Math.max(500, ms - serverNow() + 300));
}

async function tune(index, { quiet = false } = {}) {
  const n = state.channels.length;
  if (!n || !state.power) return;
  state.index = ((index % n) + n) % n;
  state.shifted = false;
  const seq = ++state.tuneSeq;
  const ch = current();
  if (ch.type === 'ondemand') return openVod();
  store.set('channel', ch.id);

  if (!quiet) {
    sfx.click();
    roll();
    staticOn();
    showOsd();
  }
  video.pause();
  hideLayers();
  const started = performance.now();

  let res;
  try {
    res = await api(`/api/channels/${encodeURIComponent(ch.id)}/now${profileQuery()}`);
  } catch {
    res = { status: 0, body: {} };
  }
  if (seq !== state.tuneSeq) return;

  state.now = res.status === 200 ? res.body : null;
  postState();
  if (res.status !== 200) {
    staticOn();
    noSignal(res.status === 503 ? 'Gathering tapes from the Archive…' : 'Can’t reach the box');
    showInfo(0);
    timers.mode = setTimeout(() => seq === state.tuneSeq && tune(state.index, { quiet: true }), 5000);
    return;
  }

  // Keep the static on for a beat, like a real tuner.
  const wait = Math.max(0, 350 - (performance.now() - started));
  await new Promise((r) => setTimeout(r, wait));
  if (seq !== state.tuneSeq) return;

  const now = res.body;
  const cur = now.current;
  if (!quiet && cur?.frame && (now.mode === 'tv' || now.mode === 'signoff') && cur.kind !== 'upnext') frameIn(cur.frame, seq);
  if (now.mode === 'offair') {
    video.removeAttribute('src');
    video.load();
    staticOff();
    $('offair').hidden = false;
    $('offair-until').textContent = `Back on at ${fmtClock(now.offAirUntil)}`;
    // Bedtime just started on a kids' channel: the announcer says goodnight first.
    if (ch.bedtime && isFreshOffAir(now) && state.goodnightFor !== now.offAirUntil) {
      state.goodnightFor = now.offAirUntil;
      announce('goodnight', seq, { after: () => seq === state.tuneSeq && toneOn() });
    } else toneOn();
    retuneAt(now.offAirUntil, seq);
  } else if (now.mode === 'empty') {
    staticOn();
    noSignal('No tapes yet · press R to tape what’s on any channel');
  } else if (now.mode === 'cableguide') {
    staticOff();
    await startCableGuide(now, seq);
  } else if (now.mode === 'weather') {
    staticOff();
    await startWeather(ch, {
      api,
      serverNow,
      clock: () => fmtClock(serverNow()),
      // The announcer reads the forecast, at most every 20 minutes per TV.
      onForecast: () => {
        if (Date.now() - lastForecastRead < 20 * 60e3) return;
        lastForecastRead = Date.now();
        announce('forecast', seq);
      },
    });
    if (cur) playAt(cur, seq, { music: true });
  } else if (cur && cur.kind === 'upnext') {
    video.removeAttribute('src');
    video.load();
    staticOff();
    $('upnext').hidden = false;
    $('upnext-line').textContent = '';
    renderUpNext();
    setTimeout(() => seq === state.tuneSeq && announce('upnext', seq), 1500);
    retuneAt(cur.endMs, seq);
  } else if (cur) {
    playAt(cur, seq);
    scheduleFacts(cur, seq);
    scheduleOnThisDay(ch, seq);
    showBug(ch);
    // Station block changes get an announcement, once per block.
    if (now.block) {
      const prev = state.lastBlocks[ch.id];
      state.lastBlocks[ch.id] = now.block;
      if (prev && prev !== now.block && cur.kind === 'tape' && serverNow() - cur.startMs < 120e3) announce('block', seq);
    }
  }
  if (!quiet) showInfo();
}

video.addEventListener('ended', () => {
  if (state.vod) {
    post('/api/ondemand/progress', { url: state.vod.url, position: video.duration, duration: video.duration }).catch(() => {});
    state.vod.position = 0;
    return stopVod();
  }
  // The file can end a moment before the schedule says it does; wait for the schedule.
  const seq = state.tuneSeq;
  const end = state.shifted ? 0 : state.now?.current?.endMs ?? 0;
  const wait = Math.min(10000, Math.max(0, end - serverNow() + 300));
  setTimeout(() => seq === state.tuneSeq && tune(state.index, { quiet: true }), wait);
});
video.addEventListener('error', () => {
  if (!video.getAttribute('src')) return;
  if (state.vod) {
    toast('Couldn’t play that tape', 3000);
    return stopVod();
  }
  const seq = state.tuneSeq;
  if (state.now?.mode === 'weather' || state.now?.mode === 'cableguide') {
    // Music is a nice-to-have: stay on the forecast and try the next track later.
    const end = state.now.current?.endMs ?? serverNow() + 60e3;
    video.removeAttribute('src');
    staticOff();
    return retuneAt(end, seq);
  }
  state.failures++;
  staticOn();
  noSignal('Signal lost');
  const cur = state.now?.current;
  const delay = state.failures < 3 || !cur ? 4000 : Math.max(4000, cur.endMs - serverNow() + 500);
  setTimeout(() => seq === state.tuneSeq && tune(state.index, { quiet: true }), delay);
});
// Stalled tapes: if nothing plays for a while, re-sync.
let lastTime = 0;
let stuckFor = 0;
setInterval(() => {
  if (state.vod || !state.now?.current || video.paused || state.guideOpen || !video.getAttribute('src')) return;
  if (video.currentTime === lastTime) stuckFor += 5;
  else stuckFor = 0;
  lastTime = video.currentTime;
  if (stuckFor >= 20) { stuckFor = 0; tune(state.index, { quiet: true }); }
}, 5000);

// ---------- VCR ----------
const livePos = () => {
  const cur = state.now?.current;
  return cur ? (serverNow() - cur.startMs) / 1000 : 0;
};
const canVcr = () => state.now && ['tv', 'signoff'].includes(state.now.mode) && video.getAttribute('src') && $('upnext').hidden;
function renderVcr() {
  const el = $('vcr');
  if (state.vod && state.power) {
    const show = video.paused || Date.now() < vodFlashUntil;
    el.hidden = !show;
    if (show) el.textContent = `${video.paused ? 'PAUSE ❚❚' : 'PLAY ▶'}  ${fmtHMS(video.currentTime)} / ${fmtHMS(video.duration)}`;
    return;
  }
  if (!state.shifted || !state.power) { el.hidden = true; return; }
  el.hidden = false;
  const behind = livePos() - video.currentTime;
  el.textContent = video.paused ? 'PAUSE ❚❚' : `PLAY ▶  −${fmtMmSs(behind)}`;
}
function vcrPause() {
  if (!canVcr()) return;
  state.shifted = true;
  if (video.paused) video.play().catch(() => {});
  else video.pause();
  renderVcr();
}
function vcrRewind() {
  if (!canVcr()) return;
  state.shifted = true;
  video.currentTime = Math.max(0, video.currentTime - 10);
  renderVcr();
}
function vcrForward() {
  if (!canVcr() || !state.shifted) return;
  const live = livePos();
  if (video.currentTime + 30 >= live - 1) return goLive();
  video.currentTime += 30;
  renderVcr();
}
function goLive() {
  if (!state.shifted) return;
  tune(state.index, { quiet: true });
  toast('LIVE', 1500);
}
async function rate(vote) {
  const ch = current();
  if (!ch) return;
  const { status, body } = await post('/api/ratings', { channelId: ch.id, vote }).catch(() => ({ status: 0, body: {} }));
  if (status !== 200) return toast('Nothing to rate here', 2000);
  if (vote === 'up') return toast(`▲ LIKED  “${body.title}”`, 2500);
  toast(`▼ NOPE  “${body.title}” won’t come back`, 2500);
  const seq = state.tuneSeq;
  setTimeout(() => seq === state.tuneSeq && tune(state.index), 2500); // flip past it
}

async function tapeIt() {
  const ch = current();
  if (!ch) return;
  const { status, body } = await post('/api/tapes', { channelId: ch.id }).catch(() => ({ status: 0, body: {} }));
  toast(status === 200 ? `● REC  Taped “${body.title}” to My Tapes` : 'Nothing to tape here', 3500);
}

// ---------- CRT ----------
function applyCrt() {
  tvEl.classList.toggle('crt', state.crt);
  store.set('crt', state.crt ? '1' : '0');
}
(function wobbleLoop() {
  setTimeout(() => {
    if (state.crt && Math.random() < 0.6) {
      tvEl.classList.add('wobble');
      setTimeout(() => tvEl.classList.remove('wobble'), 1300);
    }
    wobbleLoop();
  }, 40000 + Math.random() * 80000);
})();

// ---------- guide ----------
async function openGuide() {
  if (!state.power) return;
  loadChannels(); // pick up channels made from the phone
  state.guideOpen = true;
  sfx.select();
  state.guideSel = state.index;
  $('guide').hidden = false;
  tvEl.classList.add('guide-open'); // the picture shrinks into the preview box and keeps playing
  $('m-ui').classList.remove('show');
  clearBubbles();
  const from = Math.floor(serverNow() / 1800e3) * 1800e3;
  const to = from + 90 * 60e3;
  const times = $('grid-times');
  times.innerHTML = '';
  for (let t = from; t < to; t += 1800e3) {
    const d = document.createElement('div');
    d.textContent = fmtClock(t, false);
    times.appendChild(d);
  }
  const q = state.profile ? `&profile=${encodeURIComponent(state.profile)}` : '';
  const { body } = await api(`/api/guide?from=${from}&to=${to}${q}`).catch(() => ({ body: { rows: [] } }));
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
    label.innerHTML = '<span class="mono"></span><img alt=""><span class="call"></span>';
    label.children[0].textContent = r.num;
    label.children[1].src = r.icon || '';
    label.children[2].textContent = r.call;
    const slots = document.createElement('div');
    slots.className = 'row-slots';
    if (!r.slots.length) {
      const s = document.createElement('div');
      s.className = 'slot empty';
      s.style.left = '0';
      s.style.right = '0';
      s.textContent = r.type === 'tapes' ? 'Nothing taped yet' : r.building ? 'Gathering tapes…' : 'No signal';
      slots.appendChild(s);
    }
    for (const s of r.slots) {
      const a = Math.max(0, (s.startMs - from) / span);
      const b = Math.min(1, (s.endMs - from) / span);
      if (b <= a) continue;
      const el = document.createElement('div');
      el.className = 'slot' + (s.kind === 'offair' ? ' offair' : '') + (s.startMs <= t && s.endMs > t ? ' now' : '');
      el.style.left = `${a * 100}%`;
      el.style.width = `${(b - a) * 100}%`;
      el.textContent = s.title;
      el.title = s.title;
      slots.appendChild(el);
    }
    row.append(label, slots);
    row.addEventListener('click', () => {
      closeGuide();
      tuneById(r.id);
    });
    rows.appendChild(row);
  });
  const line = document.createElement('div');
  line.className = 'now-line';
  line.style.left = `calc(var(--label-w) + (100% - var(--label-w)) * ${(t - from) / span})`;
  rows.appendChild(line);

  const sel = state.guideRows[state.guideSel];
  const nowSlot = sel?.slots.find((s) => s.startMs <= t && s.endMs > t);
  $('guide-eyebrow').textContent = sel ? `Now · Channel ${sel.num}` : '';
  $('guide-prev-num').textContent = sel ? sel.num : '--';
  $('guide-title').textContent = nowSlot ? nowSlot.title : sel?.name || '';
  $('guide-blurb').textContent = sel ? nowSlot?.blurb || `${sel.name}. ${sel.blurb}` : '';
  state.guideRange = [from, to];
  rows.querySelector('.row.sel')?.scrollIntoView({ block: 'nearest' });
}
function moveGuide(d) {
  if (!state.guideRows?.length) return;
  state.guideSel = (state.guideSel + d + state.guideRows.length) % state.guideRows.length;
  renderGuide(...state.guideRange);
}
function closeGuide() {
  state.guideOpen = false;
  $('guide').hidden = true;
  tvEl.classList.remove('guide-open');
}
async function tuneById(id) {
  let i = state.channels.findIndex((c) => c.id === id);
  if (i < 0) {
    await loadChannels(); // a channel made since this TV turned on
    i = state.channels.findIndex((c) => c.id === id);
  }
  if (i >= 0) tune(i);
}

// ---------- power and profiles ----------
let profileSel = 0;
let pinFor = null;
let pinDigits = '';

function renderProfiles() {
  const box = $('profiles');
  box.innerHTML = '';
  const list = state.profiles.length ? state.profiles : [{ id: '', name: 'Turn on' }];
  list.forEach((p, i) => {
    const b = document.createElement('button');
    b.textContent = state.profiles.length ? p.name : 'Turn on';
    if (i === profileSel) b.className = 'sel';
    b.addEventListener('click', () => { profileSel = i; chooseProfile(); });
    box.appendChild(b);
  });
}
function chooseProfile() {
  const p = state.profiles[profileSel];
  if (p && p.locked && p.id !== state.profile) {
    pinFor = p;
    pinDigits = '';
    $('pin-name').textContent = p.name;
    $('pin-dots').textContent = '· · · ·';
    $('pin').hidden = false;
    $('power-hint').hidden = true;
    return;
  }
  powerOn(p ? p.id : '');
}
async function pinDigit(d) {
  pinDigits += d;
  $('pin-dots').textContent = (pinDigits.replace(/./g, '● ') + '· · · · ').slice(0, 7);
  if (pinDigits.length < 4) return;
  const { status } = await post(`/api/profiles/${encodeURIComponent(pinFor.id)}/unlock`, { pin: pinDigits }).catch(() => ({ status: 0 }));
  if (status === 200) {
    const id = pinFor.id;
    pinFor = null;
    $('pin').hidden = true;
    $('power-hint').hidden = false;
    powerOn(id);
  } else {
    pinDigits = '';
    $('pin-dots').textContent = 'Try again';
  }
}

async function loadChannels() {
  const was = current()?.id;
  try {
    const { body } = await api(`/api/channels${profileQuery()}`);
    state.channels = body.channels || [];
  } catch {
    return;
  }
  const i = state.channels.findIndex((c) => c.id === was);
  if (i >= 0) state.index = i;
}

async function powerOn(profileId = state.profile) {
  if (state.power) return;
  state.profile = profileId || '';
  store.set('profile', state.profile);
  $('power').hidden = true;
  state.power = true;
  if (!audio) {
    try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch {}
  }
  audio?.resume?.();
  sfx.powerOn();
  tvEl.classList.remove('powering-off');
  tvEl.classList.add('powering-on');
  setTimeout(() => tvEl.classList.remove('powering-on'), 900);
  document.documentElement.requestFullscreen?.().catch(() => {});
  await loadChannels();
  const i = state.channels.findIndex((c) => c.id === store.get('channel'));
  state.index = i >= 0 ? i : 0;
  state.index = liveIndex();
  tune(state.index);
  alertKey = '';
  setTimeout(pollAlerts, 4000);
}
function powerOff() {
  if (!state.power) return;
  state.power = false;
  state.tuneSeq++;
  sfx.powerOff();
  // The picture collapses to a line, then a dot, before the power screen.
  tvEl.classList.add('powering-off');
  setTimeout(() => { tvEl.classList.remove('powering-off'); finishPowerOff(); }, 520);
}
function finishPowerOff() {
  if (state.power) return;
  closeGuide();
  hideLayers();
  staticOff();
  video.pause();
  video.removeAttribute('src');
  video.load();
  ['osd', 'onair', 'info'].forEach((id) => $(id).classList.remove('show'));
  profileSel = Math.max(0, state.profiles.findIndex((p) => p.id === state.profile));
  renderProfiles();
  $('power').hidden = false;
  postState();
}

// Channel up/down skips the On Demand channel (get there with 00, D or the guide).
function flip(d) {
  const n = state.channels.length;
  let i = state.index;
  for (let k = 0; k < n; k++) {
    i = (((i + d) % n) + n) % n;
    if (state.channels[i]?.type !== 'ondemand') break;
  }
  return tune(i);
}

// ---------- one place every input goes through ----------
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
function setVolume(d) {
  video.volume = Math.min(1, Math.max(0, Math.round((video.volume + d) * 20) / 20));
  video.muted = false;
  showVolume();
  sfx.tick();
}
function showVolume() {
  const n = video.muted ? 0 : Math.round(video.volume * 20);
  const el = $('volume');
  el.innerHTML = `<span class="vol-label">${video.muted ? 'MUTE' : 'VOLUME'}</span><span class="vol-bars">${'<i class="on"></i>'.repeat(n)}${'<i></i>'.repeat(20 - n)}</span><span class="vol-num">${n}</span>`;
  el.classList.toggle('muted', video.muted);
  flash(el, 1800);
}

// ---------- On Demand ----------
// A menu of every programme the box has found: categories on the left,
// programmes on the right. Plays from where you left off.
const vod = { open: false, cats: [], ci: 0, items: [], ii: 0, focus: 'cats', title: '', fromMenu: false, loadSeq: 0, detail: false, btn: 0, cols: 4 };
let vodSaveTimer = null;
let vodFlashUntil = 0;
const fmtHMS = (sec) => {
  sec = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(sec % 60)}` : `${m}:${pad(sec % 60)}`;
};

async function openVod({ search = null, catId = null } = {}) {
  if (!state.power) return;
  if (state.vod) stopVod({ toMenu: false });
  state.tuneSeq++;
  closeGuide();
  hideLayers();
  staticOff();
  video.pause();
  video.removeAttribute('src');
  video.load();
  ['osd', 'onair', 'info'].forEach((id) => $(id).classList.remove('show'));
  vod.open = true;
  $('vod').hidden = false;
  $('m-ui').classList.remove('show');
  postState();
  const { body } = await api(`/api/ondemand${profileQuery()}`).catch(() => ({ body: {} }));
  vod.cats = body.categories || [];
  if (search) {
    vod.cats = [{ id: `search:${search}`, name: `Search: “${search}”` }, ...vod.cats];
    vod.ci = 0;
  } else {
    const i = vod.cats.findIndex((c) => c.id === (catId || vod.cats[vod.ci]?.id));
    vod.ci = i >= 0 ? i : 0;
  }
  vod.focus = search ? 'items' : 'cats';
  await loadVodItems();
}
async function loadVodItems() {
  const seq = ++vod.loadSeq;
  const cat = vod.cats[vod.ci];
  vod.items = [];
  vod.ii = 0;
  renderVod();
  if (!cat) return;
  const q = state.profile ? `profile=${encodeURIComponent(state.profile)}` : '';
  const path = cat.id.startsWith('search:')
    ? `/api/ondemand/search?q=${encodeURIComponent(cat.id.slice(7))}&${q}`
    : `/api/ondemand/${encodeURIComponent(cat.id)}?${q}`;
  const { body } = await api(path).catch(() => ({ body: {} }));
  if (seq !== vod.loadSeq) return;
  vod.items = body.items || [];
  vod.title = body.title || cat.name;
  renderVod();
}
// ---------- the video store ----------
const vodCols = () => Math.max(2, Math.floor((($('vod-items').clientWidth || 900) + 16) / (isPhone() ? 112 : 196)));
const art = (it) => it.poster || it.still || it.thumb || '';
const hue = (t) => [...String(t)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
const mins = (s) => Math.round((s || 0) / 60);

function tapeBox(it, i) {
  const sel = vod.focus === 'items' && i === vod.ii;
  return `<button type="button" class="tape-box${sel ? ' focus' : ''}" data-i="${i}" aria-label="${esc(it.title)}">
    <div class="cover" style="--h:${hue(it.title)}">
      ${art(it) ? `<img src="${esc(art(it))}" alt="" loading="lazy" class="${it.poster ? 'poster' : ''}" onerror="this.remove()">` : ''}
      ${it.channel ? `<span class="badge mono">${esc(it.channel.num)}</span>` : ''}
      ${it.position ? `<span class="sticker">${mins(it.position)} min in</span>` : ''}
      <span class="cover-title">${esc(it.title)}</span>
    </div></button>`;
}

function backOfBox(it) {
  const meta = [it.year && !String(it.title).includes(String(it.year)) ? it.year : '', it.duration ? `${mins(it.duration)} min` : '', it.channel?.name].filter(Boolean).join(' · ');
  const buttons = it.position
    ? [['keep', `▶ Keep watching (${mins(it.position)} min in)`], ['rewind', '◀◀ Be kind, rewind']]
    : [['keep', '▶ Rent it']];
  return `<div class="box-back-in" role="dialog" aria-label="${esc(it.title)}">
    <div class="bb-cover" style="--h:${hue(it.title)}">${art(it) ? `<img src="${esc(art(it))}" alt="" class="${it.poster ? 'poster' : ''}" onerror="this.remove()">` : ''}<span class="cover-title">${esc(it.title)}</span></div>
    <div class="bb-text">
      <div class="eyebrow">${esc(it.channel ? `Aisle ${it.channel.num} · ${it.channel.name}` : 'On Demand')}</div>
      <h2>${esc(it.title)}</h2>
      ${meta ? `<div class="bb-meta">${esc(meta)}</div>` : ''}
      ${it.episode ? `<div class="bb-ep">${esc(it.episode)}</div>` : ''}
      ${it.blurb ? `<p class="bb-blurb">${esc(it.blurb)}</p>` : ''}
      ${it.episodeAbout || it.about ? `<p class="bb-about">${esc((it.episodeAbout || it.about).slice(0, 420))}</p>` : ''}
      ${it.show?.about && !it.episodeAbout ? `<p class="bb-about"><b>About ${esc(it.show.name)}.</b> ${esc(it.show.about.slice(0, 320))}…</p>` : ''}
      <div class="bb-buttons">${buttons.map(([act, label], k) => `<button type="button" data-act="${act}" class="${k === vod.btn ? 'focus' : ''}">${label}</button>`).join('')}</div>
    </div>
    <button type="button" class="bb-close" data-act="close" aria-label="Put it back">✕</button>
  </div>`;
}

function renderVod() {
  $('vod-clock').textContent = fmtClock(serverNow());
  const cat = vod.cats[vod.ci];
  $('vod-title').textContent = cat ? cat.name : 'Shelves are empty';
  $('vod-cats').innerHTML = vod.cats
    .map((c, i) => `<button type="button" class="vod-cat aisle${i === vod.ci ? ' sel' : ''}${vod.focus === 'cats' && i === vod.ci ? ' focus' : ''}">
      <span class="aisle-no mono">${i + 1}</span>${c.icon ? `<img src="${esc(c.icon)}" alt="">` : '<span class="vod-dot"></span>'}<span class="n">${esc(c.name)}</span>${c.count ? `<span class="c mono">${c.count}</span>` : ''}</button>`)
    .join('') || '<div class="dim" style="padding:12px">The box hasn’t found any tapes yet.</div>';
  const cols = vodCols();
  vod.cols = cols;
  if (!vod.items.length) {
    $('vod-items').innerHTML = `<div class="dim" style="padding:18px 0">${cat ? 'Stocking the shelves…' : ''}</div>`;
  } else {
    let html = '';
    for (let r = 0; r < vod.items.length; r += cols) {
      html += `<div class="shelf" style="--cols:${cols}">${vod.items.slice(r, r + cols).map((it, k) => tapeBox(it, r + k)).join('')}</div>`;
    }
    $('vod-items').innerHTML = html;
  }
  const d = $('vod-detail');
  if (vod.detail && vod.items[vod.ii]) {
    d.innerHTML = backOfBox(vod.items[vod.ii]);
    d.hidden = false;
  } else d.hidden = true;
  document.querySelector('#vod-cats .sel')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  document.querySelector('#vod-items .focus')?.scrollIntoView({ block: 'nearest' });
  $('vod-hint').textContent = vod.detail
    ? 'OK  Choose   ◀ ▶  Switch   BACK  Put it back'
    : vod.focus === 'cats' ? 'OK / ▶  Browse this aisle   ▲ ▼  Aisles   BACK  Live TV' : 'OK  Look at the box   ◀ ▶ ▲ ▼  Browse   BACK  Aisles';
}

function openBox(i) {
  vod.ii = i;
  vod.focus = 'items';
  vod.detail = true;
  vod.btn = 0;
  renderVod();
}
function boxAction(act) {
  const it = vod.items[vod.ii];
  if (!it) return;
  if (act === 'close') {
    vod.detail = false;
    return renderVod();
  }
  vod.detail = false;
  if (act === 'rewind') return rewindThen(() => playVod({ ...it, position: 0 }, { fromMenu: true }));
  playVod(it, { fromMenu: true });
}

// The VCR rewinding: a second and a half of squiggly lines before it plays.
function rewindThen(next) {
  const el = $('rewind');
  el.hidden = false;
  post('/api/ondemand/progress', { url: vod.items[vod.ii]?.url, position: 0, duration: 1 }).catch(() => {});
  setTimeout(() => {
    el.hidden = true;
    next();
  }, 1600);
}

$('vod-cats').addEventListener('click', (e) => {
  const el = e.target.closest('.vod-cat');
  if (!el) return;
  vod.ci = [...$('vod-cats').children].indexOf(el);
  vod.detail = false;
  loadVodItems().then(() => {
    vod.focus = 'items';
    vod.ii = 0;
    renderVod();
  });
});
$('vod-items').addEventListener('click', (e) => {
  const el = e.target.closest('.tape-box');
  if (el) openBox(Number(el.dataset.i)); // one tap: turn the box over
});
$('vod-detail').addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act) return boxAction(act);
  if (e.target === $('vod-detail')) boxAction('close'); // tapped outside the box
});
window.addEventListener('resize', () => vod.open && renderVod());

let vodCatTimer = null;
function vodKey(cmd) {
  if (vod.detail) {
    const n = vod.items[vod.ii]?.position ? 2 : 1;
    if (['left', 'right', 'up', 'down'].includes(cmd)) {
      vod.btn = (vod.btn + 1) % n;
      return renderVod();
    }
    if (cmd === 'ok') return boxAction(vod.btn === 1 ? 'rewind' : 'keep');
    if (cmd === 'back' || cmd === 'ondemand') return boxAction('close');
    if (cmd === 'power') return powerOff();
    return;
  }
  if (vod.focus === 'cats') {
    if (cmd === 'up' || cmd === 'down') {
      if (!vod.cats.length) return;
      vod.ci = (vod.ci + (cmd === 'down' ? 1 : -1) + vod.cats.length) % vod.cats.length;
      renderVod();
      clearTimeout(vodCatTimer);
      vodCatTimer = setTimeout(loadVodItems, 250); // don't load every aisle flicked past
      return;
    }
    if (cmd === 'right' || cmd === 'ok') {
      if (vod.items.length) {
        vod.focus = 'items';
        vod.ii = 0;
      }
      return renderVod();
    }
    if (cmd === 'back' || cmd === 'ondemand' || cmd === 'left') return closeVod();
  } else {
    const cols = vod.cols || 4;
    const last = vod.items.length - 1;
    if (cmd === 'left') {
      if (vod.ii % cols === 0) vod.focus = 'cats';
      else vod.ii--;
      return renderVod();
    }
    if (cmd === 'right') {
      vod.ii = Math.min(last, vod.ii + 1);
      return renderVod();
    }
    if (cmd === 'up') {
      if (vod.ii - cols >= 0) vod.ii -= cols;
      return renderVod();
    }
    if (cmd === 'down') {
      vod.ii = Math.min(last, vod.ii + cols);
      return renderVod();
    }
    if (cmd === 'ok') return openBox(vod.ii);
    if (cmd === 'back') {
      vod.focus = 'cats';
      return renderVod();
    }
    if (cmd === 'ondemand') return closeVod();
  }
  if (cmd === 'power') return powerOff();
  if (cmd === 'live') return closeVod();
  if (cmd === 'tune' || cmd === 'digit' || cmd === 'guide') {
    closeVod({ retune: false });
    return 'pass'; // let the normal handler do it
  }
}
function closeVod({ retune = true } = {}) {
  vod.open = false;
  vod.detail = false;
  $('vod').hidden = true;
  if (retune) tune(liveIndex());
}
// The channel to go back to: the last one watched, never On Demand itself.
function liveIndex() {
  if (state.channels[state.index]?.type !== 'ondemand') return state.index;
  const i = state.channels.findIndex((c) => c.type !== 'ondemand');
  return i >= 0 ? i : 0;
}

// Play a programme: from the menu, or by address from the phone.
async function playVod(itemOrUrl, { fromMenu = false } = {}) {
  let item = itemOrUrl;
  if (typeof itemOrUrl === 'string') {
    const { status, body } = await api(`/api/ondemand/item?url=${encodeURIComponent(itemOrUrl)}`).catch(() => ({ status: 0 }));
    item = status === 200 ? body : { url: itemOrUrl, title: 'On Demand', blurb: '', position: 0 };
  }
  if (!item?.url) return;
  state.tuneSeq++;
  closeGuide();
  hideLayers();
  staticOff();
  vod.open = false;
  $('vod').hidden = true;
  vod.fromMenu = fromMenu;
  state.vod = item;
  state.shifted = false;
  video.style.visibility = 'visible';
  video.src = item.url;
  video.addEventListener(
    'loadedmetadata',
    () => {
      if (item.position > 30 && item.position < (video.duration || Infinity) - 60) {
        video.currentTime = item.position;
        toast(`Picking up at ${fmtHMS(item.position)}`, 3000);
      }
      video.play().catch(() => {
        video.muted = true;
        video.play().catch(() => {});
      });
    },
    { once: true }
  );
  clearInterval(vodSaveTimer);
  vodSaveTimer = setInterval(saveVodSpot, 15000);
  postState();
  showInfo(6000);
}
function saveVodSpot() {
  const item = state.vod;
  if (!item || !video.duration) return;
  item.position = video.currentTime;
  post('/api/ondemand/progress', { url: item.url, position: video.currentTime, duration: video.duration }).catch(() => {});
}
function stopVod({ toMenu = true } = {}) {
  saveVodSpot();
  clearInterval(vodSaveTimer);
  const back = toMenu && vod.fromMenu;
  state.vod = null;
  video.pause();
  if (back) openVod({ catId: vod.cats[vod.ci]?.id });
  else if (toMenu) tune(liveIndex());
}
function vodPlaybackKey(cmd) {
  const flash = () => {
    vodFlashUntil = Date.now() + 3000;
    renderVcr();
  };
  if (cmd === 'pause' || cmd === 'ok') {
    if (video.paused) video.play();
    else video.pause();
    return flash();
  }
  if (cmd === 'left' || cmd === 'rewind') {
    video.currentTime = Math.max(0, video.currentTime - 10);
    return flash();
  }
  if (cmd === 'right' || cmd === 'forward') {
    video.currentTime = Math.min((video.duration || 1e9) - 1, video.currentTime + 30);
    return flash();
  }
  if (cmd === 'back' || cmd === 'ondemand') return stopVod();
  if (cmd === 'info') return showInfo();
  if (['live', 'up', 'down', 'guide', 'tune', 'digit', 'power'].includes(cmd)) {
    stopVod({ toMenu: false });
    if (cmd === 'live') return tune(liveIndex());
    return 'pass';
  }
  return 'pass';
}

function action(cmd, arg) {
  // Menu sounds: a tick to move, a chime to choose, a blip to go back.
  if (!state.power || state.guideOpen || (vod.open && !state.vod)) {
    if (['up', 'down', 'left', 'right'].includes(cmd)) sfx.tick();
    else if (cmd === 'ok') sfx.select();
    else if (cmd === 'back') sfx.back();
  }
  if (state.power && cmd === 'play') return playVod(String(arg));
  if (state.power && cmd === 'search') return openVod({ search: String(arg || '').slice(0, 80) });
  if (state.power && state.vod && vodPlaybackKey(cmd) !== 'pass') return;
  if (state.power && vod.open && vodKey(cmd) !== 'pass') return;
  if (!state.power) {
    if (pinFor) {
      if (cmd === 'digit') pinDigit(String(arg));
      else if (cmd === 'back') { pinFor = null; $('pin').hidden = true; $('power-hint').hidden = false; }
      return;
    }
    const n = Math.max(1, state.profiles.length);
    if (cmd === 'left' || cmd === 'up') { profileSel = (profileSel - 1 + n) % n; renderProfiles(); }
    else if (cmd === 'right' || cmd === 'down') { profileSel = (profileSel + 1) % n; renderProfiles(); }
    else if (cmd === 'power') powerOn(state.profile); // remote: back on, same profile
    else if (cmd === 'ok' || cmd === 'any') chooseProfile();
    return;
  }
  if (state.guideOpen) {
    if (cmd === 'down') return moveGuide(1);
    if (cmd === 'up') return moveGuide(-1);
    if (cmd === 'ok') { closeGuide(); return tuneById(state.guideRows?.[state.guideSel]?.id); }
    if (cmd === 'back' || cmd === 'guide') return closeGuide();
  }
  switch (cmd) {
    case 'up': return flip(1);
    case 'down': return flip(-1);
    case 'ondemand': sfx.select(); return openVod();
    case 'tune': return tuneById(arg);
    case 'digit': return enterDigit(String(arg));
    case 'ok':
    case 'guide': return openGuide();
    case 'info': showOsd(); return showInfo();
    case 'back': return state.shifted ? goLive() : ['osd', 'onair', 'info'].forEach((id) => $(id).classList.remove('show'));
    case 'mute': video.muted = !video.muted; return showVolume();
    case 'volup': return setVolume(0.05);
    case 'voldown': return setVolume(-0.05);
    case 'power': return powerOff();
    case 'crt': state.crt = !state.crt; applyCrt(); return toast(state.crt ? 'CRT ON' : 'CRT OFF', 1200);
    case 'pause': return vcrPause();
    case 'rewind':
    case 'left': return vcrRewind();
    case 'forward':
    case 'right': return vcrForward();
    case 'live': return goLive();
    case 'tape': return tapeIt();
    case 'bug':
      state.bugs = !state.bugs;
      store.set('bugs', state.bugs ? '1' : '0');
      if (state.bugs && state.now?.mode === 'tv') showBug(current());
      else $('bug').hidden = true;
      return toast(state.bugs ? 'STATION BUG ON' : 'STATION BUG OFF', 1200);
    case 'like': return rate('up');
    case 'nope': return rate('down');
    case 'facts':
      state.facts = !state.facts;
      store.set('facts', state.facts ? '1' : '0');
      if (!state.facts) clearBubbles();
      else scheduleFacts(state.now?.current, state.tuneSeq);
      return toast(state.facts ? 'POP-UP FACTS ON' : 'POP-UP FACTS OFF', 1500);
    case 'announcer':
      state.announcer = !state.announcer;
      store.set('announcer', state.announcer ? '1' : '0');
      return toast(state.announcer ? 'ANNOUNCER ON' : 'ANNOUNCER OFF', 1500);
    case 'fullscreen': return document.fullscreenElement ? document.exitFullscreen() : tvEl.requestFullscreen?.();
  }
}

const KEYS = {
  ArrowUp: 'up', PageUp: 'up', ChannelUp: 'up',
  ArrowDown: 'down', PageDown: 'down', ChannelDown: 'down',
  ArrowLeft: 'left', ArrowRight: 'right',
  Enter: 'ok', Escape: 'back', Backspace: 'back', BrowserBack: 'back',
  g: 'guide', i: 'info', ' ': 'info', m: 'mute', c: 'crt', p: 'pause', k: 'pause', MediaPlayPause: 'pause',
  l: 'live', r: 'tape', f: 'fullscreen', u: 'like', n: 'nope', v: 'facts', a: 'announcer', b: 'bug', d: 'ondemand', '+': 'volup', '=': 'volup', '-': 'voldown', o: 'power',
  MediaRewind: 'rewind', MediaFastForward: 'forward',
};
document.addEventListener('keydown', (e) => {
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (/^[0-9]$/.test(k)) action('digit', k);
  else if (KEYS[k]) action(KEYS[k]);
  else if (!state.power && !pinFor) action('any');
  else return;
  e.preventDefault();
});

$('btn-up').addEventListener('click', () => action('up'));
$('btn-down').addEventListener('click', () => action('down'));
$('btn-guide').addEventListener('click', () => action('guide'));

// ---------- game controller (Steam, Xbox, PlayStation pads) ----------
const PAD = { 12: 'up', 13: 'down', 14: 'left', 15: 'right', 0: 'ok', 1: 'back', 2: 'info', 3: 'tape', 4: 'pause', 5: 'live', 6: 'nope', 7: 'like', 9: 'guide', 8: 'ondemand', 10: 'facts' };
const padDown = new Set();
(function pollPads() {
  for (const pad of navigator.getGamepads?.() || []) {
    if (!pad) continue;
    pad.buttons.forEach((b, i) => {
      const key = `${pad.index}:${i}`;
      if (b.pressed && !padDown.has(key)) {
        padDown.add(key);
        if (PAD[i]) action(!state.power && !pinFor && i === 0 ? 'ok' : PAD[i]);
      } else if (!b.pressed) padDown.delete(key);
    });
  }
  requestAnimationFrame(pollPads);
})();

// ---------- mouse ----------
let idleTimer;
function wake() {
  tvEl.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => tvEl.classList.add('idle'), 3000);
  if (state.power && !state.guideOpen) { showOsd(4000); showInfo(4000); }
}
tvEl.addEventListener('mousemove', (e) => !isPhone() && wake(e));

// Phones: tap shows the overlay, swipe up/down changes channel.
let touch0 = null;
tvEl.addEventListener('touchstart', (e) => {
  const t = e.touches[0];
  touch0 = { x: t.clientX, y: t.clientY, at: Date.now(), target: e.target };
}, { passive: true });
tvEl.addEventListener('touchend', (e) => {
  if (!touch0 || !state.power || state.guideOpen || vod.open) return (touch0 = null);
  const t = e.changedTouches[0];
  const dx = t.clientX - touch0.x;
  const dy = t.clientY - touch0.y;
  const onControl = touch0.target.closest('button, a, .m-top, .m-bottom');
  touch0 = null;
  if (Math.abs(dy) > 60 && Math.abs(dy) > Math.abs(dx) * 1.5) {
    if (state.vod) return;
    action(dy < 0 ? 'up' : 'down');
    return;
  }
  if (!onControl && Math.abs(dx) < 12 && Math.abs(dy) < 12) {
    const ui = $('m-ui');
    if (ui.classList.contains('show')) ui.classList.remove('show');
    else showPhone(5000);
  }
});
$('m-ui').addEventListener('click', (e) => {
  const a = e.target.closest('[data-a]')?.dataset.a;
  if (a) {
    action(a);
    if (a === 'up' || a === 'down') showPhone(4000);
  }
});

// ---------- remote control link ----------
function postState() {
  const ch = current();
  post(`/api/screens/${state.screenId}/state`, {
    name: state.name,
    power: state.power,
    profile: state.profile,
    channel: ch && state.power ? { id: ch.id, num: ch.num, name: ch.name } : null,
    showing: !state.power ? '' : state.vod ? `On Demand: ${state.vod.title}` : vod.open ? 'On Demand menu' : state.now?.showing || '',
  }).catch(() => {});
}
function connectRemote() {
  const es = new EventSource(`/api/screens/${state.screenId}/events?name=${encodeURIComponent(state.name)}`);
  es.addEventListener('command', (e) => {
    try {
      const { cmd, arg } = JSON.parse(e.data);
      action(cmd, arg);
    } catch {}
  });
  es.addEventListener('open', postState);
}

// ---------- start ----------
(async function start() {
  applyCrt();
  try {
    const { body } = await api('/api/profiles');
    state.profiles = body.profiles || [];
    state.sounds = body.sounds !== false;
  } catch {}
  profileSel = Math.max(0, state.profiles.findIndex((p) => p.id === state.profile));
  renderProfiles();
  connectRemote();
  postState();
  if (params.has('autostart')) powerOn(params.get('profile') ?? state.profile);
})();
