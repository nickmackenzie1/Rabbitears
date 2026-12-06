// A "local station": one channel whose programming changes by day and hour,
// built from blocks that borrow tapes from other channels.
//   blocks: [{ name, days: ["sat"], start: "07:00", end: "12:00", from: ["saturday-90s"] }, …,
//            { name: "Daytime", from: ["much"] }]   <- no start/end: fills the gaps
// Earlier blocks win where they overlap. Each block occurrence starts at the
// top of a programme, and a different one each day.
import { ANCHOR_MS, locate, locatePos } from './schedule.js';
import { offAirWindow, weekday } from './clock.js';

export function blockOccurrence(block, ms) {
  if (!block.start || !block.end) return { fallback: true };
  const w = offAirWindow({ start: block.start, end: block.end }, ms);
  if (!w) return null;
  if (Array.isArray(block.days) && block.days.length && !block.days.includes(weekday(w.startMs))) return null;
  return w;
}

function tapeIndexes(pl) {
  if (!pl._tapes) pl._tapes = pl.entries.map((e, i) => (e.kind === 'tape' ? i : -1)).filter((i) => i >= 0);
  return pl._tapes;
}

// When does a timed block next take over, between from and until?
function nextBlockStart(blocks, pls, from, until) {
  for (let t = from; t < until; t += 5 * 60e3) {
    for (let b = 0; b < blocks.length; b++) {
      if (!pls[b]?.entries.length) continue;
      const occ = blockOccurrence(blocks[b], t);
      if (occ && !occ.fallback) return Math.max(from, occ.startMs);
    }
  }
  return until;
}

// What the station is showing at ms: { block, name, entry, startMs, endMs }.
export function stationAt(blocks, pls, ms) {
  for (let b = 0; b < blocks.length; b++) {
    const pl = pls[b];
    if (!pl || !pl.entries.length) continue;
    const occ = blockOccurrence(blocks[b], ms);
    if (!occ) continue;
    if (occ.fallback) {
      const at = locate(pl, ms);
      const end = at.startedAtMs + at.entry.duration * 1000;
      return { block: b, name: blocks[b].name || '', entry: at.entry, startMs: at.startedAtMs, endMs: nextBlockStart(blocks, pls, ms + 1000, end) };
    }
    const tapes = tapeIndexes(pl);
    if (!tapes.length) continue;
    const dayKey = Math.floor((occ.startMs - ANCHOR_MS) / 86400e3);
    const first = tapes[(((dayKey * 7919 + b * 31) % tapes.length) + tapes.length) % tapes.length];
    const pos = pl.entries[first].start + (ms - occ.startMs) / 1000;
    const { entry, offset } = locatePos(pl, pos);
    const startMs = ms - offset * 1000;
    return { block: b, name: blocks[b].name || '', entry, startMs, endMs: Math.min(startMs + entry.duration * 1000, occ.endMs) };
  }
  return null;
}
