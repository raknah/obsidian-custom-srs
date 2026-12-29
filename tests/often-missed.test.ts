// A word or fact forgotten often says so when it comes back, and offers what may help. Nothing else changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { learn } from './key-learn.ts';
import { scheduleCard, type Grade } from '../src/core/language.ts';
import { DEFAULT_SHORT_CARD, keepsSlipping } from '../src/core/steps.ts';

const to = [...Array(5).fill('Enter'), ' ', ' ', ' '];
const slip = (lapses: number, state = 'relearning') => (v: any) => { const q = v.queue[v.i]; q.schedule = { ...q.schedule, state, lapses }; v.draw(); };
const buttons = (el: any) => el.querySelector('.csrs-slipping')?.all().filter((x: any) => x.tag === 'button').map((x: any) => x.text) ?? null;

test('real answers: only when it is back after the third miss, the sixth, and until it is learned again', () => {
  const at = (d: number, m = 0) => new Date(Date.UTC(2026, 0, 1 + d, 9, m)).toISOString();
  const rs: { day: string; at: string; rating: Grade }[] = [{ day: at(0).slice(0, 10), at: at(0), rating: 4 as Grade }], said: number[] = [];
  const now = () => scheduleCard('2026-01-01', rs as any, DEFAULT_SHORT_CARD);
  for (let n = 1; n <= 6; n++) {
    rs.push({ day: at(n * 30).slice(0, 10), at: at(n * 30), rating: 1 as Grade }); assert.equal(now().lapses, n); if (keepsSlipping(now())) said.push(n);
    rs.push({ day: at(n * 30).slice(0, 10), at: at(n * 30, 11), rating: 3 as Grade }); assert.equal(keepsSlipping(now()), false);
  }
  assert.deepEqual(said, [3, 6]);
});
test('a word: the line offers a memory, a picture and the note, and stands on the answer only', async () => {
  const s = await learn({ before: [...to, slip(3)] });
  assert.match(s.el.querySelector('.csrs-slipping')!.all().map((x) => x.text).join(' '), /Forgotten 3 times/); assert.deepEqual(buttons(s.el), ['Add a memory', 'Add a picture', 'Open the note']);
  assert.equal(s.el.querySelector('.csrs-memory-add'), null); // not offered twice
  s.el.button(/^Add a memory$/).fire('click'); assert.ok(s.el.querySelector('.is-memory'));
  const t = await learn({ before: [...to, (v: any) => { slip(3)(v); v.revealed = false; v.draw(); }] }); assert.equal(buttons(t.el), null);
});
test('a word: not at other counts, not once it is learned again, not with the setting off; and it changes nothing by itself', async () => {
  for (const f of [slip(2), slip(4), slip(3, 'review'), slip(0)]) { const s = await learn({ before: [...to, f] }); assert.equal(buttons(s.el), null); assert.ok(s.el.querySelector('.csrs-memory-add')); }
  assert.equal(buttons((await learn({ vocab: { oftenMissed: false }, before: [...to, slip(3)] })).el), null);
  const a = await learn({ before: to }), b = await learn({ before: [...to, slip(3)] }); assert.equal(JSON.parse(b.sees())[2], JSON.parse(a.sees())[2]);
});
