// Finding sounds and recognising dropped files, for the pictures and sound sheet (core/media.ts). No network: answers are stubs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findAudio, findSounds, findSoundsFreesound, ownFileKind } from '../src/core/media.ts';
import type { HttpResponse } from '../src/core/sentences.ts';

const json = (j: unknown, status = 200): HttpResponse => ({ status, json: j, text: '' });
const clip = (title: string, ms: number) => ({ url: `https://x/${title}.mp3`, title, creator: 'A', license: 'cc0', license_version: '1.0', duration: ms, filetype: 'mp3', foreign_landing_url: `https://p/${title}` });
const page = (title: string, duration: number) => ({ title, imageinfo: [{ url: `https://c/${title}`, descriptionurl: 'https://c/d', duration }] });

test("the thing's own sound comes from Commons in the search's order: no recordings of words, no soundscapes, no MIDI", async () => {
  const urls: string[] = [];
  const s = await findSounds(async (r) => { urls.push(r.url); return json({ query: { pages: [{ ...page('File:Second.ogg', 4), index: 5 }, { ...page('File:Barking of a dog.ogg', 2.6), index: 1 },
    page('File:Sv-hund.ogg', 1), page('File:Forest.wav', 128), page('File:My dog has fleas.mid', 3)] } }); }, 'dog');
  assert.deepEqual(s.map((x) => x.title), ['Barking of a dog.ogg', 'Second.ogg']);
  assert.ok(urls.every((u) => u.includes('commons.wikimedia.org')), 'the search that runs by itself never uses the ten a day');
});

test('Freesound: short ones first, over thirty seconds left out, the daily limit said plainly', async () => {
  const s = await findSoundsFreesound(async () => json({ results: [clip('park', 66_000), clip('close', 20_000), clip('bark', 1_200), clip('none', 0)] }), 'dog');
  assert.deepEqual(s.map((x) => x.title), ['bark', 'close']);
  assert.equal(s[0].seconds, 1.2);
  await assert.rejects(findSoundsFreesound(async () => json(null, 429), 'dog'), /ten searches a day/);
});

test('a busy Wikimedia (200 with an error inside) is an error, not "nothing found"', async () => {
  await assert.rejects(findAudio(async () => json({ error: { code: 'cirrussearch-too-busy-error', info: 'Search is currently too busy.' } }), 'der Hund', 'de'), /too busy/);
});

test('your own files: known by type or by name, anything else refused', () => {
  assert.deepEqual(ownFileKind('image.png', 'image/png'), { kind: 'picture', ext: 'png' });
  assert.deepEqual(ownFileKind('Photo.JPEG', ''), { kind: 'picture', ext: 'jpg' });
  assert.deepEqual(ownFileKind('Recording.webm', 'audio/webm;codecs=opus'), { kind: 'audio', ext: 'webm' });
  assert.equal(ownFileKind('notes.pdf', 'application/pdf'), null);
});
