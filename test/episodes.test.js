import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEpisode, showName, nameScore, tvEvents } from '../lib/episodes.js';

test('episode numbers and air dates from messy titles', () => {
  assert.deepEqual(parseEpisode('Northern Exposure S03E12 Seoul Mates (CBS)'), { season: 3, episode: 12 });
  assert.deepEqual(parseEpisode('rugrats 2x07 off air ytv'), { season: 2, episode: 7 });
  assert.deepEqual(parseEpisode('Season 1, Episode 4 – taped'), { season: 1, episode: 4 });
  assert.deepEqual(parseEpisode('Aired on CBS December 9, 1994 with commercials'), { airdate: '1994-12-09' });
  assert.deepEqual(parseEpisode('recorded 1991-10-05 off air'), { airdate: '1991-10-05' });
  assert.deepEqual(parseEpisode('taped 12/9/94'), { airdate: '1994-12-09' });
  assert.deepEqual(parseEpisode('Kolchak'), {});
  assert.deepEqual(parseEpisode('nonsense 13/45/94 and 1994-13-40'), {});
});

test('show names: Ollama first, else the title tidied', () => {
  assert.equal(showName('Northern Exposure · S3 E12 · CBS', null), 'Northern Exposure');
  assert.equal(showName('Rugrats 2x07 off air', null), 'Rugrats');
  assert.equal(showName('The Simpsons (1993) [VHS]', null), 'The Simpsons');
  assert.equal(showName('whatever', { show: "Bob's Burgers" }), "Bob's Burgers");
});

test('name matching is strict enough to skip the wrong show', () => {
  assert.equal(nameScore('Bobs Burgers', "Bob's Burgers"), 1);
  assert.equal(nameScore('The Simpsons', 'Simpsons'), 1);
  assert.ok(nameScore('WGN Saturday Cartoons', 'Saturday Night Live') < 0.75);
  assert.ok(nameScore('Northern Exposure', 'Exposure') < 0.75);
});

test('on this day: only the television history', () => {
  const ev = tvEvents([
    { year: 1987, text: 'The Simpsons first appears as a series of shorts on The Tracey Ullman Show on Fox.' },
    { year: 1987, text: 'A treaty is signed between two countries.' },
    { year: 1969, text: 'The first episode of Monty Python’s Flying Circus is broadcast on BBC One.' },
    { year: 1803, text: 'Something old.' },
  ]);
  assert.deepEqual(ev.map((e) => e.year), [1969, 1987]);
  const ev2 = tvEvents([{ year: 1987, text: 'The Simpsons premieres as shorts on television.' }]);
  assert.equal(ev2.length, 1);
});
