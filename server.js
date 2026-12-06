// Rabbit Ears: a fake cable box for old broadcasts on the Internet Archive.
// No dependencies; Node 20+.
import http from 'node:http';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectVideos } from './lib/archive.js';
import { buildPlaylist, locate, airings } from './lib/schedule.js';
import { aiInfo, aiAvailable, curateTapes } from './lib/ai.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8790);
const DATA = process.env.DATA_DIR || path.join(here, 'data');
const PUBLIC = path.join(here, 'public');
const REFRESH_HOURS = Number(process.env.REFRESH_HOURS || 168);

const channelsFile = path.join(DATA, 'channels.json');
const cacheDir = path.join(DATA, 'cache');

let channels = [];
const playlists = new Map(); // id -> playlist
const building = new Map(); // id -> Promise

async function loadChannels() {
  await fs.mkdir(cacheDir, { recursive: true });
  if (!existsSync(channelsFile)) {
    await fs.copyFile(path.join(here, 'channels.example.json'), channelsFile);
    console.log(`[rabbitears] wrote starter channels to ${channelsFile}`);
  }
  const parsed = JSON.parse(await fs.readFile(channelsFile, 'utf8'));
  channels = (parsed.channels || parsed)
    .filter((c) => c && c.id && c.query)
    .sort((a, b) => Number(a.num) - Number(b.num));
}

function cachePath(id) {
  return path.join(cacheDir, `${id.replace(/[^a-z0-9_-]/gi, '_')}.json`);
}

// Builds (or loads from cache) one channel's playlist.
async function buildChannel(ch, { force = false } = {}) {
  const file = cachePath(ch.id);
  let cached = null;
  if (!force && existsSync(file)) {
    try {
      cached = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch {}
  }
  const fresh = cached && Date.now() - cached.builtAt < REFRESH_HOURS * 3600e3;
  // Keep the configuration in the cache key so editing a channel rebuilds it.
  const sig = JSON.stringify([ch.query, ch.collection, ch.rows, ch.minMinutes, ch.breaks, ch.name, ch.blurb, aiInfo.enabled]);

  let tapes, ads;
  if (fresh && cached.sig === sig) {
    ({ tapes, ads } = cached);
  } else {
    console.log(`[rabbitears] gathering tapes for ${ch.num} ${ch.name}…`);
    tapes = await collectVideos(ch.query, {
      collection: ch.collection,
      rows: ch.rows ?? 60,
      minSeconds: (ch.minMinutes ?? 5) * 60,
    });
    let verdicts = null;
    if (tapes.length && ch.ai !== false && (await aiAvailable())) {
      const previous = cached?.sig === sig ? cached.verdicts || {} : {};
      ({ tapes, verdicts } = await curateTapes(ch, tapes, previous));
    } else if (aiInfo.enabled && ch.ai !== false) {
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
    if (!tapes.length && cached?.tapes?.length) {
      console.warn(`[rabbitears] ${ch.name}: search came back empty, keeping the old tapes`);
      ({ tapes, ads } = cached);
    } else {
      await fs.writeFile(file, JSON.stringify({ builtAt: Date.now(), sig, tapes, ads, verdicts }));
    }
    console.log(`[rabbitears] ${ch.name}: ${tapes.length} tapes, ${ads.length} ads`);
  }
  const pl = buildPlaylist(ch.id, tapes, ads, { breakSeconds: ch.breaks?.seconds ?? 0 });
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

function publicChannel(ch) {
  const pl = playlists.get(ch.id);
  return {
    id: ch.id,
    num: String(ch.num).padStart(2, '0'),
    call: ch.call || '',
    name: ch.name,
    blurb: ch.blurb || '',
    ready: !!pl && pl.entries.length > 0,
    building: building.has(ch.id),
    tapes: pl ? pl.entries.filter((e) => e.kind === 'tape').length : 0,
  };
}

function slim(e) {
  return { kind: e.kind, title: e.title, blurb: e.blurb || '', itemId: e.id, duration: e.duration, startMs: e.startMs, endMs: e.endMs };
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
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
  const rel = urlPath === '/' ? '/index.html' : urlPath;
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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const parts = url.pathname.split('/').filter(Boolean);
  try {
    if (parts[0] !== 'api') return serveStatic(req, res, url.pathname);

    if (parts[1] === 'health') return send(res, 200, { ok: true });

    if (parts[1] === 'channels' && parts.length === 2 && req.method === 'GET') {
      return send(res, 200, { serverTime: Date.now(), channels: channels.map(publicChannel) });
    }

    if (parts[1] === 'reload' && req.method === 'POST') {
      await loadChannels();
      channels.forEach((c) => ensure(c));
      return send(res, 200, { ok: true, channels: channels.length });
    }

    if (parts[1] === 'channels' && parts[2]) {
      const ch = channels.find((c) => c.id === parts[2]);
      if (!ch) return send(res, 404, { error: 'no such channel' });

      if (parts[3] === 'refresh' && req.method === 'POST') {
        ensure(ch, { force: true });
        return send(res, 202, { ok: true });
      }

      if (parts[3] === 'now') {
        const pl = playlists.get(ch.id);
        if (!pl || !pl.entries.length) {
          ensure(ch);
          return send(res, 503, { building: building.has(ch.id), channel: publicChannel(ch) });
        }
        const now = Date.now();
        const at = locate(pl, now);
        const upcoming = airings(pl, at.startedAtMs, now + 3 * 3600e3, 12);
        const currentTape =
          at.entry.kind === 'tape'
            ? at.entry
            : [...pl.entries.slice(0, at.index + 1)].reverse().find((e) => e.kind === 'tape');
        return send(res, 200, {
          serverTime: now,
          channel: publicChannel(ch),
          current: {
            ...slim({ ...at.entry, startMs: at.startedAtMs, endMs: at.startedAtMs + at.entry.duration * 1000 }),
            url: at.entry.url,
            offset: at.offset,
          },
          // During an ad break the guide still shows the show you're "watching".
          showing: currentTape ? currentTape.title : at.entry.title,
          showingBlurb: (currentTape || at.entry).blurb || '',
          next: upcoming.slice(1).filter((e) => e.kind === 'tape').slice(0, 3).map(slim),
          nextUp: upcoming[1] ? slim(upcoming[1]) : null,
        });
      }
    }

    if (parts[1] === 'guide') {
      const from = Number(url.searchParams.get('from')) || Date.now() - 30 * 60e3;
      const to = Number(url.searchParams.get('to')) || from + 2 * 3600e3;
      return send(res, 200, {
        serverTime: Date.now(),
        from,
        to,
        rows: channels.map((ch) => {
          const pl = playlists.get(ch.id);
          // Merge ad breaks into the show before them, like a real guide.
          const slots = [];
          for (const a of pl ? airings(pl, from, to) : []) {
            const last = slots[slots.length - 1];
            if (a.kind === 'break' && last) last.endMs = a.endMs;
            else slots.push(slim(a));
          }
          return { ...publicChannel(ch), slots };
        }),
      });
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
  // Warm every channel in the background, one after another, to go easy on the Archive.
  (async () => {
    for (const ch of channels) await ensure(ch);
  })();
});
