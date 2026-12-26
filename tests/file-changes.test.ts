// File work must never break the plugin: renaming, moving, retagging, creating and deleting
// canvases, and redesigning a parent into atomics it portals to. Default settings throughout (FSRS, sign-off joins).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../src/core/engine.ts';
import { SrsFiles } from '../src/core/files.ts';
import { GENERAL_SUBJECTS, type SubjectConfig } from '../src/core/subjects.ts';
import { MemStore } from './stores.ts';

const DIR = '.srs';
const SCOPE = { haem: ['parent'], path: [], epi: [] };
const H = 'year 4/haematology', I = `${H}/individual`;
const P = `${H}/parent.canvas`, A1 = `${I}/a1.canvas`, A2 = `${I}/a2.canvas`;
type J = Record<string, unknown>;
const t = (id: string, text: string, x = 0) => ({ id, type: 'text', text, x, y: 0, width: 300, height: 100 });
const f = (id: string, file: string, x = 0) => ({ id, type: 'file', file, portal: true, x, y: 400, width: 300, height: 300 });
const cv = (nodes: object[], extra: J = {}): J => ({ nodes, edges: [], ...extra });
const stamp = (j: J, id: string): J => ({ ...j, claude_write: { id, at: 'x' } });
const IRON = 'Iron deficiency gives microcytic hypochromic red cells with low ferritin and raised transferrin';
const HEP = 'Hepcidin blocks ferroportin on the duodenal enterocyte and the splenic macrophage in inflammation';
const THAL = 'Thalassaemia trait gives a low MCV with a normal ferritin and a raised red cell count overall';
const parentV1 = () => cv([t('p1', '## Parent\nCauses of a low MCV'), t('p2', IRON, 400), t('p3', HEP, 800), t('p4', THAL, 1200)]);
/** The redesign: two cards leave for atomics, two portals arrive, and the title card is reworded. */
const parentV2 = () => cv([t('p1', '## Parent\nThe two families of microcytic anaemia, by ferritin'), t('p4', THAL, 1200), f('f1', `${I}/iron.canvas`), f('f2', `${I}/hepcidin.canvas`, 400)]);
const DAY = 86_400_000;

function world(files: Record<string, J>, subjects?: Partial<SubjectConfig>, md: Map<string, string> | null = null) {
  let now = Date.UTC(2026, 11, 20, 8), n = 0;
  const store = new MemStore();
  const disk = new Map(Object.entries(files));
  const mk = () => new Engine({ files: new SrsFiles(store, DIR, 'mac'), scope: SCOPE, now: () => now, offset: () => 120, newCid: () => `c_${++n}`, ...(md ? { noteText: (file: string) => md.get(file) ?? null } : {}),
    ...(subjects ? { subjects: { ...GENERAL_SUBJECTS, defaultGate: 'group' as const, ...subjects } } : {}) });
  const w = {
    eng: mk(), store, disk,
    wait: (days: number) => { now += days * DAY; },
    minute: () => { now += 60_000; },
    vault: () => [...disk].map(([path, json]) => ({ path, json })),
    open: () => w.eng.open(w.vault()),
    /** Obsidian quits, the disk changes, Obsidian starts. */
    restart: async (change: () => void = () => {}) => { change(); now += 60_000; w.eng = mk(); await w.open(); },
    put: async (path: string, json: J, openHere = false) => { disk.set(path, json); await w.eng.canvasChanged(path, json, openHere); },
    del: async (path: string) => { disk.delete(path); await w.eng.deleted(path); },
    rename: async (a: string, b: string) => { disk.set(b, disk.get(a)!); disk.delete(a); await w.eng.renamed(a, b); },
    /** Learnt and graduated: a due date days away, with a memory per card. */
    learn: async (path: string) => {
      await w.eng.markReviewed(path); await w.eng.rate(path, 'easy', 1000); w.wait(20); await w.eng.rate(path, 'good', 1000); w.wait(2);
    },
    due: (path: string) => w.eng.itemOf(path)?.due ?? null,
    since: (k: number) => w.eng.events.slice(k).map((e) => e.type),
  };
  return w;
}
const start = async () => { const w = world({ [P]: parentV1() }); await w.open(); await w.learn(P); return w; };

// ---- redesigning a parent --------------------------------------------------------------------------

test('redesign by you: the parent keeps its due date; the atomics are Draft and join Learn only when you sign them off', async () => {
  const w = await start();
  const due = w.due(P)!;
  assert.ok(due > w.eng.today(), 'the parent is not due yet');
  await w.put(`${I}/iron.canvas`, cv([t('x1', IRON)]));
  await w.put(`${I}/hepcidin.canvas`, cv([t('x2', HEP)]));
  await w.put(P, parentV2(), true);
  await w.eng.canvasClosed(P);
  assert.equal(w.due(P), due);
  assert.ok(w.eng.canvasOf(P)!.queued && w.eng.canvasOf(P)!.signoff);
  for (const a of ['iron', 'hepcidin']) {
    assert.equal(w.eng.canvasOf(`${I}/${a}.canvas`)!.signoff, null);
    assert.equal(w.eng.itemOf(`${I}/${a}.canvas`), null);
  }
  assert.deepEqual(w.eng.groupViews()[0].members.map((m) => m.state).sort(), ['changed', 'draft', 'draft']);
  await w.eng.markReviewed(`${I}/iron.canvas`);
  assert.deepEqual(w.eng.learnQueue().queue.map((e) => [e.path, e.bucket]), [[`${I}/iron.canvas`, 'new']]);
  assert.equal(w.due(P), due);
  await w.restart();
  assert.equal(w.due(P), due);
});

test('redesign in steps: cards cut first, canvas closed, portals added later: the due date still holds', async () => {
  const w = await start();
  const due = w.due(P)!;
  await w.put(P, cv([t('p1', '## Parent\nCauses of a low MCV'), t('p4', THAL, 1200)]));
  assert.equal(w.due(P), due, 'removing cards schedules nothing');
  w.wait(1);
  await w.put(P, cv([t('p1', '## Parent\nCauses of a low MCV'), t('p4', THAL, 1200), f('f1', `${I}/iron.canvas`)])); // the atomic is not known yet
  assert.equal(w.due(P), due);
  await w.put(`${I}/iron.canvas`, cv([t('x1', IRON)]));
  assert.equal(w.due(P), due);
});

test('redesign with links instead of portals, the atomic already signed off: the due date holds', async () => {
  const w = await start();
  const due = w.due(P)!;
  await w.put(`${I}/iron.canvas`, cv([t('x1', IRON)]));
  await w.eng.markReviewed(`${I}/iron.canvas`);
  await w.put(P, cv([t('p1', '## Parent\nCauses of a low MCV: see [[iron.canvas|Iron]]'), t('p3', HEP, 800), t('p4', THAL, 1200)]));
  assert.equal(w.due(P), due);
});

test('redesign by Claude: the due date holds, the parent still waits for your sign-off, and signing off does not move it', async () => {
  const w = await start();
  const due = w.due(P)!;
  // Claude often writes the parent first, then the atomics, then touches the parent again.
  await w.put(P, stamp(cv([t('p1', '## Parent\nCauses of a low MCV, rewritten entirely with other words'), t('p4', THAL, 1200)]), 'w1'));
  await w.put(P, stamp(parentV2(), 'w2'));
  await w.put(`${I}/iron.canvas`, stamp(cv([t('x1', IRON)]), 'w3'));
  await w.put(`${I}/hepcidin.canvas`, stamp(cv([t('x2', HEP)]), 'w4'));
  assert.equal(w.due(P), due);
  assert.equal(w.eng.canvasOf(P)!.pending?.origin, 'claude');
  assert.deepEqual(w.eng.claudeWork().map((x) => [x.path.split('/').pop(), x.kind]).sort(), [['hepcidin.canvas', 'new'], ['iron.canvas', 'new'], ['parent.canvas', 'changed']]);
  await w.eng.markReviewed(P);
  assert.equal(w.due(P), due);
  assert.equal(w.eng.canvasOf(P)!.pending, null);
});

test('redesign of a parent still New: signing it off again keeps its place among the New canvases', async () => {
  const w = world({ [P]: parentV1(), [A1]: cv([t('n1', 'one claim here')]), [A2]: cv([t('m1', 'another claim')]) });
  await w.open();
  for (const p of [P, A1, A2]) { await w.eng.markReviewed(p); w.minute(); }
  const order = () => w.eng.learnQueue().queue.map((e) => e.path);
  assert.deepEqual(order(), [P, A1, A2]);
  await w.put(P, stamp(parentV2(), 'w1'));
  assert.deepEqual(order(), [P, A1, A2]);
  await w.eng.markReviewed(P);
  assert.deepEqual(order(), [P, A1, A2]);
});

test('redesign during its review: the rating sets the next date as usual and the portals become cards', async () => {
  const w = await start();
  while (w.due(P)! > w.eng.today()) w.wait(1);
  await w.put(`${I}/iron.canvas`, cv([t('x1', IRON)]));
  await w.put(P, parentV2(), true);
  await w.eng.rate(P, 'good', 1000);
  assert.ok(w.due(P)! > w.eng.today());
  assert.deepEqual(Object.keys(w.eng.schedule.items.get(w.eng.canvasOf(P)!.cid)!.cards!).sort(), ['f1', 'f2', 'p1', 'p4']);
});

test('new material that is not a redesign still brings the parent forward', async () => {
  const w = await start();
  const due = w.due(P)!;
  const v = parentV1(); (v.nodes as object[]).push(t('p9', 'Sideroblastic anaemia has ring sideroblasts on the marrow iron stain', 1600));
  await w.put(P, v);
  assert.ok(w.due(P)! < due);
});

test('group gate on: a new atomic of a parent already in the queue joins on its own sign-off', async () => {
  const w = world({ [P]: parentV1() }, { waitForGroup: true } as Partial<SubjectConfig>);
  await w.open();
  await w.learn(P);
  await w.put(`${I}/iron.canvas`, cv([t('x1', IRON)]));
  await w.put(`${I}/hepcidin.canvas`, cv([t('x2', HEP)]));
  await w.put(P, parentV2());
  await w.eng.markReviewed(`${I}/iron.canvas`);
  assert.ok(w.eng.canvasOf(`${I}/iron.canvas`)!.queued, 'does not wait for hepcidin');
});

// ---- renames and moves -------------------------------------------------------------------------------

test('moved on disk after Claude changed it: history follows, running and restarted, and the change still waits', async () => {
  for (const mode of ['delete first', 'create first', 'restart']) {
    const w = world({ [P]: parentV1(), [A1]: cv([t('n1', IRON), t('n2', HEP, 400)]) });
    await w.open();
    await w.learn(A1);
    const cid = w.eng.canvasOf(A1)!.cid;
    const changed = stamp(cv([t('n1', IRON), t('n9', THAL, 400)]), 'w1');
    await w.put(A1, changed);
    const to = `${H}/moved.canvas`;
    if (mode === 'delete first') { await w.del(A1); await w.put(to, changed); }
    else if (mode === 'create first') { await w.put(to, changed); await w.del(A1); }
    else await w.restart(() => { w.disk.delete(A1); w.disk.set(to, changed); });
    assert.equal(w.eng.canvasOf(to)?.cid, cid, mode);
    assert.equal(w.eng.canvasOf(to)!.reviews.length, 2, mode);
    assert.ok(w.eng.canvasOf(to)!.pending, mode);
  }
});

test('moved on disk before its first pass: your curriculum, tags, flag and note follow', async () => {
  for (const mode of ['running', 'restart']) {
    const w = world({ [P]: parentV1(), [A1]: cv([t('n1', IRON)]) });
    await w.open();
    await w.eng.setCurriculum([A1], 'year-4', true);
    await w.eng.setTag([A1], 'exam', true);
    await w.eng.setFlag([A1], 'red');
    await w.eng.setNote(A1, 'ask');
    const edited = cv([t('n1', IRON), t('n2', HEP, 400)]); // edited since: drafts log nothing
    await w.put(A1, edited);
    const to = `${I}/renamed.canvas`;
    if (mode === 'running') { await w.put(to, edited); await w.del(A1); } else await w.restart(() => { w.disk.delete(A1); w.disk.set(to, edited); });
    const c = w.eng.canvasOf(to)!;
    assert.deepEqual([c.curriculum, c.tags, c.flag, c.note], [{ 'year-4': true }, ['exam'], 'red', 'ask'], mode);
  }
});

test('an unreadable canvas is not a missing one: a copy of it never takes its history', async () => {
  const w = world({ [P]: parentV1(), [A1]: cv([t('n1', IRON)]) });
  await w.open();
  await w.learn(A1);
  const cid = w.eng.canvasOf(A1)!.cid;
  await w.eng.canvasChanged(A1, null, false); // iCloud has it, or half a write
  await w.put(`${I}/a1 copy.canvas`, cv([t('n1', IRON)]));
  assert.equal(w.eng.canvasOf(A1)!.cid, cid);
  assert.notEqual(w.eng.canvasOf(`${I}/a1 copy.canvas`)!.cid, cid);
  w.disk.set(`${I}/b copy.canvas`, cv([t('n1', IRON)]));
  w.disk.delete(`${I}/a1 copy.canvas`);
  const eng = new Engine({ files: new SrsFiles(w.store, DIR, 'mac'), scope: SCOPE, offset: () => 120 });
  await eng.open([...w.vault().filter((x) => x.path !== A1), { path: A1, error: 'not downloaded' }]);
  assert.equal(eng.canvasOf(A1)!.cid, cid);
});

test('moved into view inside Obsidian from a folder it does not read: the canvas is known at once', async () => {
  const lib = '01 library/medicine/iron.canvas';
  const w = world({ [P]: parentV1(), [lib]: cv([t('x1', IRON)]) });
  await w.open();
  await w.rename(lib, `${I}/iron.canvas`);
  await w.eng.markReviewed(`${I}/iron.canvas`);
  assert.ok(w.eng.canvasOf(`${I}/iron.canvas`)!.queued);
});

test('put aside in Obsidian and brought back on disk: history follows', async () => {
  const w = world({ [P]: parentV1(), [A1]: cv([t('n1', IRON)]) });
  await w.open();
  await w.learn(A1);
  const cid = w.eng.canvasOf(A1)!.cid, aside = 'year 4/_to_delete/a1.canvas';
  await w.rename(A1, aside);
  await w.restart(() => { w.disk.set(`${I}/a1-back.canvas`, w.disk.get(aside)!); w.disk.delete(aside); });
  assert.equal(w.eng.canvasOf(`${I}/a1-back.canvas`)!.cid, cid);
});

test('renaming a canvas whose name exists elsewhere too: the rewritten link is not your edit', async () => {
  const link = (n: string) => cv([t('p1', `## Parent\nCauses of a low MCV [[${n}.canvas|A1]]`), t('p2', IRON, 400)]);
  const w = world({ [P]: link('a1'), [A1]: cv([t('n1', HEP)]), '01 library/medicine/a1.canvas': cv([t('z', 'library copy')]) });
  await w.open();
  await w.learn(P);
  const due = w.due(P), k = w.eng.events.length;
  w.eng.holdGate(); // as the plugin does while a rename settles
  await w.rename(A1, `${I}/new-name.canvas`);
  await w.put(P, link('new-name'));
  await w.eng.releaseGate();
  assert.deepEqual(w.since(k), ['canvas.moved', 'change.relinked']);
  assert.equal(w.due(P), due);
});

test('renaming a listed parent: its group keeps its place and nothing is reported missing', async () => {
  const w = world({ [P]: parentV1(), [`${H}/alpha.canvas`]: cv([t('q', 'other parent')]) });
  await w.open();
  await w.learn(P);
  const due = w.due(P);
  assert.deepEqual(w.eng.groupViews().map((g) => g.parent), ['parent', 'alpha']);
  await w.rename(P, `${H}/zeta.canvas`);
  assert.deepEqual(w.eng.groupViews().map((g) => g.parent), ['zeta', 'alpha']);
  assert.equal(w.due(`${H}/zeta.canvas`), due);
  await w.restart();
  assert.deepEqual(w.eng.groupViews().map((g) => g.parent), ['zeta', 'alpha']);
  assert.ok(!w.eng.vaultCheck().findings.some((x) => x.kind === 'parent-missing'));
});

test('moved and edited at once: listed with a one-press answer, and answering carries the history', async () => {
  const w = world({ [P]: parentV1(), [A1]: cv([t('n1', IRON), t('n2', HEP, 400), t('n3', THAL, 800), t('n4', 'Lead poisoning gives basophilic stippling', 1200), t('n5', 'Pica is craving ice', 1600)]) });
  await w.open();
  await w.learn(A1);
  await w.eng.setCurriculum([A1], 'year-4', true);
  const cid = w.eng.canvasOf(A1)!.cid, to = `${I}/b1.canvas`;
  const now = structuredClone(w.disk.get(A1)!) as { nodes: { text: string }[] };
  now.nodes[4].text = 'Koilonychia is spoon shaped nails';
  await w.del(A1);
  await w.put(to, now as unknown as J);
  await w.eng.setCurriculum([to], 'year-3', true); // a mark of its own does not stop it
  const f1 = w.eng.vaultCheck().findings.find((x) => x.kind === 'move-ambiguous');
  assert.deepEqual([f1?.cid, f1?.paths], [cid, [to]]);
  await w.eng.adopt(cid, to);
  assert.equal(w.eng.canvasOf(to)!.cid, cid);
  assert.equal(w.eng.canvasOf(to)!.reviews.length, 2);
  assert.deepEqual(w.eng.canvasOf(to)!.curriculum, { 'year-4': true, 'year-3': true });
  assert.ok(w.eng.canvasOf(to)!.novelty.length, 'the edit made with the move is judged');
  assert.ok(!w.eng.vaultCheck().findings.some((x) => x.cid === cid));
});

// ---- creating and deleting -----------------------------------------------------------------------------

test('a deleted canvas counts nowhere', async () => {
  const w = world({ [P]: parentV1(), [A1]: cv([t('n1', IRON)]) });
  await w.open();
  await w.learn(A1);
  while (w.due(A1)! > w.eng.today()) w.wait(1);
  assert.equal(w.eng.todayPlan().today.length, 1);
  await w.del(A1);
  assert.equal(w.eng.todayPlan().today.length, 0);
  assert.equal(w.eng.forecast(7).reduce((n, d) => n + d.count, 0), 0);
  assert.deepEqual(w.eng.learnQueue().queue, []);
});

test('deleted, then a new empty canvas made under the same name: Draft, no old history', async () => {
  for (const mode of ['running', 'restart between']) {
    const w = world({ [P]: parentV1(), [A1]: cv([t('n1', IRON)]) });
    await w.open();
    await w.learn(A1);
    const old = w.eng.canvasOf(A1)!.cid;
    await w.del(A1);
    if (mode !== 'running') await w.restart();
    await w.put(A1, cv([]), true);
    await w.put(A1, cv([t('m1', 'An entirely different disease goes here now')]), true);
    await w.eng.canvasClosed(A1);
    const c = w.eng.canvasOf(A1)!;
    assert.notEqual(c.cid, old, mode);
    assert.equal(c.signoff, null, mode);
    assert.equal(w.eng.itemOf(A1), null, mode);
    assert.equal(w.eng.state.canvases[old].reviews.length, 2, 'the old history stays in the log');
  }
});

test('deleted and restored, or replaced in two steps by a script: the same canvas', async () => {
  const w = world({ [P]: parentV1(), [A1]: cv([t('n1', IRON)]) });
  await w.open();
  await w.learn(A1);
  const cid = w.eng.canvasOf(A1)!.cid, due = w.due(A1);
  await w.del(A1);
  await w.put(A1, cv([t('n1', IRON)]));
  assert.equal(w.eng.canvasOf(A1)!.cid, cid);
  assert.equal(w.due(A1), due);
});

test('a canvas Obsidian has just made has no bytes: known at once and in its group; a studied one that reads empty is left alone', async () => {
  const w = world({ [P]: cv([t('p1', '## Parent\n[[iron.canvas|Iron]]')]), [A1]: cv([t('n1', IRON)]) });
  await w.open();
  await w.eng.canvasChanged(`${I}/iron.canvas`, null, true, true);
  assert.deepEqual(w.eng.groupViews()[0].members.map((m) => [m.name, m.state]), [['parent', 'draft'], ['iron', 'draft']]);
  await w.learn(A1);
  const due = w.due(A1), k = w.eng.events.length;
  await w.eng.canvasChanged(A1, null, false, true);
  await w.eng.canvasChanged(A1, cv([t('n1', IRON)]), false);
  assert.deepEqual([w.due(A1), w.eng.events.length], [due, k]);
  const eng = new Engine({ files: new SrsFiles(w.store, DIR, 'mac'), scope: SCOPE, offset: () => 120 });
  await eng.open([{ path: P, json: w.disk.get(P)! }, { path: A1, blank: true, error: 'x' }, { path: `${I}/iron.canvas`, blank: true, error: 'x' }, { path: A2, blank: true, error: 'x' }]);
  assert.ok(eng.canvasOf(A1)!.signoff && eng.canvasOf(A2) && eng.canvasOf(`${I}/iron.canvas`));
});

test('a set-aside copy never forms a group, also after groups are worked out again', async () => {
  const w = world({ [P]: parentV1(), [`${H}/parent-PREV-2026-12-22.canvas`]: parentV1(), [A1]: cv([t('n1', IRON)]) });
  await w.open();
  await w.rename(A1, A2);
  assert.deepEqual(w.eng.groupViews().map((g) => g.parent), ['parent']);
});

test('empty canvases are never taken for one another', async () => {
  const w = world({ [P]: parentV1(), [A1]: cv([]) });
  await w.open();
  await w.eng.setCurriculum([A1], 'year-4', true);
  await w.del(A1);
  await w.put(A2, cv([]));
  assert.deepEqual(w.eng.canvasOf(A2)!.curriculum, {});
});

// ---- metadata --------------------------------------------------------------------------------------------

test('retagging and frontmatter: nothing scheduled, groups and due date unchanged, by you or by Claude', async () => {
  const w = await start();
  const due = w.due(P), k = w.eng.events.length;
  await w.put(P, { ...parentV1(), metadata: { frontmatter: { tags: ['renal', 'exam'], status: 'clean' } } });
  await w.put(P, stamp({ ...parentV1(), metadata: { frontmatter: { tags: ['gi'] } } }, 'w1'));
  assert.deepEqual(w.eng.tagsOf(P), ['gi']);
  assert.equal(w.due(P), due);
  assert.deepEqual(w.since(k), ['stamp.seen']);
});

test('a plan whose tag no canvas carries any more is reported, not silently empty', async () => {
  const w = await start();
  await w.put(P, { ...parentV1(), metadata: { frontmatter: { tags: ['renal'] } } });
  await w.eng.savePlan({ name: 'Renal', subjects: [], tags: ['renal'], deadline: null, minutes: 30, examCap: false } as never);
  assert.ok(!w.eng.vaultCheck().findings.some((x) => x.kind === 'plan-tag'));
  await w.put(P, { ...parentV1(), metadata: { frontmatter: { tags: ['kidney'] } } });
  assert.match(w.eng.vaultCheck().findings.find((x) => x.kind === 'plan-tag')!.message, /Renal.*renal/);
});

test('card ids regenerated by a script: every card keeps its memory', async () => {
  const w = await start();
  const before = Object.values(w.eng.schedule.items.get(w.eng.canvasOf(P)!.cid)!.cards!).map((c) => c.s);
  const renum = (j: J): J => ({ ...j, nodes: (j.nodes as { id: string }[]).map((x) => ({ ...x, id: `z${x.id}` })) });
  await w.put(P, renum(parentV1()));
  const due = w.due(P);
  // One reworded card on top: only that one starts again.
  const v = renum(parentV1()) as { nodes: { text: string }[] };
  v.nodes[1].text = IRON.replace('microcytic hypochromic', 'small and pale');
  await w.put(P, v as unknown as J);
  const cards = w.eng.schedule.items.get(w.eng.canvasOf(P)!.cid)!.cards!;
  assert.deepEqual(Object.keys(cards).sort(), ['zp1', 'zp2', 'zp3', 'zp4']);
  assert.deepEqual(['zp1', 'zp3', 'zp4'].map((k) => cards[k].s), [before[0], before[2], before[3]]);
  assert.ok(due);
  // And with no edit at all, a rating carries the memory over.
  const u = await start();
  await u.put(P, renum(parentV1()));
  const plain = await start();
  await u.eng.rate(P, 'good', 1000); await plain.eng.rate(P, 'good', 1000);
  assert.equal(u.due(P), plain.due(P));
});

// ---- notes embedded in a canvas --------------------------------------------------------

const NOTE = 'notes/ecg.md';
const ECG = 'The QT interval lengthens with low potassium, low magnesium and many drugs, and a long QT risks torsades.';
const withNote = (subpath?: string) => cv([t('p1', '## Parent'), t('p2', IRON, 400), t('p3', HEP, 800), { id: 'n1', type: 'file', file: NOTE, ...(subpath ? { subpath } : {}), x: 0, y: 400, width: 300, height: 300 }]);
const startNote = async (text: string, subpath?: string) => { const md = new Map([[NOTE, text]]); const w = world({ [P]: withNote(subpath) }, undefined, md); await w.open(); await w.learn(P); return { w, md }; };

test('an embedded note rewritten: the canvas comes back sooner and only that card starts again; a typo does neither', async () => {
  const { w, md } = await startNote(ECG);
  const due = w.due(P)!, n = w.eng.events.length;
  md.set(NOTE, ECG.replace('many', 'most')); await w.eng.noteEdited(NOTE); await w.eng.noteEdited(NOTE);
  assert.deepEqual(w.since(n), ['change.quiet'], 'logged once'); assert.equal(w.due(P), due);
  md.set(NOTE, 'A short PR interval with a delta wave means pre-excitation; avoid AV nodal blockers in atrial fibrillation there.'); await w.eng.noteEdited(NOTE);
  const e = w.eng.events.at(-1)!;
  assert.equal(e.type, 'change.detected'); assert.deepEqual(e.data.cards_reset, ['n1']); assert.equal(e.data.origin, 'his');
  assert.ok(w.due(P)! < due);
  const k = w.eng.events.length; await w.eng.noteEdited(NOTE); await w.restart(); assert.deepEqual(w.since(k), []);
});

test('an embedded note edited while Obsidian was closed is noticed at the next start', async () => {
  const { w, md } = await startNote(ECG); const n = w.eng.events.length;
  await w.restart(() => md.set(NOTE, 'Something else entirely about axis deviation and bundle branch blocks in the limb leads.'));
  assert.deepEqual(w.since(n), ['change.detected']);
});

test('an embedded note that is missing, renamed or empty for a while changes nothing', async () => {
  const { w, md } = await startNote(ECG); const n = w.eng.events.length, due = w.due(P);
  md.delete(NOTE); await w.eng.noteEdited(NOTE); await w.restart(); md.set(NOTE, ECG); await w.eng.noteEdited(NOTE);
  assert.deepEqual(w.since(n), []); assert.equal(w.due(P), due);
  md.set('notes/heart.md', ECG); md.delete(NOTE); // renamed in Obsidian, which rewrites the canvas
  const j = JSON.parse(JSON.stringify(withNote()).replace(NOTE, 'notes/heart.md')) as J;
  await w.put(P, j); assert.ok(!w.since(n).includes('change.quiet')); 
});

test('only the embedded section counts, not the rest of the note', async () => {
  const text = (qt: string, other: string) => `---\ntags: x\n---\n# ECG\n\n## QT **interval**\n${qt}\n\n## Axis\n${other}\n`;
  const { w, md } = await startNote(text(ECG, 'left'), '#QT **interval**'); const n = w.eng.events.length;
  md.set(NOTE, text(ECG, 'right axis deviation, with a great deal more said about it than before')); await w.eng.noteEdited(NOTE);
  assert.deepEqual(w.since(n), []);
  md.set(NOTE, text('Nothing of what was here before is left in this section of the note.', 'left')); await w.eng.noteEdited(NOTE);
  assert.deepEqual(w.since(n), ['change.detected']);
});

test('a canvas signed off before notes were followed: the note as it is now becomes the baseline, nothing is due', async () => {
  const md = new Map<string, string>(); const w = world({ [P]: withNote() }, undefined, md); await w.open(); await w.learn(P);
  const n = w.eng.events.length, due = w.due(P);
  await w.restart(() => md.set(NOTE, ECG)); assert.deepEqual(w.since(n), ['embed.seen']); assert.equal(w.due(P), due);
  await w.restart(); assert.deepEqual(w.since(n), ['embed.seen'], 'once');
  md.set(NOTE, 'Entirely different words about paced rhythms, capture and sensing failure in older devices.'); await w.eng.noteEdited(NOTE);
  assert.deepEqual(w.since(n), ['embed.seen', 'change.detected']);
});
