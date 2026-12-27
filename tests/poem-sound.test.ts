// Where each sentence of a poem stands in its recording: from the pauses and the length of the text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitSteps, loudness, spoken, snap, spansFrom, timesOf, writeTimes, type Span } from '../src/core/poem-sound.ts';

/** Speech between the pauses that ffmpeg's silencedetect (-35 dB, 0.18 s) finds in the two recordings from Commons, 2026-12-26. */
const between = (end: number, quiet: [number, number][]): Span[] => { const out: Span[] = []; let at = 0; for (const [a, b] of quiet) { if (a - at > 0.08) out.push({ from: at, to: a }); at = b; } if (end - at > 0.08) out.push({ from: at, to: end }); return out; };
const GLEICHES = between(36.32, [[0, 1.82], [2.72, 3.25], [4.09, 4.29], [5.06, 5.33], [6.2, 6.81], [8.84, 9.79], [12.19, 12.76], [14.52, 14.75], [15.2, 18.62], [20.71, 22.04], [24.3, 24.78], [25.9, 27.49], [29.5, 30.46], [31.82, 32.47], [33.4, 36.32]]);
const HERBST = between(50.9, [[0, 0.19], [2.17, 2.68], [4, 4.97], [6.61, 7.16], [9.62, 11.48], [12.08, 14.38], [15.4, 16.21], [17.36, 18.32], [20.68, 20.93], [21, 22.13], [24.44, 26.21], [27.28, 27.9], [29.8, 30.39], [32.92, 34.73], [35.89, 37], [38.48, 39.24], [41.87, 43.78], [45.11, 45.66], [48.71, 49.09], [50.21, 50.89]]);
const G = ['Ueber allen Gipfeln Ist Ruh’,', 'In allen Wipfeln Spürest du Kaum einen Hauch;', 'Die Vögelein schweigen im Walde.', 'Warte nur, balde Ruhest du auch.'];
const H = ['Die Blätter fallen, fallen wie von weit, als welkten in den Himmeln ferne Gärten;', 'sie fallen mit verneinender Gebärde.', 'Und in den Nächten fällt die schwere Erde aus allen Sternen in die Einsamkeit.', 'Wir alle fallen. Diese Hand da fällt.', 'Und sieh dir andre an: es ist in allen.', 'Und doch ist Einer welcher dieses Fallen unendlich sanft in seinen Händen hält.'];
const near = (got: Span[] | null, want: [number, number][]) => { assert.ok(got); assert.equal(got.length, want.length); got.forEach((s, i) => { assert.ok(Math.abs(s.from - want[i][0]) < 0.05 && Math.abs(s.to - want[i][1]) < 0.05, `${i}: ${s.from}-${s.to}, not ${want[i]}`); }); };

test('the poem is found behind the reader’s introduction, each sentence at its own pause', () => {
  near(fitSteps(G, GLEICHES), [[18.62, 20.71], [22.04, 25.9], [27.49, 29.5], [30.46, 33.4]]);
  near(fitSteps(H, HERBST), [[14.38, 20.68], [22.13, 24.44], [26.21, 32.92], [34.73, 38.48], [39.24, 41.87], [43.78, 50.21]]);
});

test('a recording without an introduction begins at its beginning, and words after the poem are left out', () => {
  const bare = HERBST.filter((s) => s.from > 14).map((s) => ({ from: s.from - 14, to: s.to - 14 }));
  near(fitSteps(H, bare), [[0.38, 6.68], [8.13, 10.44], [12.21, 18.92], [20.73, 24.48], [25.24, 27.87], [29.78, 36.21]]);
  const more = [...bare, { from: 40, to: 41.2 }, { from: 41.6, to: 43 }];
  assert.ok(Math.abs(fitSteps(H, more)!.at(-1)!.to - 36.21) < 0.05);
});

test('where the pauses do not carry the poem nothing is claimed', () => {
  assert.equal(fitSteps(H, [{ from: 0, to: 50 }]), null, 'one stretch without a pause');
  assert.equal(fitSteps(H, HERBST.slice(0, 4)), null, 'too short for these words');
  assert.equal(fitSteps(H, []), null); assert.equal(fitSteps([], HERBST), null);
});

test('speech is told from quiet by the recording’s own loudness, also a faint one', () => {
  const rate = 8000, sound = (loud: number, hiss: number) => { const x = new Float32Array(rate * 4); for (let i = 0; i < x.length; i++) { const t = i / rate, on = (t > 1 && t < 1.8) || (t > 2.5 && t < 3.4); x[i] = (on ? loud * Math.sin(i * 0.7) : 0) + hiss * Math.sin(i * 2.1); } return x; };
  for (const [l, h] of [[0.6, 0.001], [0.05, 0.002]]) {
    const s = spoken(loudness(sound(l, h), rate));
    assert.equal(s.length, 2); for (const [i, [a, b]] of [[1, 1.8], [2.5, 3.4]].entries()) assert.ok(Math.abs(s[i].from - a) < 0.05 && Math.abs(s[i].to - b) < 0.05, JSON.stringify(s));
  }
  assert.deepEqual(spoken(loudness(new Float32Array(rate), rate)), []);
});

test('a mark you tap goes to where the voice begins nearby, else stays where you put it', () => {
  assert.equal(snap(22.4, GLEICHES), 22.04); assert.equal(snap(21.8, GLEICHES), 22.04); assert.equal(snap(17, GLEICHES), 17);
});

test('your marks are kept in the note’s properties, and read again; nonsense is not', () => {
  const note = '---\ncards: poem\ntitle: x\n---\nverse\n', at = [{ from: 1.234, to: 2 }, { from: 3, to: 4.5 }], once = writeTimes(note, at);
  assert.equal(once, '---\ncards: poem\ntitle: x\nsentences-at: 1.23-2 3-4.5\n---\nverse\n');
  assert.equal(writeTimes(once, [at[0]]), '---\ncards: poem\ntitle: x\nsentences-at: 1.23-2\n---\nverse\n');
  assert.equal(writeTimes(once, null), note);
  assert.throws(() => writeTimes('verse', at));
  assert.deepEqual(timesOf('1.23-2 3-4.5'), [{ from: 1.23, to: 2 }, { from: 3, to: 4.5 }]);
  for (const x of ['', 'a-b', '3-2', '3-4 1-2', null, 7]) assert.equal(timesOf(x), null);
});

test('from your taps: each sentence begins at the voice near the tap and ends where the voice does', () => {
  const s = spansFrom([18.9, 21.9, 27.6, 30.3], 34.1, GLEICHES);
  near(s, [[18.62, 20.71], [22.04, 25.9], [27.49, 29.5], [30.46, 33.4]]);
  near(spansFrom([1, 2], 3, []), [[1, 2], [2, 3]]);
  assert.equal(spansFrom([2, 1], 3, []), null, 'taps out of order are no marks');
});
