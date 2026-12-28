// The order of a sentence session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CourseItem } from '../src/core/course.ts';
import { scheduleCard, type Bucket, type Grade, type QueueCard } from '../src/core/language.ts';
import { DEFAULT_SHORT_CARD, type FsrsParams } from '../src/core/steps.ts';
import { arrange, previewSentence, putBack, returnAfter, stepsLeft, type Step } from '../src/core/sentence-steps.ts';

const DAY = '2026-12-26', P = { ...DEFAULT_SHORT_CARD } as FsrsParams;
const after = (...r: Grade[]) => scheduleCard(DAY, r.map((rating) => ({ event: 'x', day: DAY, rating })));
const item = (id: string): CourseItem => ({ id, text: id, english: id, adds: { word: id } });
const ask = (id: string, bucket: Bucket): QueueCard => ({ card: id, kind: 'sentence', lang: 'el', concept: null, path: null, overdue: 0, bucket, schedule: bucket === 'new' ? after() : bucket === 'learning' ? after(3) : after(3, 3) });
const M = (id: string): Step => ({ kind: 'meet', item: item(id) }), A = (id: string): Step => ({ kind: 'ask', card: id, schedule: after() });
const ids = (q: readonly Step[]) => q.map((x) => (x.kind === 'meet' ? `m${x.item.id}` : `a${x.card}`));

test('order: learning first, then one new after every two due, then the rest of the new', () => {
  assert.deepEqual(ids(arrange([ask('9', 'learning'), ask('1', 'due'), ask('2', 'due'), ask('3', 'due')], [item('5'), item('6'), item('7')])), ['a9', 'a1', 'a2', 'm5', 'a3', 'm6', 'm7']);
});

test('order: met but never rated (the session was closed) is asked before what is due', () => {
  assert.deepEqual(ids(arrange([ask('1', 'due'), ask('4', 'new')], [])), ['a4', 'a1']);
});

test('returns: after 3, then after 8, then done; Again starts over', () => {
  assert.deepEqual([returnAfter(after()), returnAfter(after(3)), returnAfter(after(3, 3)), returnAfter(after(1)), returnAfter(after(3, 1))], [3, 8, null, 3, 3]);
});

test('returns: Hard repeats the step: after five on the first, after eight on the second; past the steps it is a pass', () => {
  assert.deepEqual([returnAfter(after(2), 2), returnAfter(after(3, 2), 2), returnAfter(after(3, 3, 2), 2), returnAfter(after(4), 4)], [5, 8, null, null]);
});

test('the buttons say what happens: others in between while it is being learned, days after that', () => {
  const now = `${DAY}T12:00:00`, rs = (...r: Grade[]) => r.map((rating) => ({ event: 'x', day: DAY, rating })), of = (r: Grade[], others = 99, p: Partial<FsrsParams> = P) => previewSentence(after(...r), now, p, rs(...r), others);
  const first = of([]); assert.deepEqual([first[1], first[2], first[3]], [{ after: 3 }, { after: 5 }, { after: 8 }]); assert.ok('minutes' in first[4] && first[4].minutes >= 1440);
  const second = of([3]); assert.deepEqual([second[1], second[2]], [{ after: 3 }, { after: 8 }]); assert.ok('minutes' in second[3]);
  assert.deepEqual([of([], 2)[1], of([], 2)[3], of([], 0)[3]], [{ after: 2 }, { after: 2 }, { after: 0 }]); // never more than there are
  const due = previewSentence(after(3, 3), '2026-12-29T12:00:00', P, rs(3, 3), 99), days = (x: object) => ('minutes' in x ? x.minutes as number : -1);
  assert.deepEqual(due[1], { after: 3 }); assert.ok(days(due[2]) < days(due[3]) && days(due[3]) < days(due[4]));
  assert.deepEqual(previewSentence(after(3, 3), now, { ...P, relearningSteps: [] }, rs(3, 3), 99)[1], { after: 3 }); // shown whole first, also without steps
});

test('returns: near the end a sentence goes last', () => {
  assert.deepEqual(ids(putBack([M('1'), M('2')], 0, A('1'), 3)), ['m1', 'm2', 'a1']);
  assert.deepEqual(ids(putBack([M('1'), M('2'), M('3'), M('4'), M('5')], 0, A('1'), 3)), ['m1', 'm2', 'm3', 'm4', 'a1', 'm5']);
});

test('returns: the queue given is not changed, so that undo can have it back', () => {
  const q = [M('1')]; putBack(q, 0, A('1'), 3); assert.equal(q.length, 1);
});

test('count: a new sentence is three steps, a due one is one; other learning steps count as they are', () => {
  assert.equal(stepsLeft(arrange([ask('1', 'due')], [item('2')]), 0, P), 4);
  assert.equal(stepsLeft([A('1')], 0, P), 2);
  assert.equal(stepsLeft([M('2')], 0, { ...P, learningSteps: [1, 5, 10] }), 4);
  assert.equal(stepsLeft([M('2')], 0, { ...P, learningSteps: [] }), 2);
  assert.deepEqual([2, 3, 5].map((need) => stepsLeft(arrange([], [item('2')], 5, () => need), 0, P)), [4, 5, 3], 'shown at most three times today, asked today if that is enough');
  assert.equal(stepsLeft([M('2')], 1, P), 0);
});
