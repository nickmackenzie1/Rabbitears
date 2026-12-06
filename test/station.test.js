import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPlaylist } from '../lib/schedule.js';
import { stationAt, blockOccurrence } from '../lib/station.js';
import { parseAlerts } from '../lib/alerts.js';
import { weekday, localParts } from '../lib/clock.js';

const at = (y, mo, d, h, mi = 0) => Date.UTC(y, mo - 1, d, h + 5, mi); // Toronto, EST
const tapes = (p, n, mins) => Array.from({ length: n }, (_, i) => ({ id: `${p}${i}`, title: `${p} ${i}`, url: `u/${p}${i}`, duration: mins * 60 }));

const blocks = [
  { name: 'Saturday Morning', days: ['sat'], start: '07:00', end: '12:00' },
  { name: 'News', start: '18:00', end: '19:00' },
  { name: 'Daytime' },
];
const pls = [
  buildPlaylist('s:0', tapes('cartoon', 6, 22), [], { slotMinutes: 30 }),
  buildPlaylist('s:1', tapes('news', 4, 28), [], { slotMinutes: 30 }),
  buildPlaylist('s:2', tapes('music', 5, 47), [], { slotMinutes: 30 }),
];

test('weekday is local', () => {
  assert.equal(weekday(at(2026, 12, 5, 12), 'America/Toronto'), 'sat');
  assert.equal(weekday(at(2026, 12, 5, 21), 'America/Toronto'), 'sat'); // already Sunday in UTC
});

test('blocks only run on their days and hours', () => {
  assert.ok(blockOccurrence(blocks[0], at(2026, 12, 5, 8)));
  assert.equal(blockOccurrence(blocks[0], at(2026, 12, 7, 8)), null); // Monday
  assert.equal(blockOccurrence(blocks[0], at(2026, 12, 5, 13)), null);
  assert.deepEqual(blockOccurrence(blocks[2], at(2026, 12, 5, 13)), { fallback: true });
});

test('a block opens with a programme start, and differs day to day', () => {
  const sat = stationAt(blocks, pls, at(2026, 12, 5, 7, 0));
  assert.equal(sat.name, 'Saturday Morning');
  assert.equal(sat.entry.kind, 'tape');
  assert.equal(sat.startMs, at(2026, 12, 5, 7, 0));
  const news1 = stationAt(blocks, pls, at(2026, 12, 7, 18, 0));
  const news2 = stationAt(blocks, pls, at(2026, 12, 8, 18, 0));
  assert.equal(news1.name, 'News');
  assert.equal(news1.startMs, at(2026, 12, 7, 18, 0));
  assert.notEqual(news1.entry.id, news2.entry.id);
  // Mid-block, the same moment always gives the same answer.
  assert.deepEqual(stationAt(blocks, pls, at(2026, 12, 5, 9, 17)), stationAt(blocks, pls, at(2026, 12, 5, 9, 17)));
});

test('blocks cut what runs into them, and gaps fill from the default block', () => {
  const late = stationAt(blocks, pls, at(2026, 12, 7, 18, 50));
  assert.ok(late.endMs <= at(2026, 12, 7, 19, 0));
  const day = stationAt(blocks, pls, at(2026, 12, 7, 17, 40));
  assert.equal(day.name, 'Daytime');
  assert.ok(day.endMs <= at(2026, 12, 7, 18, 0), 'daytime show is cut at 6 for the news');
  // Walk a whole Saturday: back-to-back, no gaps or overlaps.
  let t = at(2026, 12, 5, 0, 0);
  const end = at(2026, 12, 6, 0, 0);
  let steps = 0;
  while (t < end) {
    const x = stationAt(blocks, pls, t);
    assert.ok(x.startMs <= t && x.endMs > t, `covers ${new Date(t).toISOString()}`);
    t = x.endMs;
    assert.ok(++steps < 500);
  }
});

test('empty block falls through to the next', () => {
  const sparse = [pls[0], buildPlaylist('none', []), pls[2]];
  assert.equal(stationAt(blocks, sparse, at(2026, 12, 7, 18, 10)).name, 'Daytime');
});

test('Environment Canada feed: warnings only', () => {
  const xml = `<feed><entry><title>SNOWFALL WARNING IN EFFECT, Kingston</title><category term="Warnings and Watches"/>
    <summary type="html">&lt;b&gt;15 to 25 cm&lt;/b&gt; of snow expected tonight.</summary><updated>2026-12-05T20:00:00Z</updated></entry>
    <entry><title>FREEZING RAIN WARNING ENDED, Kingston</title><category term="Warnings and Watches"/></entry>
    <entry><title>Current Conditions: -3.4°C</title><category term="Current Conditions"/></entry></feed>`;
  const a = parseAlerts(xml);
  assert.equal(a.length, 1);
  assert.equal(a[0].title, 'SNOWFALL WARNING IN EFFECT, Kingston');
  assert.equal(a[0].summary, '15 to 25 cm of snow expected tonight.');
  assert.deepEqual(parseAlerts('<feed><entry><title>No watches or warnings in effect, Kingston</title><category term="Warnings and Watches"/></entry></feed>'), []);
});
