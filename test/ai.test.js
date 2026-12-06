import test from 'node:test';
import assert from 'node:assert/strict';

process.env.OLLAMA_URL = 'http://ollama.test';
const { curateTapes } = await import('../lib/ai.js');

const channel = { name: 'YTV', blurb: 'Kids channel' };
const tape = (id, extra = {}) => ({ id, itemTitle: `raw ${id}`, title: `raw ${id}`, url: `u/${id}`, duration: 600, desc: '', ...extra });
const quiet = () => {};

function mockOllama(decide) {
  let calls = 0;
  globalThis.fetch = async (url, opts) => {
    calls++;
    const user = JSON.parse(opts.body).messages[1].content;
    const ids = [...user.matchAll(/^(\d+)\. title: raw (\S+)/gm)].map((m) => ({ i: Number(m[1]), id: m[2] }));
    const items = ids.map(({ i, id }) => ({ i, ...decide(id) }));
    return { ok: true, json: async () => ({ message: { content: JSON.stringify({ items }) } }) };
  };
  return () => calls;
}

test('drops junk, cleans titles and keeps part names', async () => {
  mockOllama((id) => (id === 'junk' ? { keep: false } : { keep: true, title: `Clean ${id}`, blurb: `About ${id}` }));
  const tapes = [tape('a'), tape('b', { part: 'Tape 2' }), tape('junk'), tape('c'), tape('d'), tape('e')];
  const { tapes: out, verdicts } = await curateTapes(channel, tapes, {}, quiet);
  assert.equal(out.length, 5);
  assert.ok(!out.some((t) => t.id === 'junk'));
  assert.equal(out.find((t) => t.id === 'a').title, 'Clean a');
  assert.equal(out.find((t) => t.id === 'b').title, 'Clean b — Tape 2');
  assert.equal(out.find((t) => t.id === 'a').blurb, 'About a');
  assert.equal(verdicts.junk.keep, false);
});

test('reuses earlier verdicts and only asks about new items', async () => {
  const calls = mockOllama((id) => ({ keep: true, title: `New ${id}` }));
  const previous = { a: { keep: true, title: 'Old a', blurb: '' }, b: { keep: false } };
  const { tapes: out } = await curateTapes(channel, [tape('a'), tape('b'), tape('z')], previous, quiet);
  assert.equal(calls(), 1);
  assert.deepEqual(out.map((t) => t.title), ['Old a', 'New z']);
});

test('never empties a channel', async () => {
  mockOllama(() => ({ keep: false, title: 'Tidy' }));
  const tapes = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => tape(id));
  const { tapes: out } = await curateTapes(channel, tapes, {}, quiet);
  assert.equal(out.length, 6);
  assert.equal(out[0].title, 'Tidy');
});

test('passes tapes through when Ollama fails', async () => {
  globalThis.fetch = async () => { throw new Error('connection refused'); };
  const tapes = [tape('a'), tape('b')];
  const { tapes: out } = await curateTapes(channel, tapes, {}, quiet);
  assert.deepEqual(out.map((t) => t.title), ['raw a', 'raw b']);
});
