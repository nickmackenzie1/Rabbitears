// Pure scheduling logic: no network, no disk. Everything here is deterministic,
// so every TV in the house that tunes to a channel sees the same moment of the tape.

// Every channel's loop is measured from this fixed moment.
export const ANCHOR_MS = Date.UTC(2000, 0, 1);

// Small seeded PRNG (mulberry32) so a channel's order is stable between restarts.
export function seededRandom(seedText) {
  let h = 1779033703 ^ seedText.length;
  for (let i = 0; i < seedText.length; i++) {
    h = Math.imul(h ^ seedText.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(list, seedText) {
  const out = list.slice();
  const rand = seededRandom(seedText);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// "1234.5", "20:34" or "1:02:03" -> seconds. Anything unreadable -> 0.
export function parseLength(value) {
  if (value == null) return 0;
  const text = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text);
  const parts = text.split(':').map(Number);
  if (parts.length < 2 || parts.some((n) => Number.isNaN(n))) return 0;
  return parts.reduce((total, n) => total * 60 + n, 0);
}

// Builds the looping running order for one channel.
// tapes / ads: [{ id, title, url, duration }] (duration in seconds)
// options.breakSeconds: how much filler to put between tapes (0 = none)
// options.slotMinutes: start every tape on a slot boundary (e.g. 30 = on the
// hour or half hour, like real TV). Gaps are filled with ads and then an
// "Up next" card naming the next tape.
export function buildPlaylist(channelId, tapes, ads = [], options = {}) {
  if (options.slotMinutes > 0) return buildSlotted(channelId, tapes, ads, options.slotMinutes * 60);
  const breakSeconds = options.breakSeconds ?? 0;
  const ordered = shuffle(tapes.filter((t) => t.duration > 0), `${channelId}:tapes`);
  const adPool = shuffle(ads.filter((a) => a.duration > 0), `${channelId}:ads`);
  const entries = [];
  let adIndex = 0;

  for (const tape of ordered) {
    entries.push({ ...tape, kind: 'tape' });
    if (breakSeconds > 0 && adPool.length) {
      let filled = 0;
      let guard = 0;
      while (filled < breakSeconds && guard < adPool.length) {
        const ad = adPool[adIndex % adPool.length];
        adIndex++;
        guard++;
        entries.push({ ...ad, kind: 'break' });
        filled += ad.duration;
      }
    }
  }

  let start = 0;
  for (const e of entries) {
    e.start = start;
    start += e.duration;
  }
  return { channelId, entries, length: start };
}

function buildSlotted(channelId, tapes, ads, slot) {
  const ordered = shuffle(tapes.filter((t) => t.duration > 0), `${channelId}:tapes`);
  const adPool = shuffle(ads.filter((a) => a.duration > 0), `${channelId}:ads`);
  const entries = [];
  let t = 0;
  let adIndex = 0;
  const MIN_CARD = 20; // seconds of "Up next" card we always want before a tape
  ordered.forEach((tape, i) => {
    entries.push({ ...tape, kind: 'tape', start: t });
    t += tape.duration;
    let end = Math.ceil(t / slot) * slot;
    if (end - t < MIN_CARD) end += slot; // too tight: wait for the next slot
    let left = end - t;
    // Ads that fit, leaving room for the card.
    for (let tries = 0; tries < adPool.length && left > MIN_CARD; tries++) {
      const ad = adPool[adIndex % adPool.length];
      adIndex++;
      if (ad.duration <= left - MIN_CARD) {
        entries.push({ ...ad, kind: 'break', start: t });
        t += ad.duration;
        left -= ad.duration;
      }
    }
    const next = ordered[(i + 1) % ordered.length];
    entries.push({
      kind: 'upnext',
      id: `upnext-${i}`,
      title: 'Up next',
      url: null,
      nextTitle: next.title,
      nextBlurb: next.blurb || '',
      start: t,
      duration: left,
    });
    t += left;
  });
  return { channelId, entries, length: t };
}

// Where is the channel right now? Returns the entry, how far into it we are,
// and the absolute wall-clock time it started.
export function locate(playlist, nowMs) {
  if (!playlist || !playlist.entries.length || playlist.length <= 0) return null;
  const secondsSinceAnchor = (nowMs - ANCHOR_MS) / 1000;
  const loops = Math.floor(secondsSinceAnchor / playlist.length);
  const pos = secondsSinceAnchor - loops * playlist.length;
  const loopStartMs = ANCHOR_MS + loops * playlist.length * 1000;
  const { index, entry, offset } = locatePos(playlist, pos);
  return { index, entry, offset, startedAtMs: loopStartMs + entry.start * 1000 };
}

// The entry covering a position (seconds) in the loop.
export function locatePos(playlist, pos) {
  pos = ((pos % playlist.length) + playlist.length) % playlist.length;
  let lo = 0;
  let hi = playlist.entries.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (playlist.entries[mid].start <= pos) lo = mid;
    else hi = mid - 1;
  }
  const entry = playlist.entries[lo];
  return { index: lo, entry, offset: pos - entry.start };
}

// Everything airing between fromMs and toMs, in order (wraps around the loop).
export function airings(playlist, fromMs, toMs, max = 200) {
  const here = locate(playlist, fromMs);
  if (!here) return [];
  const out = [];
  let i = here.index;
  let startMs = here.startedAtMs;
  while (startMs < toMs && out.length < max) {
    const e = playlist.entries[i];
    out.push({ ...e, startMs, endMs: startMs + e.duration * 1000 });
    startMs += e.duration * 1000;
    i = (i + 1) % playlist.entries.length;
  }
  return out;
}
