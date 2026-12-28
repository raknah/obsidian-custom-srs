/**
 * The line you say a sentence on, whoever writes it: your hand or the recogniser. What is heard goes in where
 * your cursor stands, or in place of what you selected. Backspace takes a whole word that was heard, since you may have no
 * keyboard for it, and one letter of a word you typed. Pure: it knows no page and no microphone.
 */
export interface Spot { from: number; to: number }
interface Then { text: string; who: string; caret: Spot }

/** Who wrote each character: heard or typed. A word you touched is your as a whole. */
const HEARD = 'h', TYPED = 't';
const LETTER = /[\p{L}\p{M}\p{N}'’-]/u;
/** After these a word follows without a space, and before those. */
const OPENS = /[\s\p{Ps}\p{Pi}]$/u, CLOSES = /^[\s\p{Pe}\p{Pf}.,;:!?…·\u037e]/u, STOPS = /[\s.,;:!?…·\u037e]+$/u;
const filled = (c: string | undefined): boolean => !!c && /\S/u.test(c);

export class Line {
  text = '';
  /** Where your cursor is, or what you selected. */
  caret: Spot = { from: 0, to: 0 };
  private who = '';
  /** What stands around the words being heard now: they come whole each time, and are written anew. */
  private around: { before: Then; after: Then } | null = null;
  private past: Then[] = [];

  /** Something in it you typed. */
  get his(): boolean { return this.who.includes(TYPED); }
  get canGoBack(): boolean { return this.past.length > 0; }

  /** A text that is there already: words you did not type, unless told otherwise. */
  set(text: string): void { this.text = text; this.who = HEARD.repeat(text.length); this.caret = { from: text.length, to: text.length }; this.around = null; this.past = []; }

  /** The same words in another spelling: each stays your or not. */
  respell(text: string): void {
    const old = [...this.text.matchAll(/\S+/gu)].map((m) => this.who.slice(m.index, m.index + m[0].length).includes(TYPED)), now = [...text.matchAll(/\S+/gu)];
    this.set(text);
    now.forEach((m, i) => { if (now.length !== old.length || old[i]) this.own(m.index, m.index + m[0].length); });
  }

  /** You typed, cut or pasted: the browser has done it, `caret` is where it left you. */
  typed(next: string, caret: number): void {
    const old = this.text, most = Math.min(old.length, next.length);
    let end = 0, start = 0;
    while (end < Math.min(most, next.length - caret) && old.at(-1 - end) === next.at(-1 - end)) end++;
    while (start < most - end && old[start] === next[start]) start++;
    const gone = old.slice(start, old.length - end), came = next.slice(start, next.length - end);
    this.text = next;
    this.who = this.who.slice(0, start) + TYPED.repeat(came.length) + this.who.slice(this.who.length - end);
    // A word you changed is your: from then on it goes letter by letter.
    const left = next[start - 1], right = next[next.length - end], stop = next.length - end;
    if (filled(left) && [gone[0], came[0] ?? right].some(filled)) { const w = this.wordAt(start - 1); this.own(w.from, w.to); }
    if (filled(right) && [gone.at(-1), came.at(-1) ?? left].some(filled)) { const w = this.wordAt(stop); this.own(w.from, w.to); }
    this.caret = { from: caret, to: caret }; this.around = null; this.past = [];
  }

  /** You moved the cursor or selected something. True if it is elsewhere now: what you say next goes there. */
  place(from: number, to: number): boolean {
    if (from === this.caret.from && to === this.caret.to) return false;
    this.caret = { from, to }; this.around = null;
    return true;
  }

  /** What was heard since the cursor was put here, whole each time. */
  hear(words: string): void {
    if (!this.around) {
      const at = this.edges(this.caret);
      if (at.to > at.from) this.past.push(this.now());
      this.around = { before: this.part(0, at.from), after: this.part(at.to, this.text.length) };
    }
    const { before, after } = this.around;
    let said = words.trim();
    if (after.text.trim()) said = said.replace(STOPS, '');
    if (said && before.text && !OPENS.test(before.text)) said = ` ${said}`;
    const gap = said && after.text && !CLOSES.test(after.text) ? ' ' : '', at = before.text.length + said.length;
    this.text = before.text + said + gap + after.text;
    this.who = before.who + HEARD.repeat(said.length + gap.length) + after.who;
    this.caret = { from: at, to: at };
  }

  /** The words heard so far stay as they are: what is heard next is a new piece at the cursor. */
  settle(): void { this.around = null; }

  /** The heard word that Backspace takes: the one at the cursor or before it. Null: it is the browser's, a letter or what you selected. */
  heardWord(): Spot | null {
    const { from, to } = this.caret;
    let i = from - 1;
    if (from !== to || i < 0 || this.who[i] === TYPED) return null;
    while (i >= 0 && !filled(this.text[i])) i--;
    if (i < 0) return null;
    const w = this.wordAt(i);
    return this.who.slice(w.from, w.to).includes(TYPED) ? null : w;
  }
  takeWord(): boolean {
    const w = this.heardWord();
    if (!w) return false;
    this.past.push(this.now());
    const left = this.text.slice(0, w.from), rest = this.part(Math.max(w.to, this.caret.from), this.text.length), cut = !left || !filled(left.at(-1)) ? rest.text.length - rest.text.trimStart().length : 0;
    this.text = left + rest.text.slice(cut);
    this.who = this.who.slice(0, left.trimEnd().length) + HEARD.repeat(left.length - left.trimEnd().length) + rest.who.slice(cut);
    this.caret = { from: left.length, to: left.length }; this.around = null;
    return true;
  }

  /** The line as it was before the last word taken, or before what you selected was said anew. */
  back(): boolean {
    const p = this.past.pop();
    if (!p) return false;
    this.text = p.text; this.who = p.who; this.caret = p.caret; this.around = null;
    return true;
  }

  private now(): Then { return { text: this.text, who: this.who, caret: this.caret }; }
  private part(from: number, to: number): Then { return { text: this.text.slice(from, to), who: this.who.slice(from, to), caret: this.caret }; }
  private own(from: number, to: number): void { this.who = this.who.slice(0, from) + TYPED.repeat(to - from) + this.who.slice(to); }
  /** All between the spaces around a character. */
  private wordAt(i: number): Spot {
    let from = i, to = i + 1;
    while (from > 0 && filled(this.text[from - 1])) from--;
    while (filled(this.text[to])) to++;
    return { from, to };
  }
  /** No word is cut in two: a cursor inside one goes to its nearer end, a selection takes in the whole of it. */
  private edges({ from, to }: Spot): Spot {
    const inside = (i: number) => i > 0 && LETTER.test(this.text[i - 1] ?? '') && LETTER.test(this.text[i] ?? '');
    let a = from, b = to;
    while (inside(a)) a--;
    while (inside(b)) b++;
    if (from !== to) return { from: a, to: b };
    const at = from - a < b - from ? a : b;
    return { from: at, to: at };
  }
}
