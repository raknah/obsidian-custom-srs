// The third review: each fault shown here before it was mended.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_NOVELTY, diffFingerprints } from '../src/core/diff.ts';
import { Engine } from '../src/core/engine.ts';
import { SrsFiles } from '../src/core/files.ts';
import { fingerprint } from '../src/core/fingerprint.ts';
import { setMemory } from '../src/core/note-text.ts';
import { translate, translateMany, type HttpRequest } from '../src/core/sentences.ts';
import { GENERAL_SUBJECTS } from '../src/core/subjects.ts';
import { DEFAULT_VOCAB, parseConcept } from '../src/core/vocab.ts';
import { MemStore } from './stores.ts';

const D = 'year 4/haematology/', A = `${D}a.canvas`, B = `${D}b.canvas`, MIN = 60_000, DAY = 86_400_000;
const cv = (...texts: string[]) => ({ nodes: texts.map((text, i) => ({ id: `n${i}`, type: 'text', text, x: 0, y: i * 200, width: 300, height: 100 })), edges: [] });
const V = cv('The heart has four chambers and two valves on each side of it.', 'Second card stays the same as before.');
/** A device whose clock and time zone the test sets. */
function device(s = new MemStore()) {
  const at = { now: Date.UTC(2026, 11, 1, 8), offset: 120 };
  const mk = () => new Engine({ files: new SrsFiles(s, '.srs', 'mac'), scope: { haem: [], path: [], epi: [] }, subjects: GENERAL_SUBJECTS, now: () => (at.now += 1000), offset: () => at.offset });
  return { at, mk, e: mk() };
}

// ---- renames ----------------------------------------------------------------------------------------

test('two linked canvases renamed at once, their alphabetical order turned round: not an edit of the card', () => {
  const files = new Set(['zeta', 'eta']), followed = (o: string, n: string) => !files.has(o) && files.has(n);
  const d = diffFingerprints(fingerprint(A, cv('First see [[alpha]] and only then [[beta]].')), fingerprint(A, cv('First see [[zeta]] and only then [[eta]].')), DEFAULT_NOVELTY, followed);
  assert.equal(d.verdict, 'none');
  assert.deepEqual(d.relinks.map((r) => [r.from, r.to]), [['alpha', 'zeta'], ['beta', 'eta']]);
});

test('the same in the plugin: the parent keeps its due date and nothing counts as a change', async () => {
  const w = device(), p = (n: string) => `${D}${n}.canvas`;
  const parent = (x: string, y: string) => cv(`First see [[${x}]] and only then [[${y}]].`, 'Second card stays the same as before.');
  await w.e.open([{ path: A, json: parent('alpha', 'beta') }, { path: p('alpha'), json: V }, { path: p('beta'), json: V }]);
  await w.e.markReviewed(A); await w.e.rate(A, 'easy', 1000); w.at.now += 3 * DAY;
  const due = w.e.itemOf(A)!.due, n = w.e.events.length;
  await w.e.renamed(p('alpha'), p('zeta')); await w.e.renamed(p('beta'), p('eta'));
  await w.e.canvasChanged(A, parent('zeta', 'eta'), false);
  assert.deepEqual(w.e.events.slice(n).map((e) => e.type), ['canvas.moved', 'canvas.moved', 'change.relinked']);
  assert.equal(w.e.itemOf(A)!.due, due);
});

test('links you exchanged yourself are still an edit', () => {
  const d = diffFingerprints(fingerprint(A, cv('First see [[alpha]] and only then [[beta]].')), fingerprint(A, cv('First see [[beta]] and only then [[alpha]].')), DEFAULT_NOVELTY, () => false);
  assert.equal(d.verdict, 'changed');
});

// ---- merged identities ------------------------------------------------------------------------------

test('missed cards and the drill count include what was logged under an identity since merged', async () => {
  const w = device(); await w.e.open([{ path: A, json: V }]); await w.e.markReviewed(A);
  const cid = w.e.canvasOf(A)!.cid;
  // Another device saw the same new canvas before syncing, and drilled it.
  await w.e['log']([w.e['ev']('canvas.seen', 'c_other', { path: A }), w.e['ev']('drill', 'c_other', { rating: 'again', missed: ['n1'] })]);
  assert.equal(w.e.state.aliases.c_other, cid);
  assert.deepEqual(w.e.lastMissed(A), ['n1']);
  const b = w.e.browseCanvases().find((x) => x.path === A)!;
  assert.deepEqual([b.drills, b.missedLast], [1, 1]);
});

// ---- time zones -------------------------------------------------------------------------------------

test('learning cards come by the moment they are due, also after a flight west', async () => {
  const w = device(); await w.e.open([{ path: A, json: V }, { path: B, json: V }]);
  await w.e.markReviewed(A); await w.e.markReviewed(B);
  await w.e.rate(A, 'again', 1000);
  w.at.offset = -300; w.at.now += 5 * MIN; // five minutes later by a clock seven hours behind
  await w.e.rate(B, 'again', 1000);
  const wait = w.e.learnQueue(); const all = [...wait.queue.filter((x) => x.bucket === 'learning'), ...wait.later].map((x) => x.path);
  assert.deepEqual(all, [A, B]);
});

// ---- your memory of a word ----------------------------------------------------------------------------

test('a code block or a comment in a memory is read with it, so saving the memory again keeps it', () => {
  const mine = 'The night at the harbour.\n\n```text\n# not a heading\nthe sign we saw\n```\n%% ask her for the photo %%\nAfter that, home.';
  const note = `---\ncards: vocab\nde: Hafen\n---\n![[a.png]]\n\n## de\n- Der Hafen ist alt.\n\n## Memory\n${mine}\n\n## en\nharbour\n`;
  const c = parseConcept('h.md', note, { cards: 'vocab', de: 'Hafen' }, { ...DEFAULT_VOCAB, languages: [{ code: 'de', name: 'German', dir: 'ltr', now: true }] }).concept!;
  assert.equal(c.memory, mine);
  assert.equal(c.base, 'harbour');
  assert.equal(setMemory(note, c.memory), note);
});

// ---- DeepL ------------------------------------------------------------------------------------------

test('a paid DeepL key is not used while its usage cannot be read; a free one is, since DeepL stops that itself', async () => {
  const de = { code: 'de', name: 'German' }, en = { code: 'en', name: 'English' };
  const asked: string[] = [];
  const http = async (r: HttpRequest) => {
    asked.push(r.url);
    if (/usage/.test(r.url)) return { status: 503, json: null } as never;
    if (/deepl/.test(r.url)) return { status: 200, json: { translations: [{ text: 'deepl' }] } } as never;
    return { status: 200, json: { choices: [{ message: { content: 'local' } }] } } as never;
  };
  const cfg = (deeplKey: string) => ({ deeplKey, stopAt: 0.95, llm: { endpoint: 'http://l', model: 'm' } });
  const paid = await translate(http, cfg('paid'), 'x', de, en);
  assert.equal(paid.service, 'local'); assert.match(paid.note!, /usage/);
  assert.deepEqual((await translateMany(http, cfg('paid'), ['x', 'y'], de, en)).map((t) => t.service), ['local', 'local']);
  assert.ok(!asked.some((u) => /deepl.*translate/.test(u)));
  assert.equal((await translate(http, cfg('free:fx'), 'x', de, en)).service, 'deepl');
  assert.deepEqual((await translateMany(http, cfg('free:fx'), ['x'], de, en)).map((t) => t.service), ['deepl']);
});
