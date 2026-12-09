import test from 'node:test';
import assert from 'node:assert/strict';
import { ANCHOR_MS, buildPlaylist, locate } from '../lib/schedule.js';
import { inSeason, expandQuery, offAirWindow, offAirWindows, localParts } from '../lib/clock.js';
import { shapeForecast, iconFor } from '../lib/weather.js';

const Z = 'America/Toronto';
// 2026-12-05 20:30 in Toronto (EST, UTC-5)
const at = (y, mo, d, h, mi = 0) => Date.UTC(y, mo - 1, d, h + 5, mi);

test('movie slots: every tape starts on the half hour and the loop stays aligned', () => {
  const movies = [
    { id: 'm1', title: 'Movie One', url: 'u1', duration: 95 * 60 },
    { id: 'm2', title: 'Movie Two', url: 'u2', duration: 118 * 60 + 40 },
    { id: 'm3', title: 'Movie Three', url: 'u3', duration: 89 * 60 + 50 },
  ];
  const ads = [{ id: 'a', title: 'Ad', url: 'ua', duration: 30 }, { id: 'b', title: 'Ad B', url: 'ub', duration: 60 }];
  const pl = buildPlaylist('movies', movies, ads, { slotMinutes: 30 });
  assert.equal(pl.length % 1800, 0);
  for (const e of pl.entries.filter((e) => e.kind === 'tape')) assert.equal(e.start % 1800, 0, `${e.title} at ${e.start}`);
  // Each movie is followed by ads then one Up next card naming the next movie.
  const tapes = pl.entries.filter((e) => e.kind === 'tape');
  const cards = pl.entries.filter((e) => e.kind === 'upnext');
  assert.equal(cards.length, tapes.length);
  const i = pl.entries.findIndex((e) => e.kind === 'upnext');
  const nextTape = pl.entries.slice(i).find((e) => e.kind === 'tape') || tapes[0];
  assert.equal(pl.entries[i].nextTitle, nextTape.title);
  assert.ok(cards.every((c) => c.duration >= 20));
  // Wall clock: a tape's start lands on :00 or :30 in Toronto.
  const where = locate(pl, at(2026, 12, 5, 20, 31));
  const tapeStart = where.startedAtMs - (where.entry.kind === 'tape' ? 0 : 0);
  if (where.entry.kind === 'tape') assert.equal(localParts(tapeStart, Z).minute % 30, 0);
});

test('slots work without ads (card fills the gap)', () => {
  const pl = buildPlaylist('m', [{ id: 'x', title: 'X', url: 'u', duration: 61 * 60 }], [], { slotMinutes: 30 });
  assert.equal(pl.length, 90 * 60);
  assert.deepEqual(pl.entries.map((e) => e.kind), ['tape', 'upnext']);
});

test('seasons, including ones that wrap the new year', () => {
  const xmas = { from: '11-20', to: '01-02' };
  assert.equal(inSeason(xmas, at(2026, 12, 5, 12), Z), true);
  assert.equal(inSeason(xmas, at(2027, 1, 2, 12), Z), true);
  assert.equal(inSeason(xmas, at(2027, 1, 3, 12), Z), false);
  assert.equal(inSeason(xmas, at(2026, 7, 1, 12), Z), false);
  assert.equal(inSeason(undefined, Date.now()), true);
});

test('this-day queries expand to the same date in each year', () => {
  const q = expandQuery('vhs AND {thisday:1990-1992}', at(2026, 12, 5, 21), { zone: Z });
  assert.equal(q, 'vhs AND (date:[1990-12-05 TO 1990-12-05] OR date:[1991-12-05 TO 1991-12-05] OR date:[1992-12-05 TO 1992-12-05])');
  const wide = expandQuery('{thisday:1999-1999}', at(2026, 12, 31, 12), { zone: Z, widenDays: 3 });
  assert.equal(wide, '(date:[1999-12-28 TO 2000-01-03])');
  // Late evening in Toronto is already tomorrow in UTC; the local date must win.
  assert.match(expandQuery('{thisday:1990-1990}', at(2026, 12, 5, 23, 30), { zone: Z }), /1990-12-05/);
});

test('bedtime window across midnight', () => {
  const bed = { start: '19:30', end: '06:30' };
  assert.equal(offAirWindow(bed, at(2026, 12, 5, 19, 0), Z), null);
  const w = offAirWindow(bed, at(2026, 12, 5, 21, 15), Z);
  assert.equal(w.startMs, at(2026, 12, 5, 19, 30));
  assert.equal(w.endMs, at(2026, 12, 6, 6, 30));
  const early = offAirWindow(bed, at(2026, 12, 6, 5, 0), Z);
  assert.equal(early.startMs, at(2026, 12, 5, 19, 30));
  assert.equal(offAirWindow(bed, at(2026, 12, 6, 6, 30), Z), null);
  // Seconds into the minute don't shift the window.
  assert.equal(offAirWindow(bed, at(2026, 12, 5, 21, 15) + 42_123, Z).startMs, at(2026, 12, 5, 19, 30));
  // "After dark" hours are the reverse window.
  const night = { start: '05:00', end: '21:00' };
  assert.equal(offAirWindow(night, at(2026, 12, 5, 20, 45), Z).endMs, at(2026, 12, 5, 21, 0));
  assert.equal(offAirWindow(night, at(2026, 12, 5, 22, 0), Z), null);
  const ws = offAirWindows(bed, at(2026, 12, 5, 18, 0), at(2026, 12, 5, 20, 0), Z);
  assert.equal(ws.length, 1);
});

test('forecast shaping', () => {
  const raw = {
    current: { temperature_2m: -3.4, apparent_temperature: -8.6, relative_humidity_2m: 81, weather_code: 71, wind_speed_10m: 19.6, wind_direction_10m: 260, pressure_msl: 1012.3 },
    daily: { time: ['2026-12-05', '2026-12-06'], weather_code: [3, 0], temperature_2m_max: [-1.2, 2.6], temperature_2m_min: [-7.5, -4.1], precipitation_probability_max: [40, 5] },
  };
  const f = shapeForecast(raw, 'Amherstview');
  assert.equal(f.current.temp, -3);
  assert.equal(f.current.windDir, 'W');
  assert.equal(f.current.text, 'Light Snow');
  assert.equal(f.current.pressure, '101.2');
  assert.deepEqual(f.days.map((d) => [d.hi, d.lo, d.icon]), [[-1, -7, 'cloud'], [3, -4, 'sun']]);
  assert.equal(iconFor(95), 'storm');
});

test('moon phase: known full and new moons', async () => {
  const { moonPhase } = await import('../lib/weather.js');
  assert.equal(moonPhase(Date.UTC(2000, 0, 6, 18, 14)).name, 'New Moon');
  assert.equal(moonPhase(Date.UTC(2024, 0, 25, 17, 54)).name, 'Full Moon'); // full moon, 25 Jan 2024
  assert.ok(moonPhase(Date.UTC(2024, 0, 25, 17, 54)).illumination > 95);
});

test('richer forecast: hourly from now, pressure trend, almanac, plain script', async () => {
  const { shapeForecast, plainScript } = await import('../lib/weather.js');
  const hours = Array.from({ length: 17 }, (_, i) => `2026-12-08T${String(16 + i).padStart(2, '0')}:00`.replace(/T(2[4-9]|3\d)/, (m, h) => `T0${h - 24}`));
  const raw = {
    current: { time: '2026-12-08T19:20', temperature_2m: -4.3, apparent_temperature: -11.2, relative_humidity_2m: 86, dew_point_2m: -6.1, weather_code: 73, wind_speed_10m: 24, wind_direction_10m: 290, wind_gusts_10m: 48, pressure_msl: 1008.4, visibility: 2400, uv_index: 0, is_day: 0 },
    hourly: { time: hours, temperature_2m: hours.map((_, i) => -i), precipitation_probability: hours.map(() => 80), precipitation: hours.map(() => 0.5), snowfall: hours.map(() => 1), weather_code: hours.map(() => 73), is_day: hours.map(() => 0), pressure_msl: hours.map((_, i) => 1012 - i) },
    daily: { time: ['2026-12-08', '2026-12-09'], weather_code: [73, 71], temperature_2m_max: [-2, -5], temperature_2m_min: [-9, -12], precipitation_probability_max: [90, 60], precipitation_sum: [6, 2], snowfall_sum: [12, 3], wind_speed_10m_max: [35, 30], wind_gusts_10m_max: [60, 55], uv_index_max: [1, 1], sunrise: ['2026-12-08T07:31', '2026-12-09T07:32'], sunset: ['2026-12-08T16:28', '2026-12-09T16:28'], daylight_duration: [32460, 32400] },
  };
  const w = shapeForecast(raw, 'Amherstview', Date.UTC(2026, 11, 9, 0, 20));
  assert.equal(w.hourly[0].time, '2026-12-08T19:00');
  assert.equal(w.hourly.length, 13);
  assert.equal(w.current.trend, 'falling');
  assert.equal(w.current.visibility, 2.4);
  assert.equal(w.almanac.sunrise, '07:31');
  assert.equal(w.almanac.daylight, '9 h 01 min');
  assert.equal(w.almanac.daylightChange, -1);
  const s = plainScript(w);
  assert.match(s.today, /^Snow\. Amount 12 to 14 cm\. Wind west 24 km\/h gusting to 48\. High minus 2\./);
  assert.match(s.tonight, /Low minus 9\./);
  assert.match(s.tomorrow, /High minus 5\./);
});
