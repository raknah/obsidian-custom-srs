// Faults found on 2026-12-25 (fourth review), run against stubs: Undo and Escape in a review session, and tags in the browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, page, TFile } from './adapter.ts';
import { Engine } from '../src/core/engine.ts';
import { SrsFiles } from '../src/core/files.ts';
import { MemStore } from './stores.ts';

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const T = (id: string, text: string, x = 0) => ({ id, type: 'text', text, x, y: 0, width: 300, height: 200 });

/** Three signed-off canvases in one Learn session, with a tab that opens at once. */
async function session() {
  let now = Date.UTC(2026, 11, 22, 8), n = 0;
  const p = (x: string) => `year 4/haematology/individual/${x}.canvas`;
  const eng = new Engine({ files: new SrsFiles(new MemStore(), '.srs', 'mac'), scope: { haem: [], path: [], epi: [] }, now: () => (now += 1000), offset: () => 120, newCid: () => `c_${++n}` });
  await eng.open(['a', 'b', 'c'].map((x) => ({ path: p(x), json: { nodes: [T(`n${x}`, `## ${x}\nclaim ${x}`)], edges: [] } })) as any);
  for (const x of ['a', 'b', 'c']) await eng.markReviewed(p(x));
  const { ReviewSession } = adapter<any>('src/obsidian/session.ts');
  let leaves: any[] = [], opened = 0, gate: Promise<void> | null = null;
  const plugin: any = { engine: eng, data: {}, notice() {}, refreshPanel() {}, bottomBar: { update() {} }, sessionEnded() {}, last: null, run(f: () => Promise<void>) { this.last = f(); },
    app: { vault: { getAbstractFileByPath: (q: string) => new TFile(q) }, workspace: { rightSplit: { collapsed: true }, iterateAllLeaves: (f: any) => leaves.forEach(f), getLeaf: () => { opened++; const l: any = { openFile: async () => { if (gate) await gate; }, detach() { leaves = leaves.filter((y) => y !== l); } }; leaves.push(l); return l; } } } };
  const cids = ['a', 'b', 'c'].map((x) => eng.canvasOf(p(x))!.cid);
  const s = new ReviewSession(plugin, cids, 'x');
  await s.start();
  const count = () => ['a', 'b', 'c'].map((x) => eng.itemOf(p(x))?.reviews ?? 0);
  return { s, eng, plugin, count, p, get opened() { return opened; }, get tabs() { return leaves.length; } };
}
test('Undo in a session that rated nothing leaves earlier ratings alone', async () => {
  const w = await session();
  await w.eng.rate(w.p('c'), 'easy', 1000);
  const before = w.count();
  w.s.undo(); await w.plugin.last;
  assert.deepEqual(w.count(), before);
});
test('rate, skip, Undo: back at the canvas just un-rated, and nothing left to undo', async () => {
  const w = await session();
  w.s.reveal(); w.s.rate('easy'); await w.plugin.last;
  w.s.skip(); await tick();
  w.s.undo(); await w.plugin.last;
  assert.deepEqual([w.count(), w.s.i, w.s.ratings.length], [[0, 0, 0], 0, 0]);
});
test('Escape just after a rating: no tab is opened again', async () => {
  const w = await session();
  w.s.reveal(); w.s.rate('easy'); void w.s.end(); await w.plugin.last; await tick();
  assert.equal(w.tabs, 0);
});
test('Undo after Again and a skip: the canvas does not also come back at the end', async () => {
  const w = await session();
  w.s.reveal(); w.s.rate('again'); await w.plugin.last;
  assert.equal(w.s.cids.length, 4);
  w.s.skip(); await tick();
  w.s.undo(); await w.plugin.last;
  assert.deepEqual([w.s.cids.length, w.s.i], [3, 0]);
});
test('a rating already undone from the panel or by command is not undone twice', async () => {
  const w = await session();
  await w.eng.rate(w.p('c'), 'easy', 1000);
  assert.equal(w.s.made(w.eng.lastReview()!.event), false, 'the panel undoes a rating from before the session itself');
  w.s.reveal(); w.s.rate('easy'); await w.plugin.last;
  assert.equal(w.s.made(w.eng.lastReview()!.event), true);
  await w.eng.undoLastReview();
  w.s.undo(); await w.plugin.last;
  assert.deepEqual([w.count(), w.s.i, w.s.ratings.length], [[0, 0, 1], 0, 0]);
});

test('tagging words in the browser keeps tags written as text', async () => {
  const { BrowserView } = adapter<any>('src/obsidian/browser.ts');
  const fm: any = { tags: 'food, kitchen' };
  const v = new BrowserView({ app: { vault: { getAbstractFileByPath: (p: string) => new TFile(p) }, fileManager: { processFrontMatter: async (_f: unknown, g: any) => g(fm) } } }, { run: (f: any) => f() });
  v.plugin = { run: (f: any) => f() };
  const bar = page(); v.wordBulk(bar, [{ r: { path: 'a.md' } }]);
  bar.querySelector('input')!.type('new'); bar.button('Tag').fire('click'); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(fm.tags)), ['food', 'kitchen', 'new']);
  fm.tags = 'food, kitchen'; bar.querySelector('input')!.type('food'); bar.button('Untag').fire('click'); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(fm.tags)), ['kitchen']);
});
