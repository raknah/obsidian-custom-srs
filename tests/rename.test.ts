// Renames: Obsidian rewrites links in every canvas when a linked file is renamed; that rewrite
// is not your edit. Before this, a renamed note reset the canvas card holding the link and pulled the canvas
// into review within 3 days.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../src/core/engine.ts';
import { SrsFiles } from '../src/core/files.ts';
import { MemStore } from './stores.ts';

const DIR = 'year 4/_srs';
const SCOPE = { haem: ['parent'], path: [], epi: [] };
const P = 'year 4/haematology/parent.canvas';
const A1 = 'year 4/haematology/individual/a1.canvas';
const A2 = 'year 4/haematology/individual/a2.canvas';
const t = (id: string, text: string, x = 0) => ({ id, type: 'text', text, x, y: 0, width: 300, height: 100 });
const f = (id: string, file: string, x = 0) => ({ id, type: 'file', file, x, y: 300, width: 300, height: 100 });
const cv = (nodes: object[]) => ({ nodes, edges: [] });
const DAY = 86_400_000;

/** Notes that exist in the vault, for the link resolver (the plugin uses Obsidian's). */
function setup(notes: Set<string>, parent: (a1: string, note: string) => object, a1Target = 'a1.canvas') {
  let now = Date.UTC(2026, 11, 20, 8); let n = 0;
  const store = new MemStore();
  let eng!: Engine;
  const canvasNames = () => [...eng['json'].keys()].map((p) => p.split('/').pop()!.replace(/\.canvas$/, ''));
  eng = new Engine({
    files: new SrsFiles(store, DIR, 'mac'), scope: SCOPE, now: () => now, offset: () => 120, newCid: () => `c_${++n}`,
    linkResolves: (target) => notes.has(target) || canvasNames().includes(target.replace(/\.canvas$/, '').split('/').pop()!) || eng['json'].has(target),
  });
  const start = async () => {
    await eng.open([
      { path: P, json: parent(a1Target, 'iron notes') as Record<string, unknown> },
      { path: A1, json: cv([t('n1', '## Anaemia One\n>claim one'), t('n2', 'claim two', 400)]) },
      { path: A2, json: cv([t('n1', '## Anaemia Two\n>Short')]) },
    ]);
    for (const p of [P, A1, A2]) await eng.markReviewed(p);
    now += DAY;
  };
  return { eng, store, start, since: (k: number) => eng.events.slice(k) };
}
const textParent = (a1: string, note: string) => cv([
  t('p1', `## Parent\nIron deficiency is the commonest cause. [[${a1}|A1]] and [[a2.canvas|A2]]`),
  t('p2', `Hepcidin blocks ferroportin, see [[${note}]] for iron handling in the duodenum and the liver`, 400),
]);

test('a renamed note: the rewritten link is logged as change.relinked; no card reset, nothing scheduled', async () => {
  const notes = new Set(['iron notes']);
  const s = setup(notes, textParent);
  await s.start();
  const k = s.eng.events.length;
  notes.delete('iron notes'); notes.add('iron handling');
  await s.eng.canvasChanged(P, textParent('a1.canvas', 'iron handling') as Record<string, unknown>, false);
  const ev = s.since(k);
  assert.deepEqual(ev.map((e) => e.type), ['change.relinked']);
  assert.deepEqual(ev[0].data.relinks, [{ from: 'iron notes', to: 'iron handling' }]);
  assert.equal(s.eng.canvasOf(P)!.pending, null);
  // The baseline moved: the same canvas seen again logs nothing more.
  await s.eng.canvasChanged(P, textParent('a1.canvas', 'iron handling') as Record<string, unknown>, false);
  assert.equal(s.eng.events.length, k + 1);
  // And replay from the log gives the same baseline.
  const again = new Engine({ files: new SrsFiles(s.store, DIR, 'mac'), scope: SCOPE, offset: () => 120 });
  await again.open([{ path: P, json: textParent('a1.canvas', 'iron handling') as Record<string, unknown> }]);
  assert.ok(!again.events.slice(s.eng.events.length).some((e) => e.type.startsWith('change.')));
});

test('a renamed child canvas: the parent link and the group follow; the child keeps its history', async () => {
  const s = setup(new Set(['iron notes']), textParent);
  await s.start();
  const cid = s.eng.canvasOf(A1)!.cid;
  const k = s.eng.events.length;
  const N1 = 'year 4/haematology/individual/anaemia-one.canvas';
  await s.eng.renamed(A1, N1);
  await s.eng.canvasChanged(P, textParent('anaemia-one.canvas', 'iron notes') as Record<string, unknown>, false);
  assert.deepEqual(s.since(k).map((e) => e.type), ['canvas.moved', 'change.relinked']);
  assert.equal(s.eng.canvasOf(N1)!.cid, cid);
  assert.equal(s.eng.groupViews()[0].members.length, 3);
});

test('a file node (portal) whose file was renamed follows; the default resolver knows canvases', async () => {
  const fileParent = (a1: string) => cv([t('p1', '## Parent\nIron deficiency is the commonest cause.'), f('f1', a1), f('f2', A2, 400)]);
  let now = Date.UTC(2026, 11, 20, 8); let n = 0;
  const eng = new Engine({ files: new SrsFiles(new MemStore(), DIR, 'mac'), scope: SCOPE, now: () => now, offset: () => 120, newCid: () => `c_${++n}` });
  await eng.open([{ path: P, json: fileParent(A1) }, { path: A1, json: cv([t('n1', '## A1\n>x')]) }, { path: A2, json: cv([t('n1', '## A2\n>y')]) }]);
  for (const p of [P, A1, A2]) await eng.markReviewed(p);
  now += DAY;
  const k = eng.events.length;
  const N1 = 'year 4/haematology/individual/renamed.canvas';
  await eng.renamed(A1, N1);
  await eng.canvasChanged(P, fileParent(N1), false);
  assert.deepEqual(eng.events.slice(k).map((e) => e.type), ['canvas.moved', 'change.relinked']);
});

test('a link you point at another existing note is still yours change', async () => {
  const notes = new Set(['iron notes', 'hepcidin']);
  const s = setup(notes, textParent);
  await s.start();
  const k = s.eng.events.length;
  await s.eng.canvasChanged(P, textParent('a1.canvas', 'hepcidin') as Record<string, unknown>, false);
  const ev = s.since(k);
  assert.deepEqual(ev.map((e) => e.type), ['change.detected']);
  assert.ok(!('relinks' in ev[0].data));
});

test('a rename and a real edit together: only the edit counts, and the relink is recorded with it', async () => {
  const notes = new Set(['iron notes']);
  const s = setup(notes, textParent);
  await s.start();
  notes.delete('iron notes'); notes.add('iron handling');
  const k = s.eng.events.length;
  const edited = cv([
    t('p1', '## Parent\nIron deficiency is the commonest cause worldwide in women. [[a1.canvas|A1]] and [[a2.canvas|A2]]'),
    t('p2', 'Hepcidin blocks ferroportin, see [[iron handling]] for iron handling in the duodenum and the liver', 400),
  ]);
  await s.eng.canvasChanged(P, edited as Record<string, unknown>, false);
  const ev = s.since(k);
  assert.deepEqual(ev.map((e) => e.type), ['change.detected']);
  assert.deepEqual(ev[0].data.relinks, [{ from: 'iron notes', to: 'iron handling' }]);
  assert.deepEqual(ev[0].data.cards_reset, ['p1']);
});

test('a relink while a change awaits your sign-off leaves that sign-off baseline alone', async () => {
  const notes = new Set(['iron notes']);
  const s = setup(notes, textParent);
  await s.start();
  const stamped = (note: string) => ({ ...textParent('a1.canvas', note), claude_write: { id: 'w1', at: 'x' } });
  await s.eng.canvasChanged(P, stamped('iron notes') as Record<string, unknown>, false); // Claude wrote: same content, new stamp
  const claudeEdit = { ...cv([t('p1', '## Parent\nRewritten by Claude entirely, a different claim now. [[a1.canvas|A1]] and [[a2.canvas|A2]]'), t('p2', 'Hepcidin blocks ferroportin, see [[iron notes]] for iron handling in the duodenum and the liver', 400)]), claude_write: { id: 'w2', at: 'y' } };
  await s.eng.canvasChanged(P, claudeEdit as Record<string, unknown>, false);
  assert.ok(s.eng.canvasOf(P)!.pending);
  const fpBefore = JSON.stringify(s.eng.canvasOf(P)!.signoff!.fingerprint);
  notes.delete('iron notes'); notes.add('iron handling');
  const k = s.eng.events.length;
  const relinked = { ...claudeEdit, nodes: claudeEdit.nodes.map((n: any) => n.id === 'p2' ? { ...n, text: n.text.replace('iron notes', 'iron handling') } : n) };
  await s.eng.canvasChanged(P, relinked as Record<string, unknown>, false);
  assert.ok(!s.since(k).some((e) => e.type === 'change.relinked'));
  assert.equal(JSON.stringify(s.eng.canvasOf(P)!.signoff!.fingerprint), fpBefore);
});

test('log folder: followed when moved; if the log vanishes after loading, nothing more is written', async () => {
  const store = new MemStore();
  let now = Date.UTC(2026, 11, 20, 8);
  const eng = new Engine({ files: new SrsFiles(store, DIR, 'mac'), scope: SCOPE, now: () => now, offset: () => 120 });
  await eng.open([{ path: A2, json: cv([t('n1', '## A2\n>y')]) }]);
  assert.ok(eng.files.hasLog);
  // Renamed in Obsidian: the files move, the plugin follows.
  for (const [k, v] of [...store.files]) if (k.startsWith(`${DIR}/`)) { store.files.delete(k); store.files.set(k.replace('year 4/', 'Year 4/'), v); }
  eng.files.moveTo('Year 4/_srs');
  await eng.markReviewed(A2);
  assert.ok([...store.files.keys()].every((k) => !k.startsWith(`${DIR}/`)), 'nothing written at the old place');
  assert.match(store.files.get('Year 4/_srs/log.mac.jsonl')!, /"signoff"/);
  // Moved outside Obsidian (the plugin is not told): it stops instead of starting a new log.
  for (const k of [...store.files.keys()]) if (k.startsWith('Year 4/_srs/')) store.files.delete(k);
  now += DAY;
  await assert.rejects(eng.unsign(A2), /no longer holds the log/);
  assert.equal(store.files.size, 0);
  assert.match(eng.readOnly!, /Storage/);
});

test('held gate: nothing joins the queue until it is released, then the gate runs once', async () => {
  const s = setup(new Set(['iron notes']), textParent);
  await s.eng.open([
    { path: P, json: textParent('a1.canvas', 'iron notes') as Record<string, unknown> },
    { path: A1, json: cv([t('n1', '## A1\n>x')]) }, { path: A2, json: cv([t('n1', '## A2\n>y')]) },
  ]);
  s.eng.holdGate();
  for (const p of [P, A1, A2]) await s.eng.markReviewed(p);
  assert.ok(!s.eng.events.some((e) => e.type === 'queue.join'));
  await s.eng.releaseGate();
  assert.equal(s.eng.events.filter((e) => e.type === 'queue.join').length, 3);
});
