// Newest first: which cards never answered come first. Only their order may change, never what is due, how many come or what is logged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../src/core/engine.ts';
import { SrsFiles } from '../src/core/files.ts';
import { DEFAULT_FACTS, factCard, factSettingsOf, factsToday, followFacts, gather, replayFacts, type FactSettings } from '../src/core/facts.ts';
import type { SrsEvent } from '../src/core/log.ts';
import { parseNote } from '../src/core/notecards.ts';
import { DEFAULT_SCHEDULER } from '../src/core/schedule.ts';
import { GENERAL_SUBJECTS } from '../src/core/subjects.ts';
import { MemStore } from './stores.ts';

// ---- canvases: the day you signed it off ----------------------------------------------------------------------------------

const KEY = 'scheduler.newestFirst', H = 'year 4/haematology', R = 'year 4/renal';
const [A, B, C, D] = ['a', 'b', 'c', 'd'].map((x) => `${H}/${x}.canvas`);
type J = Record<string, unknown>;
const cv = (text: string, extra: J = {}): J => ({ nodes: [{ id: 'n', type: 'text', text, x: 0, y: 0, width: 300, height: 100 }], edges: [], ...extra });
const TEXT: Record<string, string> = { [A]: 'Iron deficiency gives small pale cells', [B]: 'Hepcidin blocks ferroportin on the enterocyte', [C]: 'Warfarin lowers the factors that need vitamin K', [D]: 'Hodgkin lymphoma spreads from node to neighbouring node' };

/** A is signed off on day 1, B and then C on day 2, D on day 4. */
async function canvases() {
  let now = Date.UTC(2026, 11, 20, 8), n = 0;
  const store = new MemStore(), disk = new Map(Object.entries(TEXT).map(([p, t]) => [p, cv(t)]));
  const mk = () => new Engine({ files: new SrsFiles(store, '.srs', 'mac'), scope: { haem: [], path: [], epi: [] }, subjects: { ...GENERAL_SUBJECTS, root: 'year 4' }, now: () => now, offset: () => 120, newCid: () => `c_${++n}` });
  const w = {
    eng: mk(), disk, wait: (days: number) => { now += days * 86_400_000; },
    open: () => w.eng.open([...disk].map(([path, json]) => ({ path, json }))),
    sign: async (p: string) => { await w.eng.markReviewed(p); now += 60_000; },
    put: async (p: string, j: J, here = false) => { disk.set(p, j); await w.eng.canvasChanged(p, j, here); },
    rename: async (a: string, b: string) => { disk.set(b, disk.get(a)!); disk.delete(a); await w.eng.renamed(a, b); },
    restart: async (change: () => void = () => {}) => { change(); now += 60_000; w.eng = mk(); await w.open(); },
    order: () => w.eng.learnQueue().queue.map((e) => e.path),
    newest: (on = true) => w.eng.setSetting(KEY, on),
  };
  await w.open();
  await w.sign(A); w.wait(1); await w.sign(B); await w.sign(C); w.wait(2); await w.sign(D);
  return w;
}

test('canvases: off unless you turn it on, and then the order is that of your sign-offs, as before', async () => {
  const w = await canvases();
  assert.equal(DEFAULT_SCHEDULER.newestFirst, false);
  assert.deepEqual(w.order(), [A, B, C, D]);
  await w.newest(); await w.newest(false);
  assert.deepEqual(w.order(), [A, B, C, D], 'off again: as it was');
});

test('canvases: the latest day of sign-off first; those of one day stay in the order you read them', async () => {
  const w = await canvases(); await w.newest();
  assert.deepEqual(w.order(), [D, B, C, A]);
});

test('canvases: an old one edited, by you or by Claude, and signed off again does not look new', async () => {
  const w = await canvases(); await w.newest();
  await w.put(A, cv('Iron deficiency gives small pale cells, low ferritin and a raised transferrin'), true);
  assert.deepEqual(w.order(), [D, B, C, A]);
  await w.put(A, cv('Rewritten by Claude with wholly different words about anaemia', { claude_write: { id: 'w1', at: 'x' } }));
  await w.sign(A);
  assert.deepEqual(w.order(), [D, B, C, A]);
  await w.eng.unsign(A); await w.sign(A);
  assert.deepEqual(w.order(), [D, B, C, A], 'a sign-off taken back and given again');
});

test('canvases: renamed or moved, in Obsidian or outside it, and rebuilt from the log: the same place', async () => {
  const w = await canvases(); await w.newest();
  await w.rename(A, `${R}/iron.canvas`);
  assert.deepEqual(w.order(), [D, B, C, `${R}/iron.canvas`]);
  await w.restart(() => { w.disk.set(`${R}/hepcidin.canvas`, w.disk.get(B)!); w.disk.delete(B); });
  assert.deepEqual(w.order(), [D, `${R}/hepcidin.canvas`, C, `${R}/iron.canvas`]);
});

test('canvases: New a day takes the newest, and what is due or being learnt is untouched', async () => {
  const w = await canvases();
  await w.eng.rate(A, 'easy', 1000); await w.eng.rate(B, 'again', 1000); w.wait(30);
  const rest = () => { const q = w.eng.learnQueue(); return { q: q.queue.filter((e) => e.bucket !== 'new'), later: q.later, over: q.over, carried: q.carried, counts: q.counts, items: [...w.eng.schedule.items] }; };
  await w.eng.setSetting('scheduler.newPerDay', 1);
  const before = rest(); assert.deepEqual(w.order().at(-1), C);
  await w.newest();
  assert.deepEqual(rest(), before); assert.deepEqual(w.order().at(-1), D);
});

test('canvases: a study plan says which come, the setting only in what order', async () => {
  const w = await canvases(); await w.newest();
  await w.rename(D, `${R}/d.canvas`);
  await w.eng.savePlan({ name: 'Blood', subjects: w.eng.subjectsOf(A), tags: [], deadline: null, minutes: 60 });
  assert.deepEqual(w.order(), [B, C, A]);
});

test('a value in the log that is no yes or no leaves it off', async () => {
  const w = await canvases(); await w.eng.setSetting(KEY, 'later');
  assert.equal(w.eng.settings.scheduler.newestFirst, false); assert.deepEqual(w.order(), [A, B, C, D]);
});

// ---- facts: the day you added it, then the `created` of its note ------------------------------------------------------------

type Note = { lines: string[]; created?: unknown; tag?: string };
/** One question per line; `lib/a.md` and so on, each with a tag of its own unless told otherwise. */
function facts(first: Record<string, Note>) {
  let notes = { ...first }, n = 0;
  const events: SrsEvent[] = [];
  const log = (day: string, type: string, data: Record<string, unknown>, unit: SrsEvent['unit'] = null) => { events.push({ v: 1, id: String(++n).padStart(26, '0'), ts: `${day}T09:00:00+02:00`, dev: 't', type, unit, data }); };
  const cards = () => gather(Object.entries(notes).flatMap(([p, x]) => parseNote(p, x.lines.map((q) => `${q} :: answer to ${q} #flashcard`).join('\n'), { tags: [x.tag ?? 'one'], ...('created' in x ? { created: x.created } : {}) }).cards));
  const st = () => replayFacts(events);
  const w = {
    log, cards, st,
    set: (p: string, x: Note) => { notes = { ...notes, [p]: x }; },
    move: (a: string, b: string) => { const { [a]: x, ...rest } = notes; notes = { ...rest, [b]: x }; },
    add: (day: string, ...qs: string[]) => log(day, 'fact.added', { cards: [...cards().byId.values()].filter((c) => !qs.length || qs.includes(c.front)).map(factCard) }),
    follow: (day: string) => { const m = followFacts(st(), cards(), new Set(Object.keys(notes)), (p) => p in notes); for (const x of m) log(day, 'fact.moved', { to: x.to, how: 'edited' }, { kind: 'fact', id: x.fact }); return m.length; },
    today: (s: Partial<FactSettings> = {}, day = '2027-01-10') => factsToday(st(), cards(), { ...DEFAULT_FACTS, newestFirst: true, ...s }, day, `${day}T12:00:00Z`),
    order: (s: Partial<FactSettings> = {}, day?: string) => w.today(s, day).queue.map((x) => x.card.front),
  };
  return w;
}
const DAY = '2027-01-02', NEXT = '2027-01-05';

test('facts: off unless you turn it on, and then the decks take turns, as before', () => {
  const w = facts({ 'lib/a.md': { lines: ['a one', 'a two'], created: '2024-01-01' }, 'lib/b.md': { lines: ['b one'], created: '2026-12-01', tag: 'two' } });
  w.add(DAY);
  assert.equal(factSettingsOf({}).newestFirst, false); assert.equal(factSettingsOf({ newestFirst: 'x' }).newestFirst, false);
  assert.deepEqual(w.order({ newestFirst: false }), ['a one', 'b one', 'a two']);
});

test('facts: the latest day added first; those added together by the date of their note, whatever their deck', () => {
  const w = facts({ 'lib/a.md': { lines: ['a one', 'a two'], created: '2024-01-01' }, 'lib/b.md': { lines: ['b one', 'b two'], created: '2026-12-01', tag: 'two' } });
  w.add(DAY);
  assert.deepEqual(w.order(), ['b one', 'b two', 'a one', 'a two']);
  w.set('lib/a.md', { lines: ['a one', 'a two', 'a three'], created: '2024-01-01' }); w.add(NEXT, 'a three');
  assert.deepEqual(w.order(), ['a three', 'b one', 'b two', 'a one', 'a two'], 'a new question in an old note is new');
});

test('facts: with the same dates the order is the one without the setting, every time', () => {
  const w = facts({ 'lib/a.md': { lines: ['a one', 'a two'], created: '2026-01-01' }, 'lib/b.md': { lines: ['b one'], created: '2026-01-01', tag: 'two' } });
  w.add(DAY);
  assert.deepEqual(w.order(), ['a one', 'b one', 'a two']); assert.deepEqual(w.order(), w.order({ newestFirst: false }));
});

test('facts: a note with no date, or none that can be true, comes after the dated ones added that day', () => {
  for (const created of [undefined, '', null, 'last week', '2026-02-30', '2062-01-01', ['2026-12-31', '2020-01-01'], 20261231]) {
    const w = facts({ 'lib/a.md': { lines: ['a one'], created }, 'lib/b.md': { lines: ['b one'], created: '2020-01-01' } });
    w.add(DAY);
    assert.deepEqual(w.order(), ['b one', 'a one'], JSON.stringify(created));
  }
  const w = facts({ 'lib/a.md': { lines: ['a one'] }, 'lib/b.md': { lines: ['b one'], created: '2026-12-01' } });
  w.add(DAY, 'b one'); w.add(NEXT, 'a one');
  assert.deepEqual(w.order(), ['a one', 'b one'], 'the day it was added counts first');
});

test('facts: a date with a time, or as a link to a daily note, is read', () => {
  for (const created of ['2026-12-01T10:30', '2026-12-01 10:30', '[[2026-12-01]]', ['2026-12-01']]) {
    const w = facts({ 'lib/a.md': { lines: ['a one'], created: '2026-11-01' }, 'lib/b.md': { lines: ['b one'], created } });
    w.add(DAY);
    assert.deepEqual(w.order(), ['b one', 'a one'], JSON.stringify(created));
  }
});

test('facts: an old question reworded, its note renamed, or copied into a newer note, does not look new', () => {
  const w = facts({ 'lib/a.md': { lines: ['what raises the renin of a kidney'], created: '2024-01-01' }, 'lib/b.md': { lines: ['b one'], created: '2026-12-01' } });
  w.add(DAY);
  w.set('lib/a.md', { lines: ['what raises the renin of the kidney'], created: '2024-01-01' });
  assert.equal(w.follow(NEXT), 1);
  assert.deepEqual(w.order(), ['b one', 'what raises the renin of the kidney']);
  w.move('lib/a.md', 'lib/z.md');
  assert.deepEqual(w.order(), ['b one', 'what raises the renin of the kidney']);
  w.set('lib/0.md', { lines: ['what raises the renin of the kidney'], created: '2027-01-01' });
  assert.deepEqual(w.order(), ['b one', 'what raises the renin of the kidney'], 'the earliest note counts');
});

test('facts: as many a day as before, and what is due keeps its order', () => {
  const w = facts({ 'lib/a.md': { lines: ['a one', 'a two', 'a three'], created: '2024-01-01' }, 'lib/b.md': { lines: ['b one', 'b two'], created: '2026-12-01' } });
  w.add(DAY);
  const key = (q: string) => w.st().keys[[...w.cards().byId.values()].find((c) => c.front === q)!.id];
  for (const q of ['a two', 'a one']) w.log(DAY, 'fact.review', { card: key(q), rating: 4, ms: 1, predicted: null });
  const late = '2027-03-01', on = w.today({ newPerDay: 1 }, late), off = w.today({ newPerDay: 1, newestFirst: false }, late);
  assert.deepEqual(on.queue.map((x) => [x.card.front, x.bucket]).at(-1), ['b one', 'new']);
  assert.deepEqual(on.queue.filter((x) => x.bucket !== 'new'), off.queue.filter((x) => x.bucket !== 'new')); assert.equal(on.counts.due, 2);
  assert.deepEqual({ ...on, queue: 0 }, { ...off, queue: 0 });
});
