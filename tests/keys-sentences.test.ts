// Sentences: the keys the reminder shows are the keys that work, in every state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agree, names } from './key-check.ts';
import { learn } from './key-learn.ts';

test('sentences: shown whole, asked, answered', async () => {
  assert.ok(names(await agree('shown whole', () => learn({}), [], 4)).includes('Next'));
  assert.ok(names(await agree('asked', () => learn({ before: ['Enter'] }), [], 4)).includes('Next word'));
  assert.ok(names(await agree('answered', () => learn({ before: ['Enter', 'Enter'] }), [' '], 4)).includes('Good'));
});
