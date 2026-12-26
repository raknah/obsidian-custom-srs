/**
 * What the add-word window suggests while you type, and what Enter means: your own words, and a dictionary's
 * headwords where the plugin has one (Greek). It never guesses between two different words. No network, no model.
 */
import { fold, hasGreek, keyGreek, keysLatin } from './greek-search.ts';

export interface OwnEntry { path: string; /** With its article. */ word: string; forms: readonly string[]; english: string }
export interface DictEntry { word: string; pos: string; score: number; /** Really a form of another word: not offered as a completion. */ form: boolean }
/** `path`: the note you have for it, or null. */
export interface WordHit { word: string; note: string; path: string | null }
export type Resolved = { word: string; others: WordHit[] } | { pick: WordHit[] } | { none: 'latin' };

const ARTICLES: Record<string, string[]> = { el: ['ο', 'η', 'το', 'οι', 'τα', 'o', 'i', 'to'], de: ['der', 'die', 'das', 'ein', 'eine'] };
const POS: Record<string, string> = { n: 'noun', v: 'verb', j: 'adjective', d: 'adverb' };

/** "das Haus" -> das, Haus. Only an article and one word: a phrase keeps its own. */
export function splitArticle(code: string, text: string): { article: string; word: string } {
  const p = text.normalize('NFC').trim().split(/\s+/);
  return p.length === 2 && ARTICLES[code]?.includes(p[0].toLowerCase()) ? { article: p[0].toLowerCase(), word: p[1] } : { article: '', word: p.join(' ') };
}

/** The lines of greek-words.txt: word, part of speech, frequency, `f` for a form. */
export function readDictionary(text: string): DictEntry[] {
  const out: DictEntry[] = [];
  for (const l of text.split('\n')) {
    if (!l || l[0] === '#') continue;
    const [word, pos = '', score = '0', f] = l.split('\t');
    if (word) out.push({ word, pos: POS[pos] ?? '', score: Number(score) || 0, form: f === 'f' });
  }
  return out;
}

const EXACT = 60, FOLD = 50, FORM = 45, KEY = 40, ENGLISH = 38, KEYFORM = 35, PREFIX = 20, FUZZY = 10;
/** How much commoner (zipf x 100) a word must be to be taken over another that sounds the same. */
const CLEAR = 150;
/** Umlauts typed as ae, oe, ue or left out, and ss for ß, are the same; the letters of other languages pass through. */
const plain = (code: string) => (s: string) => { const f = fold(s).replace(/ß/g, 'ss'); return code === 'de' ? f.replace(/([aou])e/g, '$1') : f; };

function distance(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur.push(Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + Number(a[i - 1] !== b[j - 1])));
    if (Math.min(...cur) > most) return most + 1;
    prev = cur;
  }
  return prev[b.length];
}

interface Item { word: string; fold: string; key: string; note: string; path: string | null; english: string; score: number; form: boolean; forms: string[] }
interface Found { item: Item; tier: number }

export class WordSearch {
  private readonly greek: boolean;
  private readonly keyOf: (s: string) => string;
  private readonly code: string;
  private readonly items: Item[] = [];
  private readonly byFold = new Map<string, Item[]>();
  private readonly byKey = new Map<string, Item[]>();
  private readonly formFold = new Map<string, Item[]>();
  private readonly formKey = new Map<string, Item[]>();
  /** Sorted, for completing what you have typed so far. */
  private readonly keys: string[];

  constructor(code: string, own: readonly OwnEntry[], dictionary: readonly DictEntry[]) {
    this.code = code;
    this.greek = code === 'el';
    this.keyOf = this.greek ? keyGreek : plain(code);
    const put = (m: Map<string, Item[]>, k: string, i: Item) => { const l = m.get(k); if (!l) m.set(k, [i]); else if (!l.includes(i)) l.push(i); };
    const add = (i: Item) => { this.items.push(i); put(this.byFold, i.fold, i); if (i.key) put(this.byKey, i.key, i); };
    const score = new Map(dictionary.map((d) => [d.word, d.score]));
    const mine = new Set<string>();
    for (const o of own) {
      const word = splitArticle(code, o.word).word;
      mine.add(word);
      const i: Item = { word, fold: fold(word), key: this.keyOf(word), note: o.english, path: o.path, english: o.english.toLowerCase(), score: score.get(word) ?? 0, form: false, forms: o.forms.map((f) => f.normalize('NFC').toLowerCase()) };
      add(i);
      for (const f of o.forms) { put(this.formFold, fold(f), i); put(this.formKey, this.keyOf(f), i); }
    }
    for (const d of dictionary) if (!mine.has(d.word)) add({ word: d.word, fold: fold(d.word), key: this.keyOf(d.word), note: d.pos, path: null, english: '', score: d.score, form: d.form, forms: [] });
    this.keys = [...this.byKey.keys()].sort();
  }

  private find(text: string, how: { prefix: boolean; fuzzy: boolean; english: boolean }): Found[] {
    const q = splitArticle(this.code, text).word;
    if (!q) return [];
    const best = new Map<Item, number>();
    const add = (l: readonly Item[] | undefined, tier: number | ((i: Item) => number)) => { for (const i of l ?? []) { const t = typeof tier === 'number' ? tier : tier(i); if (t > (best.get(i) ?? 0)) best.set(i, t); } };
    const f = fold(q), latin = this.greek && !hasGreek(q);
    if (!latin) { add(this.byFold.get(f), (i) => (i.word === q ? EXACT : FOLD)); add(this.formFold.get(f), FORM); }
    const keys = latin ? keysLatin(q) : [this.keyOf(q)].filter(Boolean);
    for (const k of keys) { add(this.byKey.get(k), KEY); add(this.formKey.get(k), KEYFORM); }
    if (how.english) {
      const e = q.toLowerCase();
      if (e.length > 1) add(this.items.filter((i) => i.english && (i.english === e || i.english === `to ${e}`)), ENGLISH);
      if (e.length > 2) add(this.items.filter((i) => i.english.split(/[\s,;()]+/).some((w) => w.startsWith(e))), PREFIX - 2);
    }
    if (how.prefix) for (const k of keys.slice(0, 4)) {
      if (k.length < 2) continue;
      for (let i = this.from(k), n = 0; i < this.keys.length && this.keys[i].startsWith(k) && n < 4000; i++, n++) add(this.byKey.get(this.keys[i])!.filter((x) => !x.form), PREFIX);
    }
    if (how.fuzzy && best.size < 3 && ![...best.values()].some((t) => t >= KEYFORM)) for (const k of keys.slice(0, 3)) {
      if (k.length < 4) continue;
      const most = k.length <= 6 ? 1 : 2;
      for (const x of this.keys) { const d = distance(k, x, most); if (d <= most) add(this.byKey.get(x), FUZZY - d); }
    }
    return [...best].map(([item, tier]) => ({ item, tier }))
      .sort((a, b) => b.tier - a.tier || Number(!!b.item.path) - Number(!!a.item.path) || b.item.score - a.item.score || a.item.word.length - b.item.word.length || (a.item.word < b.item.word ? -1 : 1));
  }

  private from(k: string): number {
    let lo = 0, hi = this.keys.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (this.keys[m] < k) lo = m + 1; else hi = m; }
    return lo;
  }

  /** What to show under the box, the best first. */
  search(text: string, limit = 6): WordHit[] {
    return this.find(text, { prefix: true, fuzzy: true, english: true }).slice(0, limit).map((x) => hit(x.item));
  }

  /** The note you have for exactly this word, or for one it is a listed form of; null if none. */
  own(text: string): string | null {
    const q = splitArticle(this.code, text).word, low = q.toLowerCase();
    const has = (this.byFold.get(fold(q)) ?? []).find((i) => i.path && i.word.toLowerCase() === low) ?? (this.formFold.get(fold(q)) ?? []).find((i) => i.path && i.forms.includes(low));
    return has?.path ?? null;
  }

  /** What Enter looks up. Greek only is ever asked about; a word of another language, or a phrase, goes on as typed. */
  resolve(text: string): Resolved {
    const q = splitArticle(this.code, text).word;
    const typed: Resolved = { word: q, others: [] };
    if (!this.greek) return typed;
    const latin = !hasGreek(q);
    if (/\s/.test(q)) return latin ? { none: 'latin' } : typed;
    const all = this.find(q, { prefix: false, fuzzy: false, english: false });
    if (!latin) {
      if (all.some((x) => x.tier === EXACT)) return typed;
      const same = all.filter((x) => x.tier === FOLD || x.tier === FORM), l = distinct(same.length ? same : all);
      return !l.length ? typed : l.length === 1 && same.length ? { word: l[0].item.word, others: [] } : { pick: l.slice(0, 6).map((x) => hit(x.item)) };
    }
    const words = all.filter((x) => x.tier === KEY), l = distinct(words.length ? words : all);
    const top = l.length > 1 ? [...l].sort((a, b) => b.item.score - a.item.score) : l;
    if (l.length === 1 || (l.length > 1 && top[0].item.score >= 300 && top[0].item.score - top[1].item.score >= CLEAR)) return { word: top[0].item.word, others: top.slice(1, 5).map((x) => hit(x.item)) };
    const near = l.length ? l : distinct(this.find(q, { prefix: false, fuzzy: true, english: false }));
    return near.length ? { pick: near.slice(0, 6).map((x) => hit(x.item)) } : { none: 'latin' };
  }
}

const hit = (i: Item): WordHit => ({ word: i.word, note: i.note, path: i.path });
/** One of each spelling: two notes for one word are still one word. */
const distinct = (l: readonly Found[]): Found[] => l.filter((x, i) => l.findIndex((y) => y.item.word === x.item.word) === i);
