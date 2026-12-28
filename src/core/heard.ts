/**
 * What you said (typed, or written by a recogniser) against the sentence. Words are compared by how they sound,
 * since a recogniser's spelling is not your mistake. The result only shows you where to look: it never rates. Pure.
 */
import type { SoundRules } from './course.ts';
import { words } from './vocab.ts';

/** How a word sounds, as far as the language's rules say: two words with the same key are not told apart. */
export function soundKey(word: string, code: string, r: SoundRules): string {
  let x = word.normalize('NFC').toLocaleLowerCase(code);
  if (!r.marks) x = x.normalize('NFD').replace(/\p{M}/gu, '');
  for (const [from, to] of r.sounds) x = x.replaceAll(from, to);
  return r.doubled ? x.replace(/(.)\1+/gu, '$1') : x;
}

/** At most so many words are taken together when the same sounds were cut into other words. */
const TOGETHER = 3;

export interface HeardWord { word: string; index: number; marked: boolean }

/** Said well enough to go on by itself: every word is there. One of a single letter (ο, η) may be missing, since a recogniser often drops it; it is still marked. */
export function saidWhole(sentence: string, heard: string, code: string, rules: SoundRules): boolean {
  if (!words(heard, code).length) return false;
  const all = compareHeard(sentence, heard, code, rules), not = all.filter((w) => w.marked);
  return not.length < all.length && not.every((w) => [...w.word].length === 1);
}

/**
 * The words of the sentence, those not heard marked: the ones outside the longest run of words the two share in order,
 * by sound.
 * A name is never marked. A number word is not marked when figures were written. `unfinished`: you are still at it, so nothing after the last word
 * you got right is marked.
 */
export function compareHeard(sentence: string, heard: string, code: string, rules: SoundRules, unfinished = false): HeardWord[] {
  const want = words(sentence, code), a = want.map((w) => soundKey(w.word, code, rules)), b = words(heard, code).map((w) => soundKey(w.word, code, rules));
  if (!b.length) return want.map((w) => ({ ...w, marked: false }));
  // A recogniser cuts the same sounds into other words (σημαντικό στοιχείο, σημαντικός τοιχίο): a few words match a few
  // words when they sound the same run together.
  const pairs = (i: number, j: number): [number, number][] => {
    const out: [number, number][] = [];
    for (let p = 1; p <= TOGETHER && i + p <= a.length; p++) for (let q = 1; q <= TOGETHER && j + q <= b.length; q++) if (a.slice(i, i + p).join('') === b.slice(j, j + q).join('')) out.push([p, q]);
    return out;
  };
  const run = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) run[i][j] = Math.max(run[i + 1][j], run[i][j + 1], ...pairs(i, j).map(([p, q]) => p + run[i + p][j + q]));
  const hit = new Set<number>();
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    const pair = pairs(i, j).find(([p, q]) => p + run[i + p][j + q] === run[i][j]);
    if (pair) { for (let k = 0; k < pair[0]; k++) hit.add(i + k); i += pair[0]; j += pair[1]; } else if (run[i + 1][j] >= run[i][j + 1]) i++; else j++;
  }
  const last = unfinished ? Math.max(-1, ...hit) : a.length;
  const figures = /\p{N}/u.test(heard), numbers = new Set(rules.numbers.map((w) => soundKey(w, code, rules))), names = new Set((rules.names ?? []).map((w) => soundKey(w, code, rules)));
  return want.map((w, i) => ({ ...w, marked: i <= last && !hit.has(i) && !names.has(a[i]) && !(figures && numbers.has(a[i])) }));
}
