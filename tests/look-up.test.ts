// Which dictionaries are asked for a word, in which order, and what happens when none has it. The articles are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SOURCES, kin, lookUp, sourcesOf, wikipedia, type SourceId } from '../src/core/look-up.ts';
import type { Meaning } from '../src/core/word-meaning.ts';

const m = (word: string, source: SourceId, o: Partial<Meaning> = {}): Meaning => ({ word, pos: 'noun', ipa: 'x', senses: [`${word} in ${source}`], source, ...o });
/** `has`: source to the words it knows; 'down' cannot be asked. */
function world(has: Partial<Record<SourceId, string[] | 'down'>>) {
  const asked: string[] = [], one = (id: SourceId) => async (w: string) => { asked.push(`${id} ${w}`); const h = has[id]; if (h === 'down') throw new Error(id); return h?.includes(w) ? m(w, id) : null; };
  return { asked, ask: { mac: one('mac'), wiktionary: one('wiktionary'), wikipedia: one('wikipedia') } };
}

test('the first source that has the word answers, and no other is asked', async () => {
  const w = world({ wiktionary: ['koan'], wikipedia: ['koan'] });
  assert.equal((await lookUp('koan', w.ask, DEFAULT_SOURCES, true))!.source, 'wiktionary'); assert.deepEqual(w.asked, ['mac koan', 'wiktionary koan']);
});
test('no source has it: the word it is made from, under the name you asked for, without the other word\'s kind and sound', async () => {
  const w = world({ wikipedia: ['subitism'] });
  assert.deepEqual(await lookUp('subitist', w.ask, DEFAULT_SOURCES, true), m('subitist', 'wikipedia', { from: 'subitism', pos: '', ipa: '', senses: ['subitism in wikipedia'] }));
  assert.equal(await lookUp('subitist', world({ wikipedia: ['subitism'] }).ask, DEFAULT_SOURCES, false), null, 'the endings are English ones');
});
test('a source that cannot be asked: the next one is; nothing found then is an error, not "no such word"', async () => {
  const ok = world({ wiktionary: 'down', wikipedia: ['koan'] }); assert.equal((await lookUp('koan', ok.ask, DEFAULT_SOURCES, true))!.source, 'wikipedia');
  const no = world({ wiktionary: 'down' }); await assert.rejects(lookUp('subitist', no.ask, DEFAULT_SOURCES, true), /wiktionary/);
  assert.equal(no.asked.filter((a) => a.startsWith('wiktionary')).length, 1, 'waited for once only');
});
test('words made from others: only endings that keep the meaning, and nothing too short', () => {
  const t: [string, string[]][] = [['subitist', ['subitism']], ['Subitists', ['subitism']], ['monistic', ['monism', 'monist']], ['apophatically', ['apophatic', 'apophatical']], ['thrownness', ['thrown']], ['hierophanies', ['hierophany']],
    ['hypostases', ['hypostasis', 'hypostas', 'hypostase']], ['apotropes', ['apotrope']], ['kenosis', ['kenosi']], ['koan', []], ['list', []], ['was', []], ['holiness', ['holy']], ['numinously', ['numinous']], ['chthonic', []]];
  for (const [w, k] of t) assert.deepEqual(kin(w), k, w);
});
test('settings: your order and switches stay, a source that is new comes last and is on, rubbish is left out', () => {
  assert.deepEqual(sourcesOf(undefined), DEFAULT_SOURCES);
  assert.deepEqual(sourcesOf([{ id: 'wikipedia', on: true }, { id: 'mac', on: false }, { id: 'mac', on: true }, { id: 'x', on: true }, null, 3]), [{ id: 'wikipedia', on: true }, { id: 'mac', on: false }, { id: 'wiktionary', on: true }]);
});
test('Wikipedia: two sentences; a wider article says its name; a list of meanings, or none, is no answer; a fault is one', async () => {
  const urls: string[] = [], http = (status: number, json: unknown) => async (r: { url: string }) => { urls.push(r.url); return { status, json, text: '', headers: {} } as any; };
  assert.deepEqual((await wikipedia(http(200, { type: 'standard', title: 'Tathātā', extract: 'Tathātā is a term. It means suchness. Third.' }), 'tathata', 'en'))!.senses, ['Tathātā is a term. It means suchness.']);
  assert.deepEqual((await wikipedia(http(200, { type: 'standard', title: 'Autoscopy', extract: 'Autoscopy is an experience.' }), 'heautoscopy', 'en'))!.senses, ['Autoscopy: Autoscopy is an experience.']);
  assert.equal(await wikipedia(http(200, { type: 'disambiguation', title: 'Aporia', extract: 'Aporia may refer to:' }), 'aporia', 'en'), null);
  assert.equal(await wikipedia(http(404, null), 'subitist', 'en'), null); await assert.rejects(wikipedia(http(503, null), 'koan', 'en'));
  await wikipedia(http(404, null), 'sudden awakening', 'de'); assert.equal(urls.at(-1), 'https://de.wikipedia.org/api/rest_v1/page/summary/sudden_awakening');
});
test('Wikipedia: never cut in the middle of a word or, if one sentence fits, of a sentence', async () => {
  const get = async (extract: string) => (await wikipedia(async () => ({ status: 200, json: { type: 'standard', title: 'Koan', extract }, text: '', headers: {} }) as any, 'koan', 'en'))!.senses[0];
  assert.equal(await get(`A koan is a story. It ${'goes on '.repeat(60)}long.`), 'A koan is a story.');
  const one = await get(`A koan is ${'a story '.repeat(80)}long.`); assert.ok(one.length <= 402); assert.match(one, /(a|story) …$/);
});
