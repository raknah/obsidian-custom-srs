/**
 * Python-compatibility helpers. The reference scripts are Python, and Python's `re`, `str.strip`,
 * `str.isupper`, `len` and `sorted` differ from JavaScript's in Unicode details. Every rule here
 * mirrors CPython 3 so the port gives byte-identical results. No Obsidian or Node imports.
 */

/** Characters CPython treats as whitespace (`str.isspace`, `re` `\s` on str patterns). */
const PY_WS_CHARS =
  '\\t\\n\\u000b\\f\\r\\u001c-\\u001f \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
/** Regex source for one Python `\s` character. Use with the `u` flag. */
export const WS = `[${PY_WS_CHARS}]`;
/** Regex source for one Python `\w` character on str patterns (alphanumeric or underscore). */
export const WORD = '[\\p{L}\\p{N}_]';
/** Regex source for one Python `\d` character on str patterns (Unicode decimal digit). */
export const DIGIT = '\\p{Nd}';

const LEAD_WS = new RegExp(`^${WS}+`, 'u');
const TRAIL_WS = new RegExp(`${WS}+$`, 'u');

/** Python `str.strip()` with no argument. */
export function pyStrip(s: string): string {
  return s.replace(LEAD_WS, '').replace(TRAIL_WS, '');
}

/** Python `str.lstrip()` with no argument. */
export function pyLstrip(s: string): string {
  return s.replace(LEAD_WS, '');
}

/** Python `str.lstrip(chars)`. */
export function pyLstripChars(s: string, chars: string): string {
  let i = 0;
  while (i < s.length && chars.includes(s[i])) i++;
  return s.slice(i);
}

/** Python `len(s)`: code points, not UTF-16 units. */
export function pyLen(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i += s.codePointAt(i)! > 0xffff ? 2 : 1) n++;
  return n;
}

const LOWER_OR_TITLE = /[\p{Lowercase}\p{Lt}]/u;
const UPPER = /\p{Uppercase}/u;

/** Python `str.isupper()`: no lowercase or titlecase character, at least one uppercase one. */
export function pyIsUpper(s: string): boolean {
  return !LOWER_OR_TITLE.test(s) && UPPER.test(s);
}

/** Python string ordering (code point order). JS `<` compares UTF-16 units, which differs above U+FFFF. */
export function pyCompare(a: string, b: string): number {
  if (a === b) return 0;
  const ia = a[Symbol.iterator]();
  const ib = b[Symbol.iterator]();
  for (;;) {
    const x = ia.next();
    const y = ib.next();
    if (x.done) return y.done ? 0 : -1;
    if (y.done) return 1;
    const cx = x.value.codePointAt(0)!;
    const cy = y.value.codePointAt(0)!;
    if (cx !== cy) return cx < cy ? -1 : 1;
  }
}

/** Python `sorted(xs)` for strings. Returns a new array. */
export function pySorted(xs: Iterable<string>): string[] {
  return [...xs].sort(pyCompare);
}

const ND = /\p{Nd}/u;

/** Python `int(s)` for a string of Unicode decimal digits (already validated by a regex). */
export function pyIntDigits(s: string): number {
  let v = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    let d: number;
    if (cp >= 48 && cp <= 57) {
      d = cp - 48;
    } else {
      // Unicode guarantees Nd digits come in contiguous ascending runs starting at zero.
      let n = 0;
      while (ND.test(String.fromCodePoint(cp - n - 1))) n++;
      d = n % 10;
    }
    v = v * 10 + d;
  }
  return v;
}

/** Convert a UTF-16 index in `s` to a code point index (Python string index). */
export function cpIndex(s: string, utf16: number): number {
  let n = 0;
  for (let i = 0; i < utf16; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < utf16) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) i++;
    }
    n++;
  }
  return n;
}

/** True when `s` has any UTF-16 surrogate, i.e. index conversion is needed. */
export function hasSurrogate(s: string): boolean {
  return /[\ud800-\udfff]/.test(s);
}
