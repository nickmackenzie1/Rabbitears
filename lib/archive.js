// Talks to the Internet Archive: search for items, then read each item's
// file list to find the playable video files and their lengths.
import { parseLength } from './schedule.js';

const BASE = 'https://archive.org';
const UA = 'RabbitEars (self-hosted; personal use)';
export const archiveStats = { requests: 0, errors: 0 };

async function getJson(url, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      archiveStats.requests++;
      const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      archiveStats.errors++;
      await new Promise((r) => setTimeout(r, 800 * (i + 1)));
    }
  }
  throw lastErr;
}

// Returns [{ id, title, year }] for an Archive search query.
export async function searchItems(query, { collection, rows = 60, mediatype = 'movies' } = {}) {
  let q = `(${query}) AND mediatype:(${mediatype})`;
  if (collection) q += ` AND collection:(${collection})`;
  const params = new URLSearchParams({ q, rows: String(rows), page: '1', output: 'json' });
  for (const f of ['identifier', 'title', 'year', 'date']) params.append('fl[]', f);
  params.append('sort[]', 'downloads desc');
  const data = await getJson(`${BASE}/advancedsearch.php?${params}`);
  return (data.response?.docs ?? []).map((d) => ({
    id: d.identifier,
    title: Array.isArray(d.title) ? d.title[0] : d.title || d.identifier,
    year: d.year || (d.date ? String(d.date).slice(0, 4) : null),
  }));
}

// Strips the bits the Archive adds to derivative names so an original and
// its derivative ("show.mpeg" / "show.mp4" / "show.ia.mp4") group together.
function stem(name) {
  return name
    .replace(/\.[^.]+$/, '')
    .replace(/\.ia$/i, '')
    .replace(/_512kb$/i, '')
    .toLowerCase();
}

function isPlayable(file, audio = false) {
  const name = file.name || '';
  const format = (file.format || '').toLowerCase();
  if (audio) return /\.(mp3|ogg|m4a)$/i.test(name) && !/64kb|sample/i.test(name);
  if (!/\.(mp4|m4v|webm)$/i.test(name)) return false;
  return format.includes('h.264') || format.includes('mpeg4') || format.includes('webm') || format === '';
}

// Picks one playable video per programme in an item's metadata.
// Exported separately so it can be tested without the network.
export function pickVideos(meta, { minSeconds = 0, audio = false } = {}) {
  const id = meta.metadata?.identifier;
  const itemTitle = meta.metadata?.title || id;
  const files = (meta.files || []).filter((f) => isPlayable(f, audio));
  const byStem = new Map();
  for (const f of files) {
    const key = stem(f.name);
    const score =
      (f.source === 'original' ? 4 : 0) +
      ((f.format || '').toLowerCase() === 'h.264' ? 2 : 0) +
      (/512kb/i.test(f.name) ? -3 : 0);
    const prev = byStem.get(key);
    if (!prev || score > prev.score) byStem.set(key, { file: f, score });
  }
  // Lengths are sometimes only on the original file, so borrow them by stem.
  const lengths = new Map();
  for (const f of meta.files || []) {
    const len = parseLength(f.length);
    if (len > 0) lengths.set(stem(f.name), Math.max(lengths.get(stem(f.name)) || 0, len));
  }
  // Frames the Archive saved through each video ("show.thumbs/show_000060.jpg"),
  // so the TV can show roughly the moment you're tuning into while it loads.
  const frames = new Map();
  for (const f of meta.files || []) {
    const m = /^(.*\.thumbs\/)(.+)_(\d{6})\.jpg$/i.exec(f.name || '');
    if (!m) continue;
    const key = stem(m[2]);
    if (!frames.has(key)) frames.set(key, { p: `${m[1]}${m[2]}_`, s: [] });
    frames.get(key).s.push(Number(m[3]));
  }
  for (const fr of frames.values()) {
    fr.s.sort((a, b) => a - b);
    if (fr.s.length > 400) fr.s = fr.s.filter((_, i) => i % Math.ceil(fr.s.length / 400) === 0);
  }
  const many = byStem.size > 1;
  const rawDesc = Array.isArray(meta.metadata?.description) ? meta.metadata.description.join(' ') : meta.metadata?.description || '';
  // Plain text, trimmed: it's only used to judge and describe the tape.
  const desc = String(rawDesc).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1500);
  const year = meta.metadata?.year || (meta.metadata?.date ? String(meta.metadata.date).slice(0, 4) : null);
  return [...byStem.entries()]
    .map(([key, { file }]) => ({
      id,
      itemTitle,
      part: many ? file.title || file.name.replace(/\.[^.]+$/, '') : null,
      desc,
      year,
      title: many ? `${itemTitle} — ${file.title || file.name.replace(/\.[^.]+$/, '')}` : itemTitle,
      ...(frames.get(key) ? { frames: frames.get(key) } : {}),
      url: `${BASE}/download/${encodeURIComponent(id)}/${file.name.split('/').map(encodeURIComponent).join('/')}`,
      duration: parseLength(file.length) || lengths.get(key) || 0,
    }))
    .filter((v) => v.duration >= minSeconds)
    .sort((a, b) => a.title.localeCompare(b.title));
}

export async function itemVideos(id, opts) {
  const meta = await getJson(`${BASE}/metadata/${encodeURIComponent(id)}`);
  if (!meta || !meta.metadata) return [];
  return pickVideos(meta, opts);
}

// Runs fn over list with at most `limit` running at once.
export async function mapLimit(list, limit, fn, onEach) {
  const out = new Array(list.length);
  let next = 0;
  let finished = 0;
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) {
      const i = next++;
      try {
        out[i] = await fn(list[i], i);
      } catch (err) {
        console.warn(`[archive] skipped ${list[i]?.id ?? i}: ${err.message}`);
        out[i] = null;
      }
      onEach?.(++finished, list.length);
    }
  });
  await Promise.all(workers);
  return out;
}

// Search + metadata for a whole query -> flat list of playable videos.
// onProgress(phase, done, total): 'search' while searching, then 'items' per item read.
export async function collectVideos(query, { collection, rows, minSeconds, maxSeconds, audio = false, onProgress } = {}) {
  onProgress?.('search');
  const items = await searchItems(query, { collection, rows, mediatype: audio ? 'audio' : 'movies' });
  onProgress?.('items', 0, items.length);
  const lists = await mapLimit(items, 4, (it) => itemVideos(it.id, { minSeconds, audio }), (d, t) => onProgress?.('items', d, t));
  return lists
    .flat()
    .filter(Boolean)
    .filter((v) => !maxSeconds || v.duration <= maxSeconds);
}

// A still of the moment `offset` seconds into a tape: the nearest saved frame,
// or the upload's preview image when there are none.
export function frameUrl(entry, offset = 0) {
  if (!entry?.id) return null;
  const fr = entry.frames;
  if (fr?.s?.length) {
    let n = fr.s[0];
    for (const x of fr.s) if (x <= offset) n = x;
    const path = `${fr.p}${String(n).padStart(6, '0')}.jpg`.split('/').map(encodeURIComponent).join('/');
    return `${BASE}/download/${encodeURIComponent(entry.id)}/${path}`;
  }
  return `${BASE}/services/img/${encodeURIComponent(entry.id)}`;
}
