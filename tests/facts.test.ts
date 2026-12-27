// Facts: flashcards in notes, scheduled. What matters most to you: an edit of a note must not lose a history.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNote, type NoteCard } from '../src/core/notecards.ts';
import { oneLine, DEFAULT_FACTS, deckOf, decksBy, extendFacts, factCard, factSettingsOf, factsForecast, factsToday, followFacts, gather, lostFacts, replayFacts, standing, suggestionsOf, type FactSettings } from '../src/core/facts.ts';
import type { SrsEvent } from '../src/core/log.ts';

const DAY = '2026-12-26';
const note = (lines: string[], tags = 'medicine') => ({ text: `---\ntags: [${tags}]\n---\n${lines.join('\n')}\n`, tags: tags.split(', ') });

/** A vault of notes and a log. `look` is what the plugin does after any change: read, follow edited questions, log. */
function world(first: Record<string, { text: string; tags: string[] }>) {
  let notes = { ...first }, n = 0, clock = Date.parse(`${DAY}T08:00:00Z`);
  const events: SrsEvent[] = [];
  const log = (type: string, data: Record<string, unknown>, unit: SrsEvent['unit'] = null) => { events.push({ v: 1, id: String(++n).padStart(26, '0'), ts: new Date(clock += 1000).toISOString().slice(0, 19) + 'Z', dev: 't', type, unit, data }); return events.at(-1)!.id; };
  const cards = () => gather(Object.entries(notes).flatMap(([p, x]) => parseNote(p, x.text, { tags: x.tags }).cards));
  const st = () => replayFacts(events);
  const find = (q: string): NoteCard => { const c = [...cards().byId.values()].find((x) => x.front === q); if (!c) throw new Error(`no card ${q}`); return c; };
  return {
    events, log, cards, st, find,
    look() { const moves = followFacts(st(), cards(), new Set(Object.keys(notes)), (p) => p in notes); for (const m of moves) log('fact.moved', { to: m.to, how: 'edited' }, { kind: 'fact', id: m.fact }); return moves; },
    add(...qs: string[]) { log('fact.added', { cards: (qs.length ? qs.map(find) : [...cards().byId.values()]).map(factCard) }); },
    rate(q: string, rating: number, day?: string) { if (day) clock = Date.parse(`${day}T09:00:00Z`); const s = st(); return log('fact.review', { card: s.keys[find(q).id], rating, ms: 1000, predicted: null }); },
    reviews(q: string) { const s = st(); return s.reviews[s.keys[find(q).id]]?.length ?? 0; },
    set(p: string, lines: string[], tags = 'medicine') { notes = { ...notes, [p]: note(lines, tags) }; },
    move(a: string, b: string) { const { [a]: x, ...rest } = notes; notes = { ...rest, [b]: x }; },
    remove(p: string) { const { [p]: _, ...rest } = notes; notes = rest; },
    today: (s: Partial<FactSettings> = {}, day = DAY, at = `${day}T12:00:00Z`) => factsToday(st(), cards(), { ...DEFAULT_FACTS, ...s }, day, at),
  };
}
const IQR = 'What is the width of the IQR in a normal distribution?', SD = 'What share lies within one SD of the mean?';
const kidney = () => { const w = world({ 'lib/kidney.md': note(['What raises renin? :: Low perfusion #flashcard', 'What does ANP do? :: Lowers sodium #flashcard']), 'lib/stats.md': note([`${IQR} :: 1.35 SD #flashcard`, `${SD} :: 68 percent #flashcard`], 'statistics') }); w.add(); return w; };

// ---- a history survives what you do to your notes ----------------------------------------------------------------------

test('a note renamed, moved to another folder or a line moved to another note: the same card', () => {
  const w = kidney(); w.rate('What raises renin?', 3);
  w.move('lib/kidney.md', 'year 4/renal/renin.md'); assert.deepEqual(w.look(), []); assert.equal(w.reviews('What raises renin?'), 1);
  w.set('year 4/renal/renin.md', ['What does ANP do? :: Lowers sodium #flashcard']); w.set('new.md', ['- What raises **renin**? :: Low perfusion #flashcard']);
  assert.deepEqual(w.look(), []); assert.equal(w.reviews('What raises **renin**?'), 1, 'bold and a bullet are not another question');
});

test('an answer corrected, lines added and reordered: the same card', () => {
  const w = kidney(); w.rate(IQR, 3); w.rate(SD, 1);
  w.set('lib/stats.md', ['What is a mode? :: The peak #flashcard', `${SD} :: 68.27 percent #flashcard`, 'text', `${IQR} :: 1.349 SD #flashcard`]);
  assert.deepEqual(w.look(), []); assert.equal(w.reviews(IQR), 1); assert.equal(w.reviews(SD), 1);
  assert.equal(standing(w.st(), w.find('What is a mode?'), DEFAULT_FACTS, DAY).is, 'found', 'a new line waits to be added');
});

test('a question reworded keeps its history, again and again, and back', () => {
  const w = kidney(); w.rate(IQR, 3);
  for (const q of ['What is the width of the interquartile range in a normal distribution?', 'How wide is the interquartile range in a normal distribution?', IQR]) {
    w.set('lib/stats.md', [`${q} :: 1.35 SD #flashcard`, `${SD} :: 68 percent #flashcard`]);
    assert.equal(w.look().length, 1, q); assert.equal(w.reviews(q), 1, q); assert.deepEqual(w.look(), [], 'logged once');
  }
  assert.equal(Object.keys(w.st().facts).length, 4);
});

test('one line made into a card both ways, or into a question with the answer below: the same card', () => {
  const w = kidney(); w.rate('What does ANP do?', 4);
  w.set('lib/kidney.md', ['What raises renin? :: Low perfusion #flashcard', 'What does ANP do? ::: Lowers sodium #flashcard']);
  assert.equal(w.look().length, 1); assert.equal(w.reviews('What does ANP do?'), 1); assert.equal(w.reviews('Lowers sodium'), 0);
  w.set('lib/kidney.md', ['What raises renin? :: Low perfusion #flashcard', 'What does ANP do? #flashcard', 'Lowers sodium']);
  w.look(); assert.equal(w.reviews('What does ANP do?'), 1);
});

test('two questions reworded at once are told apart; when they cannot be, nobody takes a history that is not theirs', () => {
  const w = kidney(); w.rate(IQR, 3); w.rate(SD, 1); w.rate(SD, 1);
  w.set('lib/stats.md', ['What share lies within one standard deviation of the mean? :: 68 percent #flashcard', 'What is the width of the IQR in a normal curve? :: 1.35 SD #flashcard']);
  assert.equal(w.look().length, 2); assert.equal(w.reviews('What share lies within one standard deviation of the mean?'), 2); assert.equal(w.reviews('What is the width of the IQR in a normal curve?'), 1);
  const u = world({ 'a.md': note(['Mean of A? :: one #flashcard']) }); u.add(); u.rate('Mean of A?', 3);
  u.set('a.md', ['Mean of B? :: two #flashcard', 'Mean of C? :: three #flashcard']);
  assert.deepEqual(u.look(), []); assert.equal(lostFacts(u.st(), u.cards()).length, 1, 'kept, and shown as no longer in the notes');
});

test('a card deleted is not asked; its history goes to no other and is there when the line is back', () => {
  const w = kidney(); w.rate('What raises renin?', 3);
  w.set('lib/kidney.md', ['What does ANP do? :: Lowers sodium #flashcard', 'Where is erythropoietin made? :: In the kidney #flashcard']);
  assert.deepEqual(w.look(), []); assert.equal(w.reviews('Where is erythropoietin made?'), 0); assert.equal(w.today().queue.some((x) => x.fact === Object.keys(w.st().reviews)[0]), false);
  w.set('lib/kidney.md', ['What does ANP do? :: Lowers sodium #flashcard', 'What raises renin? :: Low perfusion #flashcard']);
  assert.equal(w.reviews('What raises renin?'), 1);
});

test('a line copied into another note is one card, asked once; either copy may go', () => {
  const w = kidney(); w.set('copy.md', ['What raises renin? :: Low perfusion #flashcard']); w.rate('What raises renin?', 3);
  assert.equal(w.cards().places.get(w.find('What raises renin?').id)!.length, 2); assert.equal(w.today().unmet, 3);
  w.remove('lib/kidney.md'); assert.deepEqual(w.look(), []); assert.equal(w.reviews('What raises renin?'), 1);
});

test('a note not read (left out by the settings, not yet synced) is not taken for an edited one', () => {
  const w = kidney(); w.rate(IQR, 3); w.set('other.md', ['What is the width of the IQR in a normal distribution curve? :: 1.35 SD #flashcard']);
  const cards = gather([...w.cards().byId.values()].filter((c) => c.path !== 'lib/stats.md'));
  assert.deepEqual(followFacts(w.st(), cards, new Set(['other.md']), () => true), []);
  assert.equal(followFacts(w.st(), cards, new Set(['other.md']), () => false).length, 1, 'gone for good: it was moved and reworded');
});

test('a table column or a gap is part of what is asked: another one never takes the history', () => {
  const table = (col: string) => ({ text: `---\ncards: table\n---\n| de | ${col} |\n| --- | --- |\n| Hund | x${col} |\n`, fm: { cards: 'table', ask: 'de', answer: col } });
  const a = table('en'), b = table('el'), was = parseNote('t.md', a.text, a.fm).cards, now = parseNote('t.md', b.text, b.fm).cards;
  assert.equal(was.length + now.length, 2);
  const st = replayFacts([{ v: 1, id: '1', ts: `${DAY}T08:00:00Z`, dev: 't', type: 'fact.added', unit: null, data: { cards: was.map(factCard) } }]);
  assert.deepEqual(followFacts(st, gather(now), new Set(['t.md'])), []);
});

test('the id of a reworded question, used again by a new one: two cards, two histories', () => {
  const w = kidney(); w.rate(IQR, 3);
  w.set('lib/stats.md', ['What is the width of the IQR in a Gaussian distribution? :: 1.35 SD #flashcard', `${SD} :: 68 percent #flashcard`]); w.look();
  w.set('lib/stats.md', ['What is the width of the IQR in a Gaussian distribution? :: 1.35 SD #flashcard', `${IQR} :: about 1.35 #flashcard`, `${SD} :: 68 percent #flashcard`]); w.look(); w.add(IQR);
  assert.equal(w.reviews(IQR), 0); assert.equal(w.reviews('What is the width of the IQR in a Gaussian distribution?'), 1);
  w.rate(IQR, 1); assert.equal(w.reviews(IQR), 1); assert.equal(w.reviews('What is the width of the IQR in a Gaussian distribution?'), 1);
});

// ---- the log -----------------------------------------------------------------------------------------------------------

test('folding on is the same as folding again; an undo is folded again', () => {
  const w = kidney(); w.rate(IQR, 3); w.set('lib/stats.md', ['What is the width of the IQR in a normal curve? :: 1.35 SD #flashcard', `${SD} :: 68 percent #flashcard`]); w.look();
  w.log('fact.aside', { cards: [{ ...factCard(w.find(SD)), note: 'why' }], reason: 'check' }); w.log('flag', { color: 'red' }, { kind: 'fact', id: 'x' }); w.log('flag', { color: 'red' }, { kind: 'card', id: 'y' });
  const st = replayFacts(w.events.slice(0, 2)); assert.equal(extendFacts(st, w.events.slice(2)), true); assert.deepEqual(st, w.st()); assert.deepEqual(st.flags, { x: 'red' });
  const id = w.rate('What raises renin?', 3), before = w.st(), undo = { ...w.events.at(-1)!, id: '9', type: 'fact.undone', data: { events: [id] } };
  assert.equal(extendFacts(before, [undo]), false); assert.equal(replayFacts([...w.events, undo]).reviews[w.find('What raises renin?').id], undefined);
});

test('set aside is not asked and can be brought back with its history; a damaged event changes nothing', () => {
  const w = kidney(); w.rate(IQR, 3); const id = w.st().keys[w.find(IQR).id];
  w.log('fact.aside', { cards: [factCard(w.find(IQR))], reason: 'basic' });
  assert.equal(standing(w.st(), w.find(IQR), DEFAULT_FACTS, DAY).is, 'aside'); assert.equal(w.today().later.length, 0);
  w.log('fact.returned', { cards: [id] }); assert.equal(w.reviews(IQR), 1); assert.equal(w.today().queue.some((x) => x.fact === id), true);
  const st = w.st();
  for (const data of [{}, { cards: 'x' }, { cards: [null, 1, { id: 'a' }] }, { card: id, rating: 9 }, { to: { id: 'z' } }]) for (const t of ['fact.added', 'fact.aside', 'fact.returned', 'fact.review', 'fact.moved']) w.log(t, data, { kind: 'fact', id });
  assert.deepEqual(w.st(), st);
});

// ---- today -------------------------------------------------------------------------------------------------------------

test('new ones a day, a deck at a time in turn; the first answer starts the steps; what is found is not asked', () => {
  const lines = (k: string) => Array.from({ length: 8 }, (_, i) => `${k} question ${'abcdefgh'[i].repeat(5)} :: ${i} #flashcard`);
  const w = world({ 'lib/a.md': note(lines('Renal')), 'lib/b.md': note(lines('Stats'), 'statistics') });
  assert.equal(w.today().queue.length, 0); w.add();
  const t = w.today({ newPerDay: 4 }); assert.deepEqual(t.queue.map((x) => x.deck), ['medicine', 'statistics', 'medicine', 'statistics']); assert.equal(t.newTomorrow, 4); assert.equal(t.unmet, 16);
  w.rate(t.queue[0].card.front, 3); const u = w.today({ newPerDay: 4 }, DAY, `${DAY}T08:01:00Z`);
  assert.deepEqual(u.counts, { new: 3, learning: 1, due: 0 }); assert.equal(w.today({ newPerDay: 4, off: ['statistics'] }).queue.every((x) => x.deck === 'medicine'), true);
});

test('the daily minutes hold back due cards, answered ones count, and Keep going starts them again', () => {
  const w = world({ 'a.md': note(Array.from({ length: 9 }, (_, i) => `Question ${'abcdefghi'[i].repeat(6)} :: ${i} #flashcard`)) }); w.add();
  const qs = [...w.cards().byId.values()].map((c) => c.front); for (const q of qs) w.rate(q, 4, '2026-12-01');
  const s = { dailyMinutes: 1, secondsPerCard: 15 }, t = w.today(s); assert.equal(t.counts.due, 4); assert.equal(t.over, 5);
  for (const x of t.queue) w.rate(x.card.front, 3, DAY); const u = w.today(s); assert.equal(u.counts.due, 0); assert.equal(u.over, 5);
  assert.equal(factsToday(w.st(), w.cards(), { ...DEFAULT_FACTS, ...s }, DAY, `${DAY}T12:00:00Z`, 20, undefined, `${DAY}T11:00:00Z`).counts.due, 4);
  const fc = factsForecast(w.st(), w.cards(), { ...DEFAULT_FACTS, ...s }, DAY, 3); assert.equal(fc[0], 4); assert.equal(fc[1], 1);
});

test('both ways of one line come a day apart', () => {
  const w = world({ 'a.md': note(['aorta ::: main artery #flashcard']) }); w.add();
  assert.equal(w.today().queue.length, 1); w.rate(w.today().queue[0].card.front, 4); assert.equal(w.today().queue.length, 0);
  assert.equal(w.today({}, '2026-12-27').counts.new, 1);
});

test('decks: folders, unless one folder holds most cards and the notes have tags', () => {
  const w = kidney(), all = [...w.cards().byId.values()]; assert.equal(decksBy(all, { decks: 'auto' }), 'tags'); assert.equal(decksBy(all, { decks: 'folders' }), 'folders');
  assert.deepEqual(new Set(all.map((c) => deckOf(c, 'tags'))), new Set(['medicine', 'statistics'])); assert.equal(deckOf(all[0], 'folders'), 'lib');
  const v = world({ 'a/x.md': note(['p :: q #flashcard']), 'b/y.md': note(['r :: s #flashcard']) }); assert.equal(decksBy(v.cards().byId.values(), { decks: 'auto' }), 'folders');
});

test('damaged settings and a damaged proposal fall back; a proposal is only read', () => {
  assert.deepEqual(factSettingsOf({ newPerDay: 'x', dailyMinutes: 0, off: [1, 'a'], decks: 'z', fsrs: 3, auto: 'yes' }), { ...DEFAULT_FACTS, off: ['a'] }); assert.deepEqual(factSettingsOf(null), { ...DEFAULT_FACTS });
  assert.deepEqual(suggestionsOf('{'), []); assert.deepEqual(suggestionsOf('{"aside":[{"id":"a","reason":"basic"},{"id":"b","reason":"check","note":"Q3"},{"x":1},null]}'), [{ id: 'a', reason: 'basic' }, { id: 'b', reason: 'check', note: 'Q3' }]);
});

test('a card in a list reads as plain text, maths too', () => {
  assert.equal(oneLine('IQR scale factor $\\lambda_h$'), 'IQR scale factor λₕ');
  assert.equal(oneLine('Expected value of $\\chi^2_d$'), 'Expected value of χ²_d');
  assert.equal(oneLine('$\\hat{b} = \\text{Cov}(X,Y)/\\text{Var}(X)$, **so** `x`'), 'b = Cov(X,Y)/Var(X), so x');
  assert.equal(oneLine('$\\frac{\\alpha}{\\beta}$ of [[lens|the lens]] ![[a.png]]'), 'α/β of the lens picture');
  assert.equal(oneLine('costs $5 and $6'), 'costs $5 and $6');
});
