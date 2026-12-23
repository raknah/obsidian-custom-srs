// Learn, drills, flags and browser marks: sign-off makes a New card at once; one queue gives
// New, Learning and Due; a drill counts due cards and keeps the rest as practice; flags, tags and notes live in the log.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../src/core/engine.ts';
import { SrsFiles } from '../src/core/files.ts';
import { MemStore } from './stores.ts';

const DIR = '.srs';
const SCOPE = { haem: ['parent'], path: [], epi: [] };
const P = 'year 4/haematology/parent.canvas';
const A1 = 'year 4/haematology/individual/a1.canvas';
const t = (id: string, text: string, x = 0) => ({ id, type: 'text', text, x, y: 0, width: 300, height: 100 });
const cv = (nodes: object[]) => ({ nodes, edges: [] });

async function setup() {
  let now = Date.UTC(2026, 11, 22, 8); let n = 0;
  const eng = new Engine({ files: new SrsFiles(new MemStore(), DIR, 'mac'), scope: SCOPE, now: () => now, offset: () => 120, newCid: () => `c_${++n}` });
  await eng.open([
    { path: P, json: cv([t('p1', '## Parent\nsee [[a1.canvas|A1]]')]) },
    { path: A1, json: cv([t('n1', '## One\nclaim one'), t('n2', 'claim two', 400)]) },
  ]);
  return { eng, later: (h: number) => { now += h * 3_600_000; } };
}

test('sign-off makes a New card; Again puts it in its 10-minute step, Good graduates it to days; the buttons show the gaps', async () => {
  const { eng, later } = await setup();
  await eng.markReviewed(A1);
  let q = eng.learnQueue();
  assert.deepEqual(q.counts, { new: 1, learning: 0, due: 0 });
  assert.deepEqual(q.queue.map((e) => [e.path, e.bucket]), [[A1, 'new']]);
  const gaps = eng.previewGaps(A1);
  assert.equal(gaps.again, 10);
  assert.ok(gaps.good >= 1440, JSON.stringify(gaps));
  await eng.rate(A1, 'again', 30_000, ['n1']);
  q = eng.learnQueue();
  assert.deepEqual(q.counts, { new: 0, learning: 1, due: 0 }, 'due in 10 minutes, inside the 20-minute learn-ahead');
  assert.deepEqual(eng.lastMissed(A1), ['n1']);
  later(0.2);
  await eng.rate(A1, 'good', 20_000);
  q = eng.learnQueue();
  assert.deepEqual(q.counts, { new: 0, learning: 0, due: 0 });
  const it = eng.schedule.items.get(eng.canvasOf(A1)!.cid)!;
  assert.equal(it.state, 'review');
  assert.ok(it.due > eng.today());
  assert.equal(it.lapses, 0, 'failing a New canvas is not a lapse');
});

test('New a day, decks and the deck tree', async () => {
  const { eng } = await setup();
  await eng.markReviewed(P);
  await eng.markReviewed(A1);
  assert.equal(eng.learnQueue().counts.new, 2);
  await eng.setSetting('scheduler.newPerDay', 1);
  let q = eng.learnQueue();
  assert.deepEqual([q.counts.new, q.carried], [1, 1]);
  await eng.rate(q.queue[0].path, 'easy', 1000);
  q = eng.learnQueue();
  assert.deepEqual([q.counts.new, q.carried], [0, 1], 'the day\'s one New canvas is used');
  await eng.setSetting('scheduler.newPerDay', 0);
  assert.ok(eng.decksOf(A1).includes('g:parent'));
  assert.equal(eng.inDecks(A1, new Set(['g:parent'])), false);
  assert.equal(eng.inDecks(A1, new Set()), true);
  const subj = eng.decksOf(A1).find((d) => d.startsWith('s:'))!;
  assert.equal(eng.inDecks(A1, new Set([subj])), false);
  assert.equal(eng.learnQueue((p) => eng.inDecks(p, new Set(['g:parent']))).queue.some((e) => e.path === A1), false);
  const tree = eng.deckTree();
  const g = tree.flatMap((n) => n.children).find((c) => c.id === 'g:parent')!;
  assert.ok(g && g.counts.new >= 1, JSON.stringify(tree));
});

test('drill: New, learning and due canvases count; one not yet due is practice (misses kept, schedule untouched, Z undoes it)', async () => {
  const { eng, later } = await setup();
  await eng.markReviewed(A1);
  assert.equal(eng.countsNow(A1), true, 'New counts');
  await eng.rate(A1, 'easy', 1000);
  assert.equal(eng.countsNow(A1), false, 'graduated, due in days');
  later(6);
  const before = eng.forecast(30);
  await eng.drillStarted('is:today', 1);
  await eng.drill(A1, 'again', 30_000, ['n1']);
  assert.deepEqual(eng.lastMissed(A1), ['n1'], 'misses kept for next time');
  assert.deepEqual(eng.forecast(30), before, 'schedule untouched');
  assert.equal(eng.lastReview()?.path, A1, 'Z can undo a drill');
  await eng.undoLastReview();
  assert.deepEqual(eng.lastMissed(A1), []);
  await assert.rejects(() => eng.drill(P, 'good', 1000), /first pass/);
  assert.ok(eng.events.some((e) => e.type === 'drill.started'));
});

test('flags: one colour per canvas, logged, never in the canvas; shown in the browser rows', async () => {
  const { eng } = await setup();
  assert.equal(await eng.setFlag([A1, P], 'red'), 2);
  assert.equal(await eng.setFlag([A1], 'red'), 0, 'idempotent');
  assert.equal(eng.flagOf(A1), 'red');
  assert.equal(await eng.setFlag([A1], 'blue'), 1);
  assert.equal(eng.browseCanvases().find((r) => r.path === A1)!.flag, 'blue');
  await eng.setFlag([A1], null);
  assert.equal(eng.flagOf(A1), null);
  await assert.rejects(() => eng.setFlag([A1], 'gold'));
});

test('tags and notes from the browser: logged, merged with the canvas tags, removable', async () => {
  const { eng } = await setup();
  assert.equal(await eng.setTag([P, A1], '#renal', true), 2);
  assert.equal(await eng.setTag([P, A1], 'renal', true), 0, 'idempotent');
  assert.ok(eng.tagsOf(A1).includes('renal'));
  assert.equal(await eng.setTag([A1], 'renal', false), 1);
  assert.ok(!eng.tagsOf(A1).includes('renal'));
  await eng.setNote(P, '  revisit the iron studies  ');
  assert.equal(eng.canvasOf(P)!.note, 'revisit the iron studies');
  const types = eng.events.map((e) => e.type);
  assert.ok(types.includes('canvas.tagged') && types.includes('canvas.note'));
});

test('browser rows: one per canvas, with its state, card state, schedule, drills, misses and added tags', async () => {
  const { eng, later } = await setup();
  await eng.markReviewed(A1);
  await eng.setTag([A1], 'renal', true);
  await eng.rate(A1, 'easy', 1000);
  later(2);
  await eng.drill(A1, 'again', 1000, ['n1']);
  const rows = eng.browseCanvases();
  assert.deepEqual(rows.map((r) => r.name), ['a1', 'parent'], 'sorted by path');
  const a = rows.find((r) => r.path === A1)!;
  assert.equal(a.state, 'queued');
  assert.equal(a.card, 'review');
  assert.equal(a.groups.length, 1);
  assert.ok(a.signedOff && a.queuedAt);
  assert.equal(a.drills, 1);
  assert.equal(a.missedLast, 1);
  assert.deepEqual(a.addedTags, ['renal']);
  assert.equal(a.nodes, 2);
  const p = rows.find((r) => r.path === P)!;
  assert.deepEqual([p.state, p.card], ['draft', null]);
});
