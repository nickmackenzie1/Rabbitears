// TVmaze (shows and episodes) and Wikipedia (show write-ups, on this day).
// Both are free with no key. Answers are cached in the database, and calls are
// spaced out to stay well inside TVmaze's 20-per-10-seconds limit.
import { nameScore, tvEvents } from './episodes.js';

const UA = 'RabbitEars/0.8 (self-hosted personal TV project)';
export const tvStats = { tvmaze: 0, wikipedia: 0, errors: 0 };
const DAY = 86400e3;

let last = 0;
async function getJson(url, kind) {
  if (kind === 'tvmaze') {
    const wait = last + 600 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    last = Date.now();
  }
  tvStats[kind]++;
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (res.status === 404) return null;
  if (res.status === 429) {
    await new Promise((r) => setTimeout(r, 10000));
    return getJson(url, kind);
  }
  if (!res.ok) {
    tvStats.errors++;
    throw new Error(`${kind} ${res.status}`);
  }
  return res.json();
}
const text = (html) => String(html || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

// ---------- TVmaze ----------
async function cached(db, key, maxAge, fn) {
  const hit = db.lookups.get(key, maxAge);
  if (hit !== undefined) return hit;
  const v = await fn();
  db.lookups.set(key, v);
  return v;
}

// The best-matching show, or null when nothing matches the name closely.
export async function findShow(db, name) {
  if (!name || name.length < 2) return null;
  return cached(db, `tvmaze:show:${name.toLowerCase()}`, 30 * DAY, async () => {
    const list = (await getJson(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(name)}`, 'tvmaze')) || [];
    const best = list.map((r) => ({ r, s: nameScore(name, r.show.name) })).sort((a, b) => b.s - a.s || b.r.score - a.r.score)[0];
    if (!best || best.s < 0.75) return null;
    const sh = best.r.show;
    return {
      id: sh.id,
      name: sh.name,
      premiered: sh.premiered || null,
      ended: sh.ended || null,
      network: sh.network?.name || sh.webChannel?.name || null,
      image: sh.image?.medium || null,
      summary: text(sh.summary).slice(0, 700),
    };
  });
}

const shapeEp = (e) =>
  e && { season: e.season, number: e.number, name: e.name, airdate: e.airdate || null, summary: text(e.summary).slice(0, 600), image: e.image?.medium || null };

async function allEpisodes(db, showId) {
  return cached(db, `tvmaze:eps:${showId}`, 30 * DAY, async () => ((await getJson(`https://api.tvmaze.com/shows/${showId}/episodes`, 'tvmaze')) || []).map(shapeEp));
}

// The episode, by number, air date or title, in that order.
export async function findEpisode(db, show, { season, episode, airdate, episodeTitle } = {}) {
  const eps = await allEpisodes(db, show.id);
  if (season && episode) {
    const e = eps.find((x) => x.season === season && x.number === episode);
    if (e) return e;
  }
  if (airdate) {
    const e = eps.find((x) => x.airdate === airdate);
    if (e) return e;
  }
  if (episodeTitle) {
    const best = eps.map((x) => ({ x, s: nameScore(episodeTitle, x.name) })).sort((a, b) => b.s - a.s)[0];
    if (best && best.s >= 0.75) return best.x;
  }
  return null;
}

// ---------- Wikipedia ----------
export async function wikiAbout(db, query) {
  return cached(db, `wiki:about:${query.toLowerCase()}`, 30 * DAY, async () => {
    const s = await getJson(`https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=3&srsearch=${encodeURIComponent(query)}`, 'wikipedia');
    const hits = s?.query?.search || [];
    const title = hits.find((h) => nameScore(query.replace(/\b(television|tv|series|film)\b/gi, ''), h.title.replace(/\(.*?\)/g, '')) >= 0.75)?.title;
    if (!title) return null;
    const p = await getJson(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`, 'wikipedia');
    if (!p?.extract) return null;
    return { title: p.title, extract: p.extract.slice(0, 900), url: p.content_urls?.desktop?.page || null };
  });
}

// Television moments from Wikipedia's "on this day", for a month and day.
export async function onThisDay(db, month, day) {
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return cached(db, `wiki:otd:${mm}-${dd}`, 7 * DAY, async () => {
    const j = await getJson(`https://en.wikipedia.org/api/rest_v1/feed/onthisday/all/${mm}/${dd}`, 'wikipedia');
    return tvEvents([...(j?.selected || []), ...(j?.events || [])]).filter((e, i, a) => a.findIndex((x) => x.text === e.text) === i);
  });
}
