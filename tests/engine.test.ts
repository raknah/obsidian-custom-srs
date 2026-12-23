// Step 7 core: the engine end to end on an in-memory store (no Obsidian). Proves the rules the
// views rely on; it does not prove the views.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../src/core/engine.ts';
import { SrsFiles } from '../src/core/files.ts';
import { lifecycle } from '../src/core/replay.ts';
import type { VaultCanvas } from '../src/core/integrity.ts';
import { MemStore } from './stores.ts';
import { GENERAL_SUBJECTS, AUTHOR_SUBJECTS, type SubjectConfig } from '../src/core/subjects.ts';

const DIR = 'year 4/_srs';
const SCOPE = { haem: ['parent'], path: [], epi: [] };
const P = 'year 4/haematology/parent.canvas';
const A1 = 'year 4/haematology/individual/a1.canvas';
const A2 = 'year 4/haematology/individual/a2.canvas';
const LONG = 'Iron deficiency → microcytic hypochromic red cells with low ferritin and raised transferrin and a raised red cell distribution width';

const t = (id: string, text: string, x = 0) => ({ id, type: 'text', text, x, y: 0, width: 300, height: 100 });
function canvas(nodes: object[], extra: Record<string, unknown> = {}) { return { nodes, edges: [], ...extra }; }
function vault(): VaultCanvas[] {
  return [
    { path: P, json: canvas([t('p1', '## Parent\n[[a1.canvas|A1]] and [[a2.canvas|A2]]')]) },
    { path: A1, json: canvas([t('n1', '## Anaemia One\n>' + LONG), t('n2', 'Second claim stays the same', 400)]) },
    { path: A2, json: canvas([t('n1', '## Anaemia Two\n>Short claim')]) },
  ];
}

function setup(start = Date.UTC(2026, 11, 20, 8, 0, 0), subjects?: SubjectConfig) {
  let now = start;
  const store = new MemStore();
  let cid = 0;
  const eng = new Engine({ files: new SrsFiles(store, DIR, 'mac'), scope: SCOPE, now: () => now, offset: () => 120, newCid: () => `c_${++cid}`,
    // These tests check the group gate, which is a setting since SPEC 16.2 (DEFAULT off).
    subjects: { ...(subjects ?? { ...GENERAL_SUBJECTS, defaultGate: 'group' }), waitForGroup: true }, scheduler: { algorithm: 'ladder' } });
  return { eng, store, advance: (days: number) => { now += days * 86_400_000; }, events: () => eng.events.map((e) => e.type) };
}
const edit = (json: Record<string, unknown>, f: (nodes: any[]) => void) => {
  const j = structuredClone(json) as { nodes: any[] };
  f(j.nodes);
  return j as unknown as Record<string, unknown>;
};
async function queued() {
  const s = setup();
  const v = vault();
  await s.eng.open(v);
  for (const p of [P, A1, A2]) await s.eng.markReviewed(p);
  return { ...s, v };
}

test('first run: every canvas gets an identity and is Draft; status.json is written; nothing joins', async () => {
  const s = setup();
  await s.eng.open(vault());
  assert.deepEqual(s.events(), ['canvas.seen', 'canvas.seen', 'canvas.seen']);
  assert.ok([P, A1, A2].every((p) => lifecycle(s.eng.canvasOf(p)!) === 'draft'));
  const status = JSON.parse(s.store.files.get(`${DIR}/status.json`)!);
  assert.equal(status.groups.parent.cleared, false);
  assert.deepEqual(s.eng.todayPlan().today, []);
});

test('gate: the last sign-off of the group queues all three; they are due tomorrow', async () => {
  const s = setup();
  await s.eng.open(vault());
  await s.eng.markReviewed(P);
  await s.eng.markReviewed(A1);
  assert.ok(!s.events().includes('queue.join'));
  await s.eng.markReviewed(A2);
  assert.deepEqual(s.events().slice(-5), ['signoff', 'group.cleared', 'queue.join', 'queue.join', 'queue.join']);
  assert.deepEqual(s.eng.todayPlan().today, []);
  s.advance(1);
  assert.equal(s.eng.todayPlan().today.length, 3);
  assert.equal(s.eng.groupViews()[0].cleared, true);
});

test('your edit while open is judged once, on close: a 20 percent rewrite counts even if saved in small steps', async () => {
  const s = await queued();
  let j = s.v[1].json!;
  for (let i = 0; i < 6; i++) {
    j = edit(j, (n) => { n[0].text += ' extra words'; });
    await s.eng.canvasChanged(A1, j, true);
  }
  assert.ok(!s.events().includes('change.detected'), 'nothing judged while open');
  await s.eng.canvasClosed(A1);
  const ev = s.eng.events.at(-1)!;
  assert.deepEqual([ev.type, ev.data.origin, ev.data.action], ['change.detected', 'his', 'apply']);
  assert.equal(lifecycle(s.eng.canvasOf(A1)!), 'changed');
  assert.equal(s.eng.schedule.items.get(s.eng.canvasOf(A1)!.cid)!.due, '2026-12-21');
});

test('small edits add up: quiet until together they count; the same version is judged once', async () => {
  const s = await queued();
  let j = s.v[1].json!;
  j = edit(j, (n) => { n[0].text = n[0].text.replace('low ferritin', 'low ferritn'); });
  await s.eng.canvasChanged(A1, j, false);
  await s.eng.canvasChanged(A1, j, false);
  assert.deepEqual(s.events().filter((x) => x.startsWith('change')), ['change.quiet']);
  j = edit(j, (n) => { n[0].text = n[0].text.replace('raised transferrin', 'raised TIBC and transferrin'); });
  await s.eng.canvasChanged(A1, j, false);
  assert.deepEqual(s.events().filter((x) => x.startsWith('change')), ['change.quiet', 'change.detected']);
  const d = s.eng.events.at(-1)!.data as { summary: { edited: number }; origin: string };
  assert.equal(d.origin, 'his-elsewhere');
});

test('edited elsewhere (closed here, stamp unchanged): your, applied, listed until dismissed', async () => {
  const s = await queued();
  await s.eng.canvasChanged(A2, edit(s.v[2].json!, (n) => { n[0].text += '\n>A whole new claim about reticulocytes'; }), false);
  const list = s.eng.changedElsewhere();
  assert.deepEqual(list.map((x) => x.path), [A2]);
  await s.eng.dismiss(list.map((x) => x.event));
  assert.deepEqual(s.eng.changedElsewhere(), []);
});

test('Claude writes a queued canvas: Changed, due today, the diff shows before and after, and one rating re-signs it', async () => {
  const s = await queued();
  s.advance(1);
  await s.eng.rate(A1, 'good', 30_000);
  s.advance(1);
  const claude = edit(s.v[1].json!, (n) => { n.push(t('n3', '#### Treatment\n>Oral iron first', 800)); });
  (claude as Record<string, unknown>).claude_write = { id: '0123456789abcdef', at: '2026-12-22T09:00:00+02:00' };
  await s.eng.canvasChanged(A1, claude, false);
  const c = s.eng.canvasOf(A1)!;
  assert.equal(lifecycle(c), 'changed');
  assert.equal(s.eng.schedule.items.get(c.cid)!.due, s.eng.today());
  assert.deepEqual(s.eng.claudeWork().map((x) => x.kind), ['changed'], 'a Claude change is in the Inbox');
  const w = s.eng.whatChanged(A1)!;
  assert.deepEqual(w.nodes.map((x) => [x.change, x.before, x.after]), [['added', null, '#### Treatment\n>Oral iron first']]);
  assert.ok(s.eng.needsResignoff(c));
  await s.eng.rate(A1, 'good', 45_000);
  assert.deepEqual(s.events().slice(-2), ['review', 'signoff']);
  assert.equal(lifecycle(s.eng.canvasOf(A1)!), 'queued');
  assert.deepEqual(s.eng.whatChanged(A1)!.nodes, []);
});

test('Claude writes a reviewed canvas before its group cleared: back to Draft, and the group waits', async () => {
  const s = setup();
  const v = vault();
  await s.eng.open(v);
  await s.eng.markReviewed(P);
  await s.eng.markReviewed(A1);
  const claude = { ...edit(v[1].json!, (n) => { n[1].text = 'Second claim rewritten by Claude entirely'; }), claude_write: { id: 'aaaa', at: 'x' } };
  await s.eng.canvasChanged(A1, claude, false);
  assert.equal(lifecycle(s.eng.canvasOf(A1)!), 'draft');
  await s.eng.markReviewed(A2);
  assert.ok(!s.events().includes('queue.join'));
  const g = s.eng.groupViews()[0];
  assert.deepEqual(g.members.map((m) => m.state), ['reviewed', 'draft', 'reviewed']);
  await s.eng.markReviewed(A1);
  assert.equal(s.events().filter((x) => x === 'queue.join').length, 3);
});

test('a Draft canvas: edits are free and not logged', async () => {
  const s = setup();
  const v = vault();
  await s.eng.open(v);
  await s.eng.canvasChanged(A1, edit(v[1].json!, (n) => { n[0].text = 'rewritten'; }), false);
  assert.deepEqual(s.events(), ['canvas.seen', 'canvas.seen', 'canvas.seen']);
});

test('rename in Obsidian: history follows; a new canvas gets an identity', async () => {
  const s = await queued();
  const cid = s.eng.canvasOf(A1)!.cid;
  await s.eng.renamed(A1, 'year 4/haematology/individual/anaemia-one.canvas');
  assert.equal(s.eng.canvasOf('year 4/haematology/individual/anaemia-one.canvas')!.cid, cid);
  await s.eng.canvasChanged('year 4/haematology/individual/new.canvas', canvas([t('x', 'new')]), false);
  assert.equal(lifecycle(s.eng.canvasOf('year 4/haematology/individual/new.canvas')!), 'draft');
});

test('settings come from the log: the daily cap and the two-button mode', async () => {
  const s = await queued();
  await s.eng.setSetting('daily.capMinutes', 25);
  await s.eng.setSetting('scheduler.buttons', 'two');
  assert.equal(s.eng.settings.daily.capMinutes, 25);
  assert.equal(s.eng.settings.scheduler.buttons, 'two');
  s.advance(1);
  assert.equal(s.eng.todayPlan().capMinutes, 25);
});

test('read only: a newer schema anywhere means no action writes anything', async () => {
  const s = setup();
  s.store.files.set(`${DIR}/log.ipad.jsonl`, JSON.stringify({ v: 2, id: '01', ts: 'x', dev: 'ipad', type: 'review', unit: null, data: {} }) + '\n');
  const before = s.store.snapshot();
  await s.eng.open(vault());
  assert.match(s.eng.readOnly!, /schema 2/);
  await assert.rejects(s.eng.markReviewed(P));
  assert.deepEqual(s.store.snapshot(), before);
  assert.match(s.eng.vaultCheck().notices[0], /Read only/);
});

test('mark reviewed warns about source lines left in, without refusing', async () => {
  const s = setup();
  const v = vault();
  v[2].json = canvas([t('n1', '## Anaemia Two\n>Short claim\n>*MED-401 W03*')]);
  await s.eng.open(v);
  assert.deepEqual((await s.eng.markReviewed(A2)).warnings, ['1 node still carries a source line']);
});

test('edits made during a review count before the rating, as if the canvas had been closed', async () => {
  const s = await queued();
  s.advance(1);
  await s.eng.canvasChanged(A1, edit(s.v[1].json!, (n) => { n.push(t('n9', '## New mechanism\n>Hepcidin blocks ferroportin', 900)); }), true);
  await s.eng.rate(A1, 'good', 50_000);
  assert.deepEqual(s.events().slice(-2), ['change.detected', 'review']);
  assert.equal(lifecycle(s.eng.canvasOf(A1)!), 'queued');
});

test('Claude writes only frontmatter: nothing to review, and your next edit is still yours', async () => {
  const s = await queued();
  const fmOnly = { ...s.v[2].json!, metadata: { frontmatter: { tags: ['haematology'] } }, claude_write: { id: 'feedbeef', at: 'x' } };
  await s.eng.canvasChanged(A2, fmOnly, false);
  assert.equal(s.events().at(-1), 'stamp.seen');
  assert.equal(lifecycle(s.eng.canvasOf(A2)!), 'queued');
  await s.eng.canvasChanged(A2, edit(fmOnly, (n) => { n[0].text += '\n>A whole new claim about reticulocytes'; }), true);
  await s.eng.canvasClosed(A2);
  assert.deepEqual([s.eng.events.at(-1)!.type, s.eng.events.at(-1)!.data.origin], ['change.detected', 'his']);
});

const withFm = (json: Record<string, unknown>, fm: Record<string, unknown>) => ({ ...json, metadata: { frontmatter: fm } });

test('hidden by frontmatter: out of Groups, never blocks the gate, never due; removing the key brings it back', async () => {
  const s = setup();
  const v = vault();
  v[2].json = withFm(v[2].json!, { srs: 'hide' });
  await s.eng.open(v);
  await s.eng.markReviewed(P);
  await s.eng.markReviewed(A1);
  assert.equal(s.events().filter((x) => x === 'queue.join').length, 2, 'A2 hidden: the group clears without it');
  const g = s.eng.groupViews()[0];
  assert.deepEqual([g.members.map((m) => m.name), g.hidden], [['parent', 'a1'], 1]);
  assert.equal(s.eng.hiddenBy(A2), 'frontmatter');
  const status = JSON.parse(s.store.files.get(`${DIR}/status.json`)!);
  assert.deepEqual([status.canvases[A2].state, status.canvases[A2].hidden_by], ['hidden', 'frontmatter']);
  await s.eng.canvasChanged(A2, vault()[2].json!, false);
  assert.equal(s.eng.hiddenBy(A2), null);
  assert.equal(s.eng.groupViews()[0].members.length, 3);
});

test('hidden by the button: logged, never touches the canvas, leaves Today; Show again restores it', async () => {
  const s = await queued();
  s.advance(1);
  await s.eng.setExcluded(A2, true);
  assert.equal(s.eng.hiddenBy(A2), 'button');
  assert.deepEqual(s.eng.todayPlan().today.map((x) => s.eng.pathOf(x.cid)).sort(), [A1, P].sort());
  await s.eng.setExcluded(A2, false);
  assert.equal(s.eng.todayPlan().today.length, 3);
});

test('a hidden canvas leaves the Inbox: the outside-groups count drops', async () => {
  const s = setup();
  const v = [...vault(), { path: 'year 4/haematology/individual/stray.canvas', json: withFm(canvas([t('x', 'stray')]), { srs: ['Hide'] }) },
    { path: 'year 4/haematology/individual/stray2.canvas', json: canvas([t('x', 'stray two')]) }];
  await s.eng.open(v);
  const f = s.eng.vaultCheck().findings.find((x) => x.kind === 'outside-groups')!;
  assert.deepEqual([f.paths, f.message.split(' ')[0]], [['year 4/haematology/individual/stray2.canvas'], '1']);
});

test('study by tag: all chosen tags must match; Review all matching now includes canvases not yet due', async () => {
  const s = setup();
  const v = vault();
  v[0].json = withFm(v[0].json!, { tags: ['haematology'] });
  v[1].json = withFm(v[1].json!, { tags: ['#Haematology', 'immunology', 'autoimmune'] });
  v[2].json = withFm(v[2].json!, { tags: 'haematology, immunology' });
  await s.eng.open(v);
  for (const p of [P, A1, A2]) await s.eng.markReviewed(p);
  assert.deepEqual(s.eng.tagCounts(), [{ tag: 'haematology', n: 3 }, { tag: 'immunology', n: 2 }, { tag: 'autoimmune', n: 1 }]);
  assert.deepEqual(s.eng.todayPlan(['haematology']).today, [], 'nothing due on the day they join');
  assert.deepEqual(s.eng.matchingNow(['immunology', 'autoimmune']).map((c) => s.eng.pathOf(c)), [A1]);
  s.advance(1);
  assert.deepEqual(s.eng.todayPlan(['immunology', 'HAEMATOLOGY']).today.map((x) => s.eng.pathOf(x.cid)).sort(), [A1, A2]);
});


test('undo the last rating: the schedule returns to where it was; the log keeps both events', async () => {
  const s = await queued();
  s.advance(1);
  const cid = s.eng.canvasOf(A1)!.cid;
  const before = s.eng.schedule.items.get(cid)!.due;
  await s.eng.rate(A1, 'easy', 20_000);
  assert.notEqual(s.eng.schedule.items.get(cid)!.due, before);
  assert.deepEqual(await s.eng.undoLastReview(), { path: A1 });
  assert.equal(s.eng.schedule.items.get(cid)!.due, before);
  assert.deepEqual(s.events().slice(-2), ['review', 'review.undone']);
  assert.equal(s.eng.canvasOf(A1)!.reviews.length, 0);
  assert.equal(s.eng.lastReview(), null, 'nothing left to undo');
  assert.equal(s.eng.todayPlan().today.length, 3, 'due again today');
});

test('undo a Rate and mark reviewed: the Claude change is pending again', async () => {
  const s = await queued();
  s.advance(1);
  const claude = { ...edit(s.v[1].json!, (n) => { n.push(t('n3', '#### Treatment\n>Oral iron first', 800)); }), claude_write: { id: 'c1', at: 'x' } };
  await s.eng.canvasChanged(A1, claude, false);
  await s.eng.rate(A1, 'good', 30_000);
  assert.equal(lifecycle(s.eng.canvasOf(A1)!), 'queued');
  await s.eng.undoLastReview();
  assert.equal(lifecycle(s.eng.canvasOf(A1)!), 'changed');
});

test('interval preview matches what a rating then does; forecast counts due canvases per day', async () => {
  const s = await queued();
  assert.deepEqual(s.eng.forecast(3).map((d) => d.count), [0, 3, 0]);
  s.advance(1);
  const pre = s.eng.previewDays(A1);
  assert.deepEqual(pre, { again: 1, hard: 1, good: 3, easy: 7 });
  await s.eng.rate(A1, 'good', 10_000);
  assert.equal(s.eng.itemOf(A1)!.due, '2026-12-24');
  assert.equal(s.eng.itemOf(A1)!.interval, 3);
  assert.deepEqual(s.eng.forecast(4).map((d) => d.count), [2, 0, 0, 1]);
});

test('the week ahead: canvases over the day\'s minutes come on the next days', async () => {
  const s = await queued();
  s.advance(1);
  assert.deepEqual(s.eng.forecast(4).map((d) => d.count), [3, 0, 0, 0]);
  await s.eng.setSetting('daily.capMinutes', 0.01); // the first is always taken, so one a day
  assert.equal(s.eng.learnQueue().counts.due, 1);
  assert.deepEqual(s.eng.forecast(4).map((d) => d.count), [1, 1, 1, 0]);
  assert.ok(s.eng.forecast(4).every((d) => (d.count > 0) === (d.minutes > 0)));
});

test('the daily minutes are a real limit for canvases: rated ones use them up; keep going starts a fresh stretch', async () => {
  const s = await queued();
  s.advance(1);
  await s.eng.setSetting('daily.capMinutes', 0.01); // the first is always taken, so one at a time
  const due = () => { const q = s.eng.learnQueue(); return [q.counts.due, q.over]; };
  assert.deepEqual(due(), [1, 2]);
  await s.eng.rate(s.eng.learnQueue().queue[0].path, 'good', 10_000);
  assert.deepEqual(due(), [0, 2], 'no second one the same day');
  assert.equal(s.eng.todayPlan().today.length, 0);
  assert.deepEqual(s.eng.forecast(3).map((d) => d.count), [0, 1, 1]);
  await s.eng.undoLastReview();
  assert.deepEqual(due(), [1, 2], 'an undone rating gives its minutes back');
  await s.eng.rate(s.eng.learnQueue().queue[0].path, 'good', 10_000);
  s.eng.keepGoingFrom = s.eng.nowIso();
  assert.deepEqual(due(), [1, 1]);
  s.advance(1);
  assert.deepEqual(due(), [1, 1], 'a new day has its own minutes; yesterday\'s press is over');
});

test('a drill takes nothing from the minutes for due canvases', async () => {
  const s = await queued();
  s.advance(1);
  await s.eng.setSetting('daily.capMinutes', 0.01);
  await s.eng.drill(A1, 'good', 10_000);
  assert.equal(s.eng.learnQueue().counts.due, 1);
});

test('first-pass progress per subject names the unfinished group closest to clearing', async () => {
  const s = setup(undefined, AUTHOR_SUBJECTS);
  await s.eng.open(vault());
  await s.eng.markReviewed(A1);
  const haem = s.eng.firstPass().find((x) => x.subject === 'haematology')!;
  assert.deepEqual([haem.members, haem.done, haem.groups, haem.cleared, haem.next],
    [3, 1, 1, 0, { kind: 'group', key: 'parent', label: 'parent', left: 2 }]);
});

const PH = 'year 4/pharmacology/beta-blockers.canvas';
const STRAY = 'year 4/haematology/individual/stray.canvas';
const subjectVault = () => [...vault(),
  { path: PH, json: canvas([t('b1', '## Beta blockers\n>Block beta-1 receptors')]) },
  { path: STRAY, json: canvas([t('s1', '## Stray\n>In no group')]) }];

test('subjects: a canvas in no group joins on sign-off in a sign-off subject, and waits in a group subject when set to wait', async () => {
  const s = setup(undefined, { ...AUTHOR_SUBJECTS, orphans: 'wait' });
  await s.eng.open(subjectVault());
  await s.eng.markReviewed(PH);
  assert.deepEqual(s.events().slice(-2), ['signoff', 'queue.join']);
  assert.equal(s.eng.events[s.eng.events.length - 1].data.group, 'subject:pharmacology');
  await s.eng.markReviewed(STRAY);
  assert.equal(s.events()[s.events().length - 1], 'signoff');
  assert.equal(s.eng.canvasOf(STRAY)!.queued, null);
  s.advance(1);
  assert.deepEqual(s.eng.todayPlan().today.map((x) => s.eng.pathOf(x.cid)), [PH]);
});

test('subjects by tag: a canvas outside the subject folders is found by its tag; visibility hides a folder', async () => {
  const lib = 'notes/blood/hb.canvas';
  const v = [...subjectVault(), { path: lib, json: canvas([t('h1', '## Haemoglobin\n>Tetramer')], { metadata: { frontmatter: { tags: ['haematology'] } } }) }];
  const s = setup(undefined, { ...AUTHOR_SUBJECTS, source: 'tag', include: [], tags: ['haematology'] });
  await s.eng.open(v);
  const haem = s.eng.subjectViews().find((x) => x.id === 'haematology')!;
  assert.deepEqual(haem.loose.map((m) => m.path), [lib]);
  await s.eng.setSubjects({ ...AUTHOR_SUBJECTS, exclude: ['year 4/pharmacology'] });
  assert.equal(s.eng.hiddenBy(PH), 'scope');
  assert.ok(!s.eng.subjectViews().some((x) => x.id === 'pharmacology'));
  assert.equal(s.eng.hiddenBy(lib), 'scope'); // outside year 4 in folder mode
});

test('subjects: by default a canvas no parent links joins on its own sign-off, even in a group subject', async () => {
  const s = setup(undefined, AUTHOR_SUBJECTS);
  await s.eng.open(subjectVault());
  assert.equal(s.eng.subjectViews()[0].loose.find((m) => m.path === STRAY)!.joins, true);
  await s.eng.markReviewed(STRAY);
  assert.equal(s.eng.events.at(-1)!.data.group, 'subject:haematology');
  s.advance(1);
  assert.deepEqual(s.eng.todayPlan().today.map((x) => s.eng.pathOf(x.cid)), [STRAY]);
  // The group gate is untouched: a group member still waits for its whole group.
  await s.eng.markReviewed(A1);
  assert.equal(s.eng.canvasOf(A1)!.queued, null);
});

test('subject views list every subject in order, with loose canvases and a Learn target', async () => {
  const s = setup(undefined, AUTHOR_SUBJECTS);
  await s.eng.open(subjectVault());
  const v = s.eng.subjectViews();
  assert.deepEqual(v.map((x) => [x.id, x.label, x.gate, x.total]), [['haematology', 'Haematology', 'group', 4], ['pharmacology', 'Pharmacology', 'signoff', 1]]);
  assert.deepEqual(v[0].loose.map((m) => m.path), [STRAY]);
  const ph = s.eng.firstPass().find((x) => x.subject === 'pharmacology')!;
  assert.deepEqual(ph.next, { kind: 'subject', key: 'pharmacology', label: 'Pharmacology', left: 1 });
  await s.eng.markReviewed(PH);
  assert.equal(s.eng.firstPass().find((x) => x.subject === 'pharmacology')!.next, null);
});

test('study plan: Today shows only the plan, with its budget; others are counted as outside', async () => {
  const s = setup(undefined, AUTHOR_SUBJECTS);
  await s.eng.open(subjectVault());
  for (const p of [P, A1, A2, PH]) await s.eng.markReviewed(p);
  s.advance(1);
  assert.equal(s.eng.todayPlan().today.length, 4);
  const plan = await s.eng.savePlan({ name: 'Break', subjects: ['pharmacology'], tags: [], deadline: null, minutes: 25 });
  assert.equal(s.eng.activePlan()!.id, plan.id);
  const t = s.eng.todayPlan();
  assert.deepEqual([t.today.map((x) => t.paths[x.cid]), t.outside, t.capMinutes], [[PH], 3, 25]);
  await s.eng.setActivePlan(null);
  assert.equal(s.eng.todayPlan().today.length, 4);
});

test('study plan: a review under an exam plan uses its date as the interval cap, and replay agrees', async () => {
  const s = setup(undefined, AUTHOR_SUBJECTS);
  await s.eng.open(subjectVault());
  await s.eng.markReviewed(PH);
  await s.eng.savePlan({ name: 'Short', subjects: ['pharmacology'], tags: [], deadline: '2026-12-29', minutes: 30, examCap: true });
  s.advance(1); // 21 Dec: 9 days left, room for 4 reviews -> cap 2 days
  assert.equal(s.eng.previewDays(PH).easy, 2);
  await s.eng.rate(PH, 'easy', 5000);
  assert.equal(s.eng.itemOf(PH)!.due, '2026-12-23');
  const last = s.eng.events.filter((e) => e.type === 'review').pop()!;
  assert.equal(last.data.deadline, '2026-12-29');
  await s.eng.setActivePlan(null); // the review keeps its deadline after the plan is off
  assert.equal(s.eng.itemOf(PH)!.due, '2026-12-23');
});

test('study plan: progress counts what is left to learn per day; invalid plans are refused', async () => {
  const s = setup(undefined, AUTHOR_SUBJECTS);
  await s.eng.open(subjectVault());
  await s.eng.savePlan({ name: 'Haem', subjects: ['haematology'], tags: [], deadline: '2026-12-21', minutes: 60 });
  await s.eng.markReviewed(A1);
  assert.deepEqual((({ daysLeft, total, toLearn, perDay }) => ({ daysLeft, total, toLearn, perDay }))(s.eng.planProgress()!), { daysLeft: 2, total: 4, toLearn: 3, perDay: 2 });
  assert.deepEqual(s.eng.firstPass().map((f) => f.subject), ['haematology']);
  await assert.rejects(s.eng.savePlan({ name: 'Bad', subjects: [], tags: [], deadline: '3 Jan', minutes: 30 }));
  await s.eng.deletePlan(s.eng.activePlan()!.id);
  assert.equal(s.eng.activePlan(), null);
});

test('study plan: a deadline that is not an exam leaves intervals alone', async () => {
  const s = setup(undefined, AUTHOR_SUBJECTS);
  await s.eng.open(subjectVault());
  await s.eng.markReviewed(PH);
  await s.eng.savePlan({ name: 'Break', subjects: ['pharmacology'], tags: [], deadline: '2026-12-29', minutes: 30 });
  s.advance(1);
  assert.equal(s.eng.previewDays(PH).easy, 7);
});

test('cards: a rating logs the cards and the misses; the misses are shown next time; undo clears them', async () => {
  const s = await queued();
  s.advance(1);
  await s.eng.rate(A1, 'good', 9000, ['n2', 'not-a-card']);
  const r = s.eng.events.filter((e) => e.type === 'review').pop()!;
  assert.deepEqual([r.data.card_ids, r.data.missed], [['n1', 'n2'], ['n2']]);
  assert.deepEqual(s.eng.lastMissed(A1), ['n2']);
  await s.eng.undoLastReview();
  assert.deepEqual(s.eng.lastMissed(A1), []);
});

test('cards: under FSRS a miss shortens the previewed intervals', async () => {
  const s = setup();
  const eng = new Engine({ files: s.eng['files'], scope: SCOPE, now: () => Date.UTC(2026, 11, 22, 8), offset: () => 120, newCid: (() => { let k = 0; return () => `f_${++k}`; })() });
  await eng.open(vault());
  for (const p of [P, A1, A2]) await eng.markReviewed(p);
  const none = eng.previewDays(A1), one = eng.previewDays(A1, ['n1']);
  assert.ok(one.good <= none.good && one.easy <= none.easy && (one.good < none.good || one.easy < none.easy), JSON.stringify([none, one]));
});

test('tag rules: a tagged canvas outside the folders shows under the folder subject and joins on sign-off, despite its group gate', async () => {
  const lib = 'notes/blood/hb.canvas';
  const v = [...subjectVault(), { path: lib, json: canvas([t('h1', '## Haemoglobin\n>Tetramer')], { metadata: { frontmatter: { tags: ['haematology'] } } }) }];
  const s = setup(undefined, { ...AUTHOR_SUBJECTS, includeTags: [['haematology']], orphans: 'wait' });
  await s.eng.open(v);
  assert.equal(s.eng.hiddenBy(lib), null);
  assert.ok(s.eng.subjectViews().find((x) => x.id === 'haematology')!.loose.some((m) => m.path === lib));
  await s.eng.markReviewed(lib);
  assert.ok(s.eng.canvasOf(lib)!.queued);
  await s.eng.markReviewed(STRAY); // in the Haematology folder, in no group: still waits
  assert.equal(s.eng.canvasOf(STRAY)!.queued, null);
});

test('review fixes 2026-12-20: tag-included canvases count in first pass and can be learned in a group subject', async () => {
  const lib = 'notes/blood/hb.canvas';
  const v = [...subjectVault(), { path: lib, json: canvas([t('h1', '## Haemoglobin\n>Tetramer')], { metadata: { frontmatter: { tags: ['haematology'] } } }) }];
  const s = setup(undefined, { ...AUTHOR_SUBJECTS, includeTags: [['haematology']], orphans: 'wait' });
  await s.eng.open(v);
  const haem = s.eng.subjectViews().find((x) => x.id === 'haematology')!;
  assert.deepEqual(haem.loose.map((m) => [m.path, m.joins]).sort(), [[lib, true], [STRAY, false]]);
  const before = s.eng.firstPass().find((x) => x.subject === 'haematology')!;
  for (const p of [P, A1, A2]) await s.eng.markReviewed(p); // the group clears
  const after = s.eng.firstPass().find((x) => x.subject === 'haematology')!;
  assert.equal(after.members, before.members);
  assert.deepEqual(after.next, { kind: 'subject', key: 'haematology', label: 'Haematology', left: 1 });
  await s.eng.markReviewed(lib);
  assert.equal(s.eng.firstPass().find((x) => x.subject === 'haematology')!.next, null);
});

test('review fixes 2026-12-20: the week ahead follows the active plan; colours do not move with it', async () => {
  const s = setup(undefined, AUTHOR_SUBJECTS);
  await s.eng.open(subjectVault());
  for (const p of [P, A1, A2, PH]) await s.eng.markReviewed(p);
  s.advance(1);
  const slot = s.eng.slotOf('pharmacology');
  assert.equal(s.eng.forecast(7)[0].count, 4);
  await s.eng.savePlan({ name: 'Break', subjects: ['pharmacology'], tags: [], deadline: null, minutes: 25 });
  assert.equal(s.eng.forecast(7)[0].count, 1);
  assert.equal(s.eng.slotOf('pharmacology'), slot);
  assert.equal(s.eng.subjectSlot(PH), slot);
});

test('review fixes 2026-12-20: a rating the button mode does not offer is refused and logs nothing', async () => {
  const s = await queued();
  await s.eng.setSetting('scheduler.buttons', 'two');
  s.advance(1);
  const n = s.eng.events.length;
  await assert.rejects(() => s.eng.rate(A1, 'hard', 1000), /not a rating with two buttons/);
  assert.equal(s.eng.events.length, n);
  await s.eng.rate(A1, 'pass', 1000);
  assert.equal(s.eng.events.at(-1)!.type, 'review');
});

// ---- curriculum: the current flag ----------------------------------------

const Y4: SubjectConfig = { ...AUTHOR_SUBJECTS, current: 'year-4' };

test('curriculum: a canvas labelled for other years only is out of the gate and Today; unlabelled counts as current', async () => {
  const s = setup(undefined, Y4);
  const v = vault();
  v[2].json = withFm(v[2].json!, { curriculum: ['year-1', 'Year 2'] });
  v[1].json = withFm(v[1].json!, { curriculum: 'year 4' }); // spelling is normalised
  await s.eng.open(v);
  assert.deepEqual([s.eng.curriculumOf(P), s.eng.curriculumOf(A1), s.eng.curriculumOf(A2)], ['unlabelled', 'current', 'other']);
  assert.equal(s.eng.hiddenBy(A2), 'curriculum');
  assert.deepEqual(s.eng.unlabelled(), [P]);
  await s.eng.markReviewed(P);
  await s.eng.markReviewed(A1);
  assert.equal(s.events().filter((x) => x === 'queue.join').length, 2, 'A2 never holds the group back');
  assert.equal(s.eng.groupViews()[0].cleared, true);
  s.advance(1);
  assert.deepEqual(s.eng.todayPlan().today.map((x) => s.eng.pathOf(x.cid)).sort(), [A1, P].sort());
  const status = JSON.parse(s.store.files.get(`${DIR}/status.json`)!);
  assert.deepEqual([status.canvases[A2].curriculum, status.canvases[P].curriculum, status.groups.parent.cleared], ['other', 'unlabelled', true]);
});

test('curriculum: a signed-off earlier-year member still joins with its group, so a plan with earlier years can review it', async () => {
  const s = setup(undefined, Y4);
  const v = vault();
  v[2].json = withFm(v[2].json!, { curriculum: ['year-3'] });
  await s.eng.open(v);
  for (const p of [P, A1, A2]) await s.eng.markReviewed(p);
  assert.equal(s.events().filter((x) => x === 'queue.join').length, 3);
  s.advance(1);
  assert.equal(s.eng.todayPlan().today.length, 2, 'paused while no plan includes earlier years');
  const plan = await s.eng.savePlan({ name: 'Everything', subjects: [], tags: [], deadline: null, minutes: 60, earlier: true });
  assert.equal(s.eng.countInPlan(plan), 3);
  assert.equal(s.eng.countInPlan({ ...plan, earlier: false }), 2);
  assert.equal(s.eng.todayPlan().today.length, 3, 'its schedule was kept, not lost');
});

test('curriculum: your right-click override beats the label, is logged, and clears back to the label', async () => {
  const s = setup(undefined, Y4);
  const v = vault();
  v[2].json = withFm(v[2].json!, { curriculum: ['year-3'] });
  await s.eng.open(v);
  await s.eng.setCurrent(A2, true);
  assert.equal(s.eng.curriculumOf(A2), 'current');
  await s.eng.setCurrent(A1, false);
  assert.equal(s.eng.curriculumOf(A1), 'other');
  assert.deepEqual(s.eng.events.at(-1)!.data, { curriculum: 'year-4', member: false });
  await s.eng.setCurrent(A2, null);
  assert.equal(s.eng.curriculumOf(A2), 'other');
  // The canvas JSON is never written: only the log changes.
  assert.ok([...s.store.files.keys()].every((k) => !k.endsWith('.canvas')));
});

test('curriculum: with no current curriculum set the feature is off and labels change nothing', async () => {
  const s = setup(undefined, { ...AUTHOR_SUBJECTS, current: null });
  const v = vault();
  v[2].json = withFm(v[2].json!, { curriculum: ['year-1'] });
  await s.eng.open(v);
  assert.equal(s.eng.curriculumOf(A2), null);
  assert.equal(s.eng.hiddenBy(A2), null);
  assert.deepEqual(s.eng.unlabelled(), []);
  await assert.rejects(() => s.eng.setCurrent(A2, true), /No curriculum is being studied now/);
});

// ---- Inbox = Claude's work; parents found automatically ---------------------

test('Inbox: a canvas Claude wrote and you never reviewed is listed newest first; your own new canvas is not; review clears it', async () => {
  const s = setup(undefined, Y4);
  const v = vault();
  const stamp = (j: Record<string, unknown>, at: string) => ({ ...j, claude_write: { id: at.replace(/\D/g, '').slice(0, 16).padEnd(16, '0'), at } });
  v[1].json = stamp(v[1].json!, '2026-12-20T09:00:00+02:00');
  v[2].json = stamp(v[2].json!, '2026-12-20T10:30:00+02:00');
  await s.eng.open(v);
  assert.deepEqual(s.eng.claudeWork().map((x) => [x.path, x.kind, x.at]), [[A2, 'new', '2026-12-20T10:30:00+02:00'], [A1, 'new', '2026-12-20T09:00:00+02:00']]);
  assert.ok(!s.eng.claudeWork().some((x) => x.path === P), 'unstamped: his own, not Claude work');
  await s.eng.markReviewed(A2);
  assert.deepEqual(s.eng.claudeWork().map((x) => x.path), [A1]);
  await s.eng.setCurrent(A1, false);
  // Your rule changed 2026-12-22 ("all new canvases visible in the inbox"): another curriculum no longer hides it here.
  assert.deepEqual(s.eng.claudeWork().map((x) => x.path), [A1], 'not current: still in the Inbox');
  await s.eng.setExcluded(A1, true);
  assert.deepEqual(s.eng.claudeWork(), [], 'hidden with Hide: out of the Inbox');
});

test('Inbox: problems moved to the vault check; the Inbox holds no findings', async () => {
  const s = setup(undefined, AUTHOR_SUBJECTS);
  await s.eng.open(subjectVault());
  const f = s.eng.vaultCheck().findings.find((x) => x.kind === 'outside-groups')!;
  assert.deepEqual(f.paths, [STRAY]);
  assert.match(f.message, /joins the queue when you review it/);
  assert.deepEqual(s.eng.claudeWork(), [], 'a vault problem is not Claude work');
});

test('parents: a subject-root canvas missing from the parent list still forms a group (allParents)', async () => {
  const NEW = 'year 4/haematology/new-parent.canvas';
  const v = [...subjectVault(), { path: NEW, json: canvas([t('q1', '## New parent\n[[stray.canvas|Stray]]')]) }];
  const on = setup(undefined, AUTHOR_SUBJECTS);
  await on.eng.open(v);
  assert.ok(on.eng.groupViews().some((g) => g.parent === 'new-parent' && g.members.some((m) => m.name === 'stray')));
  assert.equal(on.eng.subjectViews()[0].loose.length, 0);
  const store = new MemStore();
  const off = new Engine({ files: new SrsFiles(store, DIR, 'mac'), scope: SCOPE, now: () => Date.UTC(2026, 11, 20, 8), offset: () => 120, subjects: { ...AUTHOR_SUBJECTS, waitForGroup: true }, allParents: false, scheduler: { algorithm: 'ladder' } });
  await off.open(v);
  assert.ok(!off.groupViews().some((g) => g.parent === 'new-parent'));
});

test('curriculum: marking many at once logs only real changes, and the views can show other years for marking', async () => {
  const s = setup(undefined, Y4);
  await s.eng.open(vault());
  const before = s.eng.events.length;
  assert.equal(await s.eng.setCurrentMany([P, A1, A2], true), 3);
  assert.equal(await s.eng.setCurrentMany([P, A1, A2], true), 0, 'already current: nothing logged');
  assert.equal(s.eng.events.length - before, 3);
  await s.eng.setCurrent(A2, false);
  assert.ok(!s.eng.groupViews()[0].members.some((m) => m.path === A2), 'not current: out of the normal view');
  assert.ok(s.eng.groupViews(true)[0].members.some((m) => m.path === A2), 'but shown when marking years');
  assert.equal(s.eng.subjectViews(true)[0].total, 3);
});

test('curricula: put a canvas in year-3 or year-4, then choose what is studied now; several at once; the file and your choices combine', async () => {
  const s = setup(undefined, { ...AUTHOR_SUBJECTS, curricula: ['Year 3', 'Year 4'], current: [] });
  const v = vault();
  v[2].json = withFm(v[2].json!, { curriculum: ['year-3'] });
  await s.eng.open(v);
  assert.deepEqual(s.eng.knownCurricula().map((c) => [c.id, c.label, c.now]), [['year-3', 'Year 3', false], ['year-4', 'Year 4', false]]);
  assert.equal(s.eng.curriculumOf(A2), null, 'nothing studied now: the feature is off');
  await s.eng.setCurriculum([P, A1], 'Year 4', true);
  await s.eng.setCurriculum([A1], 'year-3', true);
  assert.deepEqual(s.eng.curriculaOf(A1), ['year-3', 'year-4']);
  await s.eng.setSubjects({ ...AUTHOR_SUBJECTS, curricula: ['Year 3', 'Year 4'], current: ['year-4'] });
  assert.deepEqual([P, A1, A2].map((p) => s.eng.curriculumOf(p)), ['current', 'current', 'other']);
  await s.eng.setSubjects({ ...AUTHOR_SUBJECTS, curricula: ['Year 3', 'Year 4'], current: ['year-3', 'year-4'] });
  assert.equal(s.eng.curriculumOf(A2), 'current', 'two studied at once');
  await s.eng.setCurriculum([A2], 'year-3', false); // you take it out of the year its file names
  assert.deepEqual([s.eng.curriculaOf(A2), s.eng.curriculumOf(A2)], [[], 'other']);
  await s.eng.setCurriculum([A2], 'year-3', null); // back to the file
  assert.deepEqual(s.eng.curriculaOf(A2), ['year-3']);
  // A name that is not a university year works the same.
  await s.eng.setCurriculum([P], 'Step 1', true);
  assert.ok(s.eng.knownCurricula().some((c) => c.id === 'step-1'));
  assert.ok([...s.store.files.keys()].every((k) => !k.endsWith('.canvas')), 'canvases never written');
});

test('SPEC 16.2: by default sign-off makes a New card at once, without waiting for the group', async () => {
  const store = new MemStore();
  let cid = 0;
  const eng = new Engine({ files: new SrsFiles(store, DIR, 'mac'), scope: SCOPE, now: () => Date.UTC(2026, 11, 20, 8), offset: () => 120,
    newCid: () => `c_${++cid}`, subjects: { ...GENERAL_SUBJECTS, defaultGate: 'group' } });
  await eng.open(vault());
  await eng.markReviewed(A1);
  assert.deepEqual(eng.events.map((e) => e.type).slice(-2), ['signoff', 'queue.join']);
  const it = eng.schedule.items.get(eng.canvasOf(A1)!.cid)!;
  assert.equal(it.state, 'new');
  assert.equal(it.due, '2026-12-20');
});
