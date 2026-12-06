import test from 'node:test';
import assert from 'node:assert/strict';

process.env.OLLAMA_URL = 'http://ollama.test';
const { writeFacts, channelFromSentence, suggestChannels, writeAnnouncerLine } = await import('../lib/ai.js');

const reply = (obj) => {
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ message: { content: JSON.stringify(obj) } }) });
};

test('facts: skipped without a real description, trimmed to four', async () => {
  reply({ facts: ['a', 'b', 'c', 'd', 'e'] });
  assert.deepEqual(await writeFacts({ title: 'X', desc: 'short' }), []);
  const f = await writeFacts({ title: 'X', desc: 'Taped off CKWS in December 1994, with the original Christmas commercials and a news break.' });
  assert.equal(f.length, 4);
});

test('sentence channel: cleaned up and clamped', async () => {
  reply({ name: 'Grandma’s Saturday', call: 'gma-94!', blurb: 'Rainy day TV', query: '"saturday" AND year:[1994 TO 1994]', minMinutes: 900 });
  const c = await channelFromSentence('a rainy Saturday at grandma’s in 1994');
  assert.equal(c.call, 'GMA94');
  assert.equal(c.minMinutes, 90);
  assert.equal(c.adsQuery, '');
  reply({ name: 'Nothing' });
  await assert.rejects(channelFromSentence('???'));
});

test('ideas: keeps only complete ones, five at most', async () => {
  reply({ ideas: [{ name: 'Countdowns', query: 'countdown', why: 'lots of countdowns' }, { name: 'No query' }, ...Array(6).fill({ name: 'X', query: 'x' })] });
  const ideas = await suggestChannels([{ name: 'YTV' }], ['Much Countdown 1996']);
  assert.equal(ideas.length, 5);
  assert.equal(ideas[0].call, 'COUNT');
});

test('announcer line', async () => {
  reply({ line: '  Coming up at nine: the movie!  ' });
  assert.equal(await writeAnnouncerLine('Coming up at 9 on Movie Night: X.'), 'Coming up at nine: the movie!');
});
