/**
 * What you said (typed, or written by a recogniser) against the sentence. Words are compared by how they sound,
 * since a recogniser's spelling is not your mistake. The result only shows you where to look: it never rates. Pure.
 */
import type { SoundRules } from './course.ts';
import { words } from './vocab.ts';

/** How a word sounds, as far as the language's rules say: two words with the same key are not told apart. */
function soundKey(word: string, code: string, r: SoundRules): string {
  let x = word.normalize('NFC').toLocaleLowerCase(code);
  if (!r.marks) x = x.normalize('NFD').replace(/\p{M}/gu, '');
  for (const [from, to] of r.sounds) x = x.replaceAll(from, to);
  return r.doubled ? x.replace(/(.)\1+/gu, '$1') : x;
}

export interface HeardWord { word: string; index: number; marked: boolean }

/**
 * The words of the sentence, those not heard marked: the ones outside the longest run of words the two share in order.
 * A number word is not marked when figures were written. `unfinished`: you are still at it, so nothing after the last word
 * you got right is marked.
 */
export function compareHeard(sentence: string, heard: string, code: string, rules: SoundRules, unfinished = false): HeardWord[] {
  const want = words(sentence, code), a = want.map((w) => soundKey(w.word, code, rules)), b = words(heard, code).map((w) => soundKey(w.word, code, rules));
  if (!b.length) return want.map((w) => ({ ...w, marked: false }));
  const run = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) run[i][j] = a[i] === b[j] ? run[i + 1][j + 1] + 1 : Math.max(run[i + 1][j], run[i][j + 1]);
  const hit = new Set<number>();
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) { hit.add(i); i++; j++; } else if (run[i + 1][j] >= run[i][j + 1]) i++; else j++;
  }
  const last = unfinished ? Math.max(-1, ...hit) : a.length;
  const figures = /\p{N}/u.test(heard), numbers = new Set(rules.numbers.map((w) => soundKey(w, code, rules)));
  return want.map((w, i) => ({ ...w, marked: i <= last && !hit.has(i) && !(figures && numbers.has(a[i])) }));
}
