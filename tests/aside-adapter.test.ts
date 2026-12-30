// A language on the side in the panel and in a session. Stubs, not Obsidian: what keys and buttons do, not how it looks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, page, type El } from './adapter.ts';
import { noteVault, plain, word } from './note-vault.ts';

const { VocabView } = adapter<{ VocabView: new (...a: unknown[]) => any }>('src/obsidian/vocab-view.ts');
const { languagesPage, setAside } = adapter<Record<string, (...a: any[]) => void>>('src/obsidian/page-languages.ts');
const { scheduleCard } = adapter<any>('src/core/language.ts');
const text = (e: El): string => e.all().map((x) => x.text).join(' ');
const wait = () => new Promise((r) => { setTimeout(r, 5); });
const GERMAN = { code: 'de', name: 'German', dir: 'ltr', now: true }, SIDE = { on: true, recall: 0.8, minutes: 1, since: '2026-12-24' };

/** Four German words, met and known on 24 December, with one card each a day; `today` is when you look again. */
async function vault(today: string, aside: object | null = SIDE) {
  const names = ['Baum', 'Haus', 'Hund', 'Katze'], w = noteVault(Object.fromEntries(names.map((n) => [`v/${n}.md`, word(n)])));
  w.p.data = { vocab: { languages: [{ ...GERMAN, ...(aside ? { aside } : {}) }], directions: { say: true, hear: false, read: false }, secondsPerCard: 30 }, panel: { lang: 'de' } };
  await w.look();
  for (const n of names) await w.study(`v/${n}.md`, 2);
  w.p.engine.today = () => today; w.p.engine.nowIso = () => `${today}T12:00:00`; await w.look();
  // The stub vault writes every event on 24 December; what you answer from here on is of today.
  const log = w.p.engine.logOther;
  w.p.engine.logOther = async (xs: any[]) => { const evs = await log(xs); for (const e of w.events.slice(-xs.length)) e.ts = `${w.p.engine.today()}T12:00:00+00:00`; return evs; };
  const opened: unknown[] = [];
  Object.assign(w.p.app.metadataCache, { getFirstLinkpathDest: () => null });
  Object.assign(w.p, { running: () => null, wordsNow: () => w.lc.todayWork(), wordMinutes: (n: number) => n / 5, languageMinutes: () => 4, heldBack: () => ({ words: 0, canvases: 0, facts: 0 }), openVocab: (...x: unknown[]) => { opened.push(x); }, flagName: () => '', refreshPanel() {}, bottomBar: { update() {} } });
  const card = Object.keys(w.lc.state().reviews)[0], rs = w.lc.state().reviews[card];
  return { w, opened, due: (retention: number): string => scheduleCard('2026-12-24', rs, { retention }).due };
}
const usual = async () => (await vault('2026-12-24')).due(0.9), its = async () => (await vault('2026-12-24')).due(0.8);
const draw = (w: any) => { const el = page(), heads: any[] = []; languagesPage({ plugin: w.p, head: (_e: El, o: any) => { heads.push(o); }, push() {} }, el); return { el, head: heads[0] }; };

test('the page: nothing due, no number for the rest, and one button for it', async () => {
  const { w, opened } = await vault(await usual()), { el, head } = draw(w);
  assert.equal(head.sub, 'On the side'); assert.match(text(el), /More German/); assert.doesNotMatch(text(el), /wait|behind your daily/);
  assert.deepEqual(plain(w.lc.todayWork().counts), { new: 0, learning: 0, due: 0 });
  el.querySelector('.csrs-primary')!.fire('click'); assert.deepEqual(plain(opened), [['review', 'de', { extra: true }]]);
});

test('the page: with cards due, Learn is the button and the rest one row under it', async () => {
  const { w, opened } = await vault(await its()), { el } = draw(w);
  assert.equal(w.lc.todayWork().counts.due, 2, 'one minute at 30 seconds a card');
  assert.match(text(el), /Learn German/); assert.match(text(el), /More German to review .*After what is due/);
  el.querySelector('.csrs-primary')!.fire('click'); assert.deepEqual(plain(opened), [['review', 'de']]);
});

test('learnt as usual, the page is as it was', async () => {
  const { w } = await vault(await usual(), null), { el, head } = draw(w);
  assert.equal(head.sub, undefined); assert.equal(w.lc.todayWork().counts.due, 4); assert.doesNotMatch(text(el), /More German/);
});

/** A session as you open it. */
async function session(w: any, extra: boolean) {
  const el = page(), v = new VocabView({ detach() {} }, w.p);
  Object.assign(v, { contentEl: el, retitle() {} }); v.voice.h.make = () => ({ play: async () => {}, pause() {} });
  v.begin('review', 'de', extra ? { extra: true } : undefined); await wait();
  return { v, el };
}

test('More: what is due first, then the next ones; each answer counts, by the language\'s own target; then more again', async () => {
  const day = await its(), { w } = await vault(day), { v, el } = await session(w, true);
  assert.equal(v.queue.length, 4); const n = w.events.length;
  assert.equal((await session(w, false)).v.queue.length, 2, 'Learn holds only what is due');
  v.reveal(); await v.rate(3); await wait();
  const e = w.events.at(-1); assert.deepEqual([w.events.length, e.type, e.data.rating], [n + 1, 'vocab.review', 3]);
  const at = w.lc.browse().words.flatMap((x: any) => x.langs[0].cards).find((c: any) => c.card === e.data.card), rs = w.lc.state().reviews[e.data.card];
  assert.equal(at.due, scheduleCard('2026-12-24', rs, { retention: 0.8 }).due); assert.notEqual(at.due, scheduleCard('2026-12-24', rs, { retention: 0.9 }).due);
  for (let i = 0; i < 3; i++) { v.reveal(); await v.rate(3); await wait(); }
  assert.match(text(el), /Words done/); assert.doesNotMatch(text(el), /More German/, 'nothing is left');
});

test('the end of the due cards offers more, and it can be left', async () => {
  const { w } = await vault(await its()), { v, el } = await session(w, false);
  for (let i = 0; i < 2; i++) { v.reveal(); await v.rate(3); await wait(); }
  const b = el.all().find((x) => x.text === 'More German')!; assert.ok(b); assert.match(text(el), /Close/);
  b.fire('click'); await wait(); assert.equal(v.queue.length, 2); assert.equal(v.i, 0);
});

test('putting it on the side and back changes the settings and no history', async () => {
  const { w } = await vault('2027-03-01', null), n = w.events.length, v = { plugin: w.p }, lang = () => w.p.data.vocab.languages[0];
  Object.assign(w.lc, { readAgainSoon() {} });
  setAside(v, 'de', true); await wait(); assert.deepEqual(plain(lang().aside), { on: true, recall: 0.8, minutes: 5, since: '2027-03-01' });
  lang().aside.minutes = 9; w.p.engine.today = () => '2027-03-02';
  setAside(v, 'de', true); await wait(); assert.equal(lang().aside.since, '2027-03-01', 'a second press moves no day');
  setAside(v, 'de', false); await wait(); assert.deepEqual([lang().aside.on, lang().now], [false, true]);
  setAside(v, 'de', true); await wait(); assert.deepEqual(plain(lang().aside), { on: true, recall: 0.8, minutes: 9, since: '2027-03-02' });
  assert.equal(w.events.length, n);
});
