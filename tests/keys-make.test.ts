// A sentence of your own, and your own words: the keys the reminder shows are the keys that work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc, type El } from './adapter.ts';
import { agree, eventOf, names } from './key-check.ts';
import { learn } from './key-learn.ts';
import { DEFAULT_STUDY } from '../src/core/vocab.ts';

const FILES = { 'v/water.md': '---\ncards: vocab\nel: το νερό\n---\n\n## el\n- Πίνω νερό.\n\n## en\nwater\n', 'v/drink.md': '---\ncards: vocab\nel: πίνω\n---\n\n## el\n- Πίνω νερό.\n\n## en\nto drink\n' };
const ago = (days: number) => new Date(Date.parse('2026-12-24T12:00:00Z') - days * 86_400_000).toISOString().slice(0, 10);
/** Two words that are your, met three weeks ago: a sentence is to be made with them. */
const make = (before: ((v: any, el: El) => unknown)[] = []) => learn({ files: FILES, vocab: { newSentences: 0, sentenceNote: 'l/{language}-sentences.md', directions: { say: true, hear: false, read: false } }, before: [(v) => { v.make.h.say = async (_t: string, from: { code: string }) => ({ text: from.code === 'el' ? 'I want water.' : 'Θέλω νερό.', service: 'deepl' }); }, ...before], events: async (w) => {
  let n = 0; const put = (days: number, type: string, data: any, unit: any = null) => w.events.push({ v: 1, id: `0000${String(++n).padStart(4, '0')}`, ts: `${ago(days)}T00:00:0${n % 10}+00:00`, device: 't', type, unit, data });
  const ids = ['v/water.md', 'v/drink.md'].map((p) => w.lc.conceptAt(p).id);
  put(20, 'sentence.met', { card: 's:el:c-1', lang: 'el', text: 'Πίνω νερό.', english: 'I drink water.', fresh: 2 });
  for (const id of ids) put(20, 'vocab.exposed', { lang: 'el' }, { kind: 'concept', id });
  for (const d of [19, 19, 16, 0]) for (const c of ['s:el:c-1', ...ids.map((id) => `${id}:el:say`)]) put(d, 'vocab.review', { card: c, rating: 3, ms: 1, predicted: null, seen: 5 });
} });
const write = (_v: any, el: El) => { el.querySelector('textarea')!.type('Θέλω το νερό'); };

test('a sentence of your own: writing it, and once it is checked', async () => {
  assert.deepEqual([...names(await agree('writing', () => make([write]), [], 6, ['Mod+z']))].slice(0, 3), ['Check', 'Remind me', 'Another word']);
  const k = await agree('checked', () => make([write, async (v) => { v.make.check(); }]), [], 6, ['Mod+z']); assert.deepEqual([...names(k)].slice(0, 2), ['Keep it', 'Change it']);
});

const mine = (before: (string | ((v: any, el: El) => unknown))[] = []) => learn({ files: { 'v/wistful.md': '---\ncards: vocab\nen: wistful\n---\n\n## en\n- He looked wistful as the train left.\n\nfull of a gentle longing\n' }, vocab: { newSentences: 0, study: { ...DEFAULT_STUDY, on: true } }, before });
test('a word of your own language: its line takes Enter, and Escape leaves the line before it leaves the tab', async () => {
  const s = await mine(), box = s.el.querySelector('textarea');
  assert.ok(box, s.el.all().map((e) => e.text).filter(Boolean).join(' | '));
  box.focus(); assert.ok(names(s.keys()).includes('Leave the line')); assert.ok(names(s.keys()).includes(s.v.own.does));
  box.fire('keydown', eventOf('Escape', box)); assert.notEqual(doc.activeElement, box); assert.ok(names(s.keys()).includes('Close'));
});
