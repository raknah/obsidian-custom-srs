// More than the day's number, and nothing twice that you know, on the Obsidian side.
// Stubs, not Obsidian: this proves what happens when keys are pressed, not how it looks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { adapter, page, type El } from './adapter.ts';
import { noteVault, plain } from './note-vault.ts';

const DE = { code: 'de', name: 'German', dir: 'ltr', now: true };
const word = (i: number) => `w${String.fromCharCode(97 + i)}`;
const COURSE = { lang: 'de', lexicon: Object.fromEntries(Array.from({ length: 24 }, (_, i) => [word(i), { head: word(i), english: `thing ${i}` }])),
  items: Array.from({ length: 24 }, (_, i) => ({ id: String(i), text: `Ich ${word(i)}.`, english: `I thing ${i}.`, adds: { word: word(i) }, words: [null, word(i)] })) };
const text = (e: El): string => e.all().map((x) => x.text).join(' ');
const settled = () => new Promise((r) => setTimeout(r, 5));
const { VocabView } = adapter<{ VocabView: new (leaf: unknown, plugin: unknown) => any }>('src/obsidian/vocab-view.ts');

async function open(vocab: Record<string, unknown> = {}, lang: Record<string, unknown> = {}, mode = 'sentences') {
  const w = noteVault({ 'l/german-course.json': JSON.stringify(COURSE) });
  w.p.data.vocab = { languages: [{ ...DE, ...lang }], courseFile: 'l/{language}-course.json', conceptFolder: 'v', newSentences: 2, seenFirst: 1, ...vocab };
  await w.look();
  Object.assign(w.lc, { resourceUrl: (f: string) => f });
  const el = page();
  Object.assign(w.p, { flagName: () => '', refreshPanel() {}, bottomBar: { update() {} }, heldBack: () => ({ words: 0, canvases: 0, facts: 0 }), openNoteAt() {} });
  const v = new VocabView({ detach() {} }, w.p);
  Object.assign(v, { contentEl: el, retitle() {}, voice: { draw() {}, keys: () => [], key: () => false, leave() {}, start() {}, stop() {} } });
  v.begin(mode, 'de', {}); await settled();
  const press = async (key: string, more: Record<string, unknown> = {}) => { v.onKey({ key, code: key, target: el.querySelector('textarea') ?? el, preventDefault() {}, stopPropagation() {}, ...more }); for (let i = 0; i < 4; i++) await settled(); };
  const types = () => w.events.map((e) => (e.type === 'vocab.review' ? `review ${e.data.rating}` : e.type));
  const button = (re: RegExp) => el.querySelectorAll('button').find((b: El) => re.test(`${b.text} ${text(b)}`));
  return { w, v, el, press, types, button, left: () => v.course.queue.slice(v.course.i), kinds: () => plain(v.course.queue.slice(v.course.i).map((x: any) => x.kind)) };
}
const through = async (s: Awaited<ReturnType<typeof open>>) => { for (let i = 0; i < 80 && s.left().length; i++) await s.press('Enter'); };
const met = (s: Awaited<ReturnType<typeof open>>) => s.w.events.filter((e) => e.type === 'sentence.met').length;

test('the day\'s sentences are done: Enter brings ten more, and again ten more', async () => {
  const s = await open(); await through(s);
  assert.equal(met(s), 2); assert.match(text(s.el), /10 more/); assert.doesNotMatch(text(s.el), /come tomorrow/);
  await s.press('Enter'); assert.equal(s.left().length, 10); await through(s); assert.equal(met(s), 12); assert.match(text(s.el), /12 new today/);
  await s.press('Enter'); await through(s); assert.equal(met(s), 22);
  assert.match(text(s.el), /2 more/); await s.press('Enter'); await through(s); // the last two of the course
  assert.equal(met(s), 24); assert.match(text(s.el), /every sentence/); assert.equal(s.button(/\bmore\b/), undefined);
  assert.equal(s.w.p.data.vocab.newSentences, 2); // your setting is as it was
});

test('what you asked for is over the next day', async () => {
  const s = await open(); await through(s); await s.w.lc.more('de');
  assert.equal(s.w.lc.courseItems('de').length, 10);
  s.w.p.engine.today = () => '2026-12-25'; assert.equal(s.w.lc.courseItems('de').length, 2);
});

test('due sentences wait behind the minutes: Enter keeps going with them, and ten more stands beside it', async () => {
  const s = await open(); await through(s);
  let went = 0; s.w.p.keepGoing = async () => { went++; }; s.w.lc.courseHeld = () => 3; s.v.draw();
  assert.ok(s.button(/Keep going/)); assert.ok(s.button(/10 more/)); await s.press('Enter'); assert.equal(went, 1); assert.equal(met(s), 2);
});

test('Learn ends with ten more as well, sentences and their words', async () => {
  const s = await open({ newPerDay: 0 }, {}, 'review'); await through(s);
  assert.equal(s.v.mode, 'sentences'); await s.press('Enter'); // no word waited, so Learn ended on its sentences
  assert.equal(s.left().length, 10); assert.equal(s.w.lc.todayWork().next.de.length, 2); await through(s); assert.equal(s.v.mode, 'review'); // their words follow
});

test('Learn that ended on its words offers them too', async () => {
  const s = await open({ newPerDay: 1 }, {}, 'review'); await through(s); assert.equal(s.v.mode, 'review');
  s.v.i = s.v.queue.length; s.v.draw(); const b = s.button(/10 more/)!; assert.ok(b); b.fire('click'); for (let i = 0; i < 4; i++) await settled();
  assert.equal(s.v.mode, 'sentences'); assert.equal(s.left().length, 10);
});

test('asked first: the English alone, before you have seen it; Easy and it is done for today', async () => {
  const s = await open({ seenFirst: 5 }, { askFirst: true });
  assert.match(text(s.el), /I thing 0\./); assert.doesNotMatch(text(s.el), /wa/);
  await s.press('Enter'); assert.match(text(s.el), /wa\./); assert.match(text(s.el), /Again .*Hard .*Good .*Easy/); assert.deepEqual(s.types(), []);
  await s.press('4', { target: s.el });
  assert.deepEqual(s.types(), ['sentence.met', 'review 4']); assert.equal(s.w.events[0].data.known, true); assert.equal(s.left().length, 1);
  await s.press('Enter'); await s.press('4', { target: s.el }); assert.match(text(s.el), /2 you knew/);
  assert.deepEqual(plain(s.w.lc.todayWork().next.de), []); // nor are its words offered as new
});

test('asked first and not known: an ordinary new sentence from then on, and no failure in its history', async () => {
  const s = await open({ seenFirst: 3 }, { askFirst: true }); await s.press('Enter'); await s.press('Enter', { shiftKey: true });
  assert.deepEqual(s.types(), ['sentence.met']); assert.equal(s.w.events[0].data.known, undefined);
  assert.deepEqual(s.kinds(), ['meet', 'see']);
});

test('asked first: Undo takes back the meeting and the rating together', async () => {
  const s = await open({}, { askFirst: true }); await s.press('Enter'); await s.press('4', { target: s.el }); await s.press('z', { metaKey: true });
  assert.deepEqual(s.w.events.at(-1).data.events.length, 2); assert.equal(Object.keys(s.w.lc.state().sentences).length, 0); assert.match(text(s.el), /I thing 0\./);
});

test('asked first: Good comes back once more today, without having been shown', async () => {
  const s = await open({ seenFirst: 5 }, { askFirst: true }); await s.press('Enter'); await s.press('Enter');
  assert.deepEqual(s.types(), ['sentence.met', 'review 3']); assert.deepEqual(s.kinds(), ['meet', 'ask']);
});

test('"I know it" (Tab) while a sentence is shown: no more showings, it is asked next', async () => {
  const s = await open({ seenFirst: 3 }); assert.ok(s.button(/I know it/));
  await s.press('Tab'); assert.deepEqual(s.types(), ['sentence.met']); assert.equal(s.w.events[0].data.enough, true);
  assert.deepEqual(s.kinds(), ['meet', 'ask']);
  await s.press('Enter'); await s.press('4', { target: s.el }); await s.press('Enter'); // the other: met, then shown again
  const again = await open({ seenFirst: 3, newSentences: 1 }); await again.press('Enter'); await again.press('Tab');
  assert.deepEqual(again.types(), ['sentence.met', 'sentence.seen']); assert.equal(again.w.events[1].data.enough, true); assert.deepEqual(again.kinds(), ['ask']);
});

test('"I know it" is not offered at the last showing, where Next does the same', async () => {
  const s = await open({ seenFirst: 1 }); assert.equal(s.button(/I know it/), undefined); await s.press('Tab'); assert.deepEqual(s.types(), []);
});

test('you begin further on: the course starts there, and says how much was passed over', async () => {
  const s = await open({ newSentences: 3 }, { begin: { id: '20', at: 20 } });
  assert.deepEqual(plain(s.w.lc.courseItems('de').map((x: any) => x.id)), ['20', '21', '22']);
  assert.equal(s.v.course.queue[0].first, true); // and is asked first
  assert.equal(s.w.lc.passed('de'), 20);
  assert.equal(s.w.lc.showingsOf('de', 'Ich wa.'), 1);
});

// ---- the panel -------------------------------------------------------------------------------------------------------

const { languagesPage, sentencesPage } = adapter<Record<string, (...a: any[]) => void>>('src/obsidian/page-languages.ts');
const { beginSheet } = adapter<Record<string, (...a: any[]) => void>>('src/obsidian/sheets.ts');
/** The vault with its panel: `draw` a page, `press` one of its buttons or rows by what stands on it. */
async function panel(vocab: Record<string, unknown> = {}, lang: Record<string, unknown> = {}) {
  const s = await open(vocab, lang), opened: unknown[] = [], sheets: string[] = [];
  Object.assign(s.w.p, { running: () => null, wordsNow: () => s.w.lc.todayWork(), wordMinutes: (n: number) => n / 5, languageMinutes: () => 4, openVocab: (...x: unknown[]) => { opened.push(plain(x)); } });
  s.w.p.data.panel = { lang: 'de' };
  const v: any = { plugin: s.w.p, head() {}, push() {}, openSheet: (x: string) => { sheets.push(x); }, closeSheet() {} };
  const draw = (f: (...a: any[]) => void) => { const el = page(); f(v, el); return el; };
  const sheet = () => { const el = page(); beginSheet(v, { body: el, foot: page(), top() {} }); return el; };
  return { ...s, v, opened, sheets, draw, sheet };
}
const rowOf = (el: El, re: RegExp) => el.querySelectorAll('.csrs-r-main').find((r: El) => re.test(text(r)))!;

test('the Sentences page: once the day is done its button brings ten more; before that it is Start', async () => {
  const s = await panel(); assert.match(text(s.draw(sentencesPage).querySelector('.csrs-primary')!), /Start/);
  await through(s); const b = s.draw(sentencesPage).querySelector('.csrs-primary')!; assert.match(text(b), /10 more sentences/);
  b.fire('click'); for (let i = 0; i < 4; i++) await settled();
  assert.deepEqual(s.opened, [['sentences', 'de']]); assert.equal(s.w.lc.courseItems('de').length, 10);
});

test("the language's page: the same button when nothing is left", async () => {
  const s = await panel({ newPerDay: 0 }); await through(s);
  const b = s.draw(languagesPage).querySelector('.csrs-primary')!; assert.match(text(b), /10 more sentences/);
  b.fire('click'); for (let i = 0; i < 4; i++) await settled(); assert.deepEqual(s.opened, [['review', 'de']]);
});

test('where you begin: one sentence of each stretch; a press keeps it, and the first takes it back', async () => {
  const s = await panel(); rowOf(s.draw(sentencesPage), /Where you begin/).fire('click'); assert.deepEqual(s.sheets, ['begin']);
  const long = { ...COURSE, items: Array.from({ length: 450 }, (_, i) => ({ id: `x${i}`, text: `Satz ${i}`, english: `Line ${i}`, adds: { structure: 's' } })) };
  s.w.disk.set('l/german-course.json', JSON.stringify(long)); await s.w.look();
  const rows = s.sheet().querySelectorAll('.csrs-r-main'); assert.equal(rows.length, 3);
  rowOf(s.sheet(), /Satz 200/).fire('click'); await settled();
  assert.deepEqual(plain(s.w.p.data.vocab.languages[0].begin), { id: 'x200', at: 200 }); assert.equal(s.w.lc.passed('de'), 200);
  assert.match(text(s.draw(sentencesPage)), /0 of 250 met, 200 passed over/); assert.equal(rowOf(s.draw(sentencesPage), /Ask me first/).getAttribute('aria-checked'), 'true');
  rowOf(s.sheet(), /Beginning/).fire('click'); await settled(); assert.equal(s.w.lc.passed('de'), 0);
});

test('Ask me first is your tick, whatever follows from where you begin', async () => {
  const s = await panel(); rowOf(s.draw(sentencesPage), /Ask me first/).fire('click'); await settled();
  assert.equal(s.w.p.data.vocab.languages[0].askFirst, true); assert.equal(s.w.lc.courseQueue('de')[0].first, true);
  rowOf(s.draw(sentencesPage), /Ask me first/).fire('click'); await settled(); assert.equal(s.w.p.data.vocab.languages[0].askFirst, false);
});

test('the last card may put its buttons on two lines, also in a low pane, where the others stay on one', async () => {
  const s = await open(); await through(s); assert.ok(s.v.contentEl.querySelector('.csrs-vfoot')!.hasClass('is-end'));
  assert.match(readFileSync(new URL('../styles.css', import.meta.url), 'utf8'), /\.is-sentence \.csrs-vfoot\.is-end \{ flex-wrap: wrap; \}/);
});
