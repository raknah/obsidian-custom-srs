// Subjects: which folder names a canvas's subject, and its gate rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GENERAL_SUBJECTS, AUTHOR_SUBJECTS, gateRule, parseTagRules, sortSubjects, subjectLabel, subjectOf, subjectsOf, tagRuleText, visible } from '../src/core/subjects.ts';

test('subject is the folder at the chosen depth under the root', () => {
  assert.equal(subjectOf('year 4/haematology/individual/a.canvas', AUTHOR_SUBJECTS), 'haematology');
  assert.equal(subjectOf('year 4/pharmacology/b.canvas', AUTHOR_SUBJECTS), 'pharmacology');
  assert.equal(subjectOf('year 4/top.canvas', AUTHOR_SUBJECTS), null); // above the subject level
  assert.equal(subjectOf('year 3/x/a.canvas', AUTHOR_SUBJECTS), null); // outside the root
  assert.equal(subjectOf('year 4/_srs/a.canvas', AUTHOR_SUBJECTS), null); // underscore folders are plugin folders
  assert.equal(subjectOf('Biology/cells.canvas', GENERAL_SUBJECTS), 'Biology');
  assert.equal(subjectOf('loose.canvas', GENERAL_SUBJECTS), null);
  assert.equal(subjectOf('year 4/research/a.canvas', { ...AUTHOR_SUBJECTS, off: ['research'] }), null);
  assert.equal(subjectOf('year 4/clinical/a.canvas', AUTHOR_SUBJECTS), 'icp');
  assert.equal(subjectOf('year 4/communications/b.canvas', AUTHOR_SUBJECTS), 'icp');
  assert.equal(subjectLabel('icp', AUTHOR_SUBJECTS), 'ICP');
});

test('visibility: include and exclude folders; plugin folders never seen', () => {
  assert.ok(visible('year 4/haematology/a.canvas', AUTHOR_SUBJECTS));
  assert.ok(!visible('01 library/medicine/a.canvas', AUTHOR_SUBJECTS));
  assert.ok(!visible('year 4/_srs/x.canvas', AUTHOR_SUBJECTS));
  const cfg = { ...AUTHOR_SUBJECTS, exclude: ['year 4/research'] };
  assert.ok(!visible('year 4/research/a.canvas', cfg));
  assert.ok(visible('year 4/researchers/a.canvas', cfg)); // a folder prefix is not a folder
  assert.ok(visible('anything/a.canvas', GENERAL_SUBJECTS));
});

test('tag subjects: one canvas can sit in several subjects; only listed tags count', () => {
  const cfg = { ...GENERAL_SUBJECTS, source: 'tag' as const, include: [], tags: ['haematology', '#Pathophysiology'] };
  assert.deepEqual(subjectsOf('anywhere/x.canvas', ['blood', 'haematology', 'pathophysiology'], cfg), ['haematology', 'pathophysiology']);
  assert.deepEqual(subjectsOf('anywhere/x.canvas', ['blood'], cfg), []);
  assert.deepEqual(subjectsOf('a/x.canvas', ['blood', 'renal'], { ...cfg, tags: [] }), ['blood', 'renal']);
  assert.deepEqual(subjectsOf('year 4/haematology/x.canvas', ['renal'], AUTHOR_SUBJECTS), ['haematology']); // folder mode ignores tags
});

test('labels, gate rules and order', () => {
  assert.equal(subjectLabel('cross-discipline', AUTHOR_SUBJECTS), 'Cross-discipline');
  assert.equal(subjectLabel('organic-chemistry', GENERAL_SUBJECTS), 'Organic chemistry');
  assert.equal(gateRule('haematology', AUTHOR_SUBJECTS), 'group');
  assert.equal(gateRule('pharmacology', AUTHOR_SUBJECTS), 'signoff');
  assert.deepEqual(sortSubjects(['zoology', 'pharmacology', 'haematology', 'anatomy'], AUTHOR_SUBJECTS), ['haematology', 'pharmacology', 'anatomy', 'zoology']);
});

test('tag rules: a tag or a combination makes canvases visible anywhere; left-out folders still win', () => {
  const cfg = { ...AUTHOR_SUBJECTS, includeTags: parseTagRules('#Haematology\nimmunology + neurology'), exclude: ['archive'] };
  assert.deepEqual(cfg.includeTags, [['haematology'], ['immunology', 'neurology']]);
  assert.equal(tagRuleText(cfg.includeTags), 'haematology\nimmunology + neurology');
  assert.ok(visible('notes/hb.canvas', cfg, ['haematology']));
  assert.ok(!visible('notes/ms.canvas', cfg, ['neurology']));
  assert.ok(visible('notes/ms.canvas', cfg, ['neurology', 'immunology', 'renal']));
  assert.ok(!visible('archive/hb.canvas', cfg, ['haematology']));
  assert.ok(visible('year 4/pharmacology/a.canvas', cfg, [])); // the folder rule still holds
  assert.ok(!visible('notes/x.canvas', { ...GENERAL_SUBJECTS, includeTags: [['renal']] }, [])); // rules alone limit the vault
  assert.ok(visible('notes/x.canvas', GENERAL_SUBJECTS, [])); // nothing set: whole vault
});

test('tag rules: outside the subject folders the rule is the subject, so a tag joins the folder subject of that name', () => {
  const cfg = { ...AUTHOR_SUBJECTS, includeTags: [['haematology'], ['immunology', 'neurology']] };
  assert.deepEqual(subjectsOf('notes/hb.canvas', ['haematology'], cfg), ['haematology']);
  assert.deepEqual(subjectsOf('notes/ms.canvas', ['immunology', 'neurology'], cfg), ['immunology + neurology']);
  assert.deepEqual(subjectsOf('year 4/pharmacology/a.canvas', ['haematology'], cfg), ['pharmacology']); // the folder wins inside
  assert.equal(subjectLabel('immunology + neurology', cfg), 'Immunology + neurology');
});

test('curriculum labels: list, comma string or single value; spelling normalised; absent is empty', async () => {
  const { canvasCurricula } = await import('../src/core/meta.ts');
  const fm = (v: unknown) => ({ nodes: [], edges: [], metadata: { frontmatter: { curriculum: v } } });
  assert.deepEqual(canvasCurricula(fm(['Year 4', 'year_3', 'year-4'])), ['year-3', 'year-4']);
  assert.deepEqual(canvasCurricula(fm('year-2, year 4')), ['year-2', 'year-4']);
  assert.deepEqual(canvasCurricula({ nodes: [], edges: [] }), []);
  assert.deepEqual(canvasCurricula(fm(42)), []);
});
