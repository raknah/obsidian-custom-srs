// The second review of 2026-12-24: ten faults, each shown here before it was mended.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../src/core/engine.ts';
import { SrsFiles } from '../src/core/files.ts';
import { GENERAL_SUBJECTS } from '../src/core/subjects.ts';
import { embeddedPart } from '../src/core/embed.ts';
import { followSentences, replayLanguage } from '../src/core/language.ts';
import { conceptNote, parseSentenceNote, sentenceLine, setMemory } from '../src/core/note-text.ts';
import { DEFAULT_VOCAB, parseConcept } from '../src/core/vocab.ts';
import * as folders from '../src/core/folders.ts';
import { MemStore } from './stores.ts';

const D = 'year 4/haematology/', A = `${D}a.canvas`, B = `${D}b.canvas`, C = `${D}c.canvas`, DAY = 86_400_000;
const cv = (...texts: string[]) => ({ nodes: texts.map((text, i) => ({ id: `n${i}`, type: 'text', text, x: 0, y: i * 200, width: 300, height: 100 })), edges: [] });
const SAME = 'Second card stays the same as before.';
const V1 = cv('The heart has four chambers and two valves on each side of it.', SAME), V2 = cv('Kidneys filter plasma through the glomerulus into the tubule system.', SAME);
const V3 = cv('The spleen removes old red cells and stores a third of the platelets.', SAME);
function clock(at = Date.UTC(2026, 11, 1, 8)) {
  let now = at;
  return { wait: (ms: number) => { now += ms; }, mk: (s: MemStore, dev = 'mac') => new Engine({ files: new SrsFiles(s, '.srs', dev), scope: { haem: [], path: [], epi: [] }, subjects: GENERAL_SUBJECTS, now: () => (now += 1000), offset: () => 120 }) };
}

// ---- canvases ---------------------------------------------------------------------------------------

test('a rename from a name the engine never saw does not empty the canvas now at the new name', async () => {
  const e = clock().mk(new MemStore()); await e.open([{ path: A, json: V1 }]); await e.markReviewed(A);
  await e.renamed(A, C); await e.renamed(B, C);
  assert.equal(e.nodesOf(C), 2); assert.equal(e.learnQueue().counts.new, 1);
});

/** Learnt on the Mac, edited and rated there; the phone has the log. `then` more edits on the Mac before the phone starts. */
async function twoDevices() {
  const s = new MemStore(), c = clock(), mac = c.mk(s);
  await mac.open([{ path: A, json: V1 }]); await mac.markReviewed(A); await mac.rate(A, 'easy', 1000); c.wait(20 * DAY);
  await mac.canvasChanged(A, V2, true); await mac.canvasClosed(A); await mac.rate(A, 'good', 1000); await mac.markReviewed(A); c.wait(3_600_000);
  return { s, c, mac, due: mac.itemOf(A)!.due, n: mac.events.length };
}

test('the log reaches a second device before the canvas: the old file is not an edit, and the due date stays', async () => {
  const w = await twoDevices(), phone = w.c.mk(w.s, 'phone');
  await phone.open([{ path: A, json: V1 }]);
  assert.equal(phone.itemOf(A)!.due, w.due);
  await phone.canvasChanged(A, V2, false);
  assert.deepEqual(phone.events.slice(w.n).map((e) => e.type), []); assert.equal(phone.itemOf(A)!.due, w.due);
});

test('on the second device a real edit still counts, and so does putting an old version back by hand', async () => {
  const w = await twoDevices(), phone = w.c.mk(w.s, 'phone');
  await phone.open([{ path: A, json: V2 }]);
  await phone.canvasChanged(A, V3, false);
  assert.equal(phone.events.at(-1)!.type, 'change.detected');
  const w2 = await twoDevices(), p2 = w2.c.mk(w2.s, 'phone'); await p2.open([{ path: A, json: V2 }]);
  await p2.canvasChanged(A, V1, true); await p2.canvasClosed(A);
  assert.equal(p2.events.at(-1)!.type, 'change.detected');
});

test('on one device an older version put back outside Obsidian is a change', async () => {
  const w = await twoDevices(), n = w.mac.events.length;
  await w.mac.canvasChanged(A, V1, false);
  assert.deepEqual(w.mac.events.slice(n).map((e) => e.type), ['change.detected']);
});

test('Vault check names a canvas that cannot be read only while it cannot be read', async () => {
  const e = clock().mk(new MemStore()), unread = () => e.vaultCheck().findings.filter((f) => f.kind === 'unreadable').flatMap((f) => f.paths);
  await e.open([{ path: A, error: 'Unexpected end' }, { path: B, json: V1 }]);
  assert.deepEqual(unread(), [A]);
  await e.canvasChanged(A, V1, false); assert.deepEqual(unread(), []);
  await e.markReviewed(B); await e.canvasChanged(B, null, false); assert.deepEqual(unread(), [B]);
  await e.deleted(B); assert.deepEqual(unread(), []);
});

test('an embedded section goes on past a comment in a code block', () => {
  const t = '# One\n```bash\n# a comment\n```\nafter\n# Two\nx';
  assert.equal(embeddedPart(t, 'One'), '# One\n```bash\n# a comment\n```\nafter');
  assert.equal(embeddedPart(t, 'a comment'), null);
});

// ---- words --------------------------------------------------------------------------------------------

let n = 0;
const ev = (type: string, unit: { kind: string; id: string } | null, data: Record<string, unknown>) => ({ v: 1 as const, id: String(n++).padStart(26, '0'), ts: `2026-12-${String(1 + Math.floor(n / 20)).padStart(2, '0')}T08:${String(n % 60).padStart(2, '0')}:00+02:00`, dev: 'd', type, unit, data });
const concept = (id: string) => ({ kind: 'concept', id }), card = (id: string) => ({ kind: 'card', id });

test('Same word: what was studied in the new note before you said so counts too', () => {
  const r = (c: string, rating: number) => ev('vocab.review', null, { card: `${c}:de:say`, rating });
  const evs = [ev('concept.seen', concept('A'), { path: 'v/a.md', headwords: { de: ['das Apfel'] } }), ev('vocab.exposed', concept('A'), { lang: 'de' }), r('A', 3), ev('vocab.wrote', concept('A'), {}), ev('concept.distinct', concept('X'), { from: ['B'] }),
    ev('concept.seen', concept('B'), { path: 'w/b.md', headwords: { de: ['der Apfel'] } }), ev('vocab.exposed', concept('B'), { lang: 'de' }), ev('vocab.exposed', concept('B'), { lang: 'el' }), r('B', 1), r('A', 2), r('B', 4),
    ev('vocab.wrote', concept('B'), {}), ev('vocab.english', null, { card: 'B:de:say' }), ev('flag', card('B:de:say'), { color: 'red' }), ev('concept.merged', concept('B'), { into: 'A' }), r('B', 3), ev('vocab.english', null, { card: 'B:de:say' })];
  const st = replayLanguage(evs);
  assert.deepEqual(Object.keys(st.reviews), ['A:de:say']); assert.deepEqual(st.reviews['A:de:say'].map((x) => x.rating), [3, 1, 2, 4, 3]);
  assert.deepEqual(Object.keys(st.exposed), ['A']); assert.deepEqual(Object.keys(st.exposed.A).sort(), ['de', 'el']);
  assert.deepEqual([st.wrote, st.flags, st.english, st.distinct], [{ A: 2 }, { 'A:de:say': 'red' }, { 'A:de:say': 2 }, { X: ['A'] }]);
});

test('a memory cannot start a section of its own or swallow the ones after it', () => {
  const s = { ...DEFAULT_VOCAB, languages: [{ code: 'de', name: 'German', dir: 'ltr' as const, now: true }] };
  const note = conceptNote({ english: 'apple', headwords: { de: 'der Apfel' } }, [{ code: 'de' }]);
  const read = (t: string) => parseConcept('v/a.md', t, { cards: 'vocab', de: 'der Apfel' }, s).concept!;
  for (const m of ['first\n## en\nsecond', 'first\n```\ncode', '# all of it']) {
    const once = setMemory(note, m), c = read(once);
    assert.equal(c.base, 'apple', m); assert.ok(once.includes(m.split('\n').at(-1)!), 'all he wrote is in the note');
    if (!m.includes('```')) assert.equal(setMemory(once, c.memory), once, 'saved again as read: the same');
  }
  assert.equal(setMemory(note, 'x\n```\n# kept\n```').includes('\n# kept\n'), true, 'inside a closed code block nothing is touched');
});

// ---- sentences ------------------------------------------------------------------------------------------

test('a sentence is one line in its note, whatever you typed', () => {
  const back = (t: string, en?: string) => parseSentenceNote(sentenceLine(t, 'mine', en));
  assert.deepEqual(back('Ich trinke Wasser.\nEs ist kalt.', 'I drink water.\nIt is cold.').map((x) => [x.text, x.english]), [['Ich trinke Wasser. Es ist kalt.', 'I drink water. It is cold.']]);
  assert.equal(back('Ein Satz #sentence hier').map((x) => x.text.replace(/\u200b/g, ''))[0], 'Ein Satz #sentence hier');
});

const rec = (id: string, text: string) => ({ card: id, lang: 'de', text, source: 'mine', at: '' });
const L = (...t: string[]) => t.map((text) => ({ text }));
const Eins = 'Eins ist genug.', Zwei = 'Morgen fahren wir nach Berlin.', W = 'Ich trinke Wasser.', K = 'Ich trinke Kaffee.';

test('a deleted sentence hands its history to no other; one edited in its place keeps it', () => {
  const cards = [rec('a', Eins), rec('w', W), rec('z', Zwei)];
  const start = followSentences(cards, L(Eins, W, Zwei)).memory;
  const cases: [string, string[], string[]][] = [
    ['edited in place', [Eins, K, Zwei], ['w']], ['deleted, a similar one typed at the end', [Eins, Zwei, K], []], ['deleted, a similar one typed at the top', [K, Eins, Zwei], []],
  ];
  for (const [what, now, got] of cases) assert.deepEqual(followSentences(cards, L(...now), start).changed.map((x) => x.card), got, what);
  // Deleted first, a similar one typed there later: another sentence.
  const gone = followSentences(cards, L(Eins, Zwei), start);
  assert.deepEqual(followSentences(cards, L(Eins, K, Zwei), gone.memory), { changed: [], gone: ['w'], memory: { seen: [Eins, K, Zwei], was: [Eins, K, Zwei] } });
  // Never seen by this device beside its line (its log came first): not guessed.
  assert.deepEqual(followSentences(cards, L(Eins, K, Zwei)).changed, []);
});

test('half way through typing, the line is still the sentence you are editing', () => {
  const cards = [rec('a', Eins), rec('w', W), rec('z', Zwei)];
  let m = followSentences(cards, L(Eins, W, Zwei)).memory;
  for (let i = 0; i < 3; i++) { const r = followSentences(cards, L(Eins, 'Ich', Zwei), m); assert.deepEqual(r.gone, ['w']); m = r.memory; }
  assert.deepEqual(followSentences(cards, L(Eins, 'Ich trinke kaltes Wasser.', Zwei), m).changed.map((x) => x.card), ['w']);
});

// ---- the languages folder --------------------------------------------------------------------------------

test('the languages folder renamed: every setting that names it follows, defaults included', () => {
  const r = folders.moveVocabFolders({ sets: { de: [{ id: 'm', name: 'Medical', kind: 'folder', value: 'languages/vocabulary/medical', on: true }, { id: 't', name: 'T', kind: 'tag', value: 'languages', on: true }] }, template: 'languages/template.md' }, 'languages', 'Sprachen')!;
  assert.equal(r.conceptFolder, 'Sprachen/vocabulary'); assert.equal(r.mediaFolder, 'Sprachen/media'); assert.equal(r.template, 'Sprachen/template.md');
  assert.equal(r.sentenceNote, 'Sprachen/{language}/{language}-sentences.md'); assert.deepEqual(r.sets!.de.map((x) => x.value), ['Sprachen/vocabulary/medical', 'languages']);
  assert.equal(folders.moveVocabFolders({}, 'year 4', 'Y4'), null);
  assert.deepEqual(folders.moveVocabFolders({}, 'languages/media', 'media'), { mediaFolder: 'media' });
});
