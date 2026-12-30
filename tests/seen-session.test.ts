// Sentences first, on the Obsidian side: seen, asked, helped, and then the words.
// Stubs, not Obsidian: this proves what happens when keys are pressed, not how it looks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, notices, page, type El } from './adapter.ts';
import { noteVault } from './note-vault.ts';

const FILE_AT = 'l/greek-course.json', EL = { code: 'el', name: 'Greek', dir: 'ltr', now: true };
const COURSE = { lang: 'el', marks: false, doubled: true, sounds: [], numbers: [], items: [
  { id: '1', text: 'Πίνω νερό.', english: 'I drink water.', adds: { word: 'νερό' }, words: ['πίνω', 'νερό'], audio: '1.m4a' },
  { id: '2', text: 'Δεν πίνω κρασί.', english: "I don't drink wine.", adds: { word: 'κρασί' }, words: [null, 'πίνω', 'κρασί'], audio: '2.m4a' }],
lexicon: { 'πίνω': { head: 'πίνω', english: 'to drink', pos: 'verb', ipa: 'ˈpino' }, 'νερό': { head: 'το νερό', english: 'water', pos: 'noun' }, 'κρασί': { head: 'το κρασί', english: 'wine', pos: 'noun' } } };
const text = (e: El): string => e.all().map((x) => x.text).join(' ');
const settled = () => new Promise((r) => setTimeout(r, 5));

const { VocabView } = adapter<{ VocabView: new (leaf: unknown, plugin: unknown) => any }>('src/obsidian/vocab-view.ts');
async function open(vocab: Record<string, unknown> = {}, files: Record<string, string> = {}, mode = 'review') {
  const w = noteVault({ [FILE_AT]: JSON.stringify(COURSE), ...files });
  w.p.data.vocab = { languages: [EL], courseFile: 'l/{language}-course.json', conceptFolder: 'v', newSentences: 1, ...vocab };
  await w.look();
  Object.assign(w.lc, { resourceUrl: (f: string) => f });
  const el = page(), opened: string[] = [], closed: number[] = [];
  Object.assign(w.p, { flagName: () => '', refreshPanel() {}, bottomBar: { update() {} }, heldBack: () => ({ words: 0, canvases: 0, facts: 0 }), openNoteAt: (p: string) => { opened.push(p); } });
  const v = new VocabView({ detach() { closed.push(1); } }, w.p);
  Object.assign(v, { contentEl: el, retitle() {}, voice: { draw() {}, keys: () => [], key: () => false, leave() {}, start() {}, stop() {} } });
  v.begin(mode, undefined, {}); await settled();
  const press = async (key: string, more: Record<string, unknown> = {}) => { v.onKey({ key, code: key, target: el.querySelector('textarea') ?? el, preventDefault() {}, stopPropagation() {}, ...more }); for (let i = 0; i < 4; i++) await settled(); };
  return { w, v, el, press, opened, closed, types: () => w.events.map((e) => (e.type === 'vocab.review' ? `${e.type} ${e.data.rating} ${e.data.seen}` : e.type)) };
}

test('a sentence is shown whole until it was seen often enough, and only then asked', async () => {
  const s = await open({ seenFirst: 3 });
  const dots = () => s.el.querySelectorAll('.csrs-seen .is-full').length;
  for (const n of [1, 2, 3]) { assert.equal(dots(), n); assert.match(text(s.el), /νερό\./); assert.match(text(s.el), /Next/); await s.press('Enter'); }
  assert.deepEqual(s.types(), ['sentence.met', 'sentence.seen', 'sentence.seen']);
  assert.match(text(s.el), /I drink water\./); assert.doesNotMatch(text(s.el), /νερό/);
  await s.press('Enter'); await s.press('Enter'); await s.press('Enter'); await s.press('Enter');
  assert.deepEqual(s.types().slice(3), ['vocab.review 3 3', 'vocab.review 3 3']);
});

test('five showings do not fit one day: the sentence is not asked, and the words follow', async () => {
  const s = await open(); for (let i = 0; i < 3; i++) await s.press('Enter');
  assert.deepEqual(s.types(), ['sentence.met', 'sentence.seen', 'sentence.seen']); assert.equal(s.v.mode, 'review');
});

test('help: Tab shows the next word, the last one shows the answer; nothing of it is logged', async () => {
  const s = await open({ seenFirst: 1 }); await s.press('Enter');
  await s.press('Tab'); const p = s.el.querySelector('.csrs-help')!;
  assert.match(text(p), /Πίνω/); assert.doesNotMatch(text(s.el), /νερό/); assert.equal(p.querySelectorAll('.csrs-help-gap').length, 1);
  await s.press('Tab'); assert.match(text(s.el), /Again .*Hard .*Good .*Easy/); assert.match(text(s.el), /νερό/);
  assert.equal(s.w.events.length, 1);
});

test('Again (Shift+Enter or 1): shown whole twice more, then asked again', async () => {
  const s = await open({ seenFirst: 1 }); await s.press('Enter'); await s.press('Enter'); await s.press('Enter', { shiftKey: true });
  await s.press('Enter'); await s.press('Enter');
  assert.deepEqual(s.types(), ['sentence.met', 'vocab.review 1 1', 'sentence.seen', 'sentence.seen']); assert.doesNotMatch(text(s.el), /νερό/);
});

test('an answer has the four ratings on 1 to 4, and each does what it says', async () => {
  const at = async (key: string) => {
    const s = await open({ seenFirst: 1, newSentences: 2 }); for (let i = 0; i < 2; i++) await s.press('Enter');
    await s.press('2'); assert.equal(s.w.events.length, 2); assert.equal(s.el.querySelector('.csrs-ratings'), null); // a number you write is no rating
    await s.press('Enter'); const said = [...s.el.querySelectorAll('.csrs-rate-days').map((x) => x.text)];
    await s.press(key); return { s, said, last: s.w.events.at(-1), left: [...s.v.course.queue.slice(s.v.course.i)] };
  };
  const again = await at('1'); assert.equal(again.last.data.rating, 1);
  assert.deepEqual(again.said.slice(0, 3), ['after 1', 'after 1', 'after 1']); assert.match(again.said[3], /^\d+d$/); // one other sentence is left
  assert.deepEqual(again.left.map((x: any) => x.kind), ['ask', 'see']);
  const hard = await at('2'); assert.equal(hard.last.data.rating, 2); assert.deepEqual(hard.left.map((x: any) => x.kind), ['ask', 'ask']);
  const good = await at('3'); assert.equal(good.last.data.rating, 3); assert.equal(good.left.length, 2);
  const easy = await at('4'); assert.equal(easy.last.data.rating, 4); assert.equal(easy.left.length, 1); // done for today
  await easy.s.press('z', { metaKey: true }); assert.equal(easy.s.w.events.at(-1).type, 'vocab.undone'); assert.equal(easy.s.v.course.queue.length - easy.s.v.course.i, 2);
});

test('a rating is only for an answer: on a sentence shown whole 1 to 4 do nothing', async () => {
  const s = await open({ seenFirst: 3 }); for (const k of ['1', '2', '3', '4']) await s.press(k, { target: s.el });
  assert.deepEqual(s.types(), []);
});

test('words: a card answered Again comes back once its minute is over, before the cards not seen yet', async () => {
  const s = await open({ seenFirst: 1 }), v = s.v; for (let i = 0; i < 5; i++) await s.press('Enter');
  const card = (n: string, at: string | null) => ({ card: n, kind: 'vocab', lang: 'el', concept: n, bucket: at ? 'learning' : 'due', schedule: { dueAt: at } });
  const soon = card('b', new Date(Date.now() + 60_000).toISOString()), past = card('c', new Date(Date.now() - 1000).toISOString());
  v.queue = [card('x', null), card('a', null), soon, past]; v.i = 1; v.steps();
  assert.deepEqual([...v.queue].map((q: any) => q.card), ['x', 'c', 'a', 'b']);
});

test('a word of the sentence opens: what it is, and the other sentences you know it from', async () => {
  const s = await open({ seenFirst: 1, newSentences: 2 }); await s.press('Enter');
  const w = s.el.querySelectorAll('.csrs-word.is-open'); assert.deepEqual(w.map((x) => x.children[0].text), ['πίνω', 'κρασί.']);
  w[0].fire('click'); const c = () => s.el.querySelector('.csrs-wordcard');
  assert.match(text(c()!), /to drink/); assert.match(text(c()!), /I drink water\./); assert.match(text(c()!), /ˈpino/);
  await s.press('Escape'); assert.equal(c(), null); assert.equal(s.closed.length, 0);
});

test('Learn goes from the sentences to their words by itself; a word gets its note when it is met', async () => {
  const s = await open({ seenFirst: 1 }); for (let i = 0; i < 5; i++) await s.press('Enter');
  assert.equal(s.v.mode, 'review'); assert.match(text(s.el), /New word/); assert.match(text(s.el), /πίνω/); assert.match(text(s.el), /to drink/); assert.match(text(s.el), /I drink water\./);
  assert.equal([...s.w.disk.keys()].filter((p) => p.startsWith('v/')).length, 0); // only looking writes nothing
  await s.press(' ');
  const note = s.w.disk.get('v/vocabulary-to-drink.md')!; assert.match(note, /el: πίνω/); assert.match(note, /Πίνω νερό\./); assert.match(note, /I drink water\./);
  assert.deepEqual([notices.at(-1), s.types().at(-1)], [undefined, 'vocab.exposed']); assert.match(text(s.el), /νερό/);
  await s.press(' '); // the second word
  assert.match(text(s.el), /Show/); assert.match(text(s.el), /I drink water\./); // its first card: the known sentence with the word missing
  assert.ok(s.el.querySelector('.csrs-blank'));
});

test('undo of a word met keeps its note, and leads back into the sentences', async () => {
  const s = await open({ seenFirst: 1 }); for (let i = 0; i < 5; i++) await s.press('Enter'); await s.press(' ');
  const n = s.w.disk.size; await s.press('z'); assert.equal(s.w.disk.size, n); assert.match(text(s.el), /πίνω/);
  await s.press('z'); assert.equal(s.v.mode, 'sentences'); assert.match(text(s.el), /Good|I drink water/);
  await s.press('Enter'); await s.press('Enter'); assert.equal(s.v.mode, 'review');
  await s.press(' '); assert.equal([...s.w.disk.keys()].filter((p) => p.startsWith('v/')).length, 1);
});

test('a word you have a note for uses that note, and a note of the same English in another language takes it in', async () => {
  const s = await open({ seenFirst: 1, languages: [EL, { code: 'de', name: 'German', dir: 'ltr', now: true }] }, { 'v/x.md': '---\ncards: vocab\nel: πίνω\nel-rank: 20\n---\n## el\n- Πίνω πολύ.\n\n## en\nto drink\n', 'v/vocabulary-water.md': '---\ncards: vocab\nde: das Wasser\n---\n## de\n- Das Wasser.\n\n## en\nwater\n' });
  for (let i = 0; i < 5; i++) await s.press('Enter'); await s.press(' '); await s.press(' ');
  assert.equal(s.w.disk.has('v/vocabulary-to-drink.md'), false);
  const t = s.w.disk.get('v/vocabulary-water.md')!; assert.match(t, /das Wasser/); assert.match(t, /το νερό/); assert.match(t, /Das Wasser\./); assert.match(t, /Πίνω νερό\./);
});

test('a file in the way that is no vocabulary note is left as it is', async () => {
  const s = await open({ seenFirst: 1 }, { 'v/vocabulary-to-drink.md': 'my own page' }); for (let i = 0; i < 5; i++) await s.press('Enter'); await s.press(' ');
  assert.equal(s.w.disk.get('v/vocabulary-to-drink.md'), 'my own page'); assert.match([...s.w.disk.values()].join('\n'), /el: πίνω/);
});

test('the count of a session does not grow: a sentence made of words that come before it today is planned as such', async () => {
  const s = await open({ newSentences: 2 }), planned = s.w.lc.courseSteps('el');
  for (let i = 0; i < 3; i++) await s.press('Enter');
  assert.deepEqual(s.w.lc.courseQueue('el').length ? s.w.events.filter((e) => e.type === 'sentence.met').map((e) => e.data.fresh) : [], [2, 2]);
  assert.equal(s.w.lc.courseSteps('el'), planned - 3);
});

test('a note that also holds German: the new Greek word shows what the course says, not the German etymology, and no empty picture frame before its sentences', async () => {
  const s = await open({ seenFirst: 1, languages: [EL, { code: 'de', name: 'German', dir: 'ltr', now: false }] }, { 'v/x.md': '---\ncards: vocab\nel: πίνω\nde: trinken\nel-rank: 20\n---\n## el\n- Πίνω πολύ.\n\n## de\n- Ich trinke.\n\n## en\nto drink; German: trinken, from Middle High German trinken\n' });
  let bar = 0; s.v.plugin.refreshPanel = () => { bar++; };
  for (let i = 0; i < 4; i++) await s.press('Enter'); const before = bar; await s.press('Enter');
  assert.ok(bar > before, 'the side panel hears that the words have begun'); assert.equal(s.v.mode, 'review');
  assert.match(text(s.el), /πίνω\s+to drink.*I drink water\./s); assert.doesNotMatch(text(s.el), /Middle High German/);
  assert.equal(s.el.querySelectorAll('.csrs-media-slot').length, 0); assert.match(text(s.el), /Pictures, sound, IPA/);
});

test('a sentence you know returns with a new word: shown whole and marked, then asked; the word is then one of your sentences', async () => {
  const swaps = [{ word: 'τσάι', text: 'Πίνω τσάι.', english: 'I drink tea.', words: ['πίνω', 'τσάι'], gloss: ['I drink', 'tea'], audio: 't.m4a' }];
  const file = { ...COURSE, items: [{ ...COURSE.items[0], swaps }], lexicon: { ...COURSE.lexicon, 'τσάι': { head: 'το τσάι', english: 'tea', pos: 'noun' } } };
  const s = await open({ seenFirst: 1 }, { [FILE_AT]: JSON.stringify(file) }), count = () => s.v.progress().detail as string;
  const all = count().split(' of ')[1];
  await s.press('Enter'); await s.press('Enter'); await s.press('Enter'); // met, shown, got it
  assert.match(text(s.el), /τσάι/); assert.match(text(s.el), /New word/); assert.equal(s.el.querySelectorAll('.csrs-word.is-new').length, 1); assert.equal(count().split(' of ')[1], all);
  await s.press('Enter');
  assert.match(text(s.el), /I drink tea\./); assert.doesNotMatch(text(s.el), /τσάι/);
  assert.deepEqual(s.w.events.at(-1)!.data, { card: 's:el:c-1', lang: 'el', swap: 'τσάι', text: 'Πίνω τσάι.', brings: true });
  await s.press('Enter'); await s.press('Enter');
  const last = s.w.events.filter((e) => e.type === 'vocab.review').at(-1)!; assert.deepEqual([last.data.rating, last.data.swap, last.data.seen], [3, 'τσάι', 1]);
  assert.ok(s.w.lc.todayWork().next.el.some((x: { word?: string }) => x.word === 'τσάι')); assert.equal(s.w.lc.sentencesWith('el', ['το τσάι'])[0].x.text, 'Πίνω τσάι.');
});

test('Change the words off: the sentence itself, always', async () => {
  const file = { ...COURSE, items: [{ ...COURSE.items[0], swaps: [{ word: 'κρασί', text: 'Πίνω κρασί.', english: 'I drink wine.' }] }] };
  const s = await open({ seenFirst: 1, swaps: false }, { [FILE_AT]: JSON.stringify(file) });
  for (let i = 0; i < 4; i++) await s.press('Enter');
  assert.doesNotMatch(text(s.el), /wine/); assert.ok(!s.w.events.some((e) => e.data.swap));
});
