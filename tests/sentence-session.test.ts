// Sentence sessions on the Obsidian side: the course file in the vault, the session, Learn and the page.
// Stubs, not Obsidian: this proves what happens when keys are pressed, not how it looks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, doc, notices, page, type El } from './adapter.ts';
import { noteVault, plain } from './note-vault.ts';

const FILE_AT = 'l/greek-course.json', CARD = 's:el:c-1';
const COURSE = { lang: 'el', marks: false, doubled: true, sounds: [['ς', 'σ'], ['ω', 'ο']], numbers: [], items: [
  { id: '1', text: 'Πίνω νερό.', english: 'I drink water.', adds: { word: 'νερό' } },
  { id: '2', text: 'Δεν πίνω.', english: "I don't drink.", adds: { structure: 'negation' } },
  { id: '3', text: 'Θέλω κρασί.', english: 'I want wine.', adds: { word: 'κρασί' } }] };

async function greek(files: Record<string, string> = {}, vocab: Record<string, unknown> = {}) {
  const w = noteVault({ [FILE_AT]: JSON.stringify(COURSE), ...files });
  w.p.data.vocab = { courseFile: 'l/{language}-course.json', ...vocab };
  await w.look();
  return w;
}

test('the vault: a met sentence stays in Learn although no note has its line', async () => {
  const w = await greek({ 'l/greek.md': '# Greek sentences\n\n- Άλλη μία. #sentence generated\n' });
  await w.lc.meetSentence('el', w.lc.courseItems('el')[0]); await w.look();
  assert.deepEqual(plain(w.lc.courseAsks('el').map((q: any) => q.card)), [CARD]);
  assert.deepEqual(w.events.map((e) => [e.type, e.data.card, e.data.english]), [['sentence.met', CARD, 'I drink water.']]);
});

test('the vault: a saved sentence is no course sentence', async () => {
  const w = await greek(); await w.lc.saveSentence({ code: 'el', name: 'Greek', dir: 'ltr', now: true }, 'Τρώω ψωμί.', 'mine');
  assert.equal(w.lc.todayWork().queue.length, 1); assert.equal(w.lc.courseAsks('el').length, 0);
});

test('the vault: the file is gone or half synced: the text comes from the log, nothing is written', async () => {
  const w = await greek(); await w.lc.meetSentence('el', w.lc.courseItems('el')[0]);
  for (const bad of ['{"lang":"el","items":[{"id"', null]) {
    if (bad === null) w.disk.delete(FILE_AT); else w.disk.set(FILE_AT, bad);
    const n = w.events.length; await w.look();
    assert.deepEqual([w.lc.courseItems('el').length, w.lc.courseOf('el')?.problems.length ?? 0], [0, bad === null ? 0 : 1]);
    assert.equal(w.lc.courseText(CARD).text, 'Πίνω νερό.'); assert.equal(w.lc.courseText(CARD).english, 'I drink water.');
    assert.equal(w.events.length, n);
  }
});

test('the vault: a sentence corrected in the file shows corrected, with its history', async () => {
  const w = await greek(); await w.lc.meetSentence('el', w.lc.courseItems('el')[0]); await w.lc.review(CARD, 3, 1000, null);
  w.disk.set(FILE_AT, w.disk.get(FILE_AT)!.replace('Πίνω νερό.', 'Πίνω το νερό.')); await w.look();
  assert.equal(w.lc.courseText(CARD).text, 'Πίνω το νερό.');
  assert.equal(w.lc.state().reviews[CARD].length, 1);
});

test('the vault: no course file is no problem, and a language of none has none', async () => {
  const w = await greek();
  assert.equal(w.lc.courseOf('de'), null); assert.deepEqual(w.lc.courseItems('de').length, 0); assert.equal(w.lc.courseText('s:de:c-9'), null);
});

// ---- the session -----------------------------------------------------------------------------------------------------

const { SentenceSession } = adapter<{ SentenceSession: new (h: unknown) => any }>('src/obsidian/sentence-session.ts');
const EL = { code: 'el', name: 'Greek', dir: 'ltr', now: true };
const text = (e: El): string => e.all().map((x) => x.text).join(' ');
const settled = () => new Promise((r) => setTimeout(r, 5));

async function run(w: Awaited<ReturnType<typeof greek>>) {
  const el = page(), played: string[] = [], calls: string[] = [], voiced: ((() => void) | null)[] = [];
  const s = new SentenceSession({ lc: w.lc, redraw: () => { el.empty(); s.draw(el); }, play: (f: string) => { played.push(f); }, stop() {}, close: () => { calls.push('close'); }, refresh() {}, keepGoing: async () => { calls.push('keep going'); }, voice: (_: El, again: (() => void) | null) => { voiced.push(again); } });
  await s.start(EL);
  const box = () => el.querySelector('textarea')!;
  const press = async (key: string, more: Record<string, unknown> = {}) => {
    const e = { key, code: key, target: box() ?? el, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, prevented: false, preventDefault() { e.prevented = true; }, stopPropagation() {}, ...more };
    s.key(e); await settled(); return e;
  };
  return { s, el, box, press, played, calls, voiced };
}
const one = { newSentences: 1 }, WATER = /Πίνω νερό\./;

test('session: a new sentence shows both languages; the same one returning shows the English only until Enter', async () => {
  const s = await run(await greek({}, one));
  assert.match(text(s.el), /I drink water\./); assert.match(text(s.el), WATER);
  await s.press('Enter');
  assert.match(text(s.el), /I drink water\./); assert.doesNotMatch(text(s.el), /νερό/);
  await s.press('Enter'); assert.match(text(s.el), WATER);
});

test('session: one new sentence, answered well: met, Good, Good, done', async () => {
  const w = await greek({}, one), s = await run(w);
  for (let i = 0; i < 5; i++) await s.press('Enter');
  assert.deepEqual(w.events.map((e) => [e.type, e.data.rating]), [['sentence.met', undefined], ['vocab.review', 3], ['vocab.review', 3]]);
  assert.match(text(s.el), /Sentences done/); assert.match(text(s.el), /1 new/); assert.equal(s.s.progress(), null);
  await s.press('Enter'); assert.equal(w.events.length, 3); // nothing left to answer
});

test('session: Shift+Enter is Again and the sentence comes back; on a new one it is shown whole again, nothing logged', async () => {
  const w = await greek({}, one), s = await run(w), shift = { shiftKey: true };
  await s.press('Enter', shift); assert.equal(w.events.length, 0); assert.match(text(s.el), WATER);
  await s.press('Enter'); await s.press('Enter', shift); assert.match(text(s.el), WATER); assert.equal(w.events.length, 1); // front: only shows
  await s.press('Enter', shift);
  assert.equal(w.events.at(-1).data.rating, 1); assert.doesNotMatch(text(s.el), /νερό/); assert.match(text(s.el), /I drink water\./);
});

test('session: what you typed is marked, never graded or logged', async () => {
  const w = await greek({}, one), s = await run(w);
  s.box().type('πίνω κρασί'); await s.press('Enter'); assert.equal(s.box().value, '');
  s.box().type('πίνω κρασί'); await s.press('Enter');
  assert.deepEqual(s.el.querySelectorAll('.csrs-differs').map((x) => x.text), ['νερό']); assert.match(text(s.el), /πίνω κρασί/);
  await s.press('Enter');
  assert.equal(w.events.at(-1).data.rating, 3); assert.doesNotMatch(JSON.stringify(w.events), /κρασί/);
});

test('session: typing under a new sentence marks at once and leaves the box alone', async () => {
  const s = await run(await greek({}, { newSentences: 3 })); await s.press('Enter'); await s.press('Enter');
  const b = s.box(); b.type('θέλω κρασί'); assert.equal(s.box(), b); assert.equal(s.el.querySelectorAll('.csrs-differs').length, 0);
  b.type('κρασί'); assert.deepEqual(s.el.querySelectorAll('.csrs-differs').map((x) => x.text), ['Θέλω']); assert.equal(s.box(), b);
});

test('session: Enter that ends an accent, or is held down, does nothing; nor does a second one while the first is saved', async () => {
  const w = await greek({}, one), s = await run(w);
  await s.press('Enter', { isComposing: true }); await s.press('Enter', { repeat: true });
  assert.equal(w.events.length, 0);
  await Promise.all([s.press('Enter'), s.press('Enter')]);
  assert.equal(w.events.length, 1); assert.doesNotMatch(text(s.el), /νερό/);
});

test('session: undo on a Greek or German keyboard takes back the last step; with text in the box it does not', async () => {
  for (const z of [{ key: 'ζ', code: 'KeyZ' }, { key: 'z', code: 'KeyY' }]) {
    const w = await greek({}, one), s = await run(w);
    await s.press('Enter'); s.box().type('π'); assert.equal((await s.press(z.key, { ...z, metaKey: true })).prevented, false); assert.equal(w.events.length, 1);
    s.box().type(''); await s.press(z.key, { ...z, metaKey: true });
    assert.equal(w.events.at(-1).type, 'vocab.undone'); assert.match(text(s.el), WATER);
    assert.equal((await s.press(z.key, { ...z, metaKey: true })).prevented, false); // nothing more to undo
  }
});

test('session: closed half way, the next one asks what was met and offers nothing twice', async () => {
  const w = await greek({}, { newSentences: 2 }); let s = await run(w); await s.press('Enter');
  s = await run(w); assert.doesNotMatch(text(s.el), /νερό/); assert.match(text(s.el), /I drink water\./);
  assert.deepEqual(w.lc.courseItems('el').map((x: { id: string }) => x.id).join(), '2');
});

test('session: a write that fails keeps the sentence on screen and says so', async () => {
  const w = await greek({}, one), s = await run(w), was = w.p.engine.logOther;
  w.p.engine.logOther = async () => { throw new Error('read only'); };
  await s.press('Enter');
  assert.match(text(s.el), WATER); assert.match(notices.at(-1)!, /Not saved: read only/);
  w.p.engine.logOther = was; await s.press('Enter'); assert.equal(w.events.length, 1); // and it can be tried again
});

test('session: the voice plays with a new sentence and with the answer, never on the English side', async () => {
  const f = structuredClone(COURSE) as any; f.items[0].audio = 'a.m4a';
  const s = await run(await greek({ [FILE_AT]: JSON.stringify(f) }, one)), again = { metaKey: true };
  assert.equal(s.played.length, 1); await s.press('Enter', again); assert.equal(s.played.length, 2);
  await s.press('Enter'); await s.press('Enter', again); assert.equal(s.played.length, 2); assert.doesNotMatch(text(s.el), /νερό/);
  await s.press('Enter'); assert.equal(s.played.length, 3);
});

test('session: Space writes in the box, and answers where there is none', async () => {
  const w = await greek({}, one), s = await run(w);
  assert.equal((await s.press(' ')).prevented, false); assert.equal(w.events.length, 0);
  await s.press('Enter'); await s.press('Enter'); await s.press(' '); assert.equal(w.events.at(-1).data.rating, 3);
});

test('session: where it stands counts the returns to come', async () => {
  const s = await run(await greek({}, { newSentences: 2 }));
  assert.equal(s.s.progress().detail, '1 of 6'); await s.press('Enter'); assert.equal(s.s.progress().detail, '2 of 6');
});

test('session: nothing to do says why: no file, a broken one, all met, or the rest tomorrow', async () => {
  const none = await greek(); none.disk.delete(FILE_AT); assert.match(text((await run(none)).el), /l\/greek-course\.json/);
  const broken = await greek(); broken.disk.set(FILE_AT, '{'); assert.match(text((await run(broken)).el), /could not be read/);
  const w = await greek({}, one), s = await run(w); for (let i = 0; i < 5; i++) await s.press('Enter');
  assert.match(text((await run(w)).el), /tomorrow/);
});

test('session: sentences behind the daily minutes are named, with a way to go on', async () => {
  const w = await greek({}, { newSentences: 0, dailyMinutes: 0 });
  await w.p.engine.logOther(['1', '2', '3'].flatMap((id) => [{ type: 'sentence.met', unit: null, data: { card: `s:el:c-${id}`, lang: 'el', text: id, english: id } }, ...[3, 3].map((rating) => ({ type: 'vocab.review', unit: null, data: { card: `s:el:c-${id}`, rating } }))]));
  w.p.engine.today = () => '2027-03-01'; w.p.engine.nowIso = () => '2027-03-01T12:00:00'; await w.look();
  const s = await run(w); await s.press('Enter'); await s.press('Enter');
  assert.match(text(s.el), /2 more wait behind your daily minutes/); s.el.button('Keep going').fire('click'); assert.deepEqual(s.calls, ['keep going']);
});

// ---- Learn and the panel ---------------------------------------------------------------------------------------------

const { VocabView } = adapter<{ VocabView: { prototype: any } }>('src/obsidian/vocab-view.ts');
const { sentencesPage, languagesPage } = adapter<Record<string, (v: unknown, el: El) => void>>('src/obsidian/page-languages.ts');

/** Learn with one sentence card in turn. */
async function learn(w: Awaited<ReturnType<typeof greek>>) {
  const el = page(), rated: number[] = [];
  Object.assign(w.p, { flagName: () => '', refreshPanel() {} });
  const v = Object.assign(Object.create(VocabView.prototype), { plugin: w.p, contentEl: el, mode: 'review', history: [], queue: w.lc.todayWork().queue, i: 0, revealed: false, said: '', picks: new Map(), own: { reset() {} }, voice: { draw() {}, key: () => false, leave() {}, start() {}, stop() {} }, rate: async (g: number) => { rated.push(g); } });
  v.draw();
  const press = (key: string, more = {}) => v.onKey({ key, code: key, target: el.querySelector('textarea') ?? el, preventDefault() {}, stopPropagation() {}, ...more });
  return { v, el, press, rated };
}

test('Learn: a course sentence is asked from its English, answered with Enter or Shift+Enter, and keeps the four ratings', async () => {
  const w = await greek(); await w.lc.meetSentence('el', w.lc.courseItems('el')[0]);
  const s = await learn(w);
  assert.match(text(s.el), /I drink water\./); assert.doesNotMatch(text(s.el), /νερό/);
  s.press('Enter', { isComposing: true }); assert.doesNotMatch(text(s.el), /νερό/);
  s.el.querySelector('textarea')!.type('πίνω κρασί'); s.press('Enter');
  assert.match(text(s.el), /Hard/); assert.deepEqual(s.el.querySelectorAll('.csrs-differs').map((x) => x.text), ['νερό']);
  s.press('Enter'); s.press('Enter', { shiftKey: true }); s.press('2'); assert.deepEqual(s.rated, [3, 1, 2]);
});

test('Learn: a sentence you saved yourself is asked as before', async () => {
  const w = await greek(); await w.lc.saveSentence(EL, 'Τρώω ψωμί.', 'mine');
  const s = await learn(w); assert.match(text(s.el), /Τρώω ψωμί\./); assert.equal(s.el.querySelector('textarea'), null);
});

async function panel(w: Awaited<ReturnType<typeof greek>>, draw = sentencesPage) {
  const el = page(), opened: unknown[] = [];
  Object.assign(w.p, { running: () => null, wordsNow: () => w.lc.todayWork(), wordMinutes: (n: number) => n / 5, heldBack: () => ({ words: 0, canvases: 0 }), openVocab: (...x: unknown[]) => { opened.push(x); }, data: { ...w.p.data, panel: { lang: 'el' } } });
  draw({ plugin: w.p, head() {}, push() {} }, el);
  return { el, opened };
}

test('Sentences page: what the session holds, and Start', async () => {
  const w = await greek({}, { newSentences: 2 }); await w.lc.meetSentence('el', w.lc.courseItems('el')[0]);
  const s = await panel(w); assert.match(text(s.el), /1 returning, 1 new/);
  s.el.querySelector('.csrs-primary')!.fire('click'); assert.deepEqual(s.opened, [['sentences', 'el']]);
  assert.match(text(s.el), /New sentences a day/);
});

test('Sentences page: course sentences are not counted as saved', async () => {
  const w = await greek(); await w.lc.meetSentence('el', w.lc.courseItems('el')[0]); assert.doesNotMatch(text((await panel(w)).el), /Saved sentences/);
  await w.lc.saveSentence(EL, 'Τρώω ψωμί.', 'mine'); assert.match(text((await panel(w)).el), /Saved sentences .*\b1\b/);
});

test('Sentences page: a broken file is named; with none, the page is as it was', async () => {
  const w = await greek({ [FILE_AT]: '{' }); assert.match(text((await panel(w)).el), /l\/greek-course\.json.*could not be read/);
  const none = noteVault({}); none.p.data.vocab = { languages: [EL] }; await none.look(); const t = text((await panel(none)).el);
  assert.match(t, /10 sentences/); assert.doesNotMatch(t, /New sentences a day|returning/);
});

test('Languages page: the way to the sentences is there before any word is met', async () => {
  assert.match(text((await panel(await greek({}, { languages: [EL] }), languagesPage)).el), /Sentences 10 new|Sentences .*3 new/);
});

// ---- found by the review of 2026-12-26 ---------------------------------------------------------------------------------

/** Five due cards a day, twelve older German ones waiting, three Greek course sentences due. */
async function backlog() {
  const w = await greek({}, { dailyMinutes: 1, newSentences: 0 });
  const add = (card: string, lang: string, type: string, n: number) => [{ type, unit: null, data: { card, lang, text: card, english: 'x', source: 'mine' } }, ...Array.from({ length: n }, () => ({ type: 'vocab.review', unit: null, data: { card, rating: 3 } }))];
  await w.p.engine.logOther([...Array.from({ length: 12 }, (_, i) => add(`s:de:${i}`, 'de', 'sentence.saved', 2)), ...['1', '2', '3'].map((id) => add(`s:el:c-${id}`, 'el', 'sentence.met', 2))].flat());
  // Answered once more, later: the Greek ones are the least overdue.
  for (const id of ['1', '2', '3']) w.events.push({ ...plain(w.events.at(-1)), id: `Z${id}`, ts: '2026-12-27T12:00:00+00:00', data: { card: `s:el:c-${id}`, rating: 3 } });
  w.p.engine.today = () => '2027-06-01'; w.p.engine.nowIso = () => '2027-06-01T12:00:00';
  await w.look();
  return w;
}

test('session: older words of another language do not keep the sentences away, and the daily minutes still hold', async () => {
  const w = await backlog();
  assert.equal(w.lc.todayWork().queue.filter((q: any) => q.lang === 'el').length, 0); // what Learn would ask
  assert.deepEqual([w.lc.courseAsks('el').length, w.lc.courseHeld('el')], [3, 0]);
  await w.p.engine.logOther([0, 1, 2, 3].map((i) => ({ type: 'vocab.review', unit: null, data: { card: `s:de:${i}`, rating: 3 } })));
  for (const e of w.events.slice(-4)) e.ts = '2027-06-01T11:00:00+00:00';
  await w.look(); // four of today's five are used
  assert.deepEqual([w.lc.courseAsks('el').length, w.lc.courseHeld('el')], [1, 2]);
});

test('Learn: a course sentence can be undone from any keyboard, from inside its empty box too; Esc leaves the box, not the tab', async () => {
  const w = await greek(); await w.lc.meetSentence('el', w.lc.courseItems('el')[0]);
  const s = await learn(w); let undone = 0, closed = 0; Object.assign(s.v, { undo: async () => { undone++; }, leaf: { detach() { closed++; } } });
  const box = () => s.el.querySelector('textarea')!, z = { code: 'KeyZ', metaKey: true };
  box().type('π'); s.press('ζ', z); assert.equal(undone, 0);
  box().type(''); s.press('ζ', z); assert.equal(undone, 1);
  box().focus(); s.press('Escape'); assert.equal(closed, 0); assert.notEqual(doc.activeElement, box());
  s.press('Enter'); s.press('ζ', { code: 'KeyZ' }); assert.equal(undone, 2);
  s.press('Escape'); assert.equal(closed, 1);
});

test('Sentences page: a course file that has gone is named, and what was met can still be asked', async () => {
  const w = await greek(); await w.lc.meetSentence('el', w.lc.courseItems('el')[0]); w.disk.delete(FILE_AT); await w.look();
  const t = text((await panel(w)).el); assert.match(t, /1 returning/); assert.match(t, /l\/greek-course\.json was not found/); assert.doesNotMatch(t, /Learn a few first/);
  assert.match(text((await panel(w, languagesPage)).el), /1 returning/);
});

test('the vault: a course file that arrives or is completed later is read then; other files are not', async () => {
  const w = await greek({ [FILE_AT]: '{' }); let drawn = 0; w.p.refresh = () => { drawn++; };
  w.disk.set(FILE_AT, JSON.stringify(COURSE)); w.lc.fileChanged('l/other.json'); await w.p.last; assert.equal(w.lc.courseItems('el').length, 0);
  w.lc.fileChanged(FILE_AT); await w.p.last; assert.equal(w.lc.courseItems('el').length, 3); assert.equal(drawn, 1);
  w.disk.delete(FILE_AT); w.lc.fileChanged(FILE_AT); await w.p.last; assert.equal(w.lc.courseOf('el'), null);
});

/** Writes take a moment, as on a disk. */
function slow(w: Awaited<ReturnType<typeof greek>>) { const was = w.p.engine.logOther; w.p.engine.logOther = async (x: unknown) => { await settled(); await settled(); return was(x); }; }
const withSound = () => { const f = structuredClone(COURSE) as any; for (const x of f.items) x.audio = `${x.id}.m4a`; return { [FILE_AT]: JSON.stringify(f) }; };

test('session: closed or left while a sentence is being saved, it stays silent; the sentence is saved', async () => {
  const w = await greek(withSound(), { newSentences: 2 }), s = await run(w); slow(w);
  void s.press('Enter'); s.s.stop(); for (let i = 0; i < 5; i++) await settled();
  assert.equal(s.played.length, 1); assert.equal(w.events.length, 1);
});

test('session: started again while a sentence is being saved, it goes on from there', async () => {
  const w = await greek({}, { newSentences: 2 }), s = await run(w); slow(w);
  void s.press('Enter'); await s.s.start(EL); for (let i = 0; i < 5; i++) await settled();
  assert.match(text(s.el), /I drink water\./); assert.doesNotMatch(text(s.el), /νερό/); // met: asked, not shown whole again
  assert.equal(s.s.progress().detail, '1 of 5'); await s.press('Enter'); assert.match(text(s.el), WATER); assert.equal(w.events.length, 1);
});

test('session: Enter on a button presses that button and nothing else; held down it does nothing', async () => {
  const w = await greek({}, one), s = await run(w); await s.press('Enter'); await s.press('Enter');
  const target = s.el.querySelectorAll('button').find((b) => /Again later/.test(text(b)))!;
  assert.equal((await s.press('Enter', { target })).prevented, false); assert.equal(w.events.length, 1);
  assert.equal((await s.press('Enter', { target, repeat: true })).prevented, true);
});

test('session: undo stands in the top line once there is something to take back, also at the end', async () => {
  const w = await greek({}, one), s = await run(w), again = async () => { s.el.empty(); s.el.createDiv({ cls: 'csrs-vtop' }); s.s.draw(s.el); await settled(); return s.el.querySelector('.csrs-vundo'); };
  assert.equal(await again(), null); await s.press('Enter'); (await again())!.fire('click'); await settled();
  assert.equal(w.events.at(-1).type, 'vocab.undone'); assert.match(text(s.el), WATER);
  for (let i = 0; i < 5; i++) await s.press('Enter'); assert.match(text(s.el), /Sentences done/); assert.ok(await again());
});

test('session: the longer the sentence, the smaller it is set', async () => {
  const f = structuredClone(COURSE) as any; f.items[1].text = 'Δεν ξέρω αν το έχω ακόμα.'; f.items[2].text = 'Ο Τομ κι εγώ είμαστε στην Αυστραλία τώρα.';
  const s = await run(await greek({ [FILE_AT]: JSON.stringify(f) }, { newSentences: 3 })), size = () => ['is-middle', 'is-long'].filter((c) => s.el.querySelector('.csrs-say')!.hasClass(c)).join();
  const seen = [size()]; await s.press('Enter'); seen.push(size()); await s.press('Enter'); seen.push(size()); assert.deepEqual(seen, ['', 'is-middle', 'is-long']);
});

// ---- word by word ------------------------------------------------------------------------------------------------------

const glossed = () => { const f = structuredClone(COURSE) as any; f.items[0].gloss = ['I drink', 'water']; return { [FILE_AT]: JSON.stringify(f) }; };
const under = (el: El) => el.querySelectorAll('.csrs-gloss').map((x) => x.text);

test('session: each word has its meaning under it, on a new sentence and on the answer, never on the English side', async () => {
  const s = await run(await greek(glossed(), one));
  assert.deepEqual(s.el.querySelectorAll('.csrs-word').map((x) => x.children[0].text), ['Πίνω', 'νερό.']);
  assert.deepEqual(under(s.el), ['I drink', 'water']); s.box().type('πίνω κρασί νερό'); assert.deepEqual(under(s.el), ['I drink', 'water']);
  await s.press('Enter'); assert.deepEqual(under(s.el), []);
  s.box().type('πίνω κρασί'); await s.press('Enter'); assert.deepEqual(under(s.el), ['I drink', 'water']);
  assert.deepEqual(s.el.querySelectorAll('.csrs-differs').map((x) => x.text), ['νερό']);
});

test('session: word by word can be turned off, and a sentence without it looks as before', async () => {
  assert.deepEqual(under((await run(await greek(glossed(), { ...one, wordByWord: false }))).el), []);
  const s = await run(await greek({}, one)); assert.deepEqual(under(s.el), []); assert.match(text(s.el), WATER);
});

test('Learn and the Sentences page: word by word on the answer, and the way to turn it off', async () => {
  const w = await greek(glossed()); await w.lc.meetSentence('el', w.lc.courseItems('el')[0]);
  const s = await learn(w); assert.deepEqual(under(s.el), []); s.press('Enter'); assert.deepEqual(under(s.el), ['I drink', 'water']);
  assert.match(text((await panel(w)).el), /Word by word/);
});

test('session: the pronunciation stands between a word and its meaning, wherever the word is shown; each can be turned off', async () => {
  const f = structuredClone(COURSE) as any; Object.assign(f.items[0], { gloss: ['I drink', 'water'], ipa: ['ˈpi.no', 'neˈɾo'] }); const files = { [FILE_AT]: JSON.stringify(f) };
  const words = (el: El) => el.querySelectorAll('.csrs-word').map((x) => x.children.map((c) => c.text).join('|'));
  const s = await run(await greek(files, one)), all = ['Πίνω|ˈpi.no|I drink', 'νερό.|neˈɾo|water'];
  assert.deepEqual(words(s.el), all); await s.press('Enter'); assert.doesNotMatch(text(s.el), /neˈɾo/); await s.press('Enter'); assert.deepEqual(words(s.el), all);
  assert.deepEqual(words((await run(await greek(files, { ...one, wordByWord: false }))).el), ['Πίνω|ˈpi.no', 'νερό.|neˈɾo']);
  assert.deepEqual(words((await run(await greek(files, { ...one, wordSounds: false }))).el), ['Πίνω|I drink', 'νερό.|water']);
  assert.deepEqual(words((await run(await greek(files, { ...one, wordSounds: false, wordByWord: false }))).el), []);
  const w = await greek(files); await w.lc.meetSentence('el', w.lc.courseItems('el')[0]);
  const l = await learn(w); assert.doesNotMatch(text(l.el), /neˈɾo/); l.press('Enter'); assert.deepEqual(words(l.el), all);
  assert.match(text((await panel(w)).el), /Pronunciation/); assert.doesNotMatch(text((await panel(await greek(glossed()))).el), /Pronunciation/);
});

test('session: the controls of the voice stand on every side of a sentence with a sound; on the English side they play nothing', async () => {
  const s = await run(await greek(withSound(), one)); assert.equal(typeof s.voiced.at(-1), 'function'); s.voiced.at(-1)!(); assert.equal(s.played.length, 2);
  await s.press('Enter'); assert.equal(s.voiced.at(-1), null); await s.press('Enter'); assert.equal(typeof s.voiced.at(-1), 'function');
  assert.equal((await run(await greek({}, one))).voiced.length, 0);
});

test('Learn: a course sentence has the same controls and keys', async () => {
  const w = await greek(withSound()); await w.lc.meetSentence('el', w.lc.courseItems('el')[0]);
  Object.assign(w.lc, { resourceUrl: () => 'a.m4a' });
  const s = await learn(w); const drawn: unknown[] = [], keys: string[] = [], said: unknown[] = [];
  Object.assign(s.v, { voice: { draw: (_: El, again: unknown) => { drawn.push(again); }, key: (e: { key: string }) => { keys.push(e.key); return e.key === 'ArrowDown'; }, leave() {}, stop() {}, start(url: string, sentence: boolean) { said.push([url, sentence]); } } });
  s.v.draw(); assert.equal(drawn.at(-1), null); s.press('ArrowDown', { metaKey: true }); assert.deepEqual(keys, ['ArrowDown']);
  s.press('Enter'); assert.equal(typeof drawn.at(-1), 'function'); assert.deepEqual(said, [['a.m4a', true]]); // as a sentence: as often and as fast as you set it
});
