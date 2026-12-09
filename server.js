// Rabbit Ears: a fake cable box for old broadcasts on the Internet Archive.
// No dependencies; Node 20+.
import http from 'node:http';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectVideos, searchItems, frameUrl } from './lib/archive.js';
import { buildPlaylist, locate, airings, seededRandom } from './lib/schedule.js';
import { aiInfo, aiStats, aiAvailable, curateTapes, AI_VERSION, writeForecastScript, writeFacts, writeAnnouncerLine, channelFromSentence, suggestChannels } from './lib/ai.js';
import { voiceAvailable, speak } from './lib/voice.js';
import crypto from 'node:crypto';
import { ZONE, localParts, inSeason, expandQuery, hasDailyQuery, offAirWindow, offAirWindows } from './lib/clock.js';
import { getForecast, plainScript, radarFrames, cachedTile } from './lib/weather.js';
import { stationAt } from './lib/station.js';
import { getAlerts } from './lib/alerts.js';
import { openDb, importJson } from './lib/db.js';
import { createJobs } from './lib/jobs.js';
import { archiveStats } from './lib/archive.js';
import { iconSvg } from './lib/icons.js';
import { packLogoUrl } from './lib/logopack.js';
import { lookup as tmdbLookup, networkLogoUrl, showLogoUrl, networkIdFromShows, companyLogoUrl } from './lib/tmdb.js';
import { findShow, findEpisode, wikiAbout, onThisDay, tvStats } from './lib/tvinfo.js';
import { parseEpisode, showName } from './lib/episodes.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8790);
const DATA = process.env.DATA_DIR || path.join(here, 'data');
const PUBLIC = path.join(here, 'public');
const REFRESH_HOURS = Number(process.env.REFRESH_HOURS || 168);
const VERSION = JSON.parse(await fs.readFile(path.join(here, 'package.json'), 'utf8')).version;

const channelsFile = path.join(DATA, 'channels.json');
const voiceDir = path.join(DATA, 'cache', 'voice');

// Everything the box remembers lives in data/rabbitears.db; old JSON files move in once.
const db = openDb(DATA);
importJson(db, DATA);
const jobs = createJobs(db);

let config = { channels: [], bedtime: null, profiles: [] };
let channels = [];
let ratings = db.ratings.all(); // url -> { title, channelId, up, down, at }, kept in memory for quick checks
const playlists = new Map(); // id -> playlist (+ builtFor)
const building = new Map(); // id -> Promise
let signoffs = []; // sign-off clips for bedtime

// ---------- config ----------
async function loadChannels() {
  await fs.mkdir(DATA, { recursive: true });
  if (!existsSync(channelsFile)) {
    await fs.copyFile(path.join(here, 'channels.example.json'), channelsFile);
    console.log(`[rabbitears] wrote starter channels to ${channelsFile}`);
  }
  const parsed = JSON.parse(await fs.readFile(channelsFile, 'utf8'));
  config = Array.isArray(parsed) ? { channels: parsed } : parsed;
  await addNewDefaults();
  channels = (config.channels || [])
    .filter((c) => c && c.enabled !== false)
    .filter((c) => c && c.id && (c.query || ['weather', 'tapes', 'cableguide', 'ondemand'].includes(c.type) || (c.type === 'station' && Array.isArray(c.blocks))))
    .sort((a, b) => Number(a.num) - Number(b.num));
  // On Demand lives on channel 00, whether or not channels.json mentions it.
  if (!channels.some((c) => c.type === 'ondemand')) {
    channels.unshift({ id: 'on-demand', num: 0, call: 'OD', name: 'On Demand', type: 'ondemand', blurb: 'Every programme the box has found, from the start.', icon: { shape: 'pill', color: '#F2EEE6' } });
  }
}

// New channels added to the defaults after you started (each marked "since": N)
// join your lineup once. Ones you've removed since stay removed.
async function addNewDefaults() {
  let example;
  try {
    example = JSON.parse(await fs.readFile(path.join(here, 'channels.example.json'), 'utf8'));
  } catch {
    return;
  }
  const have = Number(config.lineupVersion || 1);
  const latest = Number(example.lineupVersion || 1);
  if (have >= latest || !Array.isArray(config.channels)) return;
  const added = [];
  for (const c of example.channels || []) {
    if (!(Number(c.since) > have) || config.channels.some((x) => x.id === c.id)) continue;
    const { since, addTo = [], ...ch } = c;
    if (config.channels.some((x) => Number(x.num) === Number(ch.num) && x.enabled !== false)) {
      let n = 30;
      while (config.channels.some((x) => Number(x.num) === n)) n++;
      ch.num = n; // its usual number is taken in your lineup
    }
    config.channels.push(ch);
    if (addTo.includes('kids')) {
      const kids = (config.profiles || []).find((p) => p.id === 'kids');
      if (kids && Array.isArray(kids.channels) && !kids.channels.includes(ch.id)) kids.channels.push(ch.id);
    }
    if (addTo.includes('bedtime') && Array.isArray(config.bedtime?.channels) && !config.bedtime.channels.includes(ch.id)) config.bedtime.channels.push(ch.id);
    added.push(`${ch.num} ${ch.name}`);
  }
  config.lineupVersion = latest;
  await fs.copyFile(channelsFile, `${channelsFile}.bak`).catch(() => {});
  await fs.writeFile(channelsFile, JSON.stringify(config, null, 2));
  if (added.length) console.log(`[rabbitears] new channels added to your lineup: ${added.join(', ')}`);
}

// ---------- ratings ----------
const noped = (url) => {
  const r = ratings[url];
  return !!r && r.down > r.up;
};
function taste(channelId) {
  const liked = [];
  const disliked = [];
  for (const r of Object.values(ratings)) {
    if (r.channelId !== channelId) continue;
    if (r.up > r.down) liked.push(r.title);
    else if (r.down > r.up) disliked.push(r.title);
  }
  return { liked, disliked };
}

const today = () => localParts(Date.now()).date;
const profileById = (id) => (config.profiles || []).find((p) => p.id === id);

function channelVisible(ch, profileId, now = Date.now()) {
  if (ch.type === 'ondemand') return true; // its contents follow the profile instead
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
// Progress from the Archive helper, worded for people.
const archiveSteps = (job, what) => (phase, done, total) => {
  if (phase === 'search') job.step(`Searching the Archive for ${what}`);
  else job.step(`Reading ${what} details`, done, total);
};

async function buildArchiveChannel(ch, force, job) {
  const cached = force ? null : db.cache.get(ch.id);
  const daily = hasDailyQuery(ch.query);
  const day = today();
  const sig = JSON.stringify([ch.query, ch.collection, ch.rows, ch.minMinutes, ch.breaks, ch.name, ch.blurb, ch.ai, aiInfo.enabled, daily ? day : 0]);
  const fresh = cached && cached.sig === sig && Date.now() - cached.builtAt < REFRESH_HOURS * 3600e3;

  let tapes, ads;
  if (fresh) {
    ({ tapes = [], ads = [] } = cached);
    if (cached.aiVersion !== AI_VERSION && ch.ai !== false && tapes.length && (await aiAvailable())) {
      // Ollama's instructions changed: re-review what we have, no Archive trip needed.
      job = job || jobs.make('gather', `${ch.num} ${ch.name}`, { channelId: ch.id });
      job.start();
      job.step('Ollama re-reviewing tapes', 0, tapes.length);
      let verdicts;
      ({ tapes, verdicts } = await curateTapes(ch, tapes, {}, console.log, taste(ch.id), (d, t) => job.step('Ollama re-reviewing tapes', d, t)));
      db.cache.set(ch.id, { builtAt: cached.builtAt, sig: cached.sig, tapes, ads, verdicts, aiVersion: AI_VERSION });
      job.finish(`New titles and summaries for ${tapes.length} tapes`);
    } else job?.discard();
  } else {
    job = job || jobs.make('gather', `${ch.num} ${ch.name}`, { channelId: ch.id });
    job.start();
    console.log(`[rabbitears] gathering tapes for ${ch.num} ${ch.name}…`);
    const opts = { collection: ch.collection, rows: ch.rows ?? 60, minSeconds: (ch.minMinutes ?? 5) * 60, onProgress: archiveSteps(job, 'tapes') };
    tapes = await collectVideos(expandQuery(ch.query, Date.now()), opts);
    if (daily && tapes.length < 3) {
      job.step('Quiet day in TV history: widening to the week');
      tapes = await collectVideos(expandQuery(ch.query, Date.now(), { widenDays: 3 }), opts);
    }
    const found = tapes.length;
    let verdicts = null;
    if (tapes.length && ch.ai !== false && (await aiAvailable())) {
      job.step('Ollama reviewing tapes', 0, found);
      const prior = cached || db.cache.get(ch.id);
      const previous = prior?.aiVersion === AI_VERSION ? prior.verdicts || {} : {};
      ({ tapes, verdicts } = await curateTapes(ch, tapes, previous, console.log, taste(ch.id), (d, t) => job.step('Ollama reviewing tapes', d, t)));
    } else if (aiInfo.enabled && ch.ai !== false && tapes.length) {
      job.step('Ollama not reachable: using the Archive’s own titles');
      console.log(`[ai] Ollama not reachable at ${aiInfo.url}; using raw Archive titles`);
    }
    ads = [];
    if (ch.breaks?.query) {
      ads = await collectVideos(ch.breaks.query, {
        collection: ch.breaks.collection,
        rows: ch.breaks.rows ?? 80,
        minSeconds: 5,
        maxSeconds: ch.breaks.maxSeconds ?? 240,
        onProgress: archiveSteps(job, 'commercials'),
      });
    }
    const old = cached || db.cache.get(ch.id);
    if (!tapes.length && old?.tapes?.length && !daily) {
      console.warn(`[rabbitears] ${ch.name}: search came back empty, keeping the old tapes`);
      ({ tapes, ads } = old);
      job.finish(`Search came back empty; kept the ${tapes.length} tapes from last time`);
    } else {
      db.cache.set(ch.id, { sig, tapes, ads, verdicts, aiVersion: verdicts ? AI_VERSION : null });
      const kept = verdicts ? ` (Ollama kept ${tapes.length} of ${found})` : '';
      job.finish(tapes.length ? `${tapes.length} tapes${kept}, ${ads.length} commercials` : 'No tapes found: the search may need changing');
    }
    console.log(`[rabbitears] ${ch.name}: ${tapes.length} tapes, ${ads.length} ads`);
  }
  db.library.syncChannel(ch.id, tapes);
  const kept = tapes.filter((t) => !noped(t.url));
  const pl = buildPlaylist(ch.id, kept.length ? kept : tapes, ads, { breakSeconds: ch.breaks?.seconds ?? 0, slotMinutes: ch.slotMinutes ?? 0 });
  pl.builtFor = day;
  return pl;
}

async function buildWeatherChannel(ch, force, job) {
  let music = [];
  if (ch.musicQuery) {
    const cached = force ? null : db.cache.get(ch.id);
    const sig = JSON.stringify([ch.musicQuery]);
    if (cached && cached.sig === sig && Date.now() - cached.builtAt < REFRESH_HOURS * 3600e3) {
      music = cached.music || [];
      job?.discard();
    } else {
      job = job || jobs.make('gather', `${ch.num} ${ch.name}`, { channelId: ch.id });
      job.start();
      console.log(`[rabbitears] gathering music for ${ch.name}…`);
      music = await collectVideos(ch.musicQuery, { audio: true, rows: 30, minSeconds: 60, maxSeconds: 1800, onProgress: archiveSteps(job, 'music') });
      db.cache.set(ch.id, { sig, music });
      job.finish(`${music.length} music tracks`);
      console.log(`[rabbitears] ${ch.name}: ${music.length} tracks`);
    }
  } else job?.discard();
  const pl = buildPlaylist(ch.id, music.map((m) => ({ ...m, blurb: '' })));
  pl.entries.forEach((e) => (e.kind = 'music'));
  pl.builtFor = today();
  pl.weather = true;
  return pl;
}

function buildTapesChannel(ch) {
  const pl = buildPlaylist(ch.id, db.myTapes.all());
  pl.builtFor = today();
  return pl;
}

// A station borrows tapes (and ads) from the channels each block names.
async function buildStationChannel(ch, job) {
  job?.start();
  const blocks = [];
  for (const [b, block] of ch.blocks.entries()) {
    job?.step(`Putting together “${block.name || 'block'}”`, b, ch.blocks.length);
    const tapes = [];
    const ads = [];
    const seen = new Set();
    for (const id of block.from || []) {
      const src = channels.find((c) => c.id === id);
      if (!src || src.type) continue; // only plain Archive channels
      const spl = playlists.get(id) || (await ensure(src));
      for (const e of spl?.entries || []) {
        if (seen.has(e.url) || noped(e.url)) continue;
        seen.add(e.url);
        if (e.kind === 'tape') tapes.push(e);
        else if (e.kind === 'break') ads.push(e);
      }
    }
    blocks.push(buildPlaylist(`${ch.id}:${b}`, tapes, ads, { slotMinutes: block.slotMinutes ?? 30 }));
  }
  const ready = blocks.filter((x) => x.entries.length).length;
  job?.finish(`${ready} of ${blocks.length} blocks have tapes`);
  console.log(`[rabbitears] ${ch.name}: ${ready}/${blocks.length} blocks ready`);
  return { channelId: ch.id, station: true, blocks, entries: [], length: 0, builtFor: today() };
}

async function buildChannel(ch, { force = false, job = null } = {}) {
  let pl;
  if (ch.type === 'station') pl = await buildStationChannel(ch, job);
  else if (ch.type === 'cableguide' || ch.type === 'ondemand') {
    job?.discard();
    pl = { channelId: ch.id, entries: [], length: 0, builtFor: today() };
  } else if (ch.type === 'weather') pl = await buildWeatherChannel(ch, force, job);
  else if (ch.type === 'tapes') {
    job?.discard();
    pl = buildTapesChannel(ch);
  } else pl = await buildArchiveChannel(ch, force, job);
  playlists.set(ch.id, pl);
  return pl;
}

function ensure(ch, opts) {
  if (building.has(ch.id) && !opts?.force) opts?.job?.discard(); // already on it
  if (!building.has(ch.id) || opts?.force) {
    const p = buildChannel(ch, opts)
      .catch((err) => {
        console.error(`[rabbitears] ${ch.name} failed: ${err.message}`);
        const j = jobs.forChannel(ch.id);
        if (j) jobs.get(j.id)?.fail(err);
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
  const c = db.cache.get('_signoff');
  if (c && c.sig === b.signoffQuery && Date.now() - c.builtAt < 30 * 86400e3) return (signoffs = c.clips || []);
  await jobs
    .run('gather', 'Bedtime sign-off clips', {}, async (job) => {
      signoffs = await collectVideos(b.signoffQuery, { rows: 40, minSeconds: 20, maxSeconds: 600, onProgress: archiveSteps(job, 'sign-offs') });
      db.cache.set('_signoff', { sig: b.signoffQuery, clips: signoffs });
      console.log(`[rabbitears] bedtime: ${signoffs.length} sign-off clips`);
      return `${signoffs.length} sign-off clips`;
    })
    .catch((err) => console.warn(`[rabbitears] bedtime sign-offs skipped: ${err.message}`));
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
    ready: ['weather', 'tapes', 'cableguide', 'ondemand'].includes(ch.type) || (pl?.station ? pl.blocks.some((x) => x.entries.length) : !!pl && pl.entries.length > 0),
    building: building.has(ch.id),
    tapes: pl ? (pl.station ? pl.blocks : [pl]).reduce((n, x) => n + x.entries.filter((e) => e.kind === 'tape').length, 0) : 0,
    bedtime: onBedtime(ch),
    hours: ch.hours || null,
    daily: hasDailyQuery(ch.query),
    custom: !!ch.custom,
    icon: `/api/icons/${encodeURIComponent(ch.id)}.svg?v=${iconVersion}`,
    bug: ch.bug !== false,
    made: ch.made || null,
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
          offAirStarted: w.startMs,
        };
      }
      return { ...base, mode: 'offair', showing: 'Off the air', offAirUntil: w.endMs, offAirStarted: w.startMs, current: null };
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
    if (e.url) cur.frame = frameUrl(e, cur.offset);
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
      episode: e.kind === 'tape' ? episodeLabel(db.episodes.get(e.url)) : null,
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
    const j = jobs.forChannel(ch.id);
    return {
      ...base,
      mode: ch.type === 'tapes' ? 'empty' : 'building',
      current: null,
      showing: '',
      job: j ? { step: j.step, done: j.done, total: j.total, state: j.state } : null,
    };
  }
  const at = locate(pl, now);
  const upcoming = airings(pl, at.startedAtMs, now + 4 * 3600e3, 40);
  const currentTape =
    at.entry.kind === 'tape' ? at.entry : [...pl.entries.slice(0, at.index + 1)].reverse().find((e) => e.kind === 'tape');
  const cur = { ...at.entry, startMs: at.startedAtMs, endMs: at.startedAtMs + at.entry.duration * 1000 };
  return {
    ...base,
    mode: 'tv',
    current: { ...slim(cur), url: at.entry.url, offset: at.offset, frame: at.entry.url ? frameUrl(at.entry, at.offset) : null },
    showing: at.entry.kind === 'upnext' ? at.entry.nextTitle : currentTape ? currentTape.title : at.entry.title,
    showingBlurb: at.entry.kind === 'upnext' ? at.entry.nextBlurb : (currentTape || at.entry).blurb || '',
    episode: currentTape && at.entry.kind !== 'upnext' ? episodeLabel(db.episodes.get(currentTape.url)) : null,
    next: upcoming.slice(1).filter((e) => e.kind === 'tape').slice(0, 3).map(slim),
  };
}

// Guide rows: shows with their ad breaks / up-next cards folded in, and
// bedtime windows cut out as "Off the air".
function guideSlots(ch, from, to) {
  if (ch.type === 'weather') return [{ kind: 'weather', title: `${ch.place || 'Local'} Forecast`, startMs: from, endMs: to }];
  if (ch.type === 'cableguide') return [{ kind: 'guide', title: 'Listings and previews', startMs: from, endMs: to }];
  if (ch.type === 'ondemand') return [{ kind: 'ondemand', title: 'Every programme, whenever you want', startMs: from, endMs: to }];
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

// The programme (not ad or card) a channel is on right now.
function currentTape(ch, now = Date.now()) {
  if (!ch || ch.type === 'weather' || ch.type === 'cableguide') return null;
  if (ch.type === 'station') {
    const x = stationNow(ch, now);
    return x?.entry.kind === 'tape' ? x.entry : null;
  }
  const pl = playlists.get(ch.id);
  if (!pl || !pl.entries.length) return null;
  const at = locate(pl, now);
  return at.entry.kind === 'tape' ? at.entry : [...pl.entries.slice(0, at.index + 1)].reverse().find((e) => e.kind === 'tape') || null;
}

// ---------- adding channels (from a sentence or an idea) ----------
async function addChannel(def) {
  const raw = JSON.parse(await fs.readFile(channelsFile, 'utf8'));
  const list = Array.isArray(raw) ? raw : raw.channels;
  const used = new Set(list.map((c) => Number(c.num)));
  let num = 30;
  while (used.has(num)) num++;
  let id = `custom-${def.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'channel'}`;
  while (list.some((c) => c.id === id)) id += '-2';
  const ch = {
    id,
    num,
    call: def.call,
    name: def.name,
    blurb: def.blurb,
    query: def.query,
    minMinutes: def.minMinutes,
    ...(def.adsQuery ? { breaks: { query: def.adsQuery, seconds: 90, maxSeconds: 120 } } : {}),
    custom: true,
    made: def.made,
  };
  list.push(ch);
  await fs.writeFile(channelsFile, JSON.stringify(raw, null, 2));
  await loadChannels();
  const added = channels.find((c) => c.id === id);
  ensure(added);
  return added;
}
async function removeChannel(id) {
  const raw = JSON.parse(await fs.readFile(channelsFile, 'utf8'));
  const list = Array.isArray(raw) ? raw : raw.channels;
  const i = list.findIndex((c) => c.id === id && c.custom);
  if (i < 0) return false;
  list.splice(i, 1);
  await fs.writeFile(channelsFile, JSON.stringify(raw, null, 2));
  playlists.delete(id);
  await loadChannels();
  return true;
}
// Does an Archive query find anything at all?
async function queryWorks(query) {
  try {
    return (await searchItems(query, { rows: 3 })).length > 0;
  } catch {
    return false;
  }
}

async function refreshIdeas() {
  if (!(await aiAvailable())) throw new Error('Ollama is not reachable');
  return jobs.run('ideas', 'Looking for channel ideas', {}, async (job) => {
  job.step('Reading every tape title');
  const titles = new Set();
  for (const pl of playlists.values()) for (const e of pl.entries || []) if (e.kind === 'tape') titles.add(e.title);
  const sample = shuffleSample([...titles], 150);
  const existing = channels.map((c) => ({ name: c.name, blurb: c.blurb }));
  job.step(`Ollama looking over ${sample.length} titles`);
  const found = await suggestChannels(existing, sample);
  const list = [];
  for (const [i, idea] of found.entries()) {
    job.step(`Checking each idea finds tapes`, i, found.length);
    if (await queryWorks(idea.query)) list.push({ ...idea, id: crypto.randomBytes(4).toString('hex') });
  }
  db.ideas.replace(list);
  console.log(`[ai] channel ideas: ${list.length}`);
  job.finish(`${list.length} new channel ideas`);
  return db.ideas.get();
  });
}
function shuffleSample(arr, n) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
}
// Fresh ideas once a week.
setInterval(() => {
  if (Date.now() - (db.ideas.get().generatedAt || 0) > 7 * 86400e3 && playlists.size > 3) refreshIdeas().catch(() => {});
}, 3600e3);

// ---------- forecast script ----------
// The plain version straight away; Ollama polishes it in the background, at
// most once per half hour of forecast data.
let script = { key: '', text: null, by: null };
function forecastScript(w) {
  const key = `${w.place}|${Math.floor(w.updated / (30 * 60e3))}`;
  if (script.key !== key) {
    script = { key, text: plainScript(w), by: 'plain' };
    (async () => {
      if (!(await aiAvailable())) return;
      await jobs
        .run('forecast', 'Ollama writing the local forecast', {}, async (job) => {
          job.step('Turning the numbers into a forecast');
          const t = await writeForecastScript(w);
          if (script.key === key) script = { key, text: t, by: 'ollama' };
          return `“${t.today}”`;
        })
        .catch(() => {});
    })();
  }
  return { ...script.text, by: script.by };
}

// ---------- announcer ----------
const lineCache = new Map();
async function announce(prompt, { raw = false } = {}) {
  let line = raw ? prompt : lineCache.get(prompt);
  const job = line ? null : jobs.make('announcer', `Announcer: ${prompt.slice(0, 60)}`);
  if (!line) {
    job.step('Ollama writing the line');
    line = prompt;
    if (await aiAvailable()) {
      try {
        line = (await writeAnnouncerLine(prompt)) || prompt;
      } catch {}
    }
    lineCache.set(prompt, line);
    if (lineCache.size > 500) lineCache.delete(lineCache.keys().next().value);
  }
  let audio = null;
  if (voiceAvailable()) {
    try {
      job?.step('Piper recording it');
      const { id } = await speak(line, voiceDir);
      audio = `/api/voice/${id}.wav`;
    } catch (err) {
      console.warn(`[voice] ${err.message}`);
    }
  }
  job?.finish(`“${line}”`);
  return { text: line, audio };
}
const spokenTime = (ms) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, hour: 'numeric', minute: '2-digit' }).format(new Date(ms)).replace(':00', '').replace(/\s?[ap]\.?m\.?/i, '');

// ---------- settings ----------
// Checks a whole settings object before it replaces channels.json.
function checkSettings(cfg) {
  const problems = [];
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!cfg || typeof cfg !== 'object' || !Array.isArray(cfg.channels)) return ['Settings need a list of channels.'];
  const ids = new Set();
  const nums = new Map();
  for (const c of cfg.channels) {
    if (!c || typeof c !== 'object') { problems.push('A channel entry is empty.'); continue; }
    if (!c.id || !/^[a-z0-9][a-z0-9_-]*$/i.test(c.id)) problems.push(`“${c.name || '?'}” needs an id of letters, numbers and dashes.`);
    if (ids.has(c.id)) problems.push(`Two channels share the id “${c.id}”.`);
    ids.add(c.id);
    const n = Number(c.num);
    if (!Number.isInteger(n) || n < 0 || n > 999) problems.push(`“${c.name || c.id}” needs a channel number from 0 to 999.`);
    else if (c.enabled !== false) {
      if (nums.has(n)) problems.push(`Channel ${n} is used by both “${nums.get(n)}” and “${c.name || c.id}”.`);
      nums.set(n, c.name || c.id);
    }
    if (!c.type && !c.query) problems.push(`“${c.name || c.id}” needs an Archive search.`);
    if (c.hours && (!time.test(c.hours.start || '') || !time.test(c.hours.end || ''))) problems.push(`“${c.name || c.id}” has on-air hours that aren’t times like 21:00.`);
  }
  const b = cfg.bedtime;
  if (b && (!time.test(b.start || '') || !time.test(b.end || ''))) problems.push('Bedtime needs times like 19:30.');
  for (const p of cfg.profiles || []) if (p.pin && !/^\d{4}$/.test(String(p.pin))) problems.push(`The PIN for ${p.name} must be 4 digits.`);
  return problems;
}

async function saveSettings(cfg) {
  if (existsSync(channelsFile)) await fs.copyFile(channelsFile, `${channelsFile}.bak`); // one step of undo
  await fs.writeFile(channelsFile, JSON.stringify(cfg, null, 2));
  await loadChannels();
  // Anything whose search changed gathers again; the rest just rebuild from the cache.
  for (const ch of channels) ensure(ch);
  loadSignoffs();
  enrichLibrary();
  enrichEpisodes();
  findLogos();
}

// ---------- behind the scenes ----------
function statusSnapshot() {
  const running = jobs.live();
  const now = running.find((j) => j.state === 'running');
  const built = db.cache.builtTimes();
  const counts = db.library.counts();
  return {
    serverTime: Date.now(),
    version: VERSION,
    now: now ? { label: now.label, step: now.step, done: now.done, total: now.total } : null,
    services: {
      archive: { requests: archiveStats.requests, errors: archiveStats.errors },
      ollama: {
        enabled: aiInfo.enabled,
        url: aiInfo.url,
        model: aiInfo.model,
        reachable: aiStats.reachable,
        calls: aiStats.calls,
        avgSeconds: aiStats.calls ? Math.round(aiStats.ms / aiStats.calls / 100) / 10 : null,
        errors: aiStats.errors,
        lastError: aiStats.lastError,
      },
      voice: voiceAvailable(),
      tvinfo: { tvmaze: tvStats.tvmaze, wikipedia: tvStats.wikipedia, errors: tvStats.errors },
    },
    running,
    recent: jobs.recent(40),
    library: db.library.total(),
    screens: screenList().filter((x) => x.online).map((x) => ({ id: x.id, name: x.name })),
    channels: channels.map((c) => ({ ...publicChannel(c), builtAt: built[c.id] || null, inLibrary: counts[c.id] || 0, offAir: !!offWindow(c, Date.now()) })),
  };
}

// ---------- On Demand ----------
function allowedChannels(profile) {
  return new Set(channels.filter((c) => channelVisible(c, profile)).map((c) => c.id).concat([null]));
}
function vodItem(i) {
  const h = db.history.get(i.url);
  const ch = channels.find((c) => c.id === i.channelId);
  return {
    url: i.url,
    title: i.title,
    blurb: i.blurb || '',
    thumb: i.itemId ? `https://archive.org/services/img/${encodeURIComponent(i.itemId)}` : null,
    ...(() => {
      const e = db.enrich.get(i.url);
      return e?.tmdbId ? { poster: e.poster, about: e.overview, tmdb: { name: e.name, year: e.year } } : {};
    })(),
    ...(() => {
      const e = db.episodes.get(i.url);
      if (!e?.show) return {};
      return {
        episode: episodeLabel(e),
        episodeAbout: e.episode?.summary || '',
        show: { name: e.show.name, network: e.show.network, about: e.about?.extract || e.show.summary || '', wiki: e.about?.url || null },
        ...(e.episode?.image || e.show.image ? { still: e.episode?.image || e.show.image } : {}),
      };
    })(),
    year: i.year || null,
    duration: i.duration || 0,
    channel: ch ? { id: ch.id, num: String(ch.num).padStart(2, '0'), name: ch.name } : null,
    position: h && h.position > 60 && h.position < (h.duration || i.duration) - 120 ? h.position : 0,
  };
}
// Staff Picks: what the family liked, or else a dozen picked fresh each day.
function staffPicks(allowed) {
  const liked = db.library.liked().filter((i) => allowed.has(i.channelId));
  if (liked.length >= 4) return liked.slice(0, 24);
  const urls = db.library.allUrls();
  const rand = seededRandom(`staff:${today()}`);
  const out = [];
  for (let tries = 0; tries < 200 && out.length < 12 && urls.length; tries++) {
    const it = db.library.get(urls[Math.floor(rand() * urls.length)]);
    if (it && allowed.has(it.channelId) && !out.some((o) => o.url === it.url) && !noped(it.url)) out.push(it);
  }
  return [...liked, ...out].slice(0, 16);
}

function onDemandMenu(profile) {
  const allowed = allowedChannels(profile);
  const counts = db.library.counts();
  const cats = [];
  const cont = db.library.continueWatching().filter((i) => allowed.has(i.channelId));
  if (cont.length) cats.push({ id: 'continue', name: 'Continue watching', count: cont.length });
  const fresh = db.library.newReleases({ limit: 60 }).filter((i) => allowed.has(i.channelId));
  if (fresh.length) cats.push({ id: 'new', name: 'New Releases', count: fresh.length });
  const picks = staffPicks(allowed);
  if (picks.length) cats.push({ id: 'staff', name: 'Staff Picks', count: picks.length });
  const liked = db.library.liked().filter((i) => allowed.has(i.channelId));
  if (liked.length) cats.push({ id: 'liked', name: 'Liked', count: liked.length });
  const mine = db.myTapes.all();
  if (mine.length && (!profile || allowed.has('my-tapes'))) cats.push({ id: 'my-tapes', name: 'My Tapes', count: mine.length });
  for (const c of channels) {
    if (!counts[c.id] || !allowed.has(c.id)) continue;
    cats.push({ id: c.id, name: c.name, num: String(c.num).padStart(2, '0'), icon: `/api/icons/${encodeURIComponent(c.id)}.svg?v=${iconVersion}`, count: counts[c.id] });
  }
  return { categories: cats };
}

// ---------- refresh everything ----------
// Pages add ?v= to channel marks, so bumping this makes every screen fetch them again.
let iconVersion = Date.now();
let refreshing = false;

// Ollama rewrites every title and summary (from the cache, no Archive trip),
// then TMDB re-matches posters and plots, and network logos download again.
async function refreshExtras({ ai = true, tmdb = true, logos = true } = {}) {
  if (refreshing) return false;
  refreshing = true;
  (async () => {
    try {
      if (logos) {
        const dir = path.join(DATA, 'logos');
        for (const ch of channels) {
          db.kv.set(`logo.${ch.id}`, null);
          if (!existsSync(path.join(dir, `${ch.id}.source`))) continue; // your own file stays
          for (const e of ['svg', 'png', 'webp', 'jpg', 'source']) await fs.rm(path.join(dir, `${ch.id}.${e}`), { force: true });
        }
        logoTried.clear();
        iconVersion = Date.now();
        findLogos({ force: true });
      }
      if (ai && (await aiAvailable())) {
        db.cache.forgetReviews();
        const queued = new Map(channels.filter((c) => !c.type).map((ch) => [ch.id, jobs.make('gather', `${ch.num} ${ch.name}`, { channelId: ch.id, queued: true })]));
        for (const ch of channels.filter((c) => !c.type)) await ensure(ch, { force: false, job: queued.get(ch.id) });
        for (const ch of channels.filter((c) => c.type === 'station')) await ensure(ch);
      }
      if (tmdb && tmdbKey()) {
        db.enrich.clear();
        await enrichLibrary();
      }
      if (tmdb) {
        db.episodes.clear();
        await enrichEpisodes();
      }
    } finally {
      refreshing = false;
    }
  })();
  return true;
}

// ---------- TMDB ----------
const tmdbKey = () => process.env.TMDB_KEY || config.tmdb?.apiKey || '';
let enriching = false;
// Match library programmes to TMDB for posters and plot summaries, a batch at a time.
async function enrichLibrary() {
  const key = tmdbKey();
  if (!key || enriching) return;
  const todo = db.enrich.missing(300);
  if (!todo.length) return;
  enriching = true;
  try {
    await jobs.run('tmdb', 'TMDB: posters and plot summaries', {}, async (job) => {
      let found = 0;
      for (const [i, t] of todo.entries()) {
        job.step('Matching programmes on TMDB', i, todo.length);
        try {
          const m = await tmdbLookup(t.title, t.year, key);
          db.enrich.set(t.url, m || {});
          if (m) found++;
        } catch (err) {
          if (/401/.test(err.message)) throw new Error('TMDB rejected the API key');
        }
        await new Promise((r) => setTimeout(r, 150)); // stay well under TMDB's rate limit
      }
      return `Matched ${found} of ${todo.length} programmes`;
    });
  } catch {}
  enriching = false;
  if (db.enrich.missing(1).length) setTimeout(enrichLibrary, 5000); // more to do
}
setInterval(enrichLibrary, 6 * 3600e3);

// ---------- TVmaze + Wikipedia ----------
const NOT_SERIES = new Set(['movie', 'commercials', 'music', 'news', 'special']);
const fmtDay = (iso) => (iso ? new Date(`${iso}T12:00:00`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' }) : '');
// "S2 E14 · “The Gift” · Dec 9, 1994 · CBS"
function episodeLabel(e) {
  if (!e?.episode && !e?.show) return null;
  const ep = e.episode;
  return [ep ? `S${ep.season} E${ep.number}` : null, ep?.name ? `“${ep.name}”` : null, ep?.airdate ? fmtDay(ep.airdate) : null, e.show?.network].filter(Boolean).join(' · ') || null;
}
let episoding = false;
async function enrichEpisodes() {
  if (episoding) return;
  const skip = new Set(channels.filter((c) => (c.minMinutes ?? 0) >= 60 || /subject:\(commercials\)/.test(c.query || '') && !c.breaks).map((c) => c.id));
  const todo = db.episodes.missing(300).filter((t) => !skip.has(t.channel_id));
  for (const t of db.episodes.missing(300)) if (skip.has(t.channel_id)) db.episodes.set(t.url, {}); // movies and ads: nothing to look up
  if (!todo.length) return;
  episoding = true;
  try {
    await jobs.run('tvinfo', 'TVmaze + Wikipedia: episodes and shows', {}, async (job) => {
      let shows = 0, eps = 0;
      for (const [i, t] of todo.entries()) {
        job.step('Matching episodes on TVmaze', i, todo.length);
        if (NOT_SERIES.has(t.meta?.kind)) { db.episodes.set(t.url, {}); continue; }
        try {
          const show = await findShow(db, showName(t.title, t.meta));
          if (!show) { db.episodes.set(t.url, {}); continue; }
          shows++;
          const hints = { ...parseEpisode(`${t.title} ${t.description}`), ...(t.meta || {}) };
          const episode = await findEpisode(db, show, hints);
          if (episode) eps++;
          const about = await wikiAbout(db, `${show.name} television series`).catch(() => null);
          db.episodes.set(t.url, { show, episode, about });
        } catch (err) {
          job.step(`Paused: ${err.message}`);
          await new Promise((r) => setTimeout(r, 5000));
        }
      }
      return `${shows} of ${todo.length} matched to a show, ${eps} to an exact episode`;
    });
  } catch {}
  episoding = false;
  if (db.episodes.missing(1).length) setTimeout(enrichEpisodes, 5000);
}
setInterval(enrichEpisodes, 6 * 3600e3);

// ---------- your own logos ----------
// A channel's "logo" can be an image URL you've picked; it's downloaded once
// into data/logos/<id>.<ext> (change the URL or delete the file to refetch).
const logoTried = new Map();
async function fetchLogo(ch, url = ch.logo) {
  const dir = path.join(DATA, 'logos');
  const stamp = path.join(dir, `${ch.id}.source`);
  const have = await fs.readFile(stamp, 'utf8').catch(() => '');
  if (have === url) return;
  if (Date.now() - (logoTried.get(`${ch.id} ${url}`) || 0) < 10 * 60e3) return; // don't hammer a bad URL
  logoTried.set(`${ch.id} ${url}`, Date.now());
  const res = await fetch(url, { headers: { 'User-Agent': 'RabbitEars (self-hosted)' } });
  const type = (res.headers.get('content-type') || '').split(';')[0];
  const ext = { 'image/svg+xml': 'svg', 'image/png': 'png', 'image/webp': 'webp', 'image/jpeg': 'jpg' }[type];
  if (!res.ok || !ext) throw new Error(`${res.status} ${type || 'unknown type'}`);
  const body = Buffer.from(await res.arrayBuffer());
  if (body.length > 2e6) throw new Error('image over 2 MB');
  await fs.mkdir(dir, { recursive: true });
  for (const e of ['svg', 'png', 'webp', 'jpg']) await fs.rm(path.join(dir, `${ch.id}.${e}`), { force: true });
  await fs.writeFile(path.join(dir, `${ch.id}.${ext}`), body);
  await fs.writeFile(stamp, url);
  iconVersion = Date.now();
  console.log(`[logo] ${ch.id}: saved from ${url}`);
}

// ---------- logos from TMDB ----------
// Each default channel carries a hint: its show's title logo (logoShow), or the
// network it stands for plus shows that aired there (TMDB can't search networks
// by name). Your own logo URL or a file in data/logos always wins.
let defaultHints = null;
async function logoHints(ch) {
  if (!defaultHints) {
    try {
      const ex = JSON.parse(await fs.readFile(path.join(here, 'channels.example.json'), 'utf8'));
      defaultHints = new Map((ex.channels || []).map((c) => [c.id, c]));
    } catch {
      defaultHints = new Map();
    }
  }
  const d = defaultHints.get(ch.id) || {};
  return { logoShow: ch.logoShow ?? d.logoShow, network: ch.network ?? d.network, networkShows: ch.networkShows ?? d.networkShows, tmdbNetwork: ch.tmdbNetwork ?? d.tmdbNetwork };
}
const hasHints = (h) => !!(h.logoShow || h.network || h.tmdbNetwork);
// The logo pack: an Archive item id, or its address pasted whole.
const logoPack = () => String(config.logoPack || '').trim().replace(/^https?:\/\/archive\.org\/(details|download|metadata)\//, '').split(/[/?#]/)[0];
const BUILT_IN = new Set(['ondemand', 'cableguide', 'weather', 'tapes']);
const wantsLogo = (ch, h) => !BUILT_IN.has(ch.type) && (hasHints(h) || !!logoPack());
const canLookUp = () => !!(tmdbKey() || logoPack());
const ownLogoFile = (ch) =>
  !existsSync(path.join(DATA, 'logos', `${ch.id}.source`)) && ['svg', 'png', 'webp', 'jpg'].some((e) => existsSync(path.join(DATA, 'logos', `${ch.id}.${e}`)));

// One channel: ask TMDB once and remember the answer. A miss is tried again after a week.
async function findLogo(ch, key = tmdbKey()) {
  const h = await logoHints(ch);
  const pack = logoPack();
  if (!wantsLogo(ch, h) || !(key || pack)) return null;
  const sig = JSON.stringify({ ...h, pack, tmdb: !!key });
  const memo = db.kv.get(`logo.${ch.id}`);
  if (memo && memo.sig === sig && (memo.url || Date.now() - memo.at < 7 * 864e5)) return memo;
  let url = null;
  let via = null;
  // Your logo pack first (shows get their own title logo from TMDB instead).
  if (pack && !h.logoShow) {
    const hit = await packLogoUrl(pack, [h.network, ch.name]);
    if (hit) [url, via] = [hit.url, `in your logo pack: ${hit.file}`];
  }
  if (!key) {
    const out = { sig, url, via: url ? via : null, at: Date.now() };
    db.kv.set(`logo.${ch.id}`, out);
    return out;
  }
  if (!url && h.tmdbNetwork) [url, via] = [await networkLogoUrl(h.tmdbNetwork, key), `network ${h.tmdbNetwork}`];
  if (!url && h.logoShow) [url, via] = [await showLogoUrl(h.logoShow, key), `the ${h.logoShow} title logo`];
  if (!url && h.network) {
    const id = await networkIdFromShows(h.network, h.networkShows, key);
    if (id) [url, via] = [await networkLogoUrl(id, key), `network ${h.network} (#${id})`];
    if (!url) [url, via] = [await companyLogoUrl(h.network, key), `company ${h.network}`];
  }
  const out = { sig, url, via: url ? via : null, at: Date.now() };
  db.kv.set(`logo.${ch.id}`, out);
  return out;
}

let logoRun = null;
function findLogos({ force = false } = {}) {
  if (logoRun) return logoRun;
  if (!canLookUp()) return Promise.resolve(null);
  logoRun = (async () => {
    const list = [];
    for (const ch of channels) if (!ch.logo && !ownLogoFile(ch) && wantsLogo(ch, await logoHints(ch))) list.push(ch);
    if (!list.length) return null;
    return jobs.run('logos', 'Finding channel logos', {}, async (job) => {
      let found = 0;
      for (const [i, ch] of list.entries()) {
        job.step(`${ch.num} ${ch.name}`, i, list.length);
        if (force) db.kv.set(`logo.${ch.id}`, null);
        try {
          const r = await findLogo(ch);
          if (r?.url) {
            await fetchLogo(ch, r.url);
            found++;
            console.log(`[logo] ${ch.id}: found ${r.via}`);
          } else if (r) console.log(`[logo] ${ch.id}: no match, keeping the drawn one`);
        } catch (err) {
          console.warn(`[logo] ${ch.id}: ${err.message}`);
        }
      }
      iconVersion = Date.now();
      return `Found ${found} of ${list.length} logos`;
    });
  })()
    .catch(() => null)
    .finally(() => (logoRun = null));
  return logoRun;
}

// ---------- my tapes ----------
async function saveTapes() {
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
    if (s.length > 2e6) throw new Error('body too large');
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
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
};
async function serveStatic(req, res, urlPath) {
  let rel = urlPath === '/' ? '/index.html' : urlPath === '/remote' ? '/remote.html' : urlPath === '/status' ? '/status.html' : urlPath === '/settings' ? '/settings.html' : urlPath === '/home' ? '/home.html' : urlPath;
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

const COMMANDS = new Set(['up', 'down', 'tune', 'guide', 'info', 'ok', 'back', 'left', 'right', 'mute', 'power', 'crt', 'pause', 'rewind', 'forward', 'live', 'tape', 'volup', 'voldown', 'digit', 'like', 'nope', 'facts', 'announcer', 'bug', 'ondemand', 'play', 'search']);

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
        sounds: config.sounds !== false,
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
        const w = await getForecast({ lat: ch.lat, lon: ch.lon, place: ch.place || 'Local' }, ZONE);
        return send(res, 200, { ...w, script: forecastScript(w) });
      } catch (err) {
        return send(res, 502, { error: err.message });
      }
    }

    // Radar: the frame list, then tiles through the box's shared cache.
    if (a === 'radar' && !b) {
      try {
        const f = await radarFrames();
        return send(res, 200, { frames: f.frames.map((x) => ({ time: x.time })), zoom: 7, credit: 'Weather data by RainViewer' });
      } catch (err) {
        return send(res, 502, { error: err.message });
      }
    }
    if ((a === 'radar' && b === 'tile') || a === 'maptile') {
      const nums = parts.slice(a === 'maptile' ? 2 : 3).map((x) => Number(String(x).replace(/\.png$/, '')));
      const [z, x, y] = nums.slice(-3);
      if (z !== 7 || !Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x > 127 || y > 127) return send(res, 400, { error: 'bad tile' });
      try {
        let tile;
        if (a === 'maptile') {
          tile = await cachedTile(`https://basemaps.cartocdn.com/dark_all/${z}/${x}/${y}@2x.png`, 30 * 86400e3);
        } else {
          const f = await radarFrames();
          const frame = f.frames.find((fr) => String(fr.time) === String(c));
          if (!frame) return send(res, 404, { error: 'frame gone' });
          tile = await cachedTile(`${f.host}${frame.path}/512/${z}/${x}/${y}/2/1_1.png`, 3 * 3600e3);
        }
        res.writeHead(200, { 'Content-Type': tile.type, 'Cache-Control': 'max-age=600' });
        return res.end(tile.body);
      } catch (err) {
        return send(res, 502, { error: err.message });
      }
    }

    // My Tapes: "tape" whatever a channel is showing right now.
    if (a === 'tapes') {
      if (!b && req.method === 'GET') return send(res, 200, { tapes: db.myTapes.all() });
      if (!b && req.method === 'POST') {
        const { channelId } = await readBody(req);
        const ch = channels.find((x) => x.id === channelId);
        const tape = currentTape(ch);
        if (!tape) return send(res, 400, { error: 'nothing to tape' });
        db.myTapes.add({ ...tape, from: ch.name });
        await saveTapes();
        return send(res, 200, { ok: true, title: tape.title });
      }
      if (b && req.method === 'DELETE') {
        db.myTapes.remove(b);
        await saveTapes();
        return send(res, 200, { ok: true });
      }
    }

    // Thumbs up / down on whatever a channel is showing.
    if (a === 'ratings' && req.method === 'POST') {
      const { channelId, vote } = await readBody(req);
      const ch = channels.find((x) => x.id === channelId);
      const tape = currentTape(ch);
      if (!tape || !['up', 'down'].includes(vote)) return send(res, 400, { error: 'nothing to rate' });
      ratings[tape.url] = db.ratings.vote(tape.url, { title: tape.title, channelId: ch.id }, vote);
      if (vote === 'down' && noped(tape.url)) {
        // Drop it now from every channel that plays it (from cache: no Archive calls).
        for (const c of channels) {
          const pl = playlists.get(c.id);
          const has = pl && (pl.station ? pl.blocks : [pl]).some((x) => x.entries.some((e) => e.url === tape.url));
          if (has) ensure(c);
        }
      }
      return send(res, 200, { ok: true, title: tape.title, vote });
    }

    // Tonight's picks: liked tapes and the most-liked channels, over the next few hours.
    if (a === 'picks') {
      const now = Date.now();
      const likes = {};
      for (const r of Object.values(ratings)) likes[r.channelId] = (likes[r.channelId] || 0) + r.up - r.down;
      const picks = [];
      for (const ch of channels.filter((c) => channelVisible(c, profile))) {
        for (const s of guideSlots(ch, now, now + 5 * 3600e3)) {
          if (s.kind !== 'tape' || s.startMs < now - 5 * 60e3) continue;
          const r = Object.values(ratings).find((x) => x.title === s.title);
          if (r && r.down > r.up) continue;
          const score = (r ? (r.up - r.down) * 10 : 0) + (likes[ch.id] || 0);
          if (score > 0) picks.push({ score, num: String(ch.num).padStart(2, '0'), channelId: ch.id, channel: ch.name, title: s.title, startMs: s.startMs });
        }
      }
      picks.sort((x, y) => y.score - x.score || x.startMs - y.startMs);
      return send(res, 200, { picks: picks.slice(0, 6) });
    }

    // Pop-up facts for what's on, written from the uploader's description only.
    if (a === 'facts') {
      const ch = channels.find((x) => x.id === url.searchParams.get('channelId'));
      const tape = currentTape(ch);
      if (!tape) return send(res, 200, { url: null, facts: [] });
      let list = db.facts.get(tape.url);
      if (!list) {
        if (!(await aiAvailable())) return send(res, 200, { url: tape.url, facts: [] });
        try {
          list = await jobs.run('facts', `Pop-up facts: ${tape.title}`, { channelId: ch.id }, async (job) => {
            job.step('Ollama reading the description');
            const f = await writeFacts(tape);
            db.facts.set(tape.url, f);
            job.finish(f.length ? `${f.length} facts` : 'Nothing solid in the description');
            return f;
          });
        } catch {
          return send(res, 200, { url: tape.url, facts: [] });
        }
      }
      return send(res, 200, { url: tape.url, facts: list });
    }

    // The announcer: a line for an Up Next card, a block change or bedtime.
    if (a === 'announce') {
      if (config.announcer?.enabled === false) return send(res, 200, { text: '', audio: null });
      const ch = channels.find((x) => x.id === url.searchParams.get('channelId'));
      if (!ch) return send(res, 404, { error: 'no such channel' });
      const kind = url.searchParams.get('kind');
      const n = nowOn(ch, Date.now(), profile);
      let prompt = '';
      if (kind === 'upnext' && n.current?.kind === 'upnext') {
        prompt = `Coming up at ${spokenTime(n.current.endMs)} on ${ch.name}: ${n.current.nextTitle}.${n.current.nextBlurb ? ` ${n.current.nextBlurb}` : ''}`;
      } else if (kind === 'block' && n.block) {
        prompt = `You're watching ${ch.name}. Now: ${n.block}${n.showing ? `, starting with ${n.showing}` : ''}.`;
      } else if (kind === 'forecast' && ch.type === 'weather') {
        const w = await getForecast({ lat: ch.lat, lon: ch.lon, place: ch.place || 'Local' }, ZONE).catch(() => null);
        if (w) {
          const t = forecastScript(w);
          return send(res, 200, await announce(`Here's your local forecast for ${w.place}. Today: ${t.today} Tonight: ${t.tonight} Tomorrow: ${t.tomorrow}`, { raw: true }));
        }
      } else if (kind === 'goodnight') {
        const names = (config.announcer?.names || []).filter(Boolean);
        prompt = `That's all for tonight on ${ch.name}. Goodnight${names.length ? `, ${names.join(' and ')}` : ', kids'}! Sleep tight, and we'll see you in the morning.`;
      }
      if (!prompt) return send(res, 200, { text: '', audio: null });
      return send(res, 200, await announce(prompt));
    }
    if (a === 'voice' && b && /^[0-9a-f]{16}\.wav$/.test(b)) {
      try {
        const body = await fs.readFile(path.join(voiceDir, b));
        res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'max-age=86400' });
        return res.end(body);
      } catch {
        return send(res, 404, { error: 'not found' });
      }
    }

    // Channel ideas from what the Archive turned up.
    if (a === 'ideas' && !b && req.method === 'GET') return send(res, 200, db.ideas.get());
    if (a === 'ideas' && b === 'refresh' && req.method === 'POST') {
      try {
        return send(res, 200, await refreshIdeas());
      } catch (err) {
        return send(res, 503, { error: err.message });
      }
    }
    if (a === 'ideas' && b && (c === 'accept' || c === 'dismiss') && req.method === 'POST') {
      const idea = db.ideas.get().list.find((i) => i.id === b);
      if (!idea) return send(res, 404, { error: 'no such idea' });
      db.ideas.remove(b);
      if (c === 'dismiss') return send(res, 200, { ok: true });
      const ch = await addChannel({ ...idea, made: 'idea' });
      return send(res, 200, { ok: true, channel: publicChannel(ch) });
    }

    // A channel from a sentence: "a rainy Saturday at grandma's in 1994".
    if (a === 'make-channel' && req.method === 'POST') {
      const { text } = await readBody(req);
      if (!text || String(text).trim().length < 3) return send(res, 400, { error: 'say what you want to watch' });
      if (!(await aiAvailable())) return send(res, 503, { error: 'Ollama is not reachable' });
      try {
        const ch = await jobs.run('make', `Make a channel: “${String(text).slice(0, 60)}”`, {}, async (job) => {
          job.step('Ollama planning the channel');
          let def = await channelFromSentence(String(text).slice(0, 300));
          job.step('Checking the search finds tapes');
          if (!(await queryWorks(def.query))) {
            job.step('Nothing found; asking Ollama for a broader search');
            def = await channelFromSentence(`${text}\n(Your first search, ${def.query}, found nothing on the Archive. Make the query broader and simpler.)`);
            job.step('Checking the new search');
            if (!(await queryWorks(def.query))) {
              const e = new Error('Couldn’t find tapes for that. Try something broader.');
              e.status = 422;
              throw e;
            }
          }
          const added = await addChannel({ ...def, made: String(text).slice(0, 200) });
          job.finish(`Added ${added.num} ${added.name}`);
          return added;
        });
        return send(res, 200, { ok: true, channel: publicChannel(ch) });
      } catch (err) {
        return send(res, err.status || 500, { error: err.message });
      }
    }
    if (a === 'channels' && b && !c && req.method === 'DELETE') {
      const removed = await removeChannel(b);
      return send(res, removed ? 200 : 404, removed ? { ok: true } : { error: 'only channels you made can be removed' });
    }

    // Station marks: your own image from data/logos if there is one, else the drawn one.
    if (a === 'icons' && b) {
      const id = b.replace(/\.svg$/, '');
      const ch = channels.find((x) => x.id === id);
      if (!ch) return send(res, 404, { error: 'no such channel' });
      if (!ch.logo && canLookUp() && !ownLogoFile(ch)) {
        const memo = db.kv.get(`logo.${ch.id}`);
        if (memo?.url) await fetchLogo(ch, memo.url).catch((err) => console.warn(`[logo] ${ch.id}: ${err.message}`));
        else if (!memo && wantsLogo(ch, await logoHints(ch))) findLogos(); // looks in the background; the drawn one shows meanwhile
      }
      if (ch.logo && /^https?:\/\//.test(ch.logo)) await fetchLogo(ch).catch((err) => console.warn(`[logo] ${ch.id}: ${err.message}`));
      for (const ext of ['svg', 'png', 'webp', 'jpg']) {
        const f = path.join(DATA, 'logos', `${id}.${ext}`);
        if (existsSync(f)) {
          res.writeHead(200, { 'Content-Type': MIME[`.${ext}`] || (ext === 'jpg' ? 'image/jpeg' : `image/${ext}`), 'Cache-Control': 'max-age=300' });
          return res.end(await fs.readFile(f));
        }
      }
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'max-age=300' });
      return res.end(iconSvg(ch));
    }

    // ---------- settings ----------
    if (a === 'settings' && req.method === 'GET') {
      return send(res, 200, JSON.parse(await fs.readFile(channelsFile, 'utf8')));
    }
    if (a === 'settings' && b === 'undo' && req.method === 'POST') {
      if (!existsSync(`${channelsFile}.bak`)) return send(res, 404, { error: 'nothing to undo' });
      const prev = JSON.parse(await fs.readFile(`${channelsFile}.bak`, 'utf8'));
      await saveSettings(prev);
      return send(res, 200, prev);
    }
    if (a === 'settings' && req.method === 'PUT') {
      const cfg = await readBody(req);
      const problems = checkSettings(cfg);
      if (problems.length) return send(res, 422, { problems });
      await saveSettings(cfg);
      return send(res, 200, { ok: true, channels: channels.length });
    }

    // ---------- behind the scenes ----------
    if (a === 'status' && !b) return send(res, 200, statusSnapshot());
    if (a === 'status' && b === 'events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write('retry: 3000\n\n');
      const push = () => res.write(`event: status\ndata: ${JSON.stringify(statusSnapshot())}\n\n`);
      push();
      const off = jobs.onChange(push);
      const tick = setInterval(push, 5000);
      req.on('close', () => {
        off();
        clearInterval(tick);
      });
      return;
    }
    if (a === 'refresh-extras' && req.method === 'POST') {
      const opts = await readBody(req).catch(() => ({}));
      const started = await refreshExtras(opts);
      return send(res, started ? 202 : 409, started ? { ok: true } : { error: 'already refreshing' });
    }
    if (a === 'refresh-all' && req.method === 'POST') {
      (async () => {
        const queued = new Map(channels.map((ch) => [ch.id, jobs.make('gather', `${ch.num} ${ch.name}`, { channelId: ch.id, queued: true })]));
        for (const ch of channels) await ensure(ch, { force: true, job: queued.get(ch.id) });
      })();
      return send(res, 202, { ok: true });
    }

    // ---------- On Demand ----------
    if (a === 'ondemand' && !b) return send(res, 200, onDemandMenu(profile));
    if (a === 'ondemand' && b === 'item') {
      const it = db.library.get(url.searchParams.get('url') || '');
      return it ? send(res, 200, vodItem(it)) : send(res, 404, { error: 'not in the library' });
    }
    if (a === 'ondemand' && b === 'search') {
      const allowed = allowedChannels(profile);
      const items = db.library.search(url.searchParams.get('q') || '', { limit: 80 }).filter((i) => allowed.has(i.channelId));
      return send(res, 200, { title: `“${url.searchParams.get('q') || ''}”`, items: items.map(vodItem) });
    }
    if (a === 'ondemand' && b === 'progress' && req.method === 'POST') {
      const { url: u, position, duration } = await readBody(req);
      if (!u || !db.library.get(u)) return send(res, 404, { error: 'not in the library' });
      if (duration && position > duration - 120) db.history.clear(u); // finished
      else db.history.set(u, Number(position) || 0, Number(duration) || 0);
      return send(res, 200, { ok: true });
    }
    if (a === 'ondemand' && b) {
      const allowed = allowedChannels(profile);
      const limit = Math.min(500, Number(url.searchParams.get('limit')) || 300);
      let items = [];
      let title = '';
      if (b === 'continue') {
        title = 'Continue watching';
        items = db.library.continueWatching();
      } else if (b === 'new') {
        title = 'New Releases';
        items = db.library.newReleases({ limit: 60 });
      } else if (b === 'staff') {
        title = 'Staff Picks';
        items = staffPicks(allowed);
      } else if (b === 'liked') {
        title = 'Liked';
        items = db.library.liked();
      } else if (b === 'my-tapes') {
        title = 'My Tapes';
        items = db.myTapes.all().map((t) => db.library.get(t.url) || { url: t.url, title: t.title, blurb: t.blurb, duration: t.duration, channelId: null });
      } else {
        const ch = channels.find((x) => x.id === b);
        if (!ch || !allowed.has(ch.id)) return send(res, 404, { error: 'no such category' });
        title = ch.name;
        items = db.library.byChannel(ch.id, { limit });
      }
      if (b !== 'my-tapes') items = items.filter((i) => allowed.has(i.channelId));
      return send(res, 200, { title, items: items.map(vodItem) });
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

    // TV history from Wikipedia for today (channel 02 pops these up).
    if (a === 'onthisday') {
      const p = localParts(Date.now());
      try {
        return send(res, 200, { date: p.date, events: await onThisDay(db, p.month, p.day) });
      } catch (err) {
        return send(res, 200, { date: p.date, events: [], error: err.message });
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
      if (body.cmd === 'play' && !db.library.get(String(body.arg || ''))) return send(res, 404, { error: 'not in the library' });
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
  findLogos();
  // Warm channels in the background, one after another, to go easy on the Archive.
  (async () => {
    const rank = (c) => (c.type === 'station' ? 2 : channelVisible(c, '') ? 0 : 1);
    const order = [...channels].sort((x, y) => rank(x) - rank(y));
    // Everything shows as queued straight away, so you can see what's coming.
    const queued = new Map(order.map((ch) => [ch.id, jobs.make('gather', `${ch.num} ${ch.name}`, { channelId: ch.id, queued: true })]));
    for (const ch of order) await ensure(ch, { job: queued.get(ch.id) });
    await loadSignoffs();
    jobs.trim();
    enrichLibrary();
    enrichEpisodes();
  })();
});
