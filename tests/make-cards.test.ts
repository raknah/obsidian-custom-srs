// Making a sentence in Learn, on the Obsidian side. Stubs, not Obsidian: what happens when keys are pressed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, page, type El } from './adapter.ts';
import { noteVault } from './note-vault.ts';

const EL = { code: 'el', name: 'Greek', dir: 'ltr', now: true };
const COURSE = { lang: 'el', marks: false, doubled: true, latin: [['th', 'θ'], ['e', 'ε'], ['i', 'ι'], ['l', 'λ'], ['n', 'ν'], ['o', 'ο'], ['p', 'π'], ['r', 'ρ'], ['t', 'τ']], sounds: [['ω', 'ο'], ['ς', 'σ']], numbers: [], items: [
  { id: '1', text: 'Πίνω νερό.', english: 'I drink water.', adds: { word: 'νερό' }, words: ['πίνω', 'νερό'], audio: '1.m4a' },
  { id: '2', text: 'Δεν θέλω κρασί.', english: "I don't want wine.", adds: { word: 'κρασί' }, words: [null, 'θέλω', 'κρασί'] }],
lexicon: { 'πίνω': { head: 'πίνω', english: 'to drink', pos: 'verb' }, 'νερό': { head: 'το νερό', english: 'water', pos: 'noun', audio: 'w.m4a' }, 'κρασί': { head: 'το κρασί', english: 'wine', pos: 'noun' }, 'θέλω': { head: 'θέλω', english: 'to want', pos: 'verb' } } };
const text = (e: El): string => e.all().map((x) => x.text).join(' ');
const settled = () => new Promise((r) => setTimeout(r, 5));
const ago = (days: number) => new Date(Date.parse('2026-12-24T12:00:00Z') - days * 86_400_000).toISOString().slice(0, 10);
const { VocabView } = adapter<{ VocabView: new (leaf: unknown, plugin: unknown) => any }>('src/obsidian/vocab-view.ts');

/** Two words that are your: πίνω and το νερό, met three weeks ago. `studied`: your last day of study, how many days ago. */
async function open(more: { studied?: number; vocab?: Record<string, unknown>; say?: any } = {}) {
  const w = noteVault({ 'l/greek-course.json': JSON.stringify(COURSE), 'v/water.md': '---\ncards: vocab\nel: το νερό\n---\n\n## el\n- Πίνω νερό.\n\n## en\nwater\n', 'v/drink.md': '---\ncards: vocab\nel: πίνω\n---\n\n## el\n- Πίνω νερό.\n\n## en\nto drink\n' });
  w.p.data.vocab = { languages: [EL], courseFile: 'l/{language}-course.json', conceptFolder: 'v', sentenceNote: 'l/{language}-sentences.md', newSentences: 0, directions: { say: true, hear: false, read: false }, ...more.vocab };
  await w.look();
  Object.assign(w.lc, { resourceUrl: (f: string) => f });
  const id = (p: string) => w.lc.conceptAt(p).id, last = more.studied ?? 0;
  let n = 0;
  const put = (days: number, type: string, data: Record<string, unknown>, unit: unknown = null) => w.events.push({ v: 1, id: `0000${String(++n).padStart(4, '0')}`, ts: `${ago(days)}T00:00:0${n % 10}+00:00`, device: 't', type, unit, data } as any);
  const water = id('v/water.md'), drink = id('v/drink.md');
  put(20, 'sentence.met', { card: 's:el:c-1', lang: 'el', text: 'Πίνω νερό.', english: 'I drink water.', fresh: 2 });
  for (const c of [water, drink]) put(20, 'vocab.exposed', { lang: 'el' }, { kind: 'concept', id: c });
  for (const d of [19, 19, 16, last]) for (const c of ['s:el:c-1', `${water}:el:say`, `${drink}:el:say`]) put(d, 'vocab.review', { card: c, rating: 3, ms: 1, predicted: null, seen: 5 });
  (w.lc as any).cache = null;
  const el = page(), closed: number[] = [], before = w.events.length;
  Object.assign(w.p, { flagName: () => '', refreshPanel() {}, bottomBar: { update() {} }, heldBack: () => ({ words: 0, canvases: 0, facts: 0 }), openNoteAt() {} });
  const v = new VocabView({ detach() { closed.push(1); } }, w.p);
  Object.assign(v, { contentEl: el, retitle() {}, voice: { draw() {}, keys: () => [], key: () => false, leave() {}, start() {}, stop() {} } });
  v.make.h.say = more.say ?? (async (t: string, from: { code: string }) => (from.code === 'el' ? { text: 'I want water.', service: 'deepl' } : { text: t && 'Θέλω νερό.', service: 'deepl' }));
  v.begin('review', undefined, {}); await settled();
  const press = async (key: string, m: Record<string, unknown> = {}) => { v.onKey({ key, code: key, target: el.querySelector('textarea') ?? el, preventDefault() {}, stopPropagation() {}, ...m }); for (let i = 0; i < 5; i++) await settled(); };
  const type = (t: string) => el.querySelector('textarea')!.type(t);
  return { w, v, el, press, type, closed, water, drink, notes: () => w.disk.get('l/greek-sentences.md') ?? '', logged: () => w.events.slice(before).map((e: any) => e.type) };
}

test('Learn ends with a sentence of your own: written, read back, kept, and undone', async () => {
  const s = await open();
  assert.match(text(s.el), /Make a sentence with/); assert.match(text(s.el), /πίνω|το νερό/);
  for (let i = 0; i < 2 && !/το νερό/.test(text(s.el)); i++) await s.press('Tab', { shiftKey: true });
  assert.match(text(s.el), /water/); assert.doesNotMatch(text(s.el), /I drink water/);
  await s.press('Enter'); assert.match(text(s.el), /Make a sentence with/); // nothing written: nothing happens
  s.type('nero'); await s.press('Enter'); assert.match(text(s.el), /at least three words/);
  s.type('pino to krasi'); await s.press('Enter'); assert.match(text(s.el), /I do not see το νερό/);
  s.type('thelo to nero'); await s.press('Enter');
  assert.match(text(s.el), /Θέλω το νερό\./); assert.match(text(s.el), /I want water\./); assert.match(text(s.el), /DeepL would write/); assert.match(text(s.el), /Θέλω νερό\./);
  assert.deepEqual(s.logged(), []); assert.equal(s.notes(), ''); // nothing is kept before you say so
  await s.press('Enter');
  assert.deepEqual(s.logged(), ['sentence.saved', 'vocab.wrote']); assert.match(s.notes(), /Θέλω το νερό\..*I want water\./);
  assert.match(text(s.el), /πίνω/); assert.equal(s.w.lc.state().made[s.water].el.n, 1);
  await s.press('z', { metaKey: true });
  assert.doesNotMatch(s.notes(), /[Θθ]έλω το νερό/); assert.deepEqual(Object.keys(s.w.lc.state().made), []); assert.match(text(s.el), /το νερό/);
});

test('left undone on your last day: they come before anything else, and then Learn goes on', async () => {
  const s = await open({ studied: 1, vocab: { newSentences: 1, seenFirst: 1 } });
  assert.match(text(s.el), /Make a sentence with/); assert.equal(s.v.mode, 'review');
  for (const t of ['θελω το νερο', 'πινω το κρασι']) { if (t.includes('νερο') !== /το νερό/.test(text(s.el))) await s.press('Tab', { shiftKey: true }); s.type(t); await s.press('Enter'); await s.press('Enter'); }
  assert.deepEqual(s.logged().slice(0, 4), ['sentence.saved', 'vocab.wrote', 'sentence.saved', 'vocab.wrote']);
  assert.equal(s.v.mode, 'sentences'); assert.match(text(s.el), /Δεν|I don't want wine/);
  const left = await open({ studied: 0, vocab: { newSentences: 1 } }); assert.equal(left.v.mode, 'sentences'); // nothing owed: sentences first
});

test('no translator: a known sentence to read it against, and it is kept without English', async () => {
  const s = await open({ say: async () => { throw new Error('offline'); } });
  s.type('θέλω το νερό και πίνω'); await s.press('Enter');
  assert.match(text(s.el), /No translator is answering/); assert.match(text(s.el), /I drink water\./);
  await s.press('Enter', { shiftKey: true }); assert.equal(s.el.querySelector('textarea')!.value, 'Θέλω το νερό και πίνω.'); // change it: your text is there
  await s.press('Enter'); await s.press('Enter'); assert.match(s.notes(), /Θέλω το νερό και πίνω\./); assert.doesNotMatch(s.notes(), /%%/);
});

test('help and leaving: a sentence you know on Tab, Esc closes, off means none', async () => {
  const s = await open(); await s.press('Tab'); assert.match(text(s.el), /I drink water\./); assert.match(text(s.el), /Another word/);
  await s.press('Escape'); assert.equal(s.closed.length, 1); assert.deepEqual(s.logged(), []);
  assert.doesNotMatch(text((await open({ vocab: { makeSentences: 0 } })).el), /Make a sentence/);
});

test('insisting: a form not known here is taken at the second press', async () => {
  const s = await open(); if (!/το νερό/.test(text(s.el))) await s.press('Tab', { shiftKey: true });
  s.type('θέλω τα υδάτινα κρασί'); await s.press('Enter'); assert.match(text(s.el), /press Check again/); await s.press('Enter'); assert.match(text(s.el), /Keep it/);
});

test('your own sentence by microphone: at the cursor, whole words with Backspace, ⌘. until the next word', async () => {
  let at = -1, line: any, sound: any, sent = 0;
  const parts = { there: () => true, helper: (_: string, h: any) => { line = h.line; queueMicrotask(() => h.line({ state: 'ready' })); return { send: (k: number, c?: Uint8Array) => { if (k === 1) at = c![0]; if (k === 0) sent++; }, end() {} }; }, mic: async (f: any) => { sound = f; return { close() {} }; } };
  const s = await open(), make = s.v.make; make.said.h.mic = { on: () => true, set() {} }; make.said.ear.parts = parts; make.away(true); make.away(false); await settled();
  const say = (t: string) => line({ page: at, text: t }), box = () => s.el.querySelector('textarea')!, through = () => { const n = sent; sound(new Int16Array(4)); return sent > n; };
  say('πίνω το κρασί'); await s.press('Backspace'); assert.equal(box().value, 'πίνω το '); say('νερό'); assert.equal(box().value, 'πίνω το νερό');
  box().setSelectionRange(0, 0); box().fire('keyup'); say('δεν'); assert.equal(box().value, 'δεν πίνω το νερό');
  await s.press('.', { metaKey: true }); assert.equal(through(), false); await s.press('Tab'); assert.equal(through(), false); assert.equal(box().value, 'δεν πίνω το νερό'); // a reminder is no other word
  await s.press('Enter'); await s.press('Enter'); assert.match(s.notes(), /Δεν πίνω το νερό\./); assert.equal(box().value, ''); assert.equal(through(), true); // the next word: you are heard again
});
