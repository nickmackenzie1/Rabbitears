// The Local Forecast channel: a live sky, animated icons and a rotation of
// screens (conditions, hourly, radar, forecast, week, almanac, warnings),
// kept in step across every TV by the shared clock.

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const $ = (id) => document.getElementById(id);

// ---------- animated icons ----------
const CLOUD = 'M18 46h30a11 11 0 0 0 0-22 15 15 0 0 0-29 4A9 9 0 0 0 18 46z';
export function icon(kind, isDay = true, size = '1em') {
  const sun = `<g class="wxi-sun"><circle cx="32" cy="32" r="11" fill="#FFD24A"/><g class="wxi-rays" stroke="#FFD24A" stroke-width="3.5" stroke-linecap="round">
    ${Array.from({ length: 8 }, (_, i) => `<line x1="32" y1="9" x2="32" y2="15" transform="rotate(${i * 45} 32 32)"/>`).join('')}</g></g>`;
  const moon = `<g class="wxi-moon"><path d="M40 14a18 18 0 1 0 10 30 14 14 0 0 1-10-30z" fill="#E8EEFC"/>
    <circle class="wxi-star" cx="14" cy="14" r="1.6" fill="#fff"/><circle class="wxi-star s2" cx="52" cy="10" r="1.2" fill="#fff"/></g>`;
  const cloud = (cls = '', fill = '#E8EEFC', dy = 0) => `<path class="wxi-cloud ${cls}" d="${CLOUD}" transform="translate(0 ${dy})" fill="${fill}"/>`;
  let body;
  switch (kind) {
    case 'sun':
      body = isDay ? sun : moon;
      break;
    case 'partly':
      body = `<g transform="translate(-8 -8) scale(.85)">${isDay ? sun : moon}</g>${cloud('drift', '#E8EEFC', 6)}`;
      break;
    case 'cloud':
      body = `${cloud('drift slow', '#9FB0CF', -6)}${cloud('drift', '#E8EEFC', 4)}`;
      break;
    case 'rain':
      body = `${cloud('', '#C9D3EA', -6)}<g class="wxi-rain" stroke="#7FB2FF" stroke-width="3" stroke-linecap="round">
        <line x1="22" y1="46" x2="19" y2="54"/><line class="d2" x1="32" y1="46" x2="29" y2="54"/><line class="d3" x1="42" y1="46" x2="39" y2="54"/></g>`;
      break;
    case 'snow':
      body = `${cloud('', '#E8EEFC', -6)}<g class="wxi-snow" fill="#fff"><circle cx="22" cy="48" r="2.6"/><circle class="d2" cx="32" cy="50" r="2.6"/><circle class="d3" cx="42" cy="48" r="2.6"/></g>`;
      break;
    case 'storm':
      body = `${cloud('', '#8E9AB8', -6)}<path class="wxi-bolt" d="M33 40l-7 11h6l-4 10 11-14h-6l4-7z" fill="#FFD24A"/>`;
      break;
    case 'fog':
      body = `<g class="wxi-fog" stroke="#E8EEFC" stroke-width="4" stroke-linecap="round"><line x1="10" y1="24" x2="54" y2="24"/><line class="d2" x1="6" y1="34" x2="50" y2="34"/><line class="d3" x1="12" y1="44" x2="56" y2="44"/></g>`;
      break;
    default:
      body = cloud();
  }
  return `<svg class="wxi" style="width:${size};height:${size}" viewBox="0 0 64 64" aria-hidden="true">${body}</svg>`;
}

// ---------- the sky behind everything ----------
let skyRaf = null;
function setSky(w) {
  const sky = $('wx-sky');
  const c = w.current;
  const wet = ['rain', 'snow', 'storm'].includes(c.icon);
  const kind = c.icon === 'storm' ? 'storm' : !c.isDay ? 'night' : ['cloud', 'fog', 'rain', 'snow'].includes(c.icon) ? 'grey' : 'clear';
  sky.className = `wx-sky ${kind} clouds-${c.icon === 'sun' ? 0 : c.icon === 'partly' ? 1 : 2}`;
  // Rain or snow falling across the whole screen, slanted by the wind.
  const canvas = $('wx-precip');
  cancelAnimationFrame(skyRaf);
  const ctx = canvas.getContext('2d');
  if (!wet) return ctx.clearRect(0, 0, canvas.width, canvas.height);
  const snow = c.icon === 'snow';
  const W = (canvas.width = 960);
  const H = (canvas.height = 540);
  const n = snow ? 140 : 180;
  const slant = Math.max(-3, Math.min(3, Math.sin(((c.windDeg + 180) * Math.PI) / 180) * (c.wind / 12)));
  const drops = Array.from({ length: n }, () => ({ x: Math.random() * W, y: Math.random() * H, v: snow ? 0.6 + Math.random() * 1.2 : 7 + Math.random() * 6, r: snow ? 1 + Math.random() * 2.2 : 0, p: Math.random() * 6 }));
  const step = () => {
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.strokeStyle = 'rgba(170,200,255,.55)';
    ctx.lineWidth = 1.2;
    for (const d of drops) {
      if (snow) {
        d.p += 0.02;
        d.x += slant * 0.4 + Math.sin(d.p) * 0.4;
        d.y += d.v;
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
        ctx.fill();
      } else {
        d.x += slant;
        d.y += d.v;
        ctx.beginPath();
        ctx.moveTo(d.x, d.y);
        ctx.lineTo(d.x - slant * 2, d.y - 12);
        ctx.stroke();
      }
      if (d.y > H + 12) { d.y = -12; d.x = Math.random() * W; }
      if (d.x > W + 12) d.x = -12;
      if (d.x < -12) d.x = W + 12;
    }
    skyRaf = requestAnimationFrame(step);
  };
  step();
}

// ---------- helpers ----------
const pad = (n) => String(n).padStart(2, '0');
const dayName = (date, i) => (i === 0 ? 'Today' : new Date(`${date}T12:00:00`).toLocaleDateString('en-CA', { weekday: 'short' }));
const hourLabel = (h) => (h === 0 ? '12a' : h < 12 ? `${h}a` : h === 12 ? '12p' : `${h - 12}p`);
const t12 = (hm) => {
  if (!hm) return '–';
  const [h, m] = hm.split(':').map(Number);
  return `${h % 12 || 12}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`;
};
const deg = (n) => `${n}°`;
const TREND = { rising: '▲', falling: '▼', steady: '▶' };

// ---------- screens ----------
function screenNow(w) {
  const c = w.current;
  const stats = [
    ['Feels like', deg(c.feels)],
    ['Wind', `<span class="wx-arrow" style="transform:rotate(${c.windDeg + 180}deg)">↑</span> ${c.windDir} ${c.wind} km/h`],
    c.gust ? ['Gusts', `${c.gust} km/h`] : null,
    ['Humidity', `${c.humidity}%`],
    c.dew != null ? ['Dew point', deg(c.dew)] : null,
    c.pressure ? ['Pressure', `${c.pressure} kPa ${c.trend ? `<span class="wx-trend ${c.trend}">${TREND[c.trend]}</span>` : ''}`] : null,
    c.visibility != null ? ['Visibility', `${c.visibility} km`] : null,
    c.isDay && c.uv != null ? ['UV index', c.uv] : null,
  ].filter(Boolean);
  return `<div class="wx-now">
    <div class="wx-now-main">${icon(c.icon, c.isDay, 'clamp(120px, 15vw, 220px)')}
      <div><div class="temp">${deg(c.temp)}</div><div class="cond">${esc(c.text)}</div></div></div>
    <div class="wx-stats">${stats.map(([k, v], i) => `<div class="st" style="animation-delay:${0.15 + i * 0.08}s"><span>${k}</span><b>${v}</b></div>`).join('')}</div>
  </div>`;
}

function screenHourly(w) {
  const hs = w.hourly.slice(0, 13);
  if (hs.length < 2) return '<div class="wx-empty">Hourly forecast unavailable.</div>';
  const W = 1200, H = 360, top = 70, bottom = 250, left = 40, right = W - 40;
  const temps = hs.map((h) => h.temp);
  const lo = Math.min(...temps) - 2, hi = Math.max(...temps) + 2;
  const X = (i) => left + ((right - left) * i) / (hs.length - 1);
  const Y = (t) => bottom - ((bottom - top) * (t - lo)) / Math.max(1, hi - lo);
  const line = hs.map((h, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(h.temp).toFixed(1)}`).join(' ');
  const area = `${line} L${X(hs.length - 1)} ${bottom} L${X(0)} ${bottom} Z`;
  const barW = ((right - left) / (hs.length - 1)) * 0.55;
  return `<div class="wx-hourly"><svg viewBox="0 0 ${W} ${H + 60}" class="wx-chart" role="img" aria-label="Temperature and chance of precipitation, next 12 hours">
    <defs><linearGradient id="wxArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFD24A" stop-opacity=".35"/><stop offset="1" stop-color="#FFD24A" stop-opacity="0"/></linearGradient></defs>
    ${hs.map((h, i) => (h.pop ? `<rect class="wx-bar" style="animation-delay:${0.6 + i * 0.05}s" x="${(X(i) - barW / 2).toFixed(1)}" y="${(H - (h.pop / 100) * 90).toFixed(1)}" width="${barW.toFixed(1)}" height="${((h.pop / 100) * 90).toFixed(1)}" rx="3" fill="${h.snow > 0 ? '#E8EEFC' : '#7FB2FF'}" opacity=".75"/>` : '')).join('')}
    <path class="wx-area" d="${area}" fill="url(#wxArea)"/>
    <path class="wx-line" d="${line}" fill="none" stroke="#FFD24A" stroke-width="5" stroke-linejoin="round" stroke-linecap="round" pathLength="1"/>
    ${hs.map((h, i) => `<g class="wx-pt" style="animation-delay:${0.25 + i * 0.12}s"><circle cx="${X(i).toFixed(1)}" cy="${Y(h.temp).toFixed(1)}" r="6" fill="#0c1a3a" stroke="#FFD24A" stroke-width="3"/>
      <text x="${X(i).toFixed(1)}" y="${(Y(h.temp) - 18).toFixed(1)}" text-anchor="middle" class="wx-tl">${h.temp}°</text></g>`).join('')}
    ${hs.map((h, i) => `<text x="${X(i).toFixed(1)}" y="${H + 40}" text-anchor="middle" class="wx-hl">${i === 0 ? 'Now' : hourLabel(h.hour)}</text>
      ${h.pop ? `<text x="${X(i).toFixed(1)}" y="${H - (h.pop / 100) * 90 - 8}" text-anchor="middle" class="wx-pl">${h.pop}%</text>` : ''}`).join('')}
  </svg>
  <div class="wx-hicons">${hs.filter((_, i) => i % 3 === 0).map((h) => `<div>${icon(h.icon, h.isDay, '56px')}<span>${h.hour === hs[0].hour ? 'Now' : hourLabel(h.hour)}</span></div>`).join('')}</div>
  </div>`;
}

function screenForecast(w) {
  const s = w.script || {};
  return `<div class="wx-text">${[['Today', s.today], ['Tonight', s.tonight], [dayName(w.days[1]?.date || '', 1), s.tomorrow]]
    .filter(([, t]) => t)
    .map(([k, t], i) => `<p style="animation-delay:${0.2 + i * 0.5}s"><b>${esc(k)}…</b> ${esc(t)}</p>`)
    .join('')}</div>`;
}

function screenWeek(w) {
  const days = w.days.slice(0, 7);
  const min = Math.min(...days.map((d) => d.lo)), max = Math.max(...days.map((d) => d.hi));
  const pct = (t) => ((t - min) / Math.max(1, max - min)) * 100;
  return `<div class="wx-days">${days
    .map((d, i) => `<div class="wx-day" style="animation-delay:${i * 0.08}s"><div class="dname">${esc(dayName(d.date, i))}</div>${icon(d.icon, true, '64px')}
      <div class="dtext">${esc(d.text)}</div>
      <div class="drange"><i style="left:${pct(d.lo)}%;right:${100 - pct(d.hi)}%"></i></div>
      <div class="dtemps">${d.hi}° <small>${d.lo}°</small></div>
      <div class="dpop">${d.snow >= 1 ? `${Math.round(d.snow)} cm snow` : d.pop != null ? `${d.pop}% precip` : ''}</div></div>`)
    .join('')}</div>`;
}

function screenAlmanac(w) {
  const a = w.almanac;
  const toMin = (hm) => (hm ? Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5)) : null);
  const rise = toMin(a.sunrise), set = toMin(a.sunset);
  const nowD = new Date();
  const now = nowD.getHours() * 60 + nowD.getMinutes();
  const f = rise != null && set != null ? Math.min(1, Math.max(0, (now - rise) / (set - rise))) : 0.5;
  const up = rise != null && now > rise && now < set;
  const ang = Math.PI * (1 - f);
  const sx = 200 + 160 * Math.cos(ang), sy = 190 - 160 * Math.sin(ang);
  const m = a.moon;
  // Moon drawn as a lit disc with a shadow ellipse sliding across it.
  const k = Math.cos(2 * Math.PI * m.fraction);
  const waxing = m.fraction < 0.5;
  const moonSvg = `<svg viewBox="0 0 120 120" class="wx-moon" aria-hidden="true"><circle cx="60" cy="60" r="50" fill="#1b2b55"/>
    <path d="M60 10 A50 50 0 0 ${waxing ? 1 : 0} 60 110 A${Math.abs(50 * k)} 50 0 0 ${(k > 0) === waxing ? 0 : 1} 60 10Z" fill="#F2EEE6"/></svg>`;
  const change = a.daylightChange;
  return `<div class="wx-alm">
    <div class="wx-sunarc"><svg viewBox="0 0 400 230" aria-hidden="true">
      <path d="M40 190 A160 160 0 0 1 360 190" fill="none" stroke="#2c4380" stroke-width="3" stroke-dasharray="6 8"/>
      <line x1="20" y1="190" x2="380" y2="190" stroke="#2c4380" stroke-width="2"/>
      ${up ? `<circle class="wx-sundot" cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="14" fill="#FFD24A"/>` : ''}
    </svg>
      <div class="wx-sunrow"><div><span>Sunrise</span><b>${t12(a.sunrise)}</b></div><div><span>Sunset</span><b>${t12(a.sunset)}</b></div></div>
      <div class="wx-daylen">${a.daylight ? `${a.daylight} of daylight` : ''}${change != null && change !== 0 ? ` · tomorrow ${Math.abs(change)} min ${change > 0 ? 'longer' : 'shorter'}` : ''}</div>
    </div>
    <div class="wx-moonbox">${moonSvg}<b>${esc(m.name)}</b><span>${m.illumination}% lit</span></div>
  </div>`;
}

function screenAlert(alerts) {
  const a = alerts[0];
  return `<div class="wx-alert"><div class="wx-alert-tag">Environment Canada</div><h2>${esc(a.title)}</h2>
    <p>${esc(a.summary || '')}</p>${alerts.length > 1 ? `<div class="wx-alert-more">+ ${alerts.length - 1} more: ${esc(alerts.slice(1).map((x) => x.title).join(' · '))}</div>` : ''}</div>`;
}

// ---------- radar ----------
const Z = 7;
let radar = null; // { frames, x0, y0, mx, my }
function tileXY(lat, lon) {
  const n = 2 ** Z;
  const r = (lat * Math.PI) / 180;
  return { x: ((lon + 180) / 360) * n, y: ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n };
}
async function loadRadar(ch, api) {
  const { status, body } = await api('/api/radar').catch(() => ({ status: 0 }));
  if (status !== 200 || !body.frames?.length) return (radar = null);
  const t = tileXY(ch.lat ?? 44.22, ch.lon ?? -76.65);
  const x0 = Math.floor(t.x) - 1;
  const y0 = Math.floor(t.y) - (t.y % 1 < 0.5 ? 1 : 0);
  radar = { frames: body.frames, credit: body.credit, x0, y0, mx: (t.x - x0) * 512, my: (t.y - y0) * 512 };
}
function screenRadar(w) {
  if (!radar) return '<div class="wx-empty">Radar unavailable.</div>';
  const tiles = (src) => {
    let out = '';
    for (let j = 0; j < 2; j++) for (let i = 0; i < 3; i++) out += `<img src="${src(radar.x0 + i, radar.y0 + j)}" style="left:${i * 512}px;top:${j * 512}px" alt="" onerror="this.style.visibility='hidden'">`;
    return out;
  };
  return `<div class="wx-radar"><div class="wx-map" id="wx-map">
      <div class="wx-base">${tiles((x, y) => `/api/maptile/${Z}/${x}/${y}.png`)}</div>
      ${radar.frames.map((f, i) => `<div class="wx-frame" data-i="${i}">${tiles((x, y) => `/api/radar/tile/${f.time}/${Z}/${x}/${y}.png`)}</div>`).join('')}
      <div class="wx-pin" style="left:${radar.mx}px;top:${radar.my}px"><i></i><span>${esc(w.place)}</span></div>
    </div>
    <div class="wx-radar-bar"><span class="mono" id="wx-radar-time"></span><span class="wx-radar-dots">${radar.frames.map((_, i) => `<i data-i="${i}"></i>`).join('')}</span></div>
    <div class="wx-radar-credit">Weather data by <a href="https://www.rainviewer.com" target="_blank" rel="noopener">RainViewer</a> · Map © OpenStreetMap contributors © CARTO</div>
  </div>`;
}
function animateRadar(elapsed) {
  if (!radar) return;
  const n = radar.frames.length;
  const i = Math.min(n - 1, Math.floor(elapsed * 2) % (n + 4)); // 2 frames a second, hold the latest
  document.querySelectorAll('.wx-frame').forEach((el) => el.classList.toggle('on', Number(el.dataset.i) === i));
  document.querySelectorAll('.wx-radar-dots i').forEach((el) => el.classList.toggle('on', Number(el.dataset.i) <= i));
  const t = $('wx-radar-time');
  if (t) t.textContent = new Date(radar.frames[i].time).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' });
  // Fit the 1536×1024 map to the screen, centred on home.
  const map = $('wx-map');
  if (map) {
    const box = map.parentElement.getBoundingClientRect();
    const s = Math.max(box.width / 1536, (box.height - 40) / 1024) * 1.15;
    const tx = box.width / 2 - radar.mx * s, ty = (box.height - 40) / 2 - radar.my * s;
    map.style.transform = `translate(${Math.min(0, Math.max(box.width - 1536 * s, tx))}px, ${Math.min(0, Math.max(box.height - 40 - 1024 * s, ty))}px) scale(${s})`;
  }
}

// ---------- rotation ----------
let timer = null;
let ctx = null;
let shown = null;

function screens(w, alerts) {
  const list = [];
  if (alerts.length) list.push({ id: 'alert', title: 'Weather Warning', secs: 14, html: () => screenAlert(alerts) });
  list.push({ id: 'now', title: 'Current Conditions', secs: 12, html: () => screenNow(w) });
  list.push({ id: 'hourly', title: 'Next 12 Hours', secs: 12, html: () => screenHourly(w) });
  if (radar) list.push({ id: 'radar', title: 'Radar', secs: 16, html: () => screenRadar(w) });
  list.push({ id: 'forecast', title: 'Local Forecast', secs: 16, html: () => screenForecast(w) });
  list.push({ id: 'week', title: '7-Day Forecast', secs: 12, html: () => screenWeek(w) });
  list.push({ id: 'almanac', title: 'Almanac', secs: 10, html: () => screenAlmanac(w) });
  return list;
}

function tick() {
  if (!ctx?.data) return;
  const list = screens(ctx.data, ctx.alerts);
  const total = list.reduce((s, x) => s + x.secs, 0);
  let pos = ((ctx.serverNow() / 1000) % total + total) % total;
  let k = 0;
  while (pos >= list[k].secs) pos -= list[k++].secs;
  const scr = list[k];
  if (!shown || shown.id !== scr.id || shown.key !== ctx.key) {
    shown = { id: scr.id, key: ctx.key };
    const stage = $('wx-stage');
    const next = document.createElement('div');
    next.className = `wx-screen s-${scr.id} enter`;
    next.innerHTML = scr.html();
    const old = stage.firstElementChild;
    if (old) {
      old.classList.add('leave');
      setTimeout(() => old.remove(), 700);
    }
    stage.appendChild(next);
    $('wx-heading').textContent = scr.title;
    $('weather').classList.toggle('alerting', scr.id === 'alert');
    $('wx-progress').innerHTML = list.map((x, i) => `<i class="${i < k ? 'done' : i === k ? 'on' : ''}"><b></b></i>`).join('');
    if (scr.id === 'forecast') ctx.onForecast?.();
  }
  const bar = document.querySelector('#wx-progress i.on b');
  if (bar) bar.style.width = `${(pos / scr.secs) * 100}%`;
  if (scr.id === 'radar') animateRadar(pos);
  $('wx-clock').textContent = ctx.clock();
}

function ticker(w, alerts) {
  const c = w.current;
  const parts = [
    ...alerts.map((a) => `⚠ ${a.title}`),
    `${w.place}: ${c.temp}° ${c.text}`,
    `Feels like ${c.feels}°`,
    `Wind ${c.windDir} ${c.wind} km/h${c.gust ? ` gusting ${c.gust}` : ''}`,
    w.script?.today ? `Today: ${w.script.today}` : '',
    ...w.days.slice(1, 5).map((d, i) => `${dayName(d.date, i + 1)} ${d.hi}°/${d.lo}°`),
  ].filter(Boolean);
  $('wx-ticker').textContent = parts.join('   ◆   ');
}

export async function startWeather(ch, { api, serverNow, clock, onForecast }) {
  stopWeather();
  $('weather').hidden = false;
  ctx = { ch, api, serverNow, clock, onForecast, data: null, alerts: [], key: 0 };
  const mine = ctx;
  const load = async () => {
    const [w, a] = await Promise.all([
      api(`/api/weather/${encodeURIComponent(ch.id)}`).catch(() => ({ status: 0 })),
      api('/api/alerts').catch(() => ({ body: {} })),
    ]);
    if (ctx !== mine) return;
    if (w.status === 200) {
      ctx.data = w.body;
      ctx.alerts = a.body?.alerts || [];
      ctx.key++;
      $('wx-place').textContent = w.body.place;
      setSky(w.body);
      ticker(w.body, ctx.alerts);
    } else if (!ctx.data) {
      $('wx-stage').innerHTML = '<div class="wx-empty">The forecast isn’t available right now.</div>';
    }
  };
  await Promise.all([load(), loadRadar(ch, api)]);
  if (ctx !== mine) return;
  shown = null;
  tick();
  let n = 0;
  timer = setInterval(() => {
    n++;
    if (n % 2400 === 0) Promise.all([load(), loadRadar(ch, api)]); // every ten minutes
    tick();
  }, 250);
}

export function stopWeather() {
  clearInterval(timer);
  timer = null;
  cancelAnimationFrame(skyRaf);
  ctx = null;
  shown = null;
  const stage = $('wx-stage');
  if (stage) stage.innerHTML = '';
}
