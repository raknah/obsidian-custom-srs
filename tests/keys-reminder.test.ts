// The keyboard reminder itself: when it opens and closes, and that it takes no key it does not own.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, doc, El, obsidian, page } from './adapter.ts';
import { eventOf, wait } from './key-check.ts';
import type { Keys } from '../src/core/keys.ts';

const { Reminder, hotkeysOf, openHotkeys } = adapter<any>('src/shared/reminder.ts');
const was = { add: doc.addEventListener, off: doc.removeEventListener }, heard: Record<string, Set<(e: any) => void>> = {};
doc.addEventListener = (t: string, f: any) => { (heard[t] ??= new Set()).add(f); };
doc.removeEventListener = (t: string, f: any) => { heard[t]?.delete(f); };
const tell = (t: string, e: any) => { for (const f of [...(heard[t] ?? [])]) f(e); };
afterEach(() => { obsidian.Platform.isMobile = false; for (const s of Object.values(heard)) s.clear(); });
void was;

function stand(more: any = {}) {
  const home = page(), card = home.createDiv(), turned: boolean[] = [], state = { keys: [[['Show', ' ']], [['Close', 'Escape']]] as Keys };
  const r = new Reminder({ prefix: 'csrs', home: () => home, keys: () => state.keys, turned: (o: boolean) => turned.push(o), ...more });
  const draw = () => { card.empty(); r.draw(() => card.createDiv({ cls: 'tools' })); };
  draw();
  const spot = () => home.querySelector('.csrs-keyspot'), list = () => home.querySelector('.csrs-keylist'), text = () => (list()?.all() ?? []).map((e: El) => e.text).filter(Boolean).join(' ');
  return { r, home, card, state, draw, spot, list, text, turned, key: (k: string, target: any = home) => { const e = eventOf(k, target); return [r.key(e), e.defaultPrevented]; } };
}

test('resting on the symbol opens it, passing by does not; leaving closes it, the way to the list does not', async () => {
  const s = stand();
  s.spot()!.fire('mouseenter'); s.spot()!.fire('mouseleave'); await wait(130); assert.equal(s.list(), null);
  s.spot()!.fire('mouseenter'); await wait(130); assert.equal(s.text(), 'Show Space Close Esc');
  tell('pointerover', { target: s.home }); tell('pointerover', { target: s.list()!.children[0] }); await wait(200); assert.ok(s.list());
  tell('pointerover', { target: s.home }); await wait(200); assert.equal(s.list(), null); assert.deepEqual(s.turned, [true, false]);
  assert.equal(Object.values(heard).reduce((n, x) => n + x.size, 0), 0, 'nothing is listened to while it is closed');
});
test('a click keeps it open when the pointer leaves; a press elsewhere closes it, a press in it does not', async () => {
  const s = stand(); s.spot()!.fire('click');
  tell('pointerover', { target: s.home }); await wait(200); assert.ok(s.list());
  tell('pointerdown', { target: s.list()!.children[0] }); assert.ok(s.list());
  tell('pointerdown', { target: s.home }); assert.equal(s.list(), null);
});
test('? and Cmd+/ open and close it; ? is a letter while you write, Cmd+/ is not; Escape is its own only while it is open', () => {
  const s = stand(), box = s.home.createEl('textarea');
  assert.deepEqual(s.key('Escape'), [false, false]);
  assert.deepEqual(s.key('?'), [true, true]); assert.ok(s.list()); assert.deepEqual(s.key('?'), [true, true]); assert.equal(s.list(), null);
  assert.deepEqual(s.key('?', box), [false, false]); assert.equal(s.list(), null);
  assert.deepEqual(s.key('Mod+/', box), [true, true]); assert.ok(s.list());
  assert.deepEqual(s.key(' '), [false, false]); assert.ok(s.list(), 'the keys of the card go on working');
  assert.deepEqual(s.key('Escape', box), [true, true]); assert.equal(s.list(), null); assert.deepEqual(s.key('Escape'), [false, false]);
});
test('a card drawn again: the list stays and says what works now; it goes with its symbol', () => {
  const s = stand(); s.key('?');
  s.state.keys = [[['Good', ' ']]]; s.draw(); assert.equal(s.text(), 'Good Space'); assert.equal(s.home.querySelectorAll('.csrs-keylist').length, 1);
  assert.equal(s.spot()!.attrs['aria-expanded'], 'true');
  s.state.keys = []; s.draw(); assert.equal(s.spot(), null); assert.equal(s.list(), null);
});
test('no symbol on a phone or a tablet, and no key is taken there', () => {
  obsidian.Platform.isMobile = true; const s = stand(); assert.equal(s.spot(), null); assert.deepEqual(s.key('?'), [false, false]);
});
test('it has a name, and no aria-label that Obsidian would show as a tip over the list', () => {
  const s = stand(), b = s.home.createEl('button', { attr: { 'aria-label': 'Keyboard shortcuts' } }); s.r.adopt(b);
  assert.equal(b.attrs['aria-label'], undefined); assert.equal(b.querySelector('.csrs-keyname')!.text, 'Keyboard shortcuts');
});
test('your hotkeys as Obsidian has them, and its page of hotkeys opened at the plugin; nothing breaks without them', () => {
  const asked: string[] = [], app = { hotkeyManager: { getHotkeys: (id: string) => (id === 'p:a' ? [{ modifiers: ['Mod', 'Shift'], key: 'K' }] : undefined) }, setting: { open: () => asked.push('open'), openTabById: (id: string) => { asked.push(id); return { setQuery: (q: string) => asked.push(q) }; } } };
  assert.deepEqual([...hotkeysOf(app, 'p:a')], ['Mod+Shift+K']); assert.deepEqual([...hotkeysOf(app, 'p:b')], []); assert.deepEqual([...hotkeysOf({}, 'p:a')], []);
  openHotkeys(app, 'canvas-tools'); openHotkeys({}, 'canvas-tools'); assert.deepEqual(asked, ['open', 'hotkeys', 'canvas-tools']);
});
