// The redesigned panel's numbers: subjects in view, the week, plans that remember curricula, word days ahead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarise, unreadIn, weekOf } from '../src/core/overview.ts';
import { carriesTags } from '../src/core/meta.ts';
import { validPlan, inPlan, type StudyPlan } from '../src/core/plans.ts';
import { inWordSet, wordSetsOf, DEFAULT_VOCAB } from '../src/core/vocab.ts';
import { languageForecast, languageToday, replayLanguage, type KnownConcept } from '../src/core/language.ts';
import type { SubjectView } from '../src/core/engine.ts';
import type { SrsEvent } from '../src/core/log.ts';

const m = (name: string, state: string) => ({ name, path: `${name}.canvas`, cid: `c-${name}`, state });
const view = (groups: object[], loose: object[] = []) => ({ id: 'renal', label: 'Renal', all: 9, total: 0, groups, loose }) as unknown as SubjectView;

test('a subject counts each canvas once, only those that count, and reads the group closest to finished first', () => {
  const v = view([
    { parent: 'Nephrotic', members: [m('a', 'draft'), m('b', 'draft'), m('c', 'reviewed')] },
    { parent: 'Nephritic', members: [m('c', 'reviewed'), m('d', 'changed'), { name: 'gone', path: null, cid: null, state: 'missing' }] },
  ], [m('e', 'draft'), m('out', 'draft')]);
  const [s] = summarise([v], (p) => p !== 'out.canvas', (p) => p === 'c.canvas');
  assert.equal(s.total, 5); assert.equal(s.read, 1); assert.equal(s.inReview, 1); assert.equal(s.all, 9);
  assert.deepEqual(s.unread, ['c-a', 'c-b', 'c-d', 'c-e']);
  assert.equal(s.next!.key, 'Nephritic'); assert.equal(s.next!.left, 1);
  assert.deepEqual(summarise([v], () => false, () => false), [], 'nothing counts: no row');
  assert.deepEqual(unreadIn(v.groups[0], (p) => p !== 'a.canvas'), ['c-b']);
  const only = summarise([view([], [m('e', 'draft')])], () => true, () => false)[0];
  assert.deepEqual([only.next!.kind, only.next!.cids], ['subject', ['c-e']], 'a canvas in no group is offered too');
});

test('the week stacks both kinds against its busiest day; an empty week divides by nothing', () => {
  const w = weekOf([10, 0, 5], [10, 5]);
  assert.deepEqual(w.map((d) => [d.total, d.height]), [[20, 1], [5, 0.25], [5, 0.25]]);
  assert.deepEqual(weekOf([0, 0], []).map((d) => d.height), [0, 0]);
});

test('a tag takes its nested tags; a plan keeps its curricula, and one without them stays valid', () => {
  assert.ok(carriesTags(['renal/clinical'], ['renal'])); assert.ok(!carriesTags(['renalclinic'], ['renal'])); assert.ok(carriesTags([], []));
  const plan: StudyPlan = { id: 'p', name: 'P', subjects: [], tags: ['renal'], deadline: null, minutes: 30 };
  assert.ok(validPlan(plan)); assert.ok(validPlan({ ...plan, curricula: ['year-4'], noCurriculum: true }));
  assert.ok(!validPlan({ ...plan, curricula: 'year-4' })); assert.ok(!validPlan({ ...plan, noCurriculum: 'yes' }));
  assert.ok(inPlan(plan, ['x'], ['renal/clinical']));
});

test('word sets: your own, folder and tag, and no word list; damaged settings fall back to the defaults', () => {
  const c = { path: 'languages/vocabulary/medical/liver.md', rank: { el: 501 }, tags: ['medical/organs'] };
  const is = (kind: 'own' | 'folder' | 'tag', value?: string) => inWordSet(c, { id: 'x', name: 'x', kind, value, on: true }, 'el');
  assert.deepEqual([is('own'), is('folder', 'languages/vocabulary/medical/'), is('folder', 'languages/voc'), is('tag', '#medical'), is('tag', 'med'), is('folder', '')],
    [false, true, false, true, false, false]);
  assert.equal(wordSetsOf({ sets: { el: [{ kind: 'nonsense' }] as never } }, 'el').length, 2);
  const old = [{ id: 'own', name: 'My own words', kind: 'own', on: true }, { id: 'top-500', name: 'Most frequent 500', kind: 'top', value: '500', on: true }] as never;
  assert.deepEqual(wordSetsOf({ sets: { el: old } }, 'el').map((x) => x.id), ['sentences', 'own'], 'a list ticked before is passed over');
});

test('word days ahead count only cards already met, never today; the page adds today from the queue itself', () => {
  const s = { ...DEFAULT_VOCAB, languages: [{ code: 'el', name: 'Greek', dir: 'ltr', now: true }] } as typeof DEFAULT_VOCAB;
  const k = (id: string): KnownConcept => ({ id, cards: [{ lang: 'el', direction: 'say' }], concept: { path: `${id}.md`, headwords: { el: ['x'] }, forms: {}, rank: {}, pictures: [], sounds: [], memory: '', sections: {}, base: '', pos: null, isFunction: false } }) as unknown as KnownConcept;
  const ev = (id: string, ts: string, type: string, unit: object, data: object): SrsEvent => ({ v: 1, id, ts, dev: 'mac', type, unit, data }) as unknown as SrsEvent;
  const none = languageForecast(replayLanguage([]), [k('A')], s, '2026-12-22', 7);
  assert.deepEqual(none, [0, 0, 0, 0, 0, 0, 0], 'a word not met is not guessed');
  const log = [ev('01', '2026-12-22T09:00:00+02:00', 'exposed', { kind: 'concept', id: 'A' }, { lang: 'el' })];
  const st = replayLanguage(log);
  assert.equal(languageForecast(st, [k('A')], s, '2026-12-22', 7)[0], 0);
  assert.ok(languageToday(st, [k('A')], s, '2026-12-22').queue.length <= 1);
});
