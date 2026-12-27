// The microphone in a sentence session, with a stand-in for the microphone and for the helper that writes.
// What the real recogniser makes of a voice is in ear-helper.test.ts; that Obsidian's own microphone works, only you can see.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, notices, page, type El } from './adapter.ts';
import { noteVault } from './note-vault.ts';

const { SentenceSession } = adapter<{ SentenceSession: new (h: unknown) => any }>('src/obsidian/sentence-session.ts');
const EL = { code: 'el', name: 'Greek', dir: 'ltr', now: true };
const COURSE = { lang: 'el', marks: false, doubled: true, sounds: [['ς', 'σ'], ['ω', 'ο']], numbers: [], items: ['Πίνω νερό.', 'Θέλω κρασί.'].map((text, i) => ({ id: `${i}`, text, english: `English ${i}`, audio: `${i}.m4a`, adds: { word: 'x' } })) };
const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const text = (e: El) => e.all().map((x) => x.text).join(' ');

async function talk(o: { on?: boolean; shows?: boolean; there?: boolean; refuse?: string; n?: number } = {}) {
  const w = noteVault({ 'l/greek-course.json': JSON.stringify(COURSE) });
  w.p.data.vocab = { courseFile: 'l/{language}-course.json', newSentences: o.n ?? 1 }; await w.look();
  const el = page(), sent: { kind: number; page: number }[] = [], set: boolean[] = []; let at = -1, on = o.on ?? true, line: any, gone: any, sound: any, open = 0, helpers = 0, voice: (() => void) | undefined;
  const parts = {
    there: () => o.there ?? true,
    helper: (_: string, h: any) => { helpers++; line = h.line; gone = h.gone; queueMicrotask(() => h.line({ state: 'ready' })); return { send: (kind: number, c?: Uint8Array) => { if (kind === 1) at = c![0]; sent.push({ kind, page: at }); }, end() { helpers--; } }; },
    mic: async (f: any) => { if (o.refuse) { const e = new Error('no'); e.name = o.refuse; throw e; } open++; sound = f; return { close() { open--; } }; },
  };
  const s = new SentenceSession({ lc: w.lc, redraw: () => { el.empty(); el.createDiv({ cls: 'csrs-vtop' }); s.draw(el); }, play: (_: string, ended: () => void) => { voice = ended; }, stop() { voice = undefined; }, voice() {}, close() {}, refresh() {}, keepGoing: async () => {}, mic: { on: () => on, shows: () => o.shows ?? true, set: (x: boolean) => { set.push(x); on = x; }, parts } });
  await s.start(EL); await wait();
  const box = () => el.querySelector('textarea')!, mic = () => el.querySelector('.csrs-vmic');
  const press = async (key: string, more = {}) => { s.key({ key, code: key, target: box() ?? el, preventDefault() {}, stopPropagation() {}, ...more }); await wait(); };
  /** You speak: does any sound get through? */
  const through = () => { const n = sent.length; sound?.(new Int16Array(4)); return sent.length > n; };
  return { w, s, el, box, mic, press, through, sent, set, say: (t: string, p = at) => line({ page: p, text: t }), voiced: async () => { voice?.(); await wait(60); }, gone: (y: string) => gone(y), get at() { return at; }, get open() { return open; }, get helpers() { return helpers; }, english: () => !/Πίνω|Θέλω/.test(text(el)) };
}
const differs = (el: El) => el.querySelectorAll('.csrs-differs').map((x) => x.text);

test('mic: it hears nothing while the voice speaks, and you after it', async () => {
  const x = await talk(); assert.equal(x.through(), false); await x.voiced(); assert.equal(x.through(), true); assert.ok(x.mic()!.hasClass('is-listening'));
  await x.press('Enter', { metaKey: true }); assert.equal(x.through(), false); await x.voiced(); assert.equal(x.through(), true); // heard once more
});

test('mic: what you say is written in the line and marked; a returning one hears you at once and shows itself when right', async () => {
  const x = await talk(); await x.voiced(); x.say('πίνω'); assert.equal(x.box().value, 'πίνω'); x.say('νερό'); assert.deepEqual(differs(x.el), ['Πίνω']);
  await x.press('Enter'); assert.equal(x.box().value, ''); assert.equal(x.through(), true);
  x.say('πίνω'); await wait(400); assert.ok(x.english()); // a pause is no answer
  x.say('πίνω νερό'); await wait(200); assert.ok(x.english()); await wait(250); assert.ok(!x.english()); assert.equal(x.through(), false);
  assert.equal(x.w.events.length, 1); await x.voiced(); assert.equal(x.through(), false); // an answer is only heard, and only you goe on
});

test('mic: right for a moment and then more: it does not show itself; nor with that setting off', async () => {
  const x = await talk(); await x.press('Enter'); x.say('πίνω νερό'); await wait(200); x.say('πίνω νερό και κρασί'); await wait(100); x.box().type('άλλο'); await wait(400); assert.ok(x.english());
  const y = await talk({ shows: false }); await y.press('Enter'); y.say('πίνω νερό'); await wait(400); assert.ok(y.english());
});

test('mic: the last words may come after Enter, and are marked; those of the sentence before are never written', async () => {
  const x = await talk({ n: 2 }); await x.press('Enter'); await x.press('Enter'); const p = x.at;
  assert.ok(x.english()); x.say('πίνω'); await x.press('Enter'); assert.deepEqual(x.sent.at(-1), { kind: 2, page: p }); assert.deepEqual(differs(x.el), ['νερό']);
  x.say('πίνω νερό'); assert.deepEqual(differs(x.el), []); assert.match(text(x.el), /πίνω νερό/);
  await x.press('Enter'); assert.notEqual(x.at, p); x.say('πίνω νερό', p); assert.equal(x.box().value, '');
});

test('mic: what you type stays as you typed it, and what you say next comes after it', async () => {
  const x = await talk(); await x.voiced(); x.say('πίνω κρασί'); const p = x.at; x.box().type('πίνω'); assert.equal(x.at, p + 1);
  x.say('πίνω κρασί τώρα', p); assert.equal(x.box().value, 'πίνω'); x.say('νερό'); assert.equal(x.box().value, 'πίνω νερό'); x.say('νερό τώρα'); assert.equal(x.box().value, 'πίνω νερό τώρα');
  const n = x.at; x.box().type('α'); x.box().type('αβ'); assert.equal(x.at, n + 1); // not at every letter
  x.box().fire('compositionstart'); x.say('νερό'); assert.equal(x.box().value, 'αβ'); // an accent half typed
});

test('mic: nothing heard is rated or kept in the log', async () => {
  const x = await talk(); await x.press('Enter'); x.say('θέλω κρασί'); await x.press('Enter'); await x.press('Enter');
  assert.equal(x.w.events.at(-1).data.rating, 3); assert.doesNotMatch(JSON.stringify(x.w.events), /θέλω|κρασί/);
});

test('mic: Cmd+Z takes back the last sentence also when words were heard, not when you typed', async () => {
  const x = await talk(), z = { code: 'KeyZ', metaKey: true }; await x.press('Enter'); x.box().type('π'); await x.press('z', z); assert.equal(x.w.events.length, 1);
  x.box().type(''); x.say('κάτι'); await x.press('z', z); assert.equal(x.w.events.at(-1).type, 'vocab.undone'); assert.equal(x.box().value, '');
});

test('mic: open for the whole session and closed with it: at the end, when left, and with the tab behind another', async () => {
  const x = await talk(); for (let i = 0; i < 4; i++) { await x.press('Enter'); assert.deepEqual([x.open, x.helpers], [1, 1]); }
  await x.press('Enter'); assert.match(text(x.el), /Sentences done/); assert.deepEqual([x.open, x.helpers], [0, 0]); assert.equal(x.mic(), null);
  const y = await talk(); y.s.stop(); assert.deepEqual([y.open, y.helpers], [0, 0]);
  const z = await talk(); await z.press('Enter'); z.s.away(true); assert.deepEqual([z.open, z.helpers], [0, 0]); z.s.away(false); await wait(); assert.deepEqual([z.open, z.helpers], [1, 1]); assert.equal(z.through(), true);
});

test('mic: off until you press it, then remembered; pressed again it closes; the line keeps what is in it', async () => {
  const x = await talk({ on: false }); assert.equal(x.open, 0); x.box().type('πίνω'); x.mic()!.fire('click'); await wait();
  assert.deepEqual([x.set, x.open, x.box().value, x.through()], [[true], 1, 'πίνω', true]); x.say('νερό'); assert.equal(x.box().value, 'πίνω νερό');
  x.mic()!.fire('click'); assert.deepEqual([x.set, x.open, x.helpers, x.box().value], [[true, false], 0, 0, 'πίνω νερό']);
});

test('mic: closed while it is still opening, it does not stay open', async () => {
  const x = await talk({ on: false }); x.mic()!.fire('click'); x.mic()!.fire('click'); await wait(); assert.deepEqual([x.open, x.helpers], [0, 0]);
});

test('mic: refused or broken: said once, not at every sentence, and typing goes on', async () => {
  const x = await talk({ refuse: 'NotAllowedError' }), n = notices.length; assert.match(notices.at(-1)!, /microphone is off.*System Settings/); assert.equal(x.helpers, 0);
  await x.press('Enter'); assert.equal(notices.length, n); x.box().type('πίνω κρασί'); await x.press('Enter'); assert.deepEqual(differs(x.el), ['νερό']);
  const y = await talk(); y.gone('stopped'); assert.match(notices.at(-1)!, /microphone is off: stopped\.$/); assert.deepEqual([y.open, y.helpers], [0, 0]); await y.press('Enter'); assert.ok(y.english());
});

test('mic: without the helper, as on a phone, there is no button and nothing is asked for', async () => {
  const x = await talk({ there: false }); assert.equal(x.mic(), null); assert.equal(x.open, 0); await x.press('Enter'); assert.ok(x.english());
});
