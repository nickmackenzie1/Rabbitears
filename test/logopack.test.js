import test from 'node:test';
import assert from 'node:assert/strict';
import { parseName, matchFile, packLogoUrl } from '../lib/logopack.js';

const names = ['CA - YTV.png', 'CA - TELETOONS.png', 'CA - MUCH MUSIC.png', 'CA - COMEDY CENTRAL.png', 'CA - CTV COMEDY CHANNEL.png', 'CA - NICKELODEON.png', 'CAR - MTV.png', 'CA - MTV 1.png', 'COL- ABN.png', 'BRA- GOSPEL CARTOON.png', 'CAR - NBC 6 FL.png'];
const files = names.map((name) => ({ name, ...parseName(name) }));

test('parses region and label', () => {
  assert.deepEqual(parseName('CA LOCAL - CBC.png'), { region: 'ca local', label: 'CBC' });
  assert.deepEqual(parseName('COL- ABN.png'), { region: 'col', label: 'ABN' });
  assert.deepEqual(parseName('YTV.svg'), { region: '', label: 'YTV' });
});

test('matches channels by network or name', () => {
  assert.equal(matchFile(files, ['YTV', 'YTV']).name, 'CA - YTV.png');
  assert.equal(matchFile(files, ['MuchMusic', 'MuchMusic']).name, 'CA - MUCH MUSIC.png');
  assert.equal(matchFile(files, ['Teletoon', 'Teletoon']).name, 'CA - TELETOONS.png');
  assert.equal(matchFile(files, ['Comedy Central', 'Comedy Central']).name, 'CA - COMEDY CENTRAL.png');
  assert.equal(matchFile(files, ['Nickelodeon', 'SNICK & TGIF']).name, 'CA - NICKELODEON.png');
  assert.equal(matchFile(files, [undefined, 'Movie Night']), null);
  assert.equal(matchFile(files, [undefined, 'MTV']).name, 'CAR - MTV.png');
});

test('builds a download address', async () => {
  const fake = async () => ({ ok: true, json: async () => ({ files: [{ name: 'CA - YTV.png' }, { name: 'CA - YTV_thumb.jpg' }] }) });
  const hit = await packLogoUrl('some-pack', ['YTV'], fake);
  assert.equal(hit.url, 'https://archive.org/download/some-pack/CA%20-%20YTV.png');
});
