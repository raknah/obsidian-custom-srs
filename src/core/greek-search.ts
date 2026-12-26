/**
 * Greek found however it is typed, ported from your Wörter app (greek_search.py). Greek spelling is
 * historical (η ι υ ει οι all say /i/, ο ω say /o/, ε αι say /e/), so no letter table turns `kalimera` into καλημέρα.
 * Both sides are reduced to a rough sound instead and compared there; the spelling shown is always a real word's.
 */
const GREEK = /[\u0370-\u03ff\u1f00-\u1fff]/;
export const hasGreek = (s: string): boolean => GREEK.test(s);
const bare = (s: string) => s.normalize('NFD').replace(/\p{Mn}/gu, '');
/** Without case, accents and the final sigma. */
export const fold = (s: string): string => bare(s.toLowerCase()).replace(/ς/g, 'σ');

const VOICELESS = new Set('κπτχφθσςξψ');
const ONE: Record<string, string> = { α: 'a', β: 'v', γ: 'g', δ: 'd', ε: 'e', ζ: 'z', η: 'i', θ: 'T', ι: 'i', κ: 'k', λ: 'l', μ: 'm', ν: 'n', ξ: 'ks', ο: 'o', π: 'p', ρ: 'r', σ: 's', ς: 's', τ: 't', υ: 'i', φ: 'f', χ: 'x', ψ: 'ps', ω: 'o' };
/** Two vowels that say one sound, unless the second carries a diaeresis. */
const VOWELS: Record<string, string> = { αι: 'e', ει: 'i', οι: 'i', υι: 'i', ου: 'u' };
const GLIDE_V: Record<string, string> = { αυ: 'a', ευ: 'e', ηυ: 'i' };
const PAIRS: Record<string, string> = { μπ: 'b', ντ: 'd', νδ: 'd', γκ: 'g', γγ: 'g', γχ: 'nx', γξ: 'nks', τσ: 'ts', τζ: 'dz' };
/** The i of γιά and χιό is only a glide; a doubled sound is one. */
const finish = (k: string) => k.replace(/([gx])i(?=[aeou])/g, '$1').replace(/(.)\1+/g, '$1');

/** The sound of a word in Greek letters. */
export function keyGreek(word: string): string {
  const letters: string[] = [], split: boolean[] = [];
  for (const ch of word.toLowerCase().normalize('NFD')) {
    if (/\p{Mn}/u.test(ch)) { if (ch === '\u0308' && split.length) split[split.length - 1] = true; continue; }
    letters.push(ch); split.push(false);
  }
  let out = '';
  for (let i = 0; i < letters.length;) {
    const c = letters[i], pair = c + (letters[i + 1] ?? '');
    if (!(c in ONE)) { i++; continue; }
    if (!split[i + 1] && pair in VOWELS) { out += VOWELS[pair]; i += 2; continue; }
    if (!split[i + 1] && pair in GLIDE_V) { out += GLIDE_V[pair] + (VOICELESS.has(letters[i + 2] ?? '') ? 'f' : 'v'); i += 2; continue; }
    if (pair in PAIRS) { out += PAIRS[pair]; i += 2; continue; }
    out += ONE[c]; i++;
  }
  return finish(out);
}

const TWO: Record<string, string[]> = {
  dh: ['d', 'di'], th: ['T', 'ti'], ch: ['x', 'ki'], kh: ['x', 'ki'], gh: ['g', 'gi'], ph: ['f', 'pi'], ou: ['u'], oi: ['i'], ei: ['i'], ai: ['e', 'ai'], ui: ['i'],
  mp: ['b'], mb: ['b'], nt: ['d'], nd: ['d'], gk: ['g'], gg: ['g'], ng: ['g'], tz: ['dz'],
};
const LETTER: Record<string, string[]> = {
  a: ['a'], b: ['b', 'v'], c: ['k'], d: ['d'], e: ['e'], f: ['f'], g: ['g'], h: ['i', 'x'], i: ['i'], j: ['g', 'ks'], k: ['k'], l: ['l'], m: ['m'], n: ['n'], o: ['o'], p: ['p'], q: ['k'],
  r: ['r'], s: ['s'], t: ['t'], u: ['i', 'u'], v: ['v'], w: ['o'], x: ['ks', 'x'], y: ['i', 'g'], z: ['z'], '8': ['T'], '3': ['ks', 'e'],
};
const MOST = 24;

/** The sounds a word typed in Latin letters may stand for, the likeliest first (h is η or χ, x is ξ or χ, 8 is θ, 3 is ξ). */
export function keysLatin(text: string): string[] {
  const s = bare(text.toLowerCase().replace(/[ēī]/g, 'i').replace(/ō/g, 'o')).replace(/[^a-z38]/g, '');
  if (!s) return [];
  const slots: string[][] = [];
  for (let i = 0; i < s.length;) {
    const two = s.slice(i, i + 2), rest = s.slice(i + 1);
    if (two === 'au' || two === 'eu') { slots.push([two[0] + (/^[kptcfsxq]/.test(s.slice(i + 2)) ? 'f' : 'v')]); i += 2; continue; }
    if (two in TWO) { slots.push(TWO[two]); i += 2; continue; }
    slots.push(s[i] === 'g' && /^(x|ch|kh)/.test(rest) ? ['n'] : LETTER[s[i]] ?? ['']); // άγχος: γ before χ says n
    i++;
  }
  // Every combination, the last letters varying first, up to MOST of them.
  const total = Math.min(MOST, slots.reduce((n, x) => Math.min(n * x.length, MOST), 1));
  const out = new Set<string>();
  for (let n = 0; n < total; n++) {
    let k = '', left = n;
    for (let j = slots.length - 1; j >= 0; j--) { k = slots[j][left % slots[j].length] + k; left = Math.floor(left / slots[j].length); }
    const f = finish(k);
    if (f) out.add(f);
  }
  return [...out];
}
