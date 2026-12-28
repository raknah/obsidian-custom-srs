// A sentence of your own: which words are your, what is asked, what counts, and how what you type is read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCourse } from '../src/core/course.ts';
import { emptyLanguage, extendLanguage, languageToday, makesNow, replayLanguage, scheduleCard, type KnownConcept, type LanguageState } from '../src/core/language.ts';
import { AGAIN_AFTER, asSentence, differs, HIS_AFTER, lacks, spell, toMake, usesWord } from '../src/core/make-sentence.ts';
import { DEFAULT_VOCAB, parseConcept } from '../src/core/vocab.ts';
import type { SrsEvent } from '../src/core/log.ts';

const S = { ...DEFAULT_VOCAB, languages: [{ code: 'el', name: 'Greek', dir: 'ltr' as const, now: true }] };
const LATIN = [['th', 'θ'], ['ou', 'ου'], ['8', 'θ'], ['a', 'α'], ['d', 'δ', 'ντ'], ['e', 'ε'], ['h', 'χ', 'η'], ['i', 'ι'], ['k', 'κ'], ['l', 'λ'], ['n', 'ν'], ['o', 'ο'], ['p', 'π'], ['r', 'ρ'], ['s', 'σ'], ['t', 'τ'], ['x', 'χ', 'ξ'], ['w', 'ω'], ['?', ';']];
const FILE = { lang: 'el', marks: false, doubled: true, latin: LATIN, numbers: [], sounds: [['ς', 'σ'], ['ου', 'U'], ['αι', 'ε'], ['ει', 'ι'], ['η', 'ι'], ['υ', 'ι'], ['ω', 'ο']],
  items: [
    { id: '1', text: 'Θέλω νερό.', english: 'I want water.', adds: { word: 'νερό' }, words: ['θέλω', 'νερό'] },
    { id: '2', text: 'Δεν ξέρω το σπίτι.', english: "I don't know the house.", adds: { word: 'σπίτι' }, words: [null, 'ξέρω', null, 'σπίτι'] },
    { id: '3', text: 'Θέλει κρύο νερό.', english: 'He wants cold water.', adds: { word: 'κρύος' }, words: ['θέλω', 'κρύος', 'νερό'] },
    { id: '4', text: 'Είδα το σπίτι.', english: 'I saw the house.', adds: { word: 'βλέπω' }, words: ['βλέπω', null, 'σπίτι'] }],
  lexicon: Object.fromEntries([['νερό', 'το νερό', 'water', 'noun'], ['θέλω', 'θέλω', 'to want', 'verb'], ['ξέρω', 'ξέρω', 'to know', 'verb'], ['σπίτι', 'το σπίτι', 'house', 'noun'], ['κρύος', 'κρύος', 'cold', 'adjective'], ['βλέπω', 'βλέπω', 'to see', 'verb']].map(([k, head, english, pos]) => [k, { head, english, pos }])) };
const course = parseCourse(JSON.stringify(FILE), 'el'), source = { course, basic: new Set<string>() };
const note = (id: string, head: string, en: string): KnownConcept => { const r = parseConcept(`v/${id}.md`, `---\ncards: vocab\nel: ${head}\n---\n\n## el\n- ${course.items.find((x) => x.text.includes(head.split(' ').at(-1)!))?.text ?? 'Θέλω νερό.'}\n\n## en\n${en}\n`, { cards: 'vocab', el: head }, S, 'cards'); return { id, concept: r.concept!, cards: r.cards }; };
const known = [note('water', 'το νερό', 'water'), note('want', 'θέλω', 'to want'), note('house', 'το σπίτι', 'house'), note('see', 'βλέπω', 'to see')];

let n = 0;
const ev = (d: string, type: string, data: Record<string, unknown>, unit: SrsEvent['unit'] = null): SrsEvent => ({ v: 1, id: `e${String(++n).padStart(5, '0')}`, ts: `${d}T10:0${n % 10}:00+02:00`, device: 't', type, unit, data }) as unknown as SrsEvent;
const met = (d: string, id: string) => { const x = course.items.find((i) => i.id === id)!; return ev(d, 'sentence.met', { card: `s:el:c-${id}`, lang: 'el', text: x.text, english: x.english, fresh: 1 }); };
const right = (d: string, card: string, seen?: number) => ev(d, 'vocab.review', { card, rating: 3, ms: 1, predicted: null, ...(seen ? { seen } : {}) });
const word = (id: string) => ({ kind: 'concept', id }) as SrsEvent['unit'];
/** A word met on the 1st, answered until it lasts, and its sentence asked. */
const learnt = (id: string, sentence: string): SrsEvent[] => [ev('2026-12-01', 'concept.seen', { path: `v/${id}.md`, headwords: {} }, word(id)), met('2026-12-01', sentence), ev('2026-12-01', 'vocab.exposed', { lang: 'el' }, word(id)),
  ...['2026-12-02', '2026-12-02', '2026-12-05', '2026-12-12'].map((d) => right(d, `s:el:c-${sentence}`, 5)), ...['2026-12-01', '2026-12-01', '2026-12-04', '2026-12-13'].map((d) => right(d, `${id}:el:say`))];
const wrote = (d: string, id: string, beside?: string) => ev(d, 'vocab.wrote', { lang: 'el', chars: 9, card: 's:el:x', ...(beside ? { beside } : {}) }, word(id));
const plan = (st: LanguageState, today: string, per = 3) => toMake(st, known, source, per, today, (_c, start, rs, kind) => scheduleCard(start, rs, S.fsrs[kind]));

test('a word is your once its cards last and a sentence with it has been asked', () => {
  const evs = learnt('water', '1');
  assert.deepEqual(plan(replayLanguage(evs), '2026-12-13').items, [{ concept: 'water' }]);
  const st = replayLanguage(evs), s = scheduleCard('2026-12-01', st.reviews['water:el:say'], S.fsrs.vocab).s!; assert.ok(s >= HIS_AFTER);
  // The word alone, or the sentence alone, is not enough.
  assert.deepEqual(plan(replayLanguage(evs.filter((e) => !String(e.data.card).startsWith('s:') || e.type !== 'vocab.review')), '2026-12-13').items, []);
  assert.deepEqual(plan(replayLanguage(evs.filter((e) => !String(e.data.card).startsWith('water'))), '2026-12-13').items, []);
  assert.deepEqual(plan(replayLanguage([...evs, ev('2026-12-14', 'vocab.review', { card: 'water:el:say', rating: 1 })]), '2026-12-14').items, []); // forgotten: not your now
  assert.deepEqual(plan(st, '2026-12-13', 0).items, []); // off
});

test('made once it rests, then comes back with a word it never stood beside; the day’s number holds', () => {
  const evs = [...learnt('water', '1'), ...learnt('house', '4').slice(0, 1), ...learnt('house', '4').slice(1), wrote('2026-12-13', 'water')];
  assert.deepEqual(plan(replayLanguage(evs), '2026-12-13').items, [{ concept: 'house' }]);
  assert.deepEqual(plan(replayLanguage(evs), '2026-12-13', 1).items, []);
  const back = plan(replayLanguage([...evs, wrote('2026-12-13', 'house')]), '2027-01-03'); assert.equal(AGAIN_AFTER, 21);
  assert.deepEqual(back.items.map((x) => [x.concept, x.beside]).sort(), [['house', 'water'], ['water', 'house']]);
  assert.deepEqual(plan(replayLanguage([...evs, wrote('2026-12-13', 'house')]), '2027-01-02').items, []);
});

test('what was left undone on the last day of study comes first on the next', () => {
  const evs = learnt('water', '1');
  assert.equal(plan(replayLanguage(evs), '2026-12-13').owed, false); // it became your today
  assert.equal(plan(replayLanguage(evs), '2026-12-14').owed, true); assert.equal(plan(replayLanguage(evs), '2026-12-20').owed, true);
  assert.equal(plan(replayLanguage([...evs, wrote('2026-12-13', 'water')]), '2026-12-14').owed, false);
});

test('in the day’s work: counted, and a sentence you made is asked from tomorrow', () => {
  const evs = learnt('water', '1'), today = (e: SrsEvent[], d: string) => languageToday(replayLanguage(e), known, S, d, undefined, `${d}T12:00:00`, 20, null, {}, new Map([['el', source]]));
  assert.equal(makesNow(today(evs, '2026-12-13')), 1); assert.equal(makesNow(today(evs, '2026-12-13'), 'de'), 0);
  const made = [...evs, ev('2026-12-13', 'sentence.saved', { card: 's:el:m', lang: 'el', text: 'Το νερό είναι εδώ.', source: 'mine', english: 'The water is here.' }), wrote('2026-12-13', 'water')];
  assert.equal(makesNow(today(made, '2026-12-13')), 0); assert.ok(!today(made, '2026-12-13').queue.some((q) => q.card === 's:el:m'));
  assert.ok(today(made, '2026-12-14').queue.some((q) => q.card === 's:el:m'));
  // With nothing there to read it, its English is empty: from tomorrow too.
  assert.ok(!today([...evs, ev('2026-12-13', 'sentence.saved', { card: 's:el:o', lang: 'el', text: 'Νερό εδώ.', source: 'mine', english: '' })], '2026-12-13').queue.some((q) => q.card === 's:el:o'));
  // One saved from practice has no English in the log and is asked at once, as before.
  assert.ok(today([...evs, ev('2026-12-13', 'sentence.saved', { card: 's:el:p', lang: 'el', text: 'Νερό.', source: 'mine' })], '2026-12-13').queue.some((q) => q.card === 's:el:p'));
});

test('undone and merged: the fold counts what is left, and the fast path agrees', () => {
  const evs = [...learnt('water', '1')], w = wrote('2026-12-13', 'water'), st = emptyLanguage();
  assert.ok(extendLanguage(st, [...evs, w])); assert.deepEqual(st, replayLanguage([...evs, w])); assert.equal(st.made.water.el.n, 1); assert.equal(st.madeOn.el['2026-12-13'], 1);
  assert.deepEqual(replayLanguage([...evs, w, ev('2026-12-13', 'vocab.undone', { events: [w.id] })]).made, {});
  assert.equal(replayLanguage([...evs, w, ev('2026-12-14', 'concept.seen', { path: 'v/b.md', headwords: {} }, word('b')), ev('2026-12-14', 'concept.merged', { into: 'b' }, word('water'))]).made.b.el.n, 1);
  // A sentence of the base language is written with the same event and is none of these.
  assert.deepEqual(replayLanguage([ev('2026-12-13', 'vocab.wrote', { lang: 'en', chars: 5 }, word('water'))]).made, {});
});

test('typed without accents or in Latin letters: the word that sounds so', () => {
  assert.equal(spell('θελω το νερο', course), 'θέλω το νερό'); assert.equal(spell('Thelo to nero.', course), 'Θέλω το νερό.');
  assert.equal(spell('den 8elw spiti', course), 'δεν θέλω σπίτι');
  assert.equal(spell('Θέλω το νερό.', course), 'Θέλω το νερό.'); assert.equal(spell('Θέλω μπίρα, 2.', course), 'Θέλω μπίρα, 2.'); // not in the course: as you wrote it
  // Letters before sounds, the word on the card before both, and a name with its capital.
  const p = parseCourse(JSON.stringify({ ...FILE, latin: [...LATIN, ['o', 'ο', 'ω'], ['i', 'ι', 'η'], ['z', 'ζ']], items: [...FILE.items, { id: '5', text: 'Έχω έναν Άκη, η ζωή ζει έξω.', english: 'x', adds: { word: 'έξω' }, words: ['έχω', null, null, null, null, null, 'έξω'] }, { id: '6', text: 'Έχω τώρα.', english: 'y', adds: { word: 'έχω' }, words: ['έχω', null] }], lexicon: { ...FILE.lexicon, έχω: { head: 'έχω', english: 'to have', pos: 'verb' }, έξω: { head: 'έξω', english: 'outside', pos: 'adverb' } } }), 'el');
  assert.equal(spell('zoi', p), 'ζωή'); assert.equal(spell('exo ton aki', p), 'έχω τον Άκη'); assert.equal(spell('exo', p, [note('out', 'έξω', 'outside')]), 'έξω');
  assert.equal(spell('xerw', course), 'ξέρω'); assert.equal(spell('theleis nero?', course), 'θελεις νερό;');
  assert.equal(asSentence('έχω το νερό'), 'Έχω το νερό.'); assert.equal(asSentence('Θέλεις νερό;'), 'Θέλεις νερό;');
});

test('what counts: the word in any form, three words, and not one you were given', () => {
  const st = replayLanguage(learnt('water', '1')), water = known[0], see = known[3], house = known[2];
  assert.equal(lacks('Το νερό είναι εδώ.', { word: water }, course, st), null);
  assert.deepEqual(lacks('Θέλω νερό.', { word: water }, course, st), { what: 'short' });
  assert.deepEqual(lacks('Θέλω το σπίτι.', { word: water }, course, st), { what: 'word', concept: 'water' });
  assert.deepEqual(lacks('Το νερό είναι εδώ.', { word: water, beside: house }, course, st), { what: 'word', concept: 'house' });
  assert.ok(usesWord('Είδα το νερό.', see, course)); // βλέπω, in the past: the course says so
  assert.ok(usesWord('Θέλουμε το νερό.', known[1], course)); assert.ok(!usesWord('Ξέρω το νερό.', known[1], course));
  const three = replayLanguage([...learnt('water', '1'), met('2026-12-13', '3')]);
  assert.deepEqual(lacks('θελει κρυο νερο', { word: water }, course, three), { what: 'met' });
  assert.ok(differs('Θέλω νερό.', 'Θέλω το νερό.', course)); assert.ok(!differs('Θέλω νερό.', 'θέλω νερο', course));
});
