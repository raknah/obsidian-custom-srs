// The line of a sentence: what is heard goes in at the cursor, Backspace takes whole heard words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Line } from '../src/core/line.ts';

/** `|` is the cursor, two of them a selection. */
const at = (l: Line, s: string) => { const from = s.indexOf('|'), rest = s.replace('|', ''), to = rest.indexOf('|'); assert.equal(rest.replace('|', ''), l.text); l.place(from, to < 0 ? from : to); };
const see = (l: Line) => (l.caret.from === l.caret.to ? `${l.text.slice(0, l.caret.from)}|${l.text.slice(l.caret.to)}` : `${l.text.slice(0, l.caret.from)}|${l.text.slice(l.caret.from, l.caret.to)}|${l.text.slice(l.caret.to)}`);
const heard = (t: string) => { const l = new Line(); l.hear(t); return l; };

test('line: words come whole each time and stand where the cursor was put', () => {
  const l = heard('πίνω'); l.hear('πίνω κρασί'); assert.equal(see(l), 'πίνω κρασί|');
  at(l, 'πίνω| κρασί'); l.hear('κρύο'); assert.equal(see(l), 'πίνω κρύο| κρασί'); l.hear('κρύο άσπρο'); assert.equal(see(l), 'πίνω κρύο άσπρο| κρασί');
  at(l, '|πίνω κρύο άσπρο κρασί'); l.hear('Δεν.'); assert.equal(see(l), 'Δεν| πίνω κρύο άσπρο κρασί'); // no full stop in the middle
  at(l, 'Δεν πίνω κρύο άσπρο κρασί|'); l.hear('τώρα'); assert.equal(l.text, 'Δεν πίνω κρύο άσπρο κρασί τώρα');
});

test('line: a cursor in a word goes to its nearer end, before a full stop, after a bracket', () => {
  for (const [from, to] of [['πί|νω νερό', 'πίνω δύο| νερό'], ['π|ίνω νερό', 'δύο| πίνω νερό'], ['πίνω |νερό', 'πίνω δύο| νερό'], ['πίνω νερό|.', 'πίνω νερό δύο|.'], ['(|νερό)', '(δύο| νερό)']]) {
    const l = heard(from.replace('|', '')); at(l, from); l.hear('δύο'); assert.equal(see(l), to);
  }
});

test('line: what you selected is said anew, whole words of it, and can be brought back', () => {
  const l = heard('πίνω κρύο κρασί'); at(l, 'πίνω |κρύο| κρασί'); l.hear('ζεστό'); l.hear('ζεστό τώρα'); assert.equal(see(l), 'πίνω ζεστό τώρα| κρασί');
  assert.ok(l.back()); assert.equal(see(l), 'πίνω |κρύο| κρασί'); assert.ok(!l.back());
  at(l, 'πίνω κρ|ύο κρα|σί'); l.hear('νερό'); assert.equal(see(l), 'πίνω νερό|');
});

test('line: Backspace takes a heard word, from its end, from inside it, and from the space after it', () => {
  for (const [from, to] of [['πίνω νερό|', 'πίνω |'], ['πίνω κρ|ύο νερό', 'πίνω |νερό'], ['πίνω κρύο |νερό', 'πίνω |νερό'], ['πίνω| νερό', '|νερό'], ['πίνω νερό.|', 'πίνω |']]) {
    const l = heard(from.replace('|', '')); at(l, from); assert.ok(l.takeWord()); assert.equal(see(l), to); assert.ok(l.back()); assert.equal(see(l), from);
  }
  const l = heard('πίνω κρύο νερό'); while (l.takeWord()); assert.equal(see(l), '|'); // again and again, to the start
  at(l, '|'); l.hear('πίνω νερό'); at(l, '|πίνω νερό'); assert.ok(!l.takeWord());
  at(l, 'πίνω |νερό|'); assert.ok(!l.takeWord()); // a selection is the browser's
});

test('line: a word taken, the next one said, in the middle too', () => {
  const l = heard('πίνω κρύο νερό'); at(l, 'πίνω κρύο| νερό'); l.takeWord(); l.hear('ζεστό'); assert.equal(see(l), 'πίνω ζεστό| νερό');
});

test('line: what you typed goes letter by letter, and so does a heard word once you changed it', () => {
  const l = heard('πίνω'); assert.ok(!l.his); l.typed('πίνω ich', 8); assert.ok(l.his); assert.ok(!l.takeWord());
  l.typed('πίνω ic', 7); assert.ok(!l.takeWord()); l.typed('πίνω ', 5); assert.ok(!l.takeWord()); // the space is your as well
  l.typed('πίνω', 4); assert.ok(l.takeWord()); assert.equal(l.text, '');
  const m = heard('πίνω κρασι νερο'); m.typed('πίνω κρασί νερο', 10); assert.ok(!m.takeWord()); at(m, 'πίνω κρασί νερο|'); assert.ok(m.takeWord()); assert.equal(m.text, 'πίνω κρασί ');
  const cut = heard('πίνω κρύο νερό'); cut.typed('πίνω  νερό', 5); assert.ok(!cut.his); assert.ok(cut.takeWord()); // you cut a whole word: its neighbours stay heard
  const letter = heard('πίνω νερό'); letter.typed('πίνω νερ', 8); assert.ok(!letter.takeWord());
});

test('line: what you type ends what is being heard; the same words in another spelling stay your or not', () => {
  const l = heard('πίνω'); l.typed('πίνω το', 7); l.hear('νερό'); assert.equal(l.text, 'πίνω το νερό');
  l.respell('Πίνω το νερό.'); assert.equal(see(l), 'Πίνω το νερό.|'); assert.ok(l.takeWord()); assert.ok(l.his);
  l.typed('Πίνω το', 7); assert.ok(!l.takeWord()); at(l, 'Πίνω| το'); assert.ok(l.takeWord()); assert.equal(see(l), '|το');
});

test('line: any typing leaves the text and who wrote it equally long', () => {
  let r = 7; const n = (k: number) => (r = (r * 1103515245 + 12345) % 2147483648) % k, bits = ['a', ' ', 'νερό', ' το ', '', '.'];
  for (let i = 0; i < 3000; i++) {
    const l = heard('πίνω κρύο νερό');
    for (let k = 0; k < 6; k++) {
      const a = n(l.text.length + 1), b = a + n(l.text.length - a + 1), what = n(4), put = bits[n(bits.length)];
      if (what === 0) l.typed(l.text.slice(0, a) + put + l.text.slice(b), a + put.length); else if (what === 1) { l.place(a, b); l.hear(put); } else if (what === 2) { l.place(a, a); l.takeWord(); } else l.back();
      assert.equal((l as any).who.length, l.text.length); assert.ok(l.caret.from <= l.caret.to && l.caret.to <= l.text.length);
    }
  }
});
