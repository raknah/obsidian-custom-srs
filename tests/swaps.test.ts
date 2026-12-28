// The same sentence with another word: which version comes, and what the log remembers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCourse, courseCard } from '../src/core/course.ts';
import { replayLanguage, type LanguageState } from '../src/core/language.ts';
import { BRING_A_DAY, pickSwap, planSwaps, wordsMet } from '../src/core/sentence-swaps.ts';
import { stepsLeft, whatFollows, type Step } from '../src/core/sentence-steps.ts';
import { DEFAULT_VOCAB } from '../src/core/vocab.ts';

const noun = (w: string, e: string) => ({ head: `το ${w}`, english: e, pos: 'noun' });
const v = (w: string, e: string) => ({ word: w, text: `Πίνω ${w}.`, english: `I drink ${e}.`, words: ['πίνω', w], gloss: ['I drink', e] });
const FILE = { lang: 'el', items: [
  { id: '1', text: 'Πίνω νερό.', english: 'I drink water.', adds: { word: 'νερό' }, words: ['πίνω', 'νερό'], swaps: [v('τσάι', 'tea'), v('γάλα', 'milk'), v('κρασί', 'wine'), { word: 'χυμός', text: 'Πίνω χυμό.', english: '' }, { word: 'κάτι', text: 'Πίνω κάτι.', english: 'I drink something.' }] },
  { id: '2', text: 'Θέλω γάλα.', english: 'I want milk.', adds: { word: 'γάλα' }, words: ['θέλω', 'γάλα'] }],
lexicon: { 'πίνω': { head: 'πίνω', english: 'to drink' }, 'θέλω': { head: 'θέλω', english: 'to want' }, 'νερό': noun('νερό', 'water'), 'τσάι': noun('τσάι', 'tea'), 'γάλα': noun('γάλα', 'milk'), 'κρασί': noun('κρασί', 'wine'), 'χυμός': noun('χυμός', 'juice') } };
const course = parseCourse(JSON.stringify(FILE), 'el'), [one, two] = course.items, A = courseCard('el', '1'), B = courseCard('el', '2');
let n = 0;
const ev = (type: string, data: Record<string, unknown>, ts = `2026-12-27T10:00:${String(n % 60).padStart(2, '0')}+02:00`) => ({ id: `e${++n}`, ts, type, unit: null, data, v: 1, device: 'd' }) as never;
const met = (x: typeof one) => ev('sentence.met', { card: courseCard('el', x.id), lang: 'el', text: x.text, english: x.english, fresh: 0 });
const said = (card: string, swap?: string, rating = 3) => ev('vocab.review', { card, rating, ms: 1, predicted: null, seen: 2, ...(swap ? { swap } : {}) });
const brought = (card: string, swap: string) => ev('sentence.seen', { card, lang: 'el', swap, text: 'x', brings: true });
const state = (...e: never[]): LanguageState => replayLanguage(e);
const none = new Set<string>(), F = DEFAULT_VOCAB.fsrs.sentence;
const sched = { state: 'review', step: 0, start: '2026-12-27' } as never;

test('the course gives the versions it can read; one without English or without its word is left out', () => {
  assert.deepEqual(one.swaps!.map((x) => x.word), ['τσάι', 'γάλα', 'κρασί']);
  assert.deepEqual(one.swaps![0].gloss, ['I drink', 'tea']); assert.equal(two.swaps, undefined); assert.deepEqual(course.problems, []);
});

test('a word you have met comes before a new one, a new one before a repeat, and then the one longest ago', () => {
  const pick = (st: LanguageState, bring = true) => pickSwap(one, st.sentences[A], wordsMet(st, course, none), bring);
  assert.deepEqual(pick(state(met(one), met(two), said(A))), { word: 'γάλα', brings: false });
  assert.deepEqual(pick(state(met(one), said(A))), { word: 'τσάι', brings: true });
  assert.equal(pick(state(met(one), said(A)), false), null); // nothing else yet: the sentence itself
  const all = state(met(one), said(A), brought(A, 'τσάι'), said(A, 'τσάι'), brought(A, 'γάλα'), said(A, 'γάλα'), brought(A, 'κρασί'), said(A, 'κρασί'));
  assert.equal(pick(all), null); // the sentence itself was longest ago
  assert.equal(pickSwap(two, all.sentences[A], none, true), null);
});

test('a word you learnt from a note of your own counts as met', () => {
  assert.ok(wordsMet(state(), course, new Set(['κρασί'])).has('κρασί'));
});

test('a new word shown in a sentence you know is met, and is no showing of the sentence', () => {
  const st = state(met(one), said(A), brought(A, 'τσάι')), s = st.sentences[A];
  assert.equal(s.seen, 1); assert.ok(wordsMet(st, course, none).has('τσάι')); assert.equal(s.asked, true);
});

test('not yet: the same version is shown again and asked again', () => {
  const st = state(met(one), said(A), brought(A, 'τσάι'), said(A, 'τσάι', 1));
  const q = planSwaps([{ kind: 'see', card: A, show: 2, then: true, schedule: sched }], course, st, none, '2026-12-28');
  assert.equal((q[0] as { swap?: string }).swap, 'τσάι');
});

test('the first time the sentence itself is asked; its second time that day brings another word', () => {
  const st = state(met(one)), q = planSwaps([{ kind: 'ask', card: A, schedule: { ...(sched as object), state: 'new' } as never }], course, st, none, '2026-12-27');
  const s = q[0] as Extract<Step, { kind: 'ask' }>;
  assert.equal(s.swap, undefined); assert.deepEqual(s.next, { word: 'τσάι', brings: true });
  const shown = whatFollows(s, { step: { kind: 'ask', card: A, schedule: sched }, after: 8 }, true)!;
  assert.deepEqual([shown.step.kind, (shown.step as { swap?: string }).swap, shown.after], ['bring', 'τσάι', 8]);
  const asked = whatFollows(shown.step, null, true, sched)!;
  assert.deepEqual([asked.step.kind, (asked.step as { swap?: string }).swap, asked.after], ['ask', 'τσάι', 3]);
  assert.equal(whatFollows(asked.step, null, true), null); // left the learning steps
  assert.equal((whatFollows(s, { step: { kind: 'see', card: A, show: 2, then: true, schedule: sched }, after: 3 }, false)!.step as { next?: unknown }).next, s.next); // not yet: later
});

test(`at most ${BRING_A_DAY} new words a day, and none that a new sentence brings today anyway`, () => {
  const many = { ...course, items: Array.from({ length: 6 }, (_, i) => ({ ...one, id: `a${i}`, swaps: [{ ...one.swaps![0], word: `w${i}` }] })) };
  const st = state(...many.items.flatMap((x) => [met(x as never), said(courseCard('el', x.id))]) as never[]);
  const asks = many.items.map((x): Step => ({ kind: 'ask', card: courseCard('el', x.id), schedule: sched }));
  assert.equal(planSwaps(asks, many, st, none, '2026-12-29').filter((x) => x.kind === 'bring').length, BRING_A_DAY);
  const q = planSwaps([{ kind: 'ask', card: A, schedule: sched }, { kind: 'meet', item: two }], { ...course, items: [{ ...one, swaps: [one.swaps![1]] }, two] }, state(met(one), said(A)), none, '2026-12-29');
  assert.equal(q[0].kind, 'ask'); assert.equal((q[0] as { swap?: string }).swap, undefined);
});

test('the count of a session holds while words are brought', () => {
  let q: Step[] = planSwaps([{ kind: 'ask', card: A, schedule: sched }], course, state(met(one), said(A)), none, '2026-12-29');
  assert.equal(q[0].kind, 'bring'); assert.equal(stepsLeft(q, 0, F as never), 2);
  q = [whatFollows(q[0], null, true, sched)!.step]; assert.equal(stepsLeft(q, 0, F as never), 1);
});

test('a log from before knows no versions, and an older file neither', () => {
  const st = state(met(one), said(A)); assert.deepEqual(Object.keys(st.sentences[A].swaps ?? {}), ['']);
  const plain = parseCourse(JSON.stringify({ ...FILE, items: [{ ...FILE.items[0], swaps: undefined }] }), 'el');
  const q: Step[] = [{ kind: 'ask', card: A, schedule: sched }]; assert.deepEqual(planSwaps(q, plain, st, none, '2026-12-29'), q); void B;
});
