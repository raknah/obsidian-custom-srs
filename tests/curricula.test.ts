// Curricula chips on the dashboard: only ticked curricula count on Today, Subjects, Learn
// and drills; "No curriculum" decides the canvases with none. The Inbox and the browser show every canvas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../src/core/engine.ts';
import { SrsFiles } from '../src/core/files.ts';
import { GENERAL_SUBJECTS, type SubjectConfig } from '../src/core/subjects.ts';
import { MemStore } from './stores.ts';

const SCOPE = { haem: ['parent'], path: [], epi: [] };
const P = 'year 4/haematology/parent.canvas';
const Y4 = 'year 4/haematology/individual/y4.canvas';
const Y3 = 'year 4/haematology/individual/y3.canvas';
const NONE = 'year 4/haematology/individual/none.canvas';
const t = (id: string, text: string) => ({ id, type: 'text', text, x: 0, y: 0, width: 300, height: 100 });
const cv = (nodes: object[], extra: object = {}) => ({ nodes, edges: [], ...extra });

async function setup(cfg: Partial<SubjectConfig>) {
  const subjects: SubjectConfig = { ...GENERAL_SUBJECTS, defaultGate: 'signoff', curricula: ['year-3', 'year-4'], current: ['year-4'], ...cfg };
  let n = 0;
  const eng = new Engine({ files: new SrsFiles(new MemStore(), '.srs', 'mac'), scope: SCOPE, subjects, now: () => Date.UTC(2026, 11, 22, 8), offset: () => 120, newCid: () => `c_${++n}` });
  const stamp = { metadata: { frontmatter: {} }, claude_write: { at: '2026-12-22T09:00:00+02:00', id: 'w1' } };
  await eng.open([
    { path: P, json: cv([t('p', '## Parent\n[[y4.canvas|a]] [[y3.canvas|b]] [[none.canvas|c]]')]) },
    { path: Y4, json: cv([t('a', '## Y4\nclaim')], { ...stamp, metadata: { frontmatter: { curriculum: ['year-4'] } } }) },
    { path: Y3, json: cv([t('b', '## Y3\nclaim')], { ...stamp, metadata: { frontmatter: { curriculum: ['year-3'] } } }) },
    { path: NONE, json: cv([t('c', '## None\nclaim')], stamp) },
  ]);
  return { eng, subjects };
}

test('by default a canvas in no curriculum counts; one in another curriculum does not', async () => {
  const { eng } = await setup({});
  assert.equal(eng.hiddenBy(Y4), null);
  assert.equal(eng.hiddenBy(NONE), null);
  assert.equal(eng.hiddenBy(Y3), 'curriculum');
});

test('unticking No curriculum leaves only the ticked curricula on the dashboard; the browser and Inbox keep all', async () => {
  const { eng, subjects } = await setup({});
  for (const p of [Y4, Y3, NONE]) await eng.markReviewed(p);
  await eng.setSubjects({ ...subjects, noCurriculum: false });
  assert.equal(eng.hiddenBy(NONE), 'curriculum');
  assert.deepEqual(eng.learnQueue().queue.map((e) => e.path), [Y4], 'Learn: year-4 only');
  const [v] = eng.subjectViews(); // one subject (the general config names it by its top folder)
  assert.deepEqual([v.inReview, v.total, v.all], [1, 1, 4], 'in review, selected (year-4 only: the parent has no curriculum), total');
  // The browser: every canvas, none of them marked hidden for its curriculum.
  const rows = eng.browseCanvases();
  assert.equal(rows.length, 4);
  assert.ok(rows.every((r) => r.hidden === null), JSON.stringify(rows.map((r) => [r.path, r.hidden])));
  assert.equal(rows.find((r) => r.path === Y3)!.curriculum, 'other');
});

test('No curriculum alone means exactly the canvases in none (the feature stays on with no curriculum ticked)', async () => {
  const { eng, subjects } = await setup({});
  await eng.setSubjects({ ...subjects, current: [], noCurriculum: true });
  assert.equal(eng.hiddenBy(NONE), null);
  assert.equal(eng.hiddenBy(Y4), 'curriculum');
  assert.equal(eng.hiddenBy(Y3), 'curriculum');
  await eng.setSubjects({ ...subjects, current: [], noCurriculum: false });
  assert.equal(eng.hiddenBy(NONE), 'curriculum', 'nothing ticked: nothing counts');
  await eng.setSubjects({ ...subjects, current: [], noCurriculum: undefined });
  assert.equal(eng.hiddenBy(Y3), null, 'never used the chips and nothing studied now: the feature is off, as before');
});

test('the Inbox lists new canvases from every curriculum', async () => {
  const { eng, subjects } = await setup({});
  await eng.setSubjects({ ...subjects, noCurriculum: false });
  const inbox = eng.claudeWork().map((x) => x.path).sort();
  assert.deepEqual(inbox, [NONE, Y3, Y4].sort());
});

test('a plan remembers its curricula in the log; the days ahead and the paths that count follow the ticks', async () => {
  const { eng } = await setup({});
  const plan = await eng.savePlan({ name: 'Break', subjects: [], tags: [], deadline: null, minutes: 30, curricula: ['year-3'], noCurriculum: false });
  assert.deepEqual(eng.plans().find((p) => p.id === plan.id)!.curricula, ['year-3']);
  await eng.setActivePlan(null);
  assert.deepEqual(eng.countingPaths().sort(), [Y4, NONE, P].sort());
  assert.equal(eng.forecast(7, () => true).length, 7);
  assert.equal(eng.answeredToday(), 0);
});
