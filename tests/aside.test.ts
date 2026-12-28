// A language on the side: a later due date, a small share of its own a day, and the rest only when you ask for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SrsEvent } from '../src/core/log.ts';
import { browseLanguage, cardIdOf, languageForecast, languageToday, paramsOf, recallOf, replayLanguage, scheduleCard, type KnownConcept } from '../src/core/language.ts';
import { asideOf, DEFAULT_VOCAB, parseConcept, type Language, type VocabSettings } from '../src/core/vocab.ts';
import { addDays, daysBetween } from '../src/core/schedule.ts';

let n = 0;
const ev = (type: string, day: string, unit: string | null, data: Record<string, unknown>, time = '09:00'): SrsEvent =>
  ({ v: 1, id: `01K${String(++n).padStart(23, '0')}`, ts: `${day}T${time}:00+02:00`, dev: 'test', type, unit: unit ? { kind: 'concept', id: unit } : null, data });
const el: Language = { code: 'el', name: 'Greek', dir: 'ltr', now: true };
const de = (aside: Partial<NonNullable<Language['aside']>> | null = {}): Language => ({ code: 'de', name: 'German', dir: 'ltr', now: true, ...(aside ? { aside: { on: true, recall: 0.8, minutes: 5, since: '2026-12-28', ...aside } } : {}) });
const set = (g: Language, x: Partial<VocabSettings> = {}): VocabSettings => ({ ...DEFAULT_VOCAB, languages: [el, g], secondsPerCard: 60, ...x });

/** A word with one card, *Say it*. */
function word(id: string, code: 'el' | 'de', head = id): KnownConcept {
  const path = `languages/vocabulary/${id}.md`, fm = { cards: 'vocab', [code]: head };
  const r = parseConcept(path, `---\ncards: vocab\n${code}: ${head}\n---\n![[a.png]]\n\n## ${code}\n/x/\n`, fm, set(de(null)));
  return { id, concept: r.concept!, cards: r.cards.filter((c) => c.lang === code && c.direction === 'say') };
}
const START = '2026-06-01';
/** Seen, met and answered Easy on `start`, and known well enough to be in review. */
const learnt = (k: KnownConcept, code: string, start = START): SrsEvent[] => [
  ev('concept.seen', start, k.id, { path: k.concept.path, headwords: k.concept.headwords }), ev('vocab.exposed', start, k.id, { lang: code }), ev('vocab.review', start, null, { card: cardIdOf(k.id, code, 'say'), rating: 4 })];
const cards = (xs: readonly { card: string }[]) => xs.map((x) => x.card);
const G = (id: string) => `${id}:de:say`;
/** The first day such a card is due at a target. */
const dueAt = (retention: number, start = START) => scheduleCard(start, [{ event: 'x', day: start, rating: 4 }], { retention }).due;

test('a card due by the usual target waits until the language\'s own is reached; until then it is there for the asking', () => {
  const k = [word('A', 'de'), word('B', 'el')], st = replayLanguage([...learnt(k[0], 'de'), ...learnt(k[1], 'el')]), first = dueAt(0.9), later = dueAt(0.8);
  assert.ok(first < later);
  const t = languageToday(st, k, set(de()), first);
  assert.deepEqual(cards(t.queue), ['B:el:say'], 'Greek is due as ever');
  assert.deepEqual(cards(t.more.de), [G('A')]); assert.equal(t.more.el, undefined);
  assert.deepEqual([t.counts.due, t.perLanguage.de.due, t.waiting, t.over], [1, 0, 0, {}], 'nothing counts it');
  assert.deepEqual(languageToday(st, k, set(de()), addDays(first, -1)).more.de, [], 'not yet due by any target');
  assert.ok(cards(languageToday(st, k, set(de()), later).queue).includes(G('A')));
  assert.deepEqual(cards(languageToday(st, k, set(de(null)), first).queue).sort(), [G('A'), 'B:el:say'], 'learning it as usual, nothing changes');
  assert.deepEqual(languageToday(st, k, set(de({ on: false })), first).queue.length, 2);
});

test('its share is its own: the rest is neither due nor held back, and Greek keeps its minutes', () => {
  const g = Array.from({ length: 8 }, (_, i) => word(`G${i}`, 'de')), k = [...g, word('B', 'el')], day = addDays(dueAt(0.8), 5);
  const evs = [...g.flatMap((x) => learnt(x, 'de')), ...learnt(k[8], 'el')];
  const s = set(de({ minutes: 3 }), { dailyMinutes: 1 }), at = () => languageToday(replayLanguage(evs), k, s, day, undefined, `${day}T20:00:00+02:00`);
  let t = at();
  assert.deepEqual([t.perLanguage.el.due, t.perLanguage.de.due, t.waiting, t.over], [1, 3, 0, {}]);
  assert.equal(t.queue[0].lang, 'el', 'after the language he is learning');
  assert.equal(t.more.de.length, 3, 'as many again when he asks');
  assert.ok(!t.more.de.some((x) => t.queue.some((q) => q.card === x.card)));
  assert.deepEqual(languageForecast(replayLanguage(evs), k, s, day, 4), [0, 3, 2, 0], 'dealt out over the next days');
  for (const q of t.queue.filter((x) => x.lang === 'de')) evs.push(ev('vocab.review', day, null, { card: q.card, rating: 3 }));
  t = at();
  assert.deepEqual([t.perLanguage.de.due, t.perLanguage.el.due, t.more.de.length], [0, 1, 3], 'the share is used up, Greek is untouched');
});

test('what you have most likely forgotten comes first', () => {
  const old = word('Old', 'de'), young = word('Young', 'de'), later = addDays(START, 1);
  const evs = [...learnt(young, 'de', later), ...learnt(old, 'de')], day = addDays(dueAt(0.8), 60);
  const t = languageToday(replayLanguage(evs), [young, old], set(de({ minutes: 1 })), day);
  assert.deepEqual([cards(t.queue), cards(t.more.de)], [[G('Old')], [G('Young')]]);
  // A card answered often is known well: longer overdue in days, yet less likely forgotten.
  const firm = word('Firm', 'de'), at = (d: string, rating: number) => ev('vocab.review', d, null, { card: G('Firm'), rating });
  const more = [...learnt(firm, 'de', '2026-01-01'), at('2026-01-20', 4), at('2026-03-20', 4)], st = replayLanguage([...more, ...learnt(old, 'de')]);
  const s = set(de({ minutes: 1 })), r = (id: string) => scheduleCard('2026-01-01', st.reviews[G(id)], paramsOf(s, 'vocab', 'de'));
  const when = [r('Firm').due, r('Old').due].sort()[1], d = addDays(when, 30), first = recallOf(r('Firm'), d)! < recallOf(r('Old'), d)! ? 'Firm' : 'Old';
  assert.deepEqual(cards(languageToday(st, [firm, old], s, d).queue), [G(first)]);
});

test('no new words but those you add yourself from then on', () => {
  const was = word('Was', 'de'), mine = word('Mine', 'de'), seen = (k: KnownConcept, d: string) => ev('concept.seen', d, k.id, { path: k.concept.path, headwords: k.concept.headwords });
  const st = replayLanguage([seen(was, '2026-12-23'), seen(mine, '2026-12-29')]), day = '2026-12-30';
  assert.deepEqual(languageToday(st, [was, mine], set(de()), day).next.de.map((x) => x.concept), ['Mine']);
  assert.equal(languageToday(st, [was, mine], set(de()), day).perLanguage.de.newTomorrow, 1);
  assert.equal(languageToday(st, [was, mine], set(de(null)), day).next.de.length, 2);
});

test('a card met before and never answered waits with the rest; one of a word you add now is asked', () => {
  const was = word('Was', 'de'), mine = word('Mine', 'de');
  const st = replayLanguage([ev('vocab.exposed', '2026-12-23', 'Was', { lang: 'de' }), ev('vocab.exposed', '2026-12-29', 'Mine', { lang: 'de' })]);
  const t = languageToday(st, [was, mine], set(de()), '2026-12-30');
  assert.deepEqual([cards(t.queue), cards(t.more.de)], [[G('Mine')], [G('Was')]]);
});

test('a card in its steps comes back today; one left in them on another day takes a place of the share', () => {
  const k = ['A', 'B', 'C'].map((id) => word(id, 'de')), day = '2026-12-30';
  const evs = [...['A', 'B'].flatMap((id) => [ev('vocab.exposed', '2026-12-20', id, { lang: 'de' }), ev('vocab.review', '2026-12-20', null, { card: G(id), rating: 1 })]),
    ev('vocab.exposed', day, 'C', { lang: 'de' }), ev('vocab.review', day, null, { card: G('C'), rating: 1 })];
  const t = languageToday(replayLanguage(evs), k, set(de({ minutes: 1 })), day, undefined, `${day}T09:10:00+02:00`);
  assert.equal(t.queue[0].card, G('C')); assert.equal(t.queue.length, 2); assert.equal(t.more.de.length, 1);
});

test('one card of a word a day holds for the rest too', () => {
  const k = word('A', 'de'), two: KnownConcept = { ...k, cards: [...k.cards, { ...k.cards[0], direction: 'hear' }] };
  const evs = [...learnt(two, 'de'), ev('vocab.review', START, null, { card: 'A:de:hear', rating: 4 })], day = addDays(dueAt(0.8), 5);
  const t = languageToday(replayLanguage(evs), [two], set(de()), day);
  assert.deepEqual([t.queue.length, t.more.de.length], [1, 0]);
});

test('the target only ever makes a language easier, and paused is paused', () => {
  const strict = set(de({ recall: 0.95 })); assert.equal(paramsOf(strict, 'vocab', 'de').retention, 0.9);
  assert.equal(paramsOf(set(de()), 'vocab', 'de').retention, 0.8); assert.equal(paramsOf(set(de()), 'sentence', 'de').retention, 0.8); assert.equal(paramsOf(set(de()), 'vocab', 'el').retention, 0.9);
  assert.deepEqual(asideOf(set(de({ recall: 5, minutes: -1 })), 'de'), { recall: 0.8, minutes: 5, since: '2026-12-28' }, 'nonsense in the file is the DEFAULT');
  assert.equal(asideOf(set(de(null)), 'de'), null); assert.equal(asideOf(set(de()), 'en'), null);
  const k = [word('A', 'de')], t = languageToday(replayLanguage(learnt(k[0], 'de')), k, set({ ...de(), now: false }), '2027-06-01');
  assert.deepEqual([t.queue, t.more], [[], {}]);
});

test('the browser tells the same dates, and a memo shared between calls changes nothing', () => {
  const k = [word('A', 'de'), word('B', 'de')], st = replayLanguage(k.flatMap((x) => learnt(x, 'de'))), memo = new Map(), day = addDays(dueAt(0.9), 1), s = set(de());
  assert.equal(browseLanguage(st, k, s, memo).words[0].langs[0].cards[0].due, dueAt(0.8));
  assert.deepEqual(languageToday(st, k, s, day, memo), languageToday(st, k, s, day));
  languageToday(st, k, set(de(null)), day, memo); assert.deepEqual(languageToday(st, k, s, day, memo), languageToday(st, k, s, day));
  assert.ok(daysBetween(dueAt(0.9), dueAt(0.8)) > 0);
});
