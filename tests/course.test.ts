// The ordered sentences of a language: the file, what is new today, and a met sentence as a card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SrsEvent } from '../src/core/log.ts';
import { courseCard, courseLeft, parseCourse } from '../src/core/course.ts';
import { languageToday, replayLanguage, scheduleCard } from '../src/core/language.ts';
import { DEFAULT_VOCAB, type VocabSettings } from '../src/core/vocab.ts';

const S: VocabSettings = { ...DEFAULT_VOCAB, seenFirst: 1, languages: [{ code: 'el', name: 'Greek', dir: 'ltr', now: true }] };
let n = 0;
const ev = (type: string, ts: string, data: Record<string, unknown>): SrsEvent =>
  ({ v: 1, id: `01J${String(++n).padStart(23, '0')}`, ts: `${ts}T09:00:00+02:00`, dev: 'test', type, unit: null, data });
const FILE = JSON.stringify({ lang: 'el', marks: false, doubled: true, sounds: [], numbers: [], items: [
  { id: '1', text: 'Πίνω νερό.', english: 'I drink water.', adds: { word: 'νερό' } },
  { id: '2', text: 'Δεν πίνω.', english: "I don't drink.", adds: { structure: 'negation' } },
  { id: '3', text: 'Θέλω νερό.', english: 'I want water.', adds: { word: 'θέλω' } }] });
const met = (id: string, text: string, day: string) => ev('sentence.met', day, { card: courseCard('el', id), lang: 'el', text, english: 'x' });

test('course: a broken file or entry is a problem, never a throw', () => {
  for (const bad of ['{"lang":"el","items":[{"id"', '', 'null', '[]', '{"lang":"el"}']) {
    const c = parseCourse(bad, 'el');
    assert.deepEqual([c.items.length, c.problems.length], [0, 1], bad);
  }
  assert.equal(parseCourse(FILE, 'de').problems.length, 1); // another language's file
  const twice = JSON.parse(FILE); twice.items[1].id = '1'; delete twice.items[2].english;
  const c = parseCourse(JSON.stringify(twice), 'el');
  assert.deepEqual([c.items.length, c.problems.length], [1, 2]);
});

test('course: an entry adds one word or one structure, not both and not nothing', () => {
  const f = JSON.parse(FILE); f.items[0].adds = { word: 'νερό', structure: 'negation' }; f.items[1].adds = {};
  assert.deepEqual(parseCourse(JSON.stringify(f), 'el').items.map((x) => x.id), ['3']);
});

test("course: next in file order, up to the day's number, those met today counted", () => {
  const c = parseCourse(FILE, 'el'), ids = (evs: SrsEvent[], k: number) => languageToday(replayLanguage(evs), [], { ...S, newSentences: k }, '2026-12-26', undefined, undefined, undefined, null, {}, new Map([['el', { course: c, basic: new Set<string>() }]])).meet.el.map((x) => x.id);
  assert.deepEqual(ids([], 2), ['1', '2']);
  assert.deepEqual(ids([met('1', 'Πίνω νερό.', '2026-12-26')], 2), ['2']);
  assert.deepEqual(ids([met('1', 'Πίνω νερό.', '2026-12-25')], 2), ['2', '3']);
  assert.deepEqual(ids([met('1', 'Πίνω νερό.', '2026-12-26')], 0), []);
});

test('course: a sentence you already saved yourself is not offered', () => {
  const saved = ev('sentence.saved', '2026-12-20', { card: 's:el:abc', lang: 'el', text: 'Πίνω  νερό.', source: 'mine' });
  assert.deepEqual(courseLeft(parseCourse(FILE, 'el'), replayLanguage([saved])).map((x) => x.id), ['2', '3']);
});

test('course: a met sentence is a new sentence card at once, two Goods graduate it, and undo gives the sentence back', () => {
  const m = met('1', 'Πίνω νερό.', '2026-12-26'), card = courseCard('el', '1');
  const work = languageToday(replayLanguage([m]), [], S, '2026-12-26');
  assert.deepEqual(work.queue.map((q) => [q.card, q.kind, q.bucket, q.sentence?.source, q.sentence?.english]), [[card, 'sentence', 'new', 'course', 'x']]);
  const r = () => ev('vocab.review', '2026-12-26', { card, rating: 3, seen: 1 });
  const st = replayLanguage([m, r(), r()]);
  assert.equal(scheduleCard('2026-12-26', st.reviews[card]).state, 'review');
  assert.equal(replayLanguage([m, ev('vocab.undone', '2026-12-26', { events: [m.id] })]).sentences[card], undefined);
});

test('course: met on two devices before they synced is one card, with the first text', () => {
  const st = replayLanguage([met('1', 'Πίνω νερό.', '2026-12-25'), met('1', 'Πίνω το νερό.', '2026-12-26')]);
  assert.deepEqual(Object.values(st.sentences).map((s) => [s.text, s.at.slice(0, 10)]), [['Πίνω νερό.', '2026-12-25']]);
});

test('course: corrected text keeps the card', () => {
  const c = parseCourse(FILE.replace('Πίνω νερό.', 'Πίνω το νερό.'), 'el');
  assert.deepEqual(courseLeft(c, replayLanguage([met('1', 'Πίνω νερό.', '2026-12-25')])).map((x) => x.id), ['2', '3']);
});

test('course: the pronunciation follows the same rule, apart from the meanings', () => {
  const item = (more: object) => parseCourse(JSON.stringify({ lang: 'el', items: [{ id: '1', text: 'Πίνω νερό.', english: 'I drink water.', adds: { word: 'νερό' }, ...more }] }), 'el').items[0];
  assert.deepEqual(item({ ipa: ['ˈpi.no', 'neˈɾo'], gloss: ['I drink'] }), { id: '1', text: 'Πίνω νερό.', english: 'I drink water.', adds: { word: 'νερό' }, ipa: ['ˈpi.no', 'neˈɾo'] });
  assert.equal(item({ ipa: ['ˈpi.no'] }).ipa, undefined);
});

test('course: the word-by-word line is kept when it has one meaning for each word, else left out alone', () => {
  const item = (more: object) => parseCourse(JSON.stringify({ lang: 'el', items: [{ id: '1', text: 'Τι σ\' αρέσει;', english: 'What do you like?', adds: { word: 'αρέσω' }, ...more }] }), 'el');
  assert.deepEqual(item({ gloss: ['what', ' to you ', 'is pleasing'] }).items[0].gloss, ['what', 'to you', 'is pleasing']);
  for (const gloss of [['what', 'to you'], 'what', ['what', 3, 'x'], undefined]) { const c = item({ gloss }); assert.equal(c.items[0].gloss, undefined); assert.equal(c.problems.length, 0); }
});
