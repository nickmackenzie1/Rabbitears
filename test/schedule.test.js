import test from 'node:test';
import assert from 'node:assert/strict';
import { ANCHOR_MS, parseLength, shuffle, buildPlaylist, locate, airings } from '../lib/schedule.js';
import { pickVideos } from '../lib/archive.js';

const tapes = [
  { id: 'a', title: 'Tape A', url: 'u/a', duration: 600 },
  { id: 'b', title: 'Tape B', url: 'u/b', duration: 1200 },
  { id: 'c', title: 'Tape C', url: 'u/c', duration: 300 },
];
const ads = [
  { id: 'x', title: 'Ad X', url: 'u/x', duration: 30 },
  { id: 'y', title: 'Ad Y', url: 'u/y', duration: 60 },
];

test('parseLength reads seconds and clock formats', () => {
  assert.equal(parseLength('1234.5'), 1234.5);
  assert.equal(parseLength('20:34'), 1234);
  assert.equal(parseLength('1:02:03'), 3723);
  assert.equal(parseLength('junk'), 0);
  assert.equal(parseLength(undefined), 0);
});

test('shuffle is stable for a seed and differs between seeds', () => {
  const list = Array.from({ length: 20 }, (_, i) => i);
  assert.deepEqual(shuffle(list, 'one'), shuffle(list, 'one'));
  assert.notDeepEqual(shuffle(list, 'one'), shuffle(list, 'two'));
  assert.deepEqual([...shuffle(list, 'one')].sort((a, b) => a - b), list);
});

test('playlist without breaks covers every tape once', () => {
  const pl = buildPlaylist('ch', tapes);
  assert.equal(pl.length, 2100);
  assert.equal(pl.entries.length, 3);
  assert.equal(pl.entries.at(-1).start + pl.entries.at(-1).duration, pl.length);
});

test('ad breaks fill at least the asked-for time between tapes', () => {
  const pl = buildPlaylist('ch', tapes, ads, { breakSeconds: 90 });
  const kinds = pl.entries.map((e) => e.kind);
  assert.equal(kinds.filter((k) => k === 'tape').length, 3);
  // After every tape comes a break of >= 90 s.
  for (let i = 0; i < pl.entries.length; i++) {
    if (pl.entries[i].kind !== 'tape') continue;
    let j = i + 1;
    let total = 0;
    while (j < pl.entries.length && pl.entries[j].kind === 'break') total += pl.entries[j++].duration;
    assert.ok(total >= 90, `break after tape ${i} was ${total}s`);
  }
});

test('zero-length tapes are dropped', () => {
  const pl = buildPlaylist('ch', [...tapes, { id: 'z', title: 'Z', url: 'u/z', duration: 0 }]);
  assert.equal(pl.entries.length, 3);
});

test('locate is the same for every viewer and moves with the clock', () => {
  const pl = buildPlaylist('ch', tapes);
  const t = ANCHOR_MS + 10 * pl.length * 1000 + 700 * 1000; // 700 s into loop 10
  const a = locate(pl, t);
  const b = locate(pl, t);
  assert.deepEqual(a, b);
  const first = pl.entries[0];
  // 700 s in: find what the loop has there.
  let acc = 0;
  let expect;
  for (const e of pl.entries) {
    if (700 < acc + e.duration) { expect = { e, off: 700 - acc }; break; }
    acc += e.duration;
  }
  assert.equal(a.entry.id, expect.e.id);
  assert.equal(Math.round(a.offset), expect.off);
  assert.equal(a.startedAtMs, t - expect.off * 1000);
  assert.ok(first);
});

test('locate wraps around the loop', () => {
  const pl = buildPlaylist('ch', tapes);
  const t = ANCHOR_MS + 3 * pl.length * 1000; // exactly the start of a loop
  const a = locate(pl, t);
  assert.equal(a.index, 0);
  assert.equal(a.offset, 0);
});

test('airings lists back-to-back slots across the loop boundary', () => {
  const pl = buildPlaylist('ch', tapes, ads, { breakSeconds: 60 });
  const from = ANCHOR_MS + 5 * pl.length * 1000 - 100 * 1000;
  const to = from + 2 * pl.length * 1000;
  const list = airings(pl, from, to);
  assert.ok(list[0].startMs <= from && list[0].endMs > from);
  for (let i = 1; i < list.length; i++) assert.equal(list[i].startMs, list[i - 1].endMs);
  assert.ok(list.at(-1).endMs >= to);
});

test('empty playlist locates nothing', () => {
  assert.equal(locate(buildPlaylist('ch', []), Date.now()), null);
  assert.deepEqual(airings(buildPlaylist('ch', []), 0, 1), []);
});

test('pickVideos keeps one playable file per programme and borrows lengths', () => {
  const meta = {
    metadata: { identifier: 'sat-am-1987', title: 'Saturday Morning 1987' },
    files: [
      { name: 'tape1.mpeg', source: 'original', format: 'MPEG2', length: '3600.0' },
      { name: 'tape1.mp4', source: 'derivative', format: 'h.264' },
      { name: 'tape1_512kb.mp4', source: 'derivative', format: '512Kb MPEG4', length: '3600.0' },
      { name: 'tape1.gif', source: 'derivative', format: 'Animated GIF' },
    ],
  };
  const v = pickVideos(meta);
  assert.equal(v.length, 1);
  assert.equal(v[0].url, 'https://archive.org/download/sat-am-1987/tape1.mp4');
  assert.equal(v[0].duration, 3600);
  assert.equal(v[0].title, 'Saturday Morning 1987');
});

test('pickVideos names each programme when an item holds several', () => {
  const meta = {
    metadata: { identifier: 'ads-80s', title: '80s Ads' },
    files: [
      { name: 'cereal ad.mp4', source: 'original', format: 'h.264', length: '0:30' },
      { name: 'toy ad.mp4', source: 'original', format: 'h.264', length: '0:45' },
      { name: 'short.mp4', source: 'original', format: 'h.264', length: '3' },
    ],
  };
  const v = pickVideos(meta, { minSeconds: 5 });
  assert.equal(v.length, 2);
  assert.ok(v[0].title.startsWith('80s Ads — '));
  assert.equal(v[0].url, 'https://archive.org/download/ads-80s/cereal%20ad.mp4');
});

test('frames: picks the saved still nearest the moment you tune in', async () => {
  const { frameUrl } = await import('../lib/archive.js');
  const meta = {
    metadata: { identifier: 'tgif-1994', title: 'TGIF 1994' },
    files: [
      { name: 'TGIF 1994.mp4', source: 'original', format: 'h.264', length: '7200' },
      { name: 'TGIF 1994.thumbs/TGIF 1994_000001.jpg', format: 'Thumbnail' },
      { name: 'TGIF 1994.thumbs/TGIF 1994_000060.jpg', format: 'Thumbnail' },
      { name: 'TGIF 1994.thumbs/TGIF 1994_000120.jpg', format: 'Thumbnail' },
    ],
  };
  const [v] = pickVideos(meta);
  assert.deepEqual(v.frames.s, [1, 60, 120]);
  assert.equal(frameUrl(v, 95), 'https://archive.org/download/tgif-1994/TGIF%201994.thumbs/TGIF%201994_000060.jpg');
  assert.equal(frameUrl(v, 0), 'https://archive.org/download/tgif-1994/TGIF%201994.thumbs/TGIF%201994_000001.jpg');
  assert.equal(frameUrl({ id: 'x y' }, 10), 'https://archive.org/services/img/x%20y');
});
