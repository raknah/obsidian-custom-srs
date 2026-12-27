// Learning a poem by heart: its sentences, what is asked when, and history that outlives edits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardsOf, followPoems, gapsOf, poemsToday, progressOf, replayPoems, stepsOf, type Lesson } from '../src/core/poem-learn.ts';
import { parsePoem, setWhen, type Poem } from '../src/core/poems.ts';
import { factCard } from '../src/core/facts.ts';
import type { SrsEvent } from '../src/core/log.ts';

const GLEICHES = 'Ueber allen Gipfeln\nIst Ruh’,\nIn allen Wipfeln\nSpürest du\nKaum einen Hauch;\nDie Vögelein schweigen im Walde.\nWarte nur, balde\nRuhest du auch.';
const HERBST = 'Die Blätter fallen, fallen wie von weit,\nals welkten in den Himmeln ferne Gärten;\nsie fallen mit verneinender Gebärde.\n\nWir alle fallen. Diese Hand da fällt.\nUnd sieh dir andre an: es ist in allen.';
const poem = (verse: string, more = '', path = 'p/a.md', title = 'T'): Poem => parsePoem(path, { language: 'de', title, author: 'X' }, `---\ncards: poem\n---\n${verse}\n${more}`)!;
const lesson = (p: Poem): Lesson => ({ path: p.path, title: p.title, cards: cardsOf(p) });
const MORE = '\n## When to say it\n- Warte nur, balde / ruhest du auch: at the end of a long day\n- Kaum einen Hauch: when the wind drops\n\n## Today\n- Ruhen Sie sich aus: Get some rest\n';

let n = 0;
const ev = (type: string, data: Record<string, unknown>, ts = '2026-12-01T10:00:00', unit: SrsEvent['unit'] = null) => ({ v: 1, id: `E${String(++n).padStart(6, '0')}`, ts, dev: 'd', type, unit, data }) as unknown as SrsEvent;
const add = (l: Lesson, ts?: string) => ev('poem.added', { cards: l.cards.filter((c) => c.kind === 'line').map(factCard) }, ts);
const rate = (id: string, rating: number, ts: string) => ev('poem.review', { card: id, rating }, ts);
/** Known: out of its steps. */
const hold = (id: string, day: string) => [rate(id, 4, `${day}T10:00:00`)];
const S = { newPerDay: 2, fsrs: {} };
const at = (evs: SrsEvent[], ls: Lesson[], day: string, more: { only?: string; extra?: number } = {}) => poemsToday(replayPoems(evs), ls, S, day, `${day}T12:00:00`, 20, more);

test('a poem is learnt sentence by sentence; a long sentence is cut where a line ends, best at a comma', () => {
  assert.deepEqual(stepsOf(poem(GLEICHES).stanzas).map((s) => s.lines), [['Ueber allen Gipfeln', 'Ist Ruh’,'], ['In allen Wipfeln', 'Spürest du', 'Kaum einen Hauch;'], ['Die Vögelein schweigen im Walde.'], ['Warte nur, balde', 'Ruhest du auch.']]);
  const h = stepsOf(poem(HERBST).stanzas);
  assert.deepEqual(h.map((s) => s.lines.length), [2, 1, 1, 1]); assert.deepEqual(h.map((s) => [s.stanza, s.line]), [[0, 0], [0, 2], [1, 0], [1, 1]]);
});

test('verse without punctuation, a stanza’s end, Greek marks and closing quotes', () => {
  const free = stepsOf([['eins zwei', 'drei vier', 'fünf sechs', 'sieben acht'], ['neun']]);
  assert.deepEqual(free.map((s) => s.lines.length), [2, 2, 1]);
  assert.deepEqual(stepsOf([['Κάποτε μες στα όνειρα ομιλούνε·', 'ποιος είσαι;', '«Εγώ.»', 'τέλος']]).map((s) => s.lines.length), [1, 1, 1, 1]);
});

test('the gaps keep the first letter and the shape of a line', () => {
  assert.deepEqual(gapsOf('Ist Ruh’, σ’ ἀγαπῶ'), [{ first: 'I', rest: 2 }, ' ', { first: 'R', rest: 3 }, ', ', { first: 'σ', rest: 1 }, ' ', { first: 'ἀ', rest: 4 }]);
  assert.deepEqual(gapsOf('χ̌ερι')[0], { first: 'χ̌', rest: 3 });
});

test('the cue is the sentence before; the first one is known by the title', () => {
  const c = lesson(poem(GLEICHES)).cards;
  assert.deepEqual(c.map((x) => [x.kind, x.step]), [['line', 0], ['line', 1], ['line', 2], ['line', 3]]);
  assert.equal(c[1].cue, 'Ueber allen Gipfeln\nIst Ruh’,'); assert.match(c[0].cue, /^T/);
});

test('a refrain is one card, not two', () => {
  const c = cardsOf(poem('Komm zurück.\nDer Tag ist lang.\nKomm zurück.\nDie Nacht auch.'));
  assert.equal(c.length, 3); assert.equal(new Set(c.map((x) => x.id)).size, 3);
});

test('occasions and phrases for today are cards too, also for a line with a colon in it', () => {
  const c = cardsOf(poem(GLEICHES, MORE)), q = c.filter((x) => x.kind === 'quote');
  assert.deepEqual(q.map((x) => [x.cue, x.step]), [['at the end of a long day', 3], ['when the wind drops', 1]]);
  assert.deepEqual(c.filter((x) => x.kind === 'say').map((x) => [x.front, x.cue]), [['Ruhen Sie sich aus', 'Get some rest']]);
  const h = cardsOf(poem(HERBST, '\n## When to say it\n- Und sieh dir andre an: es ist in allen: to someone who feels alone in it\n')).find((x) => x.kind === 'quote')!;
  assert.deepEqual([h.front, h.cue, h.step], ['Und sieh dir andre an: es ist in allen', 'to someone who feels alone in it', 3]);
});

test('nothing is asked of a poem you only reads', () => {
  const w = at([], [lesson(poem(GLEICHES, MORE))], '2026-12-01');
  assert.deepEqual(w.queue, []); assert.equal(w.learning, 0);
});

test('two new sentences a day, in the order of the poem; more only when you ask', () => {
  const l = lesson(poem(GLEICHES)), id = l.cards.map((c) => c.id), evs = [add(l)];
  assert.deepEqual(at(evs, [l], '2026-12-01').queue.map((x) => x.card.step), [0, 1]);
  evs.push(...hold(id[0], '2026-12-01'), ...hold(id[1], '2026-12-01'));
  assert.deepEqual(at(evs, [l], '2026-12-01').queue, []);
  assert.deepEqual(at(evs, [l], '2026-12-01', { extra: 1 }).queue.map((x) => x.card.step), [2]);
  assert.deepEqual(at(evs, [l], '2026-12-02').queue.map((x) => x.card.step), [2, 3]);
});

test('what is due comes in the order of the poem, one poem after the other, before anything new', () => {
  const a = lesson(poem(GLEICHES)), b = lesson(poem(HERBST, '', 'p/b.md', 'H')), evs = [add(a), add(b)];
  for (const i of [1, 0]) evs.push(...hold(a.cards[i].id, '2026-12-01')); evs.push(...hold(b.cards[0].id, '2026-12-01'));
  const q = at(evs, [b, a], '2027-06-01').queue;
  assert.deepEqual(q.map((x) => [x.lesson.title, x.card.step, x.bucket]), [['T', 0, 'due'], ['T', 1, 'due'], ['H', 0, 'due'], ['T', 2, 'new'], ['H', 1, 'new']]);
  assert.deepEqual(at(evs, [b, a], '2027-06-01', { only: 'p/b.md' }).queue.map((x) => x.lesson.title), ['H', 'H', 'H']);
});

test('a sentence in its steps comes back within the learn-ahead, else it is named for later', () => {
  const l = lesson(poem(GLEICHES)), evs = [add(l), rate(l.cards[0].id, 1, '2026-12-01T11:55:00')];
  assert.equal(at(evs, [l], '2026-12-01').queue[0].bucket, 'learning');
  const w = poemsToday(replayPoems(evs), [l], S, '2026-12-01', '2026-12-01T11:55:00', 0);
  assert.equal(w.queue.some((x) => x.bucket === 'learning'), false); assert.equal(w.later.length, 1);
});

test('a line is asked by its occasion only once it is known, and today’s phrases once the whole poem is', () => {
  const l = lesson(poem(GLEICHES, MORE)), lines = l.cards.filter((c) => c.kind === 'line'), evs = [add(l)], kinds = (d: string) => at(evs, [l], d).queue.filter((x) => x.card.kind !== 'line').map((x) => x.card.cue);
  assert.deepEqual(kinds('2026-12-01'), []);
  evs.push(...hold(lines[0].id, '2026-12-01'), ...hold(lines[1].id, '2026-12-01'));
  assert.deepEqual(kinds('2026-12-02'), ['when the wind drops']);
  evs.push(...hold(lines[2].id, '2026-12-02'), ...hold(lines[3].id, '2026-12-02'));
  assert.deepEqual(kinds('2026-12-03'), ['at the end of a long day', 'when the wind drops']);
  const [a, b] = l.cards.filter((c) => c.kind === 'quote'); evs.push(...hold(a.id, '2026-12-03'), ...hold(b.id, '2026-12-03'));
  assert.deepEqual(kinds('2026-12-04'), ['Get some rest']);
});

test('stopped, a poem is not asked and keeps its history; taken up again it goes on', () => {
  const l = lesson(poem(GLEICHES)), id = l.cards[0].id, evs = [add(l), ...hold(id, '2026-12-01'), ev('poem.aside', { reason: 'mine', cards: l.cards.map(factCard) })];
  assert.deepEqual(at(evs, [l], '2027-06-01').queue, []);
  evs.push(ev('poem.returned', { cards: l.cards.map((c) => c.id) }));
  assert.equal(at(evs, [l], '2027-06-01').queue[0].bucket, 'due');
});

test('how far you are: known, met and all', () => {
  const l = lesson(poem(GLEICHES, MORE)), evs = [add(l), ...hold(l.cards[0].id, '2026-12-01'), rate(l.cards[1].id, 1, '2026-12-01T10:00:00')];
  assert.deepEqual(progressOf(replayPoems(evs), l, S), { on: true, all: 4, met: 2, known: 1 });
  assert.equal(progressOf(replayPoems([]), l, S).on, false);
});

test('an undone rating is gone', () => {
  const l = lesson(poem(GLEICHES)), r = rate(l.cards[0].id, 4, '2026-12-01T10:00:00');
  assert.deepEqual(at([add(l), r, ev('poem.undone', { events: [r.id] })], [l], '2026-12-01').queue.map((x) => x.card.step), [0, 1]);
});

test('facts and poems do not read each other’s events', () => {
  const l = lesson(poem(GLEICHES)), f = { ...add(l), type: 'fact.added' } as SrsEvent;
  assert.deepEqual(replayPoems([f]).facts, {});
});

test('history: a note moved, renamed or copied, punctuation corrected, a line added or deleted elsewhere: nothing to follow', () => {
  const l = lesson(poem(GLEICHES)), st = replayPoems([add(l), ...hold(l.cards[0].id, '2026-12-01')]), known = (p: Poem) => cardsOf(p).filter((c) => st.reviews[st.keys[c.id]]).length;
  for (const p of [poem(GLEICHES, '', 'other/place.md', 'New title'), poem(GLEICHES.replace('Ruh’,', 'Ruh,')), poem(GLEICHES.replace('Die Vögelein schweigen im Walde.\n', '')), poem(`Vorher.\n${GLEICHES}`)]) {
    assert.equal(known(p), 1); assert.deepEqual(followPoems(st, [lesson(p)], new Set([p.path])).filter((m) => m.fact === l.cards[0].id), []);
  }
});

test('history: a word corrected in a sentence, or the sentence cut in two, takes its history along', () => {
  const l = lesson(poem(GLEICHES)), base = [add(l), ...l.cards.flatMap((c) => hold(c.id, '2026-12-01'))];
  for (const [change, step] of [[GLEICHES.replace('Vögelein', 'Vöglein'), 2], [GLEICHES.replace('Ueber', 'Über'), 0], [GLEICHES.replace('Warte nur, balde', 'Warte nur, balde.'), 3]] as const) {
    const p = lesson(poem(change)), moves = followPoems(replayPoems(base), [p], new Set(['p/a.md']));
    assert.equal(moves.length, 1); assert.equal(moves[0].fact, l.cards[step].id);
    const st = replayPoems([...base, ev('poem.moved', { to: moves[0].to, how: 'edited' }, undefined, { kind: 'poem', id: moves[0].fact } as SrsEvent['unit'])]);
    assert.equal(st.reviews[st.keys[p.cards[step].id]].length, 1);
  }
});

test('history: the note away (not synced, or moved out) changes nothing; it is there when the note is back', () => {
  const l = lesson(poem(GLEICHES)), evs = [add(l), ...hold(l.cards[0].id, '2026-12-01')], other = lesson(poem(HERBST, '', 'p/b.md'));
  assert.deepEqual(followPoems(replayPoems(evs), [other], new Set(['p/b.md'])), []);
  assert.deepEqual(at(evs, [], '2027-06-01').queue, []); assert.equal(at(evs, [l], '2027-06-01').queue[0].bucket, 'due');
});

test('when you would say a line goes into the note under its heading, once, and is read back', () => {
  const note = `---\ncards: poem\n---\n${HERBST}\n\n## Today\n- a: b\n`, line = 'Und sieh dir andre an: es ist in allen.';
  const once = setWhen(note, line, 'when someone thinks\nthey are the only one');
  assert.equal(once, `${note.trimEnd()}\n\n## When to say it\n- ${line}: when someone thinks they are the only one\n`);
  const twice = setWhen(once, 'Wir alle fallen.', 'in autumn');
  assert.ok(twice.endsWith('the only one\n- Wir alle fallen.: in autumn\n'));
  assert.deepEqual(cardsOf(parsePoem('p/a.md', { language: 'de' }, twice)!).filter((c) => c.kind === 'quote').map((c) => c.cue), ['when someone thinks they are the only one', 'in autumn']);
  assert.throws(() => setWhen(once, line, ' '));
});
