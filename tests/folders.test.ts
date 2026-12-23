// Folder renames: settings and subjects follow a folder renamed in Obsidian.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { folderRenameOf, movePath, renameInList, renameInSubjects } from '../src/core/folders.ts';
import { AUTHOR_SUBJECTS, GENERAL_SUBJECTS, subjectOf } from '../src/core/subjects.ts';

test('movePath: the folder itself and what is inside it; nothing else', () => {
  assert.equal(movePath('year 4/_srs', 'year 4', 'Year 4'), 'Year 4/_srs');
  assert.equal(movePath('year 4', 'year 4', 'Year 4'), 'Year 4');
  assert.equal(movePath('year 40/x', 'year 4', 'Year 4'), null);
  assert.equal(movePath('other', 'year 4', 'Year 4'), null);
});

test('folderRenameOf: a renamed folder, a folder moved into another, a folder moved up; a file moved alone is not one', () => {
  const after = new Set(['year 4', 'year 4/haem', 'year 4/haem/individual', 'a', 'a/d', 'a/d/b', 'a/b', 'a/c', 'x', 'y']);
  const ex = (f: string) => after.has(f);
  assert.deepEqual(folderRenameOf('year 4/haematology/individual/a1.canvas', 'year 4/haem/individual/a1.canvas', ex), { from: 'year 4/haematology', to: 'year 4/haem' });
  assert.deepEqual(folderRenameOf('a/b2/c.md', 'a/d/b2/c.md', (f) => f !== 'a/b2' && (f === 'a' || f === 'a/d' || f === 'a/d/b2')), { from: 'a/b2', to: 'a/d/b2' });
  assert.deepEqual(folderRenameOf('a/b/c2/x.md', 'a/c2/x.md', (f) => ['a', 'a/b', 'a/c2'].includes(f)), { from: 'a/b/c2', to: 'a/c2' });
  assert.equal(folderRenameOf('x/note.md', 'y/note.md', ex), null); // x still exists: the note moved on its own
  assert.equal(folderRenameOf('x/note.md', 'x/renamed.md', ex), null);
  assert.equal(folderRenameOf('gone/note.md', 'y/other.md', ex), null); // the name changed too
});

test('a renamed subject folder: the subject keeps its label, gate rule and order under its new id', () => {
  const r = renameInSubjects(AUTHOR_SUBJECTS, 'year 4/haematology', 'year 4/haem');
  assert.deepEqual(r.ids, { haematology: 'haem' });
  assert.equal(r.cfg.labels.haem, 'Haematology');
  assert.equal(r.cfg.gate.haem, 'group');
  assert.ok(!('haematology' in r.cfg.gate));
  assert.equal(r.cfg.order[0], 'haem');
  assert.equal(subjectOf('year 4/haem/individual/a.canvas', r.cfg), 'haem');
});

test('a merged folder renamed: the merge follows and the subject id stays', () => {
  const r = renameInSubjects(AUTHOR_SUBJECTS, 'year 4/clinical', 'year 4/clinic');
  assert.deepEqual(r.ids, {});
  assert.equal(r.cfg.merge.clinic, 'icp');
  assert.ok(!('clinical' in r.cfg.merge));
});

test('the root renamed: folders to read and the root follow; subject ids do not change', () => {
  const r = renameInSubjects(AUTHOR_SUBJECTS, 'year 4', 'Year Four');
  assert.deepEqual(r.cfg.include, ['Year Four']);
  assert.equal(r.cfg.root, 'Year Four');
  assert.deepEqual(r.ids, {});
  assert.equal(subjectOf('Year Four/haematology/a.canvas', r.cfg), 'haematology');
});

test('a folder deeper than the subjects, or unrelated: nothing changes (same object)', () => {
  assert.equal(renameInSubjects(AUTHOR_SUBJECTS, 'year 4/haematology/individual', 'year 4/haematology/atomics').cfg, AUTHOR_SUBJECTS);
  assert.equal(renameInSubjects(AUTHOR_SUBJECTS, '03 ideas', 'ideas').cfg, AUTHOR_SUBJECTS);
  assert.equal(renameInSubjects({ ...GENERAL_SUBJECTS, source: 'tag' }, 'a', 'b').cfg.source, 'tag');
});

test('renameInList: only changed lists come back', () => {
  assert.deepEqual(renameInList(['year 4', 'other'], 'year 4', 'Y4'), ['Y4', 'other']);
  assert.equal(renameInList(['other'], 'year 4', 'Y4'), null);
});
