// Faults found on 2026-12-25 (fourth review), in the pure core: source lines the fingerprint's rule does not list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffFingerprints } from '../src/core/diff.ts';
import { Engine } from '../src/core/engine.ts';
import { SrsFiles } from '../src/core/files.ts';
import { fingerprint, isOtherSourceLine } from '../src/core/fingerprint.ts';
import { MemStore } from './stores.ts';

type J = Record<string, unknown>;
const A = 'year 4/epidemiology/confounding.canvas', B = 'year 4/epidemiology/moved.canvas';
const t = (id: string, text: string, x = 0) => ({ id, type: 'text', text, x, y: 0, width: 300, height: 200 });
const cv = (nodes: object[], stamp?: string): J => ({ nodes, edges: [], ...(stamp ? { claude_write: { id: stamp } } : {}) });
const LINES = ['*ModernEpi, Chapter 9: a fixed intervention*', '*McMaster, Chapter 4*', '*No W08 deck: from the outline*'];
const CLAIM = '>[!info] Confounding\n>A common cause of exposure and outcome';
const signed = (stamp?: string) => cv([t('a', `${CLAIM}\n${LINES[0]}`), t('b', `- Stratify\n${LINES[1]}\n${LINES[2]}`, 400)], stamp);
const bare = (stamp?: string) => cv([t('a', CLAIM), t('b', '- Stratify', 400)], stamp);

async function world() {
  let now = Date.UTC(2026, 11, 20, 8), n = 0;
  const eng = new Engine({ files: new SrsFiles(new MemStore(), '.srs', 'mac'), scope: { haem: [], path: [], epi: [] }, now: () => now, offset: () => 120, newCid: () => `c_${++n}` });
  await eng.open([{ path: A, json: signed('w1') }]);
  await eng.markReviewed(A); await eng.rate(A, 'easy', 1000); now += 20 * 86_400_000; await eng.rate(A, 'good', 1000); now += 60_000;
  return { eng, due: () => eng.itemOf(eng.canvasOf(B) ? B : A)?.due ?? null, since: (k: number) => eng.events.slice(k).map((e) => e.type) };
}

test('which lines: whole italic lines only, as the fingerprint takes its own', () => {
  for (const l of LINES) assert.ok(isOtherSourceLine(l), l);
  for (const l of ['McMaster trained him', '**McMaster** is a school', '*McMaster* is a school', '*a common cause*']) assert.ok(!isOtherSourceLine(l), l);
});

test('taking such lines away, or writing them, is no change; the words beside them still count', () => {
  const f = (j: J) => fingerprint(A, j);
  assert.equal(diffFingerprints(f(signed()), f(bare())).verdict, 'none');
  assert.equal(diffFingerprints(f(bare()), f(signed())).verdict, 'none');
  const d = diffFingerprints(f(signed()), f(cv([t('a', CLAIM), t('b', '- Stratify by the confounder', 400)])));
  assert.deepEqual([d.verdict, d.nodes.map((x) => x.key)], ['changed', ['b']]);
  assert.equal(d.nodes[0].changedChars, ' by the confounder'.length);
});

test('a signed-off canvas keeps its due date and state, your next edit is judged alone, and a move is still followed', async () => {
  const w = await world(), due = w.due(), cid = w.eng.canvasOf(A)!.cid;
  let k = w.eng.events.length;
  await w.eng.canvasChanged(A, bare('w1'), false);
  assert.deepEqual([w.due(), w.eng.canvasOf(A)!.pending ?? null, w.since(k)], [due, null, ['change.relinked']]);
  k = w.eng.events.length;
  await w.eng.canvasChanged(A, bare('w1'), false);
  assert.deepEqual(w.since(k), [], 'logged once');
  assert.equal(w.eng.canvasOf(A)!.last_hash, fingerprint(A, bare()).content_hash);
  await w.eng.deleted(A); await w.eng.canvasChanged(B, bare('w1'), false);
  assert.equal(w.eng.canvasOf(B)!.cid, cid);
});

test('lines Claude took away do not make your next edit look like Claude\'s', async () => {
  const w = await world();
  await w.eng.canvasChanged(A, bare('w2'), false);
  assert.equal(w.eng.canvasOf(A)!.pending ?? null, null);
  await w.eng.canvasChanged(A, cv([t('a', CLAIM), t('b', '- Stratify by the confounder and adjust', 400)], 'w2'), true);
  await w.eng.canvasClosed(A);
  assert.equal(w.eng.canvasOf(A)!.pending ?? null, null);
  assert.equal(w.eng.events.at(-1)!.data.origin, 'his');
});
