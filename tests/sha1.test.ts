// The SHA-1 written here against Node's own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { sha1Hex } from '../src/core/sha1.ts';

test('pure SHA-1 equals node:crypto on edge lengths and Unicode', () => {
  const cases = ['', 'a', 'abc', '😀 ***HbH*** → PROTEINURIA', '\u00a0\u2028\ufeff'];
  for (let n = 50; n < 140; n++) cases.push('x'.repeat(n)); // block-boundary lengths 55, 56, 63, 64, 119, 120, 128
  cases.push('é'.repeat(5000));
  for (const s of cases) {
    assert.equal(sha1Hex(s), createHash('sha1').update(s, 'utf8').digest('hex'), JSON.stringify(s.slice(0, 20)));
  }
});
