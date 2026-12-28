// Words: the keys the reminder shows are the keys that work, in every state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agree, names } from './key-check.ts';
import { learn } from './key-learn.ts';
import { wait } from './key-check.ts';

test('a new word, then its first card, before and after the answer', async () => {
  const to = Array(5).fill('Enter');
  await agree('a new word', () => learn({ before: to }), [], 4);
  await agree('its card', () => learn({ before: [...to, ' ', ' '] }), [], 4);
  await agree('its answer', () => learn({ before: [...to, ' ', ' ', ' '] }), [], 4);
});
test('the box for your own memory of a word: its own two keys, and the keys of the card are letters again', async () => {
  const box = () => learn({ before: [...Array(5).fill('Enter'), ' ', ' ', ' ', (_v, el) => { el.button(/memory|Remember|own/i).fire('click'); }] }), s = await box();
  assert.ok(s.el.querySelector('.is-memory'), s.el.all().filter((e) => e.tag === 'button').map((e) => e.text || e.attrs['aria-label']).join(' | '));
  s.el.querySelector('.is-memory')!.focus(); assert.deepEqual([...names(s.keys())], ['Save', 'Cancel']);
});
test('the end of the words, with something that comes after', async () => {
  const run = () => learn({ vocab: { newSentences: 0 }, then: { label: 'Continue with the facts', detail: '', run() {} } });
  const s = await run(); assert.equal(s.v.queue.length, 0); assert.deepEqual([...names(s.keys())], ['Continue with the facts', 'Close']);
  let went = 0; const t = await learn({ vocab: { newSentences: 0 }, then: { label: 'Continue with the facts', detail: '', run() { went++; } } }); await t.press('Enter'); await wait(); assert.equal(went, 1);
});

