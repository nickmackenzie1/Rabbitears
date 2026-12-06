// Local-time helpers: seasons, "this day" searches and bedtime windows.
// Uses Intl with an explicit zone so it works in slim containers without tzdata.

export const ZONE = process.env.TZ || 'America/Toronto';

export function localParts(ms, zone = ZONE) {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour),
    minute: Number(p.minute),
    second: Number(p.second),
    date: `${p.year}-${p.month}-${p.day}`,
  };
}

const pad = (n) => String(n).padStart(2, '0');
const toMin = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + (m || 0);
};

// season: { from: "11-20", to: "12-31" } (MM-DD, inclusive, may wrap the new year)
export function inSeason(season, ms, zone = ZONE) {
  if (!season || !season.from || !season.to) return true;
  const { month, day } = localParts(ms, zone);
  const today = `${pad(month)}-${pad(day)}`;
  return season.from <= season.to
    ? today >= season.from && today <= season.to
    : today >= season.from || today <= season.to;
}

function dateRange(year, month, day, widenDays) {
  const mid = Date.UTC(year, month - 1, day);
  const a = new Date(mid - widenDays * 86400e3).toISOString().slice(0, 10);
  const b = new Date(mid + widenDays * 86400e3).toISOString().slice(0, 10);
  return `date:[${a} TO ${b}]`;
}

// Expands placeholders in a channel's Archive query:
//   {thisday:1980-2005}  -> recordings dated today's month/day in those years
// widenDays widens each day into a window (used when a day comes up empty).
export function expandQuery(query, ms, { widenDays = 0, zone = ZONE } = {}) {
  const { month, day } = localParts(ms, zone);
  return String(query).replace(/\{thisday:(\d{4})-(\d{4})\}/g, (_, a, b) => {
    const parts = [];
    for (let y = Number(a); y <= Number(b); y++) parts.push(dateRange(y, month, day, widenDays));
    return `(${parts.join(' OR ')})`;
  });
}

export const hasDailyQuery = (q) => /\{thisday:/.test(String(q || ''));

// Bedtime: { start: "19:30", end: "06:30" } in local time.
// Returns the off-air window containing ms, or null.
export function offAirWindow(bedtime, ms, zone = ZONE) {
  if (!bedtime || !bedtime.start || !bedtime.end) return null;
  const p = localParts(ms, zone);
  const nowMin = p.hour * 60 + p.minute;
  const start = toMin(bedtime.start);
  const end = toMin(bedtime.end);
  const length = (end - start + 1440) % 1440 || 1440;
  const since = (nowMin - start + 1440) % 1440; // whole minutes
  if (since >= length) return null;
  // Time zones here are whole minutes off UTC, so the minute starts at ms - ms % 60000.
  const startMs = ms - (((ms % 60e3) + 60e3) % 60e3) - since * 60e3;
  return { startMs, endMs: startMs + length * 60e3 };
}

// Every off-air window overlapping [fromMs, toMs].
export function offAirWindows(bedtime, fromMs, toMs, zone = ZONE) {
  const out = [];
  if (!bedtime) return out;
  // Step through in 15-minute hops; windows are at least that long in practice.
  for (let t = fromMs; t <= toMs; t += 15 * 60e3) {
    const w = offAirWindow(bedtime, t, zone);
    if (w && !out.some((o) => o.startMs === w.startMs)) out.push(w);
  }
  const last = offAirWindow(bedtime, toMs, zone);
  if (last && !out.some((o) => o.startMs === last.startMs)) out.push(last);
  return out;
}

export function fmtTime(ms, zone = ZONE) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(new Date(ms));
}

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
// Local day of the week as "sun".."sat".
export function weekday(ms, zone = ZONE) {
  const d = new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short' }).format(new Date(ms));
  return d.slice(0, 3).toLowerCase();
}
export const isDay = (d) => DAYS.includes(d);
