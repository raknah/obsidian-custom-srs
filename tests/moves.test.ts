// Moves and renames made on disk while Obsidian is open. Obsidian reports them as a delete and a
// create, in either order, and the create was logged as a new canvas: the sign-off stayed with the old path.
// Four of your signed-off canvases lost their sign-off this way when Claude moved them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../src/core/engine.ts';
import { SrsFiles } from '../src/core/files.ts';
import { MemStore } from './stores.ts';

const DIR = 'year 4/_srs';
const SCOPE = { haem: ['parent'], path: [], epi: [] };
const P = 'year 4/haematology/parent.canvas';
const A1 = 'year 4/haematology/individual/a1.canvas';
const N1 = 'year 4/haematology/individual/renamed.canvas';
const t = (id: string, text: string, x = 0) => ({ id, type: 'text', text, x, y: 0, width: 300, height: 100 });
const cv = (nodes: object[]) => ({ nodes, edges: [] }) as Record<string, unknown>;
const parent = cv([t('p1', '## Parent\nIron deficiency. [[a1.canvas|A1]] [[renamed.canvas|R]]')]);
const a1 = cv([t('n1', '## Anaemia One\n>claim one'), t('n2', 'claim two', 400)]);
const DAY = 86_400_000;

async function setup() {
  let now = Date.UTC(2026, 11, 20, 8); let n = 0;
  const store = new MemStore();
  const mk = () => new Engine({ files: new SrsFiles(store, DIR, 'mac'), scope: SCOPE, now: () => now, offset: () => 120, newCid: () => `c_${++n}` });
  const eng = mk();
  await eng.open([{ path: P, json: parent }, { path: A1, json: a1 }]);
  await eng.markReviewed(A1);
  now += DAY;
  return { eng, store, mk, tick: () => { now += 60_000; } };
}

test('delete then create: the moved canvas keeps its sign-off and no new canvas is logged', async () => {
  const s = await setup();
  const cid = s.eng.canvasOf(A1)!.cid;
  const k = s.eng.events.length;
  await s.eng.deleted(A1);
  await s.eng.canvasChanged(N1, a1, false);
  assert.deepEqual(s.eng.events.slice(k).map((e) => e.type), ['canvas.moved']);
  assert.equal(s.eng.canvasOf(N1)!.cid, cid);
  assert.ok(s.eng.canvasOf(N1)!.signoff);
});

test('create then delete: the fresh cid hands the path back on the delete', async () => {
  const s = await setup();
  const cid = s.eng.canvasOf(A1)!.cid;
  const k = s.eng.events.length;
  await s.eng.canvasChanged(N1, a1, false);
  assert.notEqual(s.eng.canvasOf(N1)!.cid, cid);
  await s.eng.deleted(A1);
  assert.deepEqual(s.eng.events.slice(k).map((e) => e.type), ['canvas.seen', 'canvas.moved']);
  assert.equal(s.eng.canvasOf(N1)!.cid, cid);
  assert.ok(s.eng.canvasOf(N1)!.signoff);
  assert.equal(s.eng.canvasOf(A1), null);
});

test('start-up heals a move that was already logged as a new canvas', async () => {
  const s = await setup();
  const cid = s.eng.canvasOf(A1)!.cid;
  // The old behaviour: the create was logged as a new canvas before the delete arrived, and nothing matched.
  await s.eng['log']([s.eng['ev']('canvas.seen', 'c_fresh', { path: N1 })]);
  const again = s.mk();
  await again.open([{ path: P, json: parent }, { path: N1, json: a1 }]);
  assert.equal(again.canvasOf(N1)!.cid, cid);
  assert.ok(again.canvasOf(N1)!.signoff);
  assert.equal(again.state.aliases['c_fresh'], cid);
});

test('an edited copy is not merged silently: a near match goes to the Inbox', async () => {
  const s = await setup();
  await s.eng.deleted(A1);
  const edited = cv([t('n1', '## Anaemia One\n>claim one'), t('n2', 'claim two', 400), t('n3', 'claim three', 800), t('n4', 'claim four', 1200)]);
  const k = s.eng.events.length;
  await s.eng.canvasChanged(N1, edited, false);
  assert.deepEqual(s.eng.events.slice(k).map((e) => e.type), ['canvas.seen']);
  assert.equal(s.eng.canvasOf(N1)!.signoff, null);
  const again = s.mk();
  await again.open([{ path: P, json: parent }, { path: N1, json: cv([t('n1', '## Anaemia One\n>claim one'), t('n2', 'claim two', 400), t('n3', 'claim three', 800)]) }]);
  assert.ok(again.findings.some((f) => f.kind === 'move-ambiguous' || f.kind === 'history-missing'));
  assert.equal(again.canvasOf(N1)!.signoff, null);
});

test('a canvas with its own history is never taken over', async () => {
  const s = await setup();
  await s.eng.canvasChanged(N1, a1, false);
  await s.eng.markReviewed(N1); // you signed off the copy: it now has its own history
  const fresh = s.eng.canvasOf(N1)!.cid;
  const k = s.eng.events.length;
  await s.eng.deleted(A1);
  assert.deepEqual(s.eng.events.slice(k).map((e) => e.type), []);
  assert.equal(s.eng.canvasOf(N1)!.cid, fresh);
});

test('a canvas deleted on purpose: one tick takes it off Vault check, for good, and its history stays', async () => {
  const s = await setup();
  await s.eng.deleted(A1);
  const lost = (e: typeof s.eng) => e.vaultCheck().findings.filter((f) => f.kind === 'history-missing').map((f) => f.paths);
  assert.deepEqual(lost(s.eng), [[A1]]);
  const k = s.eng.events.length;
  const { cid } = s.eng.canvasOf(A1)!;
  await s.eng.letGo(cid);
  await assert.rejects(s.eng.letGo(s.eng.canvasOf(P)!.cid), /not missing/);
  assert.deepEqual(s.eng.events.slice(k).map((e) => e.type), ['canvas.excluded'], 'one line is added, none taken out');
  assert.deepEqual(lost(s.eng), []);
  const again = s.mk();
  await again.open([{ path: P, json: parent }]);
  assert.deepEqual(lost(again), []);
  assert.ok(again.canvasOf(A1)!.signoff);
});
