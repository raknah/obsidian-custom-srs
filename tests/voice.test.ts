// How often and how fast a sentence is played, with a stand-in for the browser's sound.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, doc, page, type El } from './adapter.ts';

const { Voice } = adapter<{ Voice: new (h: unknown) => any }>('src/obsidian/voice.ts');
const tick = () => new Promise((r) => setTimeout(r, 3));

function voice(how = { voiceTimes: 1, voiceSpeed: 1 }) {
  const made: any[] = [], log: string[] = []; let saved = 0;
  const v = new Voice({ how: () => how, save: (p: object) => { Object.assign(how, p); saved++; }, gap: 0,
    make: (url: string) => { const a: any = { url, playbackRate: 1, play: async () => { log.push(`${url} ${a.playbackRate}`); }, pause: () => { a.paused = true; } }; made.push(a); return a; } });
  const el = page(), over = async () => { made.at(-1).onended?.(); await tick(); };
  const key = (k: string, more = {}) => { const e = { key: k, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, prevented: false, preventDefault() { e.prevented = true; }, ...more }; return { used: v.key(e), e }; };
  const press = (name: RegExp) => el.querySelectorAll('button').find((b: El) => name.test(b.attrs['aria-label']))!.fire('click');
  const shown = () => el.querySelectorAll('.csrs-sound-value').map((x: El) => x.text);
  return { v, how, made, log, el, over, key, press, shown, get saved() { return saved; } };
}

test('voice: a sentence is said as often as asked, then stops', async () => {
  const x = voice({ voiceTimes: 3, voiceSpeed: 0.8 }); x.v.start('a', true); for (let i = 0; i < 5; i++) await x.over();
  assert.deepEqual(x.log, ['a 0.8', 'a 0.8', 'a 0.8']);
});

test('voice: a word is said once, at its own speed, whatever the sentences are set to', async () => {
  const x = voice({ voiceTimes: 3, voiceSpeed: 0.8 }); x.v.start('w', false); await x.over(); assert.deepEqual(x.log, ['w 1']);
});

test('voice: leaving a sentence ends its repeats, also between two of them; a word is let finish', async () => {
  const x = voice({ voiceTimes: 3, voiceSpeed: 1 }); x.v.start('a', true); x.made[0].onended(); x.v.leave(); await tick(); assert.equal(x.log.length, 1);
  x.v.start('b', true); x.v.leave(); assert.equal(x.made[1].paused, true); await x.over(); assert.equal(x.log.length, 2);
  x.v.start('w', false); x.v.leave(); assert.notEqual(x.made[2].paused, true); x.v.stop(); assert.equal(x.made[2].paused, true);
});

test('voice: one press changes speed or times at once, is kept, and is heard', async () => {
  const x = voice(), again: number[] = []; x.v.draw(x.el, () => { again.push(1); x.v.start('a', true); });
  assert.deepEqual(x.shown(), ['1', '1.0×']);
  x.press(/Slower/); assert.deepEqual([x.how.voiceSpeed, x.shown()[1], again.length], [0.9, '0.9×', 1]); // silent: said again, slower
  x.press(/Slower/); assert.deepEqual([x.made[0].playbackRate, again.length, x.made.length], [0.8, 1, 1]); // while it speaks: from here on
  x.press(/More/); await x.over(); assert.deepEqual(x.log, ['a 0.9', 'a 0.8']); assert.equal(x.shown()[0], '2');
  await x.over(); x.press(/Fewer/); assert.equal(again.length, 1); assert.equal(x.saved, 4); // less is no reason to speak
});

test('voice: fewer while it repeats ends sooner', async () => {
  const x = voice({ voiceTimes: 3, voiceSpeed: 1 }); x.v.draw(x.el, () => {}); x.v.start('a', true); await x.over(); x.press(/Fewer/); await x.over(); assert.equal(x.log.length, 2);
});

test('voice: keys: Cmd and an arrow for speed, with Shift for times; nothing else, and only where the controls are', () => {
  const x = voice(); assert.equal(x.key('ArrowUp').used, false);
  x.v.draw(x.el, null);
  assert.equal(x.key('ArrowDown').e.prevented, true); assert.equal(x.how.voiceSpeed, 0.9); x.key('ArrowUp'); x.key('ArrowUp', { metaKey: false, ctrlKey: true }); assert.equal(x.how.voiceSpeed, 1.1);
  x.key('ArrowUp', { shiftKey: true }); assert.equal(x.how.voiceTimes, 2); x.key('ArrowDown', { shiftKey: true }); assert.equal(x.how.voiceTimes, 1);
  for (const k of ['ArrowLeft', 'a', 'Enter']) assert.equal(x.key(k).used, false);
  assert.equal(x.key('ArrowUp', { metaKey: false }).used, false); assert.equal(x.key('ArrowUp', { isComposing: true }).used, false);
  assert.equal(x.log.length, 0); // the English side: set, not heard
  x.el.empty(); assert.equal(x.key('ArrowUp').used, false);
});

test('voice: it stays within what can be understood, also with damaged settings', () => {
  const x = voice(); x.v.draw(x.el, null);
  for (let i = 0; i < 20; i++) x.key('ArrowDown'); assert.equal(x.how.voiceSpeed, 0.5); for (let i = 0; i < 20; i++) x.key('ArrowUp'); assert.equal(x.how.voiceSpeed, 1.5);
  for (let i = 0; i < 20; i++) x.key('ArrowUp', { shiftKey: true }); assert.equal(x.how.voiceTimes, 9); for (let i = 0; i < 20; i++) x.key('ArrowDown', { shiftKey: true }); assert.equal(x.how.voiceTimes, 1);
  const y = voice({ voiceTimes: 'x', voiceSpeed: null } as any); y.v.draw(y.el, null); assert.deepEqual(y.shown(), ['1', '1.0×']);
});

test('voice: how it is said stands in words, and opens the two settings; Esc or a press elsewhere closes them, not the tab', () => {
  const x = voice({ voiceTimes: 1, voiceSpeed: 0.9 }); x.v.draw(x.el, null);
  const how = x.el.querySelector('.csrs-how')!, panel = x.el.querySelector('.csrs-sound-panel')!, closed = () => panel.hasClass('is-closed');
  assert.equal(how.text, 'Once at 0.9×'); assert.equal(closed(), true); assert.equal(x.key('Escape', { metaKey: false }).used, false);
  how.fire('click'); assert.equal(closed(), false); assert.equal(how.attrs['aria-expanded'], 'true');
  x.press(/More/); assert.equal(how.text, 'Twice at 0.9×'); x.press(/More/); assert.equal(how.text, '3 times at 0.9×'); assert.equal(closed(), false);
  const esc = x.key('Escape', { metaKey: false }); assert.deepEqual([esc.used, esc.e.prevented, closed()], [true, true, true]);
  const was = doc.addEventListener; let away: any; doc.addEventListener = (_: string, f: unknown) => { away = f; }; how.fire('click'); doc.addEventListener = was;
  away({ target: panel }); assert.equal(closed(), false); away({ target: page() }); assert.equal(closed(), true); assert.equal(how.attrs['aria-expanded'], 'false');
});

test('voice: hear it says it again, and is off where it may not be heard; Enter and Space on its buttons are theirs', () => {
  const x = voice(); let n = 0; x.v.draw(x.el, () => { n++; }, 'R'); const hear = x.el.querySelector('.csrs-hear')!;
  hear.fire('click'); assert.equal(n, 1); assert.equal(hear.disabled, false); assert.equal(hear.attrs['aria-label'], 'Hear it (R)');
  for (const k of ['Enter', ' ']) { const r = x.key(k, { metaKey: false, target: hear }); assert.deepEqual([r.used, r.e.prevented], [true, false]); assert.equal(x.key(k, { metaKey: false, target: page() }).used, false); }
  x.el.empty(); x.v.draw(x.el, null); assert.equal(x.el.querySelector('.csrs-hear')!.disabled, true);
});

test('voice: it says when it has said everything, also when it cannot; not when it was stopped', async () => {
  const x = voice({ voiceTimes: 2, voiceSpeed: 1 }); let ended = 0; const end = () => { ended++; };
  x.v.start('a', true, end); await x.over(); assert.equal(ended, 0); await x.over(); assert.equal(ended, 1);
  x.v.start('b', true, end); x.v.stop(); await x.over(); x.v.start('c', true, end); x.v.start('d', true); await tick(); assert.equal(ended, 1);
  const broken = new Voice({ how: () => x.how, save() {}, make: () => ({ play: async () => { throw new Error('no sound'); }, pause() {} }) }); broken.start('e', true, end); await tick(); assert.equal(ended, 2);
});
