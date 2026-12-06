// Rabbit Ears: a fake cable box for old broadcasts on the Internet Archive.
// No dependencies; Node 20+.
import http from 'node:http';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectVideos } from './lib/archive.js';
import { buildPlaylist, locate, airings, seededRandom } from './lib/schedule.js';
import { aiInfo, aiAvailable, curateTapes } from './lib/ai.js';
import { ZONE, localParts, inSeason, expandQuery, hasDailyQuery, offAirWindow, offAirWindows } from './lib/clock.js';
import { getForecast } from './lib/weather.js';
import { stationAt } from './lib/station.js';
import { getAlerts } from './lib/alerts.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8790);
const DATA = process.env.DATA_DIR || path.join(here, 'data');
const PUBLIC = path.join(here, 'public');
const REFRESH_HOURS = Number(process.env.REFRESH_HOURS || 168);
const VERSION = JSON.parse(await fs.readFile(path.join(here, 'package.json'), 'utf8')).version;

const channelsFile = path.join(DATA, 'channels.json');
const tapesFile = path.join(DATA, 'tapes.json');
const cacheDir = path.join(DATA, 'cache');

let config = { channels: [], bedtime: null, profiles: [] };
let channels = [];
let myTapes = []; // "taped" programmes, newest first
const playlists = new Map(); // id -> playlist (+ builtFor)
const building = new Map(); // id -> Promise
let signoffs = []; // sign-off clips for bedtime

// ---------- config ----------
async function loadChannels() {
  await fs.mkdir(cacheDir, { recursive: true });
  if (!existsSync(channelsFile)) {
    await fs.copyFile(path.join(here, 'channels.example.json'), channelsFile);
    console.log(`[rabbitears] wrote starter channels to ${channelsFile}`);
  }
  const parsed = JSON.parse(await fs.readFile(channelsFile, 'utf8'));
  config = Array.isArray(parsed) ? { channels: parsed } : parsed;
  channels = (config.channels || [])
    .filter((c) => c && c.id && (c.query || ['weather', 'tapes', 'cableguide'].includes(c.type) || (c.type === 'station' && Array.isArray(c.blocks))))
    .sort((a, b) => Number(a.num) - Number(b.num));
  try {
    myTapes = JSON.parse(await fs.readFile(tapesFile, 'utf8'));
  } catch {
    myTapes = [];
  }
}

const today = () => localParts(Date.now()).date;
const profileById = (id) => (config.profiles || []).find((p) => p.id === id);

function channelVisible(ch, profileId, now = Date.now()) {
  if (!inSeason(ch.season, now)) return false;
  const prof = profileById(profileId);
  if (prof && Array.isArray(prof.channels) && !prof.channels.includes(ch.id)) return false;
  return true;
}
function onBedtime(ch) {
  const b = config.bedtime;
  return !!(b && Array.isArray(b.channels) && b.channels.includes(ch.id));
}
// A channel with "hours" is only on the air inside them ("after dark"),
// which is the same as being off the air from their end to their start.
const hoursOff = (ch) => (ch.hours?.start && ch.hours?.end ? { start: ch.hours.end, end: ch.hours.start } : null);
function offWindow(ch, ms) {
  if (onBedtime(ch)) {
    const w = offAirWindow(config.bedtime, ms);
    if (w) return w;
  }
  return hoursOff(ch) ? offAirWindow(hoursOff(ch), ms) : null;
}
function offWindows(ch, from, to) {
  const list = [];
  if (onBedtime(ch)) list.push(...offAirWindows(config.bedtime, from, to));
  if (hoursOff(ch)) list.push(...offAirWindows(hoursOff(ch), from, to));
  return list.sort((a, b) => a.startMs - b.startMs);
}

// ---------- building playlists ----------
function cachePath(id) {
  return path.join(cacheDir, `${id.replace(/[^a-z0-9_-]/gi, '_')}.json`);
}
async function readCache(id) {
  try {
    return JSON.parse(await fs.readFile(cachePath(id), 'utf8'));
  } catch {
    return null;
  }
}

async function buildArchiveChannel(ch, force) {
  const cached = force ? null : await readCache(ch.id);
  const daily = hasDailyQuery(ch.query);
  const day = today();
  const sig = JSON.stringify([ch.query, ch.collection, ch.rows, ch.minMinutes, ch.breaks, ch.name, ch.blurb, ch.ai, aiInfo.enabled, daily ? day : 0]);
  const fresh = cached && cached.sig === sig && Date.now() - cached.builtAt < REFRESH_HOURS * 3600e3;

  let tapes, ads;
  if (fresh) {
    ({ tapes, ads } = cached);
  } else {
    console.log(`[rabbitears] gathering tapes for ${ch.num} ${ch.name}…`);
    const opts = { collection: ch.collection, rows: ch.rows ?? 60, minSeconds: (ch.minMinutes ?? 5) * 60 };
    tapes = await collectVideos(expandQuery(ch.query, Date.now()), opts);
    if (daily && tapes.length < 3) {
      // A quiet day in TV history: widen to the week around it.
      tapes = await collectVideos(expandQuery(ch.query, Date.now(), { widenDays: 3 }), opts);
    }
    let verdicts = null;
    if (tapes.length && ch.ai !== false && (await aiAvailable())) {
      const previous = cached?.verdicts || {};
      ({ tapes, verdicts } = await curateTapes(ch, tapes, previous));
    } else if (aiInfo.enabled && ch.ai !== false && tapes.length) {
      console.log(`[ai] Ollama not reachable at ${aiInfo.url}; using raw Archive titles`);
    }
    ads = [];
    if (ch.breaks?.query) {
      ads = await collectVideos(ch.breaks.query, {
        collection: ch.breaks.collection,
        rows: ch.breaks.rows ?? 80,
        minSeconds: 5,
        maxSeconds: ch.breaks.maxSeconds ?? 240,
      });
    }
    const old = cached || (await readCache(ch.id));
    if (!tapes.length && old?.tapes?.length && !daily) {
      console.warn(`[rabbitears] ${ch.name}: search came back empty, keeping the old tapes`);
      ({ tapes, ads } = old);
    } else {
      await fs.writeFile(cachePath(ch.id), JSON.stringify({ builtAt: Date.now(), sig, tapes, ads, verdicts }));
    }
    console.log(`[rabbitears] ${ch.name}: ${tapes.length} tapes, ${ads.length} ads`);
  }
  const pl = buildPlaylist(ch.id, tapes, ads, { breakSeconds: ch.breaks?.seconds ?? 0, slotMinutes: ch.slotMinutes ?? 0 });
  pl.builtFor = day;
  return pl;
}

async function buildWeatherChannel(ch, force) {
  let music = [];
  if (ch.musicQuery) {
    const cached = force ? null : await readCache(ch.id);
    const sig = JSON.stringify([ch.musicQuery]);
    if (cached && cached.sig === sig && Date.now() - cached.builtAt < REFRESH_HOURS * 3600e3) music = cached.music;
    else {
      console.log(`[rabbitears] gathering music for ${ch.name}…`);
      music = await collectVideos(ch.musicQuery, { audio: true, rows: 30, minSeconds: 60, maxSeconds: 1800 });
      await fs.writeFile(cachePath(ch.id), JSON.stringify({ builtAt: Date.now(), sig, music }));
      console.log(`[rabbitears] ${ch.name}: ${music.length} tracks`);
    }
  }
  const pl = buildPlaylist(ch.id, music.map((m) => ({ ...m, blurb: '' })));
  pl.entries.forEach((e) => (e.kind = 'music'));
  pl.builtFor = today();
  pl.weather = true;
  return pl;
}

function buildTapesChannel(ch) {
  const pl = buildPlaylist(ch.id, myTapes.slice());
  pl.builtFor = today();
  return pl;
}

// A station borrows tapes (and ads) from the channels each block names.
async function buildStationChannel(ch) {
  const blocks = [];
  for (const [b, block] of ch.blocks.entries()) {
    const tapes = [];
    const ads = [];
    const seen = new Set();
    for (const id of block.from || []) {
      const src = channels.find((c) => c.id === id);
      if (!src || src.type) continue; // only plain Archive channels
      const spl = playlists.get(id) || (await ensure(src));
      for (const e of spl?.entries || []) {
        if (seen.has(e.url)) continue;
        seen.add(e.url);
        if (e.kind === 'tape') tapes.push(e);
        else if (e.kind === 'break') ads.push(e);
      }
    }
    blocks.push(buildPlaylist(`${ch.id}:${b}`, tapes, ads, { slotMinutes: block.slotMinutes ?? 30 }));
  }
  console.log(`[rabbitears] ${ch.name}: ${blocks.filter((x) => x.entries.length).length}/${blocks.length} blocks ready`);
  return { channelId: ch.id, station: true, blocks, entries: [], length: 0, builtFor: today() };
}

async function buildChannel(ch, { force = false } = {}) {
  let pl;
  if (ch.type === 'station') pl = await buildStationChannel(ch);
  else if (ch.type === 'cableguide') pl = { channelId: ch.id, entries: [], length: 0, builtFor: today() };
  else if (ch.type === 'weather') pl = await buildWeatherChannel(ch, force);
  else if (ch.type === 'tapes') pl = buildTapesChannel(ch);
  else pl = await buildArchiveChannel(ch, force);
  playlists.set(ch.id, pl);
  return pl;
}

function ensure(ch, opts) {
  if (!building.has(ch.id) || opts?.force) {
    const p = buildChannel(ch, opts)
      .catch((err) => {
        console.error(`[rabbitears] ${ch.name} failed: ${err.message}`);
        return null;
      })
      .finally(() => building.delete(ch.id));
    building.set(ch.id, p);
  }
  return building.get(ch.id);
}

async function loadSignoffs() {
  const b = config.bedtime;
  if (!b?.signoffQuery) return;
  const file = path.join(cacheDir, '_signoff.json');
  try {
    const c = JSON.parse(await fs.readFile(file, 'utf8'));
    if (c.sig === b.signoffQuery && Date.now() - c.builtAt < 30 * 86400e3) return (signoffs = c.clips);
  } catch {}
  try {
    signoffs = await collectVideos(b.signoffQuery, { rows: 40, minSeconds: 20, maxSeconds: 600 });
    await fs.writeFile(file, JSON.stringify({ builtAt: Date.now(), sig: b.signoffQuery, clips: signoffs }));
    console.log(`[rabbitears] bedtime: ${signoffs.length} sign-off clips`);
  } catch (err) {
    console.warn(`[rabbitears] bedtime sign-offs skipped: ${err.message}`);
  }
}

// Daily channels ("this day") rebuild after midnight.
setInterval(() => {
  const d = today();
  for (const ch of channels) {
    const pl = playlists.get(ch.id);
    if (pl && pl.builtFor !== d && (hasDailyQuery(ch.query) || ch.type === 'weather' || ch.type === 'station')) ensure(ch);
  }
}, 10 * 60e3);

// ---------- what's on ----------
function publicChannel(ch) {
  const pl = playlists.get(ch.id);
  return {
    id: ch.id,
    num: String(ch.num).padStart(2, '0'),
    call: ch.call || '',
    name: ch.name,
    blurb: ch.blurb || '',
    type: ch.type || 'archive',
    ready: ['weather', 'tapes', 'cableguide'].includes(ch.type) || (pl?.station ? pl.blocks.some((x) => x.entries.length) : !!pl && pl.entries.length > 0),
    building: building.has(ch.id),
    tapes: pl ? (pl.station ? pl.blocks : [pl]).reduce((n, x) => n + x.entries.filter((e) => e.kind === 'tape').length, 0) : 0,
    bedtime: onBedtime(ch),
    hours: ch.hours || null,
  };
}

function slim(e) {
  return {
    kind: e.kind,
    title: e.title,
    blurb: e.blurb || '',
    itemId: e.id,
    duration: e.duration,
    startMs: e.startMs,
    endMs: e.endMs,
    ...(e.nextTitle ? { nextTitle: e.nextTitle, nextBlurb: e.nextBlurb } : {}),
  };
}

// The current state of one channel at `now`: what a TV should be showing.
const hasPicture = (ch) => !ch.type || ch.type === 'station';

function stationNow(ch, now) {
  const pl = playlists.get(ch.id);
  return pl?.station ? stationAt(ch.blocks, pl.blocks, now) : null;
}

function nowOn(ch, now = Date.now(), profile = '') {
  const base = { serverTime: now, channel: publicChannel(ch) };

  // Cable guide: a listing plus a rotating preview of another channel.
  if (ch.type === 'cableguide') {
    const candidates = channels.filter((c) => c.id !== ch.id && hasPicture(c) && channelVisible(c, profile, now) && publicChannel(c).ready && !offWindow(c, now));
    const slot = Math.floor(now / 60e3);
    const pick = candidates.length ? candidates[slot % candidates.length] : null;
    return { ...base, mode: 'cableguide', showing: 'Cable Guide', current: null, preview: pick ? pick.id : null, previewUntil: (slot + 1) * 60e3 };
  }

  {
    const w = offWindow(ch, now);
    if (w) {
      const rand = seededRandom(`signoff:${w.startMs}`);
      const clip = signoffs.length ? signoffs[Math.floor(rand() * signoffs.length)] : null;
      const into = (now - w.startMs) / 1000;
      if (clip && into < clip.duration) {
        return {
          ...base,
          mode: 'signoff',
          current: { kind: 'signoff', title: 'Sign-off', url: clip.url, startMs: w.startMs, endMs: w.startMs + clip.duration * 1000, offset: into },
          showing: 'Sign-off',
          offAirUntil: w.endMs,
        };
      }
      return { ...base, mode: 'offair', showing: 'Off the air', offAirUntil: w.endMs, current: null };
    }
  }

  if (ch.type === 'station') {
    const x = stationNow(ch, now);
    if (!x) {
      ensure(ch);
      return { ...base, mode: 'building', current: null, showing: '' };
    }
    const next = [];
    let nextUp = null;
    for (let t = x.endMs, guard = 0; next.length < 3 && guard < 40 && t < now + 6 * 3600e3; guard++) {
      const y = stationNow(ch, t);
      if (!y) break;
      if (!nextUp) nextUp = y;
      if (y.entry.kind === 'tape') next.push({ kind: 'tape', title: y.entry.title, blurb: y.entry.blurb || '', startMs: y.startMs, endMs: y.endMs });
      t = y.endMs;
    }
    const e = x.entry;
    const cur = { ...slim({ ...e, startMs: x.startMs, endMs: x.endMs }), url: e.url, offset: (now - x.startMs) / 1000 };
    // The card before a block change should name what the new block opens with.
    if (e.kind === 'upnext' && nextUp?.entry.kind === 'tape') {
      cur.nextTitle = nextUp.entry.title;
      cur.nextBlurb = nextUp.entry.blurb || '';
    }
    return {
      ...base,
      mode: 'tv',
      block: x.name,
      current: cur,
      showing: e.kind === 'upnext' ? cur.nextTitle : e.kind === 'tape' ? e.title : x.name || e.title,
      showingBlurb: e.kind === 'upnext' ? cur.nextBlurb : e.blurb || '',
      next,
    };
  }

  if (ch.type === 'weather') {
    const pl = playlists.get(ch.id);
    const at = pl && pl.entries.length ? locate(pl, now) : null;
    return {
      ...base,
      mode: 'weather',
      showing: `${ch.place || 'Local'} Forecast`,
      current: at
        ? { kind: 'music', title: at.entry.title, url: at.entry.url, startMs: at.startedAtMs, endMs: at.startedAtMs + at.entry.duration * 1000, offset: at.offset }
        : null,
    };
  }

  const pl = playlists.get(ch.id);
  if (!pl || !pl.entries.length) {
    if (ch.type !== 'tapes') ensure(ch);
    return { ...base, mode: ch.type === 'tapes' ? 'empty' : 'building', current: null, showing: '' };
  }
  const at = locate(pl, now);
  const upcoming = airings(pl, at.startedAtMs, now + 4 * 3600e3, 40);
  const currentTape =
    at.entry.kind === 'tape' ? at.entry : [...pl.entries.slice(0, at.index + 1)].reverse().find((e) => e.kind === 'tape');
  const cur = { ...at.entry, startMs: at.startedAtMs, endMs: at.startedAtMs + at.entry.duration * 1000 };
  return {
    ...base,
    mode: 'tv',
    current: { ...slim(cur), url: at.entry.url, offset: at.offset },
    showing: at.entry.kind === 'upnext' ? at.entry.nextTitle : currentTape ? currentTape.title : at.entry.title,
    showingBlurb: at.entry.kind === 'upnext' ? at.entry.nextBlurb : (currentTape || at.entry).blurb || '',
    next: upcoming.slice(1).filter((e) => e.kind === 'tape').slice(0, 3).map(slim),
  };
}

// Guide rows: shows with their ad breaks / up-next cards folded in, and
// bedtime windows cut out as "Off the air".
function guideSlots(ch, from, to) {
  if (ch.type === 'weather') return [{ kind: 'weather', title: `${ch.place || 'Local'} Forecast`, startMs: from, endMs: to }];
  if (ch.type === 'cableguide') return [{ kind: 'guide', title: 'Listings and previews', startMs: from, endMs: to }];
  const pl = playlists.get(ch.id);
  let list = pl && pl.entries.length ? airings(pl, from, to) : [];
  if (pl?.station) {
    list = [];
    for (let t = from, guard = 0; t < to && guard < 200; guard++) {
      const x = stationAt(ch.blocks, pl.blocks, t);
      if (!x) break;
      list.push({ ...x.entry, startMs: x.startMs, endMs: x.endMs });
      t = Math.max(x.endMs, t + 1000);
    }
  }
  const slots = [];
  for (const a of list) {
    const last = slots[slots.length - 1];
    if ((a.kind === 'break' || a.kind === 'upnext') && last) last.endMs = a.endMs;
    else if (a.kind === 'upnext') slots.push({ ...slim(a), title: `Coming up: ${a.nextTitle}`, blurb: a.nextBlurb || '' });
    else if (a.kind === 'break') slots.push({ ...slim(a), title: 'Commercial break' });
    else slots.push(slim(a));
  }
  const windows = offWindows(ch, from, to);
  if (!windows.length) return slots;
  let out = slots;
  for (const w of windows) {
    const next = [];
    for (const s of out) {
      if (s.endMs <= w.startMs || s.startMs >= w.endMs) next.push(s);
      else {
        if (s.startMs < w.startMs) next.push({ ...s, endMs: w.startMs });
        if (s.endMs > w.endMs) next.push({ ...s, startMs: w.endMs });
      }
    }
    next.push({ kind: 'offair', title: 'Off the air', startMs: w.startMs, endMs: w.endMs });
    out = next.sort((a, b) => a.startMs - b.startMs);
  }
  return out;
}

// ---------- my tapes ----------
async function saveTapes() {
  await fs.writeFile(tapesFile, JSON.stringify(myTapes, null, 1));
  for (const ch of channels.filter((c) => c.type === 'tapes')) ensure(ch, { force: true });
}

// ---------- screens (TVs) and remotes ----------
// screenId -> { id, name, clients:Set<res>, state, seen }
const screens = new Map();
function screen(id) {
  if (!screens.has(id)) screens.set(id, { id, name: id, clients: new Set(), state: {}, seen: 0 });
  return screens.get(id);
}
function sendEvent(res, type, data) {
  res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
}
setInterval(() => {
  for (const s of screens.values()) for (const res of s.clients) res.write(': ping\n\n');
}, 25e3);

function screenList() {
  return [...screens.values()]
    .filter((s) => s.clients.size || Date.now() - s.seen < 10 * 60e3)
    .map((s) => ({ id: s.id, name: s.name, online: s.clients.size > 0, state: s.state }));
}

// ---------- http ----------
function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}
async function readBody(req) {
  let s = '';
  for await (const c of req) {
    s += c;
    if (s.length > 1e5) throw new Error('body too large');
  }
  return s ? JSON.parse(s) : {};
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};
async function serveStatic(req, res, urlPath) {
  let rel = urlPath === '/' ? '/index.html' : urlPath === '/remote' ? '/remote.html' : urlPath;
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) return send(res, 403, { error: 'forbidden' });
  try {
    const body = await fs.readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    send(res, 404, { error: 'not found' });
  }
}

const COMMANDS = new Set(['up', 'down', 'tune', 'guide', 'info', 'ok', 'back', 'left', 'right', 'mute', 'power', 'crt', 'pause', 'rewind', 'forward', 'live', 'tape', 'volup', 'voldown', 'digit']);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const profile = url.searchParams.get('profile') || '';
  try {
    if (parts[0] !== 'api') return serveStatic(req, res, url.pathname);
    const [, a, b, c] = parts;

    if (a === 'health') return send(res, 200, { ok: true });

    // For the Hub: what this app is and where its pages are.
    if (a === 'house') {
      return send(res, 200, {
        app: 'rabbitears',
        name: 'Rabbit Ears',
        description: 'Classic TV channels from the Internet Archive, commercials and all.',
        version: VERSION,
        icon: '/icon.svg',
        pages: { tv: '/', remote: '/remote' },
        api: { whatson: '/api/whatson', thisday: '/api/thisday', command: '/api/screens/{id}/command' },
      });
    }

    if (a === 'profiles' && !b) {
      return send(res, 200, {
        profiles: (config.profiles || []).map((p) => ({ id: p.id, name: p.name, locked: !!p.pin })),
      });
    }
    if (a === 'profiles' && b && c === 'unlock' && req.method === 'POST') {
      const p = profileById(b);
      if (!p) return send(res, 404, { error: 'no such profile' });
      const { pin } = await readBody(req);
      return send(res, p.pin && String(pin) !== String(p.pin) ? 403 : 200, { ok: !p.pin || String(pin) === String(p.pin) });
    }

    if (a === 'channels' && !b && req.method === 'GET') {
      return send(res, 200, {
        serverTime: Date.now(),
        channels: channels.filter((ch) => channelVisible(ch, profile)).map(publicChannel),
      });
    }

    if (a === 'reload' && req.method === 'POST') {
      await loadChannels();
      channels.forEach((ch) => ensure(ch));
      loadSignoffs();
      return send(res, 200, { ok: true, channels: channels.length });
    }

    if (a === 'channels' && b) {
      const ch = channels.find((x) => x.id === b);
      if (!ch) return send(res, 404, { error: 'no such channel' });
      if (c === 'refresh' && req.method === 'POST') {
        ensure(ch, { force: true });
        return send(res, 202, { ok: true });
      }
      if (c === 'now') {
        const n = nowOn(ch, Date.now(), profile);
        return send(res, n.mode === 'building' ? 503 : 200, n);
      }
    }

    if (a === 'guide') {
      const from = Number(url.searchParams.get('from')) || Date.now() - 30 * 60e3;
      const to = Number(url.searchParams.get('to')) || from + 2 * 3600e3;
      return send(res, 200, {
        serverTime: Date.now(),
        from,
        to,
        rows: channels
          .filter((ch) => channelVisible(ch, profile))
          .map((ch) => ({ ...publicChannel(ch), slots: guideSlots(ch, from, to) })),
      });
    }

    if (a === 'weather') {
      const ch = channels.find((x) => x.id === b) || channels.find((x) => x.type === 'weather');
      if (!ch) return send(res, 404, { error: 'no weather channel' });
      try {
        return send(res, 200, await getForecast({ lat: ch.lat, lon: ch.lon, place: ch.place || 'Local' }, ZONE));
      } catch (err) {
        return send(res, 502, { error: err.message });
      }
    }

    // My Tapes: "tape" whatever a channel is showing right now.
    if (a === 'tapes') {
      if (!b && req.method === 'GET') return send(res, 200, { tapes: myTapes });
      if (!b && req.method === 'POST') {
        const { channelId } = await readBody(req);
        const ch = channels.find((x) => x.id === channelId);
        const pl = ch && playlists.get(ch.id);
        let tape = null;
        if (ch?.type === 'station') {
          const x = stationNow(ch, Date.now());
          tape = x?.entry.kind === 'tape' ? x.entry : null;
        } else if (pl && pl.entries.length && ch.type !== 'weather') {
          const at = locate(pl, Date.now());
          tape = at.entry.kind === 'tape' ? at.entry : [...pl.entries.slice(0, at.index + 1)].reverse().find((e) => e.kind === 'tape');
        }
        if (!tape) return send(res, 400, { error: 'nothing to tape' });
        if (!myTapes.some((t) => t.url === tape.url)) {
          myTapes.unshift({ id: tape.id, title: tape.title, blurb: tape.blurb || '', url: tape.url, duration: tape.duration, from: ch.name, tapedAt: Date.now() });
          await saveTapes();
        }
        return send(res, 200, { ok: true, title: tape.title });
      }
      if (b && req.method === 'DELETE') {
        myTapes = myTapes.filter((t) => t.id !== b);
        await saveTapes();
        return send(res, 200, { ok: true });
      }
    }

    // Environment Canada watches and warnings, for the crawl.
    if (a === 'alerts') {
      const wx = channels.find((x) => x.type === 'weather');
      const feed = config.alerts?.feed ?? (wx ? `https://weather.gc.ca/rss/weather/${wx.lat}_${wx.lon}_e.xml` : null);
      try {
        const everyMinutes = config.alerts?.everyMinutes ?? 15;
        return send(res, 200, { everyMinutes, alerts: config.alerts?.enabled === false ? [] : await getAlerts(feed) });
      } catch (err) {
        return send(res, 200, { alerts: [], error: err.message });
      }
    }

    // Almanac: tapes recorded on this day in past years.
    if (a === 'thisday') {
      const ch = channels.find((x) => hasDailyQuery(x.query));
      const pl = ch && playlists.get(ch.id);
      return send(res, 200, {
        date: today(),
        items: pl ? pl.entries.filter((e) => e.kind === 'tape').map((e) => ({ title: e.title, blurb: e.blurb || '', archiveId: e.id, year: e.year || null })) : [],
      });
    }

    // Intercom: what every TV and channel is showing.
    if (a === 'whatson') {
      return send(res, 200, {
        screens: screenList(),
        channels: channels
          .filter((ch) => channelVisible(ch, ''))
          .map((ch) => {
            const n = nowOn(ch);
            return { id: ch.id, num: String(ch.num).padStart(2, '0'), name: ch.name, showing: n.showing || '', mode: n.mode };
          }),
      });
    }

    if (a === 'screens' && !b) return send(res, 200, { screens: screenList() });

    if (a === 'screens' && b && c === 'events') {
      const s = screen(b);
      s.name = (url.searchParams.get('name') || s.name).slice(0, 40);
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write('retry: 3000\n\n');
      s.clients.add(res);
      s.seen = Date.now();
      req.on('close', () => {
        s.clients.delete(res);
        s.seen = Date.now();
      });
      return;
    }
    if (a === 'screens' && b && c === 'state' && req.method === 'POST') {
      const s = screen(b);
      s.state = { ...(await readBody(req)), at: Date.now() };
      s.seen = Date.now();
      return send(res, 200, { ok: true });
    }
    if (a === 'screens' && b && c === 'command' && req.method === 'POST') {
      const s = screens.get(b);
      if (!s || !s.clients.size) return send(res, 404, { error: 'that TV is not on' });
      const body = await readBody(req);
      if (!COMMANDS.has(body.cmd)) return send(res, 400, { error: `unknown command ${body.cmd}` });
      // "tune" accepts a channel id, number or name.
      if (body.cmd === 'tune') {
        const want = String(body.arg ?? '').toLowerCase();
        const ch = channels.find((x) => x.id === want || String(x.num) === String(Number(want)) || x.name.toLowerCase() === want);
        if (!ch) return send(res, 404, { error: 'no such channel' });
        body.arg = ch.id;
      }
      for (const r of s.clients) sendEvent(r, 'command', { cmd: body.cmd, arg: body.arg ?? null });
      return send(res, 200, { ok: true });
    }

    send(res, 404, { error: 'not found' });
  } catch (err) {
    console.error(err);
    send(res, 500, { error: err.message });
  }
});

await loadChannels();
server.listen(PORT, () => {
  console.log(`[rabbitears] on air at http://localhost:${PORT} with ${channels.length} channels`);
  // Warm channels in the background, one after another, to go easy on the Archive.
  (async () => {
    const rank = (c) => (c.type === 'station' ? 2 : channelVisible(c, '') ? 0 : 1);
    const order = [...channels].sort((x, y) => rank(x) - rank(y));
    for (const ch of order) await ensure(ch);
    await loadSignoffs();
  })();
});
