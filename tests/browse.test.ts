// The browser's search language (core/browse-query.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matches, parseQuery } from '../src/core/browse-query.ts';

const row = { text: 'membranous-nephropathy year 4/pathophysiology revisit iron', fields: { is: ['queued', 'due'], tag: ['renal/glomerular', 'nephrotic'], curriculum: ['year-4'], subject: ['pathophysiology'] } };
const q = (s: string) => matches(row, parseQuery(s));

test('browser search: words, fields, negation, quotes, nested tags, accents', () => {
  assert.ok(q('membranous'));
  assert.ok(q('is:queued tag:renal'));
  assert.ok(q('tag:renal/glomerular'));
  assert.ok(!q('tag:ren'), 'a tag matches whole, or as a parent');
  assert.ok(q('cur:year-4 -is:hidden'));
  assert.ok(!q('-is:due'));
  assert.ok(q('"revisit iron"'));
  assert.ok(!q('"iron revisit"'));
  assert.ok(q('s:patho'));
  assert.ok(matches({ text: 'το νερό water', fields: {} }, parseQuery('νερο')), 'accents ignored');
  assert.ok(q(''), 'empty matches all');
});
