// Sentences first: seen several times, then asked; words come from the sentences seen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SrsEvent } from '../src/core/log.ts';
import { courseCard, parseCourse, type Course } from '../src/core/course.ts';
import { extendLanguage, freshWords, languageForecast, languageToday, replayLanguage, scheduleCard, showings, showingsFor, showingsToday, type KnownConcept } from '../src/core/language.ts';
import { DEFAULT_VOCAB, wordSetsOf, type VocabSettings } from '../src/core/vocab.ts';

const S: VocabSettings = { ...DEFAULT_VOCAB, languages: [{ code: 'el', name: 'Greek', dir: 'ltr', now: true }] };
let n = 0;
const ev = (type: string, day: string, data: Record<string, unknown>, at = '09:00:00'): SrsEvent =>
  ({ v: 1, id: `01J${String(++n).padStart(23, '0')}`, ts: `${day}T${at}+02:00`, dev: 'test', type, unit: null, data });
const C = courseCard('el', '1'), D = ['2026-12-27', '2026-12-28', '2026-12-29'];
const met = (id = '1', day = D[0]) => ev('sentence.met', day, { card: courseCard('el', id), lang: 'el', text: `x${id}`, english: 'x' });
const seen = (day: string) => ev('sentence.seen', day, { card: C, lang: 'el' });
const old = (day: string, rating = 3) => ev('vocab.review', day, { card: C, rating });
const rate = (day: string, rating = 3) => ev('vocab.review', day, { card: C, rating, seen: 5 });
const today = (evs: SrsEvent[], day: string, s = S) => languageToday(replayLanguage(evs), [], s, day).queue.map((q) => [q.show ?? 0, q.bucket]);

test('seen: a new sentence is shown three times on its first day, twice on the next, and only then asked', () => {
  const evs = [met()];
  assert.deepEqual(today(evs, D[0]), [[2, 'new']]);
  evs.push(seen(D[0]), seen(D[0]));
  assert.deepEqual(today(evs, D[0]), []); // enough for one day
  assert.deepEqual(today(evs, D[1]), [[2, 'new']]);
  evs.push(seen(D[1]), seen(D[1]));
  assert.deepEqual(today(evs, D[1]), [[0, 'new']]); // now it is asked
  evs.push(rate(D[1]), rate(D[1]));
  assert.equal(scheduleCard(D[0], replayLanguage(evs).reviews[C]).state, 'review');
});

test('seen: how often is your to set, within reason; a sentence already asked is not taken back by a higher number', () => {
  const at = (seenFirst: number) => ({ ...S, seenFirst });
  assert.deepEqual(today([met()], D[0], at(1)), [[0, 'new']]);
  assert.deepEqual(today([met()], D[0], at(0)), [[0, 'new']]);
  assert.deepEqual(today([met()], D[0], at(99)), [[2, 'new']]);
  const evs = [met(), ...Array.from({ length: 4 }, () => seen(D[0])), rate(D[0]), rate(D[0])];
  assert.deepEqual(today(evs, '2027-06-01', at(10)), [[0, 'due']]);
});

test('seen: the more of a sentence you know, the sooner it is asked; a known word in a new form is new', () => {
  const m = (id: string, text: string, fresh?: number) => ev('sentence.met', D[0], { card: courseCard('el', id), lang: 'el', text, english: 'x', ...(fresh === undefined ? {} : { fresh }) });
  const evs = [m('1', 'Τρώω μήλο.')];
  assert.equal(freshWords(replayLanguage([]), 'el', 'Τρώω ψωμί.'), 2);
  const st = replayLanguage(evs);
  assert.deepEqual(['Τρώω μήλο;', 'Δεν τρώω.', 'Δεν τρώει μήλο.', 'Τι πίνεις τώρα εδώ;'].map((t) => freshWords(st, 'el', t)), [0, 1, 2, 4], 'met a minute ago is not new: joining the parts is the exercise');
  assert.equal(freshWords(st, 'el', 'Δεν τρώει μήλο.', ['Δεν ξέρω.']), 1, 'one that comes before it today counts too');
  assert.deepEqual([0, 1, 2, 3, 9, undefined].map((f) => showingsFor(f, 5)), [2, 3, 4, 5, 5, 5]);
  assert.deepEqual([showingsFor(4, 1), showingsFor(0, 1)], [1, 1]);
  assert.equal(showings(replayLanguage([m('2', 'Δεν τρώω.', 1)]).sentences[courseCard('el', '2')], 5), 2);
});

test('seen: "not yet" shows it twice more, on the same day too, before it is asked again', () => {
  const evs = [met(), ...Array.from({ length: 4 }, () => seen(D[0])), rate(D[1], 1)];
  assert.deepEqual(today(evs, D[1]), [[2, 'learning']]);
  evs.push(seen(D[1])); assert.deepEqual(today(evs, D[1]), [[1, 'learning']]);
  evs.push(seen(D[1])); assert.deepEqual(today(evs, D[1]), [[0, 'learning']]);
});

test('seen: ratings given before the change count as showings, up to five, and then as ratings; the log is read the same however it is folded', () => {
  const evs = [met(), old(D[0]), old(D[0])]; // your ten sentences
  let st = replayLanguage(evs);
  assert.deepEqual([st.reviews[C], st.sentences[C].seen], [undefined, 3]);
  assert.deepEqual(today(evs, D[1]), [[2, 'new']]);
  const long = [met(), ...[0, 0, 1, 1].map((d) => old(D[d])), old(D[2]), old(D[2])];
  st = replayLanguage(long);
  assert.deepEqual([st.sentences[C].seen, st.reviews[C].length], [5, 2]);
  const step = replayLanguage([]); for (const e of long) assert.ok(extendLanguage(step, [e]));
  assert.deepEqual(step, st);
});

test('seen: undo takes back a showing; one seen for a sentence the log does not know is nothing', () => {
  const s = seen(D[0]);
  assert.equal(replayLanguage([met(), s, ev('vocab.undone', D[0], { events: [s.id] })]).sentences[C].seen, 1);
  assert.deepEqual(replayLanguage([seen(D[0])]).sentences, {});
});

test('seen: a sentence you saved yourself is asked as before', () => {
  const st = replayLanguage([ev('sentence.saved', D[0], { card: 's:el:abc', lang: 'el', text: 'Τρώω.', source: 'mine' }), ev('vocab.review', D[0], { card: 's:el:abc', rating: 3 })]);
  assert.equal(showings(st.sentences['s:el:abc'], 5), 0); assert.equal(st.reviews['s:el:abc'].length, 1);
  assert.equal(showingsToday(st.sentences['s:el:abc'], 5, D[0]), 0);
});

test('seen: tomorrow holds the sentences not yet seen often enough', () => {
  const evs = [met(), seen(D[0]), seen(D[0])];
  assert.deepEqual(languageForecast(replayLanguage(evs), [], S, D[0], 3), [0, 1, 0]);
});

// ---- words from sentences ------------------------------------------------------------------------------------------

const file = (over: Record<string, unknown> = {}) => parseCourse(JSON.stringify({ lang: 'el', items: [
  { id: '1', text: 'Θέλω το σπίτι.', english: 'I want the house.', adds: { word: 'θέλω' }, words: ['θέλω', null, 'σπίτι'] },
  { id: '2', text: 'Θέλω νερό.', english: 'I want water.', adds: { word: 'νερό' }, words: ['θέλω', 'νερό'] },
  { id: '3', text: 'Τι;', english: 'What?', adds: { structure: 'question' } }],
lexicon: { 'θέλω': { head: 'θέλω', english: 'to want', pos: 'verb', ipa: 'ˈθelo' }, 'σπίτι': { head: 'το σπίτι', english: 'house' }, 'νερό': { head: 'το νερό', english: 'water' } }, ...over }), 'el');
const src = (course: Course, basic: string[] = []) => new Map([['el', { course, basic: new Set(basic) }]]);
const known = (id: string, el: string, rank?: number): KnownConcept => ({ id, cards: [], concept: { path: `${id}.md`, headwords: { el: [el] }, forms: {}, ...(rank ? { rank: { el: rank } } : {}) } as never });
const next = (evs: SrsEvent[], k: KnownConcept[], c = src(file()), s = S) => languageToday(replayLanguage(evs), k, s, D[0], undefined, undefined, undefined, null, {}, c).next.el;

test('words: only from sentences you have met, in their order; one with a note is that note, one without says which word', () => {
  assert.deepEqual(next([], [known('A', 'θέλω', 20)]), []);
  assert.deepEqual(next([met('1')], [known('A', 'θέλω', 20), known('B', 'η ζωή', 30)]), [{ concept: 'A', path: 'A.md' }, { concept: '', path: '', word: 'σπίτι' }]);
  assert.deepEqual(next([met('2'), met('1')], []).map((x) => x.word), ['θέλω', 'νερό', 'σπίτι']);
});

test('words: with its article, one met already, and one in your basic words are recognised', () => {
  const exposed: SrsEvent = { ...ev('vocab.exposed', '2026-12-01', { lang: 'el' }), unit: { kind: 'concept', id: 'H' } };
  assert.deepEqual(next([met('1'), exposed], [known('H', 'το σπίτι')]).map((x) => x.word), ['θέλω']);
  assert.deepEqual(next([met('1')], [], src(file(), ['θέλω'])).map((x) => x.word), ['σπίτι']);
});

test('words: a note headed by a pair ("αρέσω, μου αρέσει") is the note of both, and offered once', () => {
  assert.deepEqual(next([met('1')], [known('P', 'το σπιτάκι, το σπίτι', 9)]).map((x) => x.word ?? x.concept), ['θέλω', 'P']);
  assert.deepEqual(next([met('1')], [known('P', 'θέλω, το σπίτι', 9)]).map((x) => x.word ?? x.concept), ['P']);
});

test('words: your own come after those of the sentences; the frequency list is no source; new words a day holds for both', () => {
  const k = [known('mine', 'το κύμα'), known('list', 'η ζωή', 30)];
  assert.deepEqual(next([met('1')], k).map((x) => x.word ?? x.concept), ['θέλω', 'σπίτι', 'mine']);
  assert.equal(next([met('1')], k, src(file()), { ...S, newPerDay: 1 }).length, 1);
  assert.deepEqual(wordSetsOf(S, 'el').map((x) => x.kind), ['sentences', 'own']);
  const off = { ...S, sets: { el: wordSetsOf(S, 'el').map((x) => ({ ...x, on: x.kind === 'own' })) } };
  assert.deepEqual(next([met('1')], k, src(file()), off).map((x) => x.concept), ['mine']);
});

test('course file: words fit the sentence and the lexicon, or are left out without a complaint', () => {
  const c = file();
  assert.deepEqual([c.items[0].words, c.items[2].words, c.problems], [['θέλω', null, 'σπίτι'], undefined, []]);
  assert.equal(file({ lexicon: 7 }).items[0].words, undefined);
  const bad = parseCourse(JSON.stringify({ lang: 'el', lexicon: { a: { head: 'a', english: 'a' } }, items: [{ id: '1', text: 'a b', english: 'x', adds: { word: 'a' }, words: ['a'] }, { id: '2', text: 'a b', english: 'x', adds: { word: 'a' }, words: ['a', 'zz'] }] }), 'el');
  assert.deepEqual(bad.items.map((x) => x.words), [undefined, ['a', null]]);
});

test('today: the sentences to meet are in it, and sentences come before words when the minutes are short', () => {
  const w = languageToday(replayLanguage([]), [], { ...S, newSentences: 2 }, D[0], undefined, undefined, undefined, null, {}, src(file()));
  assert.deepEqual(w.meet.el.map((x) => x.id), ['1', '2']);
  const evs = [ev('sentence.saved', '2026-01-01', { card: 's:el:z', lang: 'el', text: 'z', source: 'mine' }), ...[1, 1].map(() => ev('vocab.review', '2026-01-01', { card: 's:el:z', rating: 3 })),
    met('1', '2026-06-01'), ...Array.from({ length: 4 }, () => seen('2026-06-01')), rate('2026-06-01'), rate('2026-06-01')];
  const one = languageToday(replayLanguage(evs), [], { ...S, dailyMinutes: 0 }, D[0]);
  assert.deepEqual([one.queue.map((q) => q.card), one.over, one.overSentences], [[C], { el: 1 }, {}]);
});
