// More than the day's number, and nothing twice that you know: the rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { courseCard, courseLeft, passedOver, parseCourse, startingPoints } from '../src/core/course.ts';
import { extraFor, freshWords, languageToday, replayLanguage, showings, type KnownConcept } from '../src/core/language.ts';
import { stepsLeft, type Step } from '../src/core/sentence-steps.ts';
import { planSwaps } from '../src/core/sentence-swaps.ts';
import { asksFirst, DEFAULT_VOCAB, type Language, type VocabSettings } from '../src/core/vocab.ts';
import { paramsOf } from '../src/core/language.ts';
import type { SrsEvent } from '../src/core/log.ts';

const DAY = '2027-01-02', NEXT = '2027-01-03';
const DE: Language = { code: 'de', name: 'German', dir: 'ltr', now: true };
const word = (i: number) => `w${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`;
const FILE = JSON.stringify({ lang: 'de', lexicon: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [word(i), { head: word(i), english: `e${i}` }])),
  items: Array.from({ length: 40 }, (_, i) => ({ id: String(i), text: `Ich ${word(i)}.`, english: `I ${i}.`, adds: { word: word(i) }, words: [null, word(i)] })) });
const C = parseCourse(FILE, 'de');
const S = (l: Partial<Language> = {}, s: Partial<VocabSettings> = {}): VocabSettings => ({ ...DEFAULT_VOCAB, languages: [{ ...DE, ...l }], ...s });
let n = 0;
const ev = (type: string, day: string, data: Record<string, unknown>): SrsEvent => ({ id: `e${String(++n).padStart(6, '0')}`, ts: `${day}T10:00:00+02:00`, dev: 'a', type, unit: null, data } as unknown as SrsEvent);
const met = (i: number, day = DAY, more: Record<string, unknown> = {}) => ev('sentence.met', day, { card: courseCard('de', String(i)), lang: 'de', text: C.items[i].text, english: 'x', fresh: 2, ...more });
const range = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => a + i);
const at = (evs: SrsEvent[], s = S(), extra = {}, day = DAY, known: KnownConcept[] = []) => languageToday(replayLanguage(evs), known, s, day, undefined, undefined, undefined, null, {}, new Map([['de', { course: C, basic: new Set<string>() }]]), extra);
const ids = (w: ReturnType<typeof at>) => w.meet.de.map((x) => x.id);

test('the day\'s number is a recommendation: ten more come when you ask, as often as you ask, and not by themselves', () => {
  const ten = range(0, 10).map((i) => met(i));
  assert.deepEqual(ids(at(ten)), []);
  assert.equal(at(ten).ahead.de.sentences, 30);
  assert.deepEqual(ids(at(ten, S(), { de: { sentences: 10 } })), range(10, 20).map(String));
  assert.deepEqual(ids(at([...ten, ...range(10, 20).map((i) => met(i))], S(), { de: { sentences: 20 } })), range(20, 30).map(String));
});

test('the next day begins at the recommended number', () => {
  const w = at(range(0, 30).map((i) => met(i)), S(), {}, NEXT);
  assert.deepEqual(ids(w), range(30, 40).map(String)); assert.equal(w.ahead.de.sentences, 0);
});

test('a press always brings ten, also when more were met than this device was asked for', () => {
  assert.equal(extraFor(10, 10), 10); assert.equal(extraFor(20, 10), 20); assert.equal(extraFor(37, 10), 37); // met on the phone
  assert.equal(extraFor(3, 10), 10); assert.equal(extraFor(0, 0), 10);
});

test('on the side a language brings nothing new by itself, and what you ask for', () => {
  const s = S({ aside: { on: true, recall: 0.8, minutes: 5, since: '2026-12-01' } });
  assert.deepEqual(ids(at([], s)), []); assert.equal(at([], s).ahead.de.sentences, 40);
  assert.deepEqual(ids(at([], s, { de: { sentences: 10 } })), range(0, 10).map(String));
});

test('words: more than the day\'s number on request', () => {
  const evs = range(0, 6).map((i) => met(i)), w = at(evs, S({}, { newPerDay: 2 }));
  assert.equal(w.next.de.length, 2); assert.equal(w.ahead.de.words, 4);
  assert.equal(at(evs, S({}, { newPerDay: 2 }), { de: { words: 2 } }).next.de.length, 4);
});

test('a starting point: what stands before it is never offered, what you have met before it stays', () => {
  const s = S({ begin: { id: '20', at: 20 } });
  assert.deepEqual(ids(at([], s)), range(20, 30).map(String)); assert.equal(at([], s).ahead.de.sentences, 10);
  const w = at([met(1)], s); assert.equal(w.queue.length, 1); assert.equal(w.queue[0].card, courseCard('de', '1'));
  assert.deepEqual(courseLeft(C, replayLanguage([]), 38).map((x) => x.id), ['38', '39']);
});

test('the starting point is found by its sentence, and by its place when the sentence has left the course', () => {
  assert.equal(passedOver(C, undefined), 0); assert.equal(passedOver(C, { id: '7', at: 3 }), 7);
  assert.equal(passedOver(C, { id: 'gone', at: 12 }), 12); assert.equal(passedOver(C, { id: 'gone', at: 99 }), 40);
});

test('words that stand before the starting point are not new to you', () => {
  const st = replayLanguage([]);
  assert.equal(freshWords(st, 'de', 'Ich waa wab.'), 3); assert.equal(freshWords(st, 'de', 'Ich waa wab.', [], new Set(['ich', 'waa'])), 1);
});

test('asking first is your tick, and on by itself once you start further on', () => {
  assert.equal(asksFirst(DE), false); assert.equal(asksFirst({ ...DE, begin: { id: '20', at: 20 } }), true);
  assert.equal(asksFirst({ ...DE, begin: { id: '20', at: 20 }, askFirst: false }), false); assert.equal(asksFirst({ ...DE, askFirst: true }), true);
});

test('said before you ever saw it: not shown whole, and its words are not offered as new', () => {
  const st = replayLanguage([met(0, DAY, { known: true })]), sen = st.sentences[courseCard('de', '0')];
  assert.equal(showings(sen, 5), 0);
  const w = at([met(0, DAY, { known: true }), met(1)]);
  assert.deepEqual(w.next.de.map((x) => x.word), [word(1)]);
});

test('"I know it" ends the showings: asked next, also in a later session; an old log reads as before', () => {
  const card = courseCard('de', '0'), one = replayLanguage([met(0, DAY, { enough: true })]).sentences[card];
  assert.equal(showings(one, 5), 0);
  const two = replayLanguage([met(0), ev('sentence.seen', DAY, { card, lang: 'de', enough: true })]).sentences[card];
  assert.equal(showings(two, 5), 0);
  const q = at([met(0, DAY, { enough: true })]).queue[0]; assert.equal(q.show, undefined); assert.equal(q.bucket, 'new');
  assert.ok(showings(replayLanguage([met(0)]).sentences[card], 5) > 0);
});

test('"I know it" after Again ends those showings too, and a later Again brings them back', () => {
  const card = courseCard('de', '0'), review = (rating: number) => ev('vocab.review', DAY, { card, rating, seen: 1 });
  const evs = [met(0, DAY, { enough: true }), review(1)];
  assert.equal(showings(replayLanguage(evs).sentences[card], 5), 2);
  evs.push(ev('sentence.seen', DAY, { card, lang: 'de', enough: true })); assert.equal(showings(replayLanguage(evs).sentences[card], 5), 0);
  evs.push(review(1)); assert.equal(showings(replayLanguage(evs).sentences[card], 5), 2);
});

test('a session counts a sentence asked first as its answers, not as showings', () => {
  const p = paramsOf(S(), 'sentence', 'de'), meet = (first: boolean): Step => ({ kind: 'meet', item: C.items[0], need: 3, ...(first ? { first } : {}) });
  assert.equal(stepsLeft([meet(false)], 0, p), 5); assert.equal(stepsLeft([meet(true)], 0, p), 2);
});

test('a word that stands before the starting point is not brought as new in a sentence you know', () => {
  const c = parseCourse(JSON.stringify({ lang: 'de', lexicon: { a: { head: 'a', english: 'a' }, b: { head: 'b', english: 'b' } }, items: [
    { id: '0', text: 'Ich a.', english: 'x', adds: { word: 'a' }, words: [null, 'a'] },
    { id: '1', text: 'Du b.', english: 'y', adds: { word: 'b' }, words: [null, 'b'], swaps: [{ word: 'a', text: 'Du a.', english: 'z', words: [null, 'a'] }] }] }), 'de');
  const card = courseCard('de', '1'), st = replayLanguage([ev('sentence.met', DAY, { card, lang: 'de', text: 'Du b.', english: 'y' }), ev('vocab.review', DAY, { card, rating: 3, seen: 5 })]);
  const ask = [{ kind: 'ask', card, schedule: {} } as unknown as Step];
  assert.equal(planSwaps(ask, c, st, new Set(), NEXT)[0].kind, 'bring');
  assert.deepEqual([planSwaps(ask, c, st, new Set(), NEXT, 1)[0]].map((x) => [x.kind, (x as { swap?: string }).swap]), [['ask', 'a']]);
});

test('to choose where you begin you are shown one sentence of every stretch, the first of them the beginning', () => {
  assert.deepEqual(startingPoints(C, 15).map((x) => x.at), [0, 15, 30]);
  const c = parseCourse(JSON.stringify({ lang: 'de', items: ['Ja.', 'Nein.', 'Ja, ja.', 'Ich gehe morgen nach Hause.', 'Gut.'].map((text, i) => ({ id: String(i), text, english: 'x', adds: { structure: 's' } })) }), 'de');
  assert.deepEqual(startingPoints(c, 2).map((x) => x.at), [0, 3, 4]);
});
