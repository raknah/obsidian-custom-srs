/**
 * Basic words: a reference list of the little words that are looked up, not drilled. The list is a note
 * (`cards: basic-words`): a heading per language, a line per word. A listed word makes no cards in that language; its
 * note, its other languages and its history are untouched, so taking the line out brings its cards back as they were.
 * Pure: no Obsidian, no file system.
 */
import type { KnownConcept } from './language.ts';
import { fmList } from './notecards.ts';
import { words, type Language } from './vocab.ts';

/** Language code -> the listed words, folded. */
export type BasicWords = Record<string, Set<string>>;

/** The `cards:` value of the list note, and where it is made. */
export const BASIC_MODE = 'basic-words';
export const BASIC_NOTE = 'languages/basic-words.md';

const fold = (w: string, code: string) => { try { return w.normalize('NFC').trim().toLocaleLowerCase(code); } catch { return w.normalize('NFC').trim().toLowerCase(); } };

/** `- δεν, δε — not`: the words stand before a dash or a colon. Headings name a language by its name or its code. */
export function parseBasicWords(text: string, languages: readonly Pick<Language, 'code' | 'name'>[]): BasicWords {
  const out: BasicWords = {};
  let code: string | null = null;
  for (const line of text.split('\n')) {
    const h = /^#{1,6}\s+(.*?)\s*$/.exec(line);
    if (h) {
      const t = h[1].toLowerCase();
      code = languages.find((l) => l.code.toLowerCase() === t || l.name.toLowerCase() === t)?.code ?? null;
      continue;
    }
    const li = /^\s*[-*+]\s+(.*\S)\s*$/.exec(line);
    if (!li || !code) continue;
    const head = li[1].split(/\s+[—–-]\s+|:\s+/)[0].replace(/\[\[|\]\]|\*/g, '');
    for (const w of fmList(head)) (out[code] ??= new Set()).add(fold(w, code));
  }
  return out;
}

export interface BasicSection { name: string; words: { words: string[]; meaning: string }[] }

/** The text of a new list note. */
export function basicNote(sections: readonly BasicSection[]): string {
  return ['---', `cards: ${BASIC_MODE}`, '---',
    'Words listed here make no cards. Delete a line to get its cards back, with their history; add a line to take a word out.', '',
    ...sections.flatMap((s) => [`## ${s.name}`, ...s.words.map((w) => `- ${w.words.join(', ')} — ${w.meaning}`), ''])].join('\n');
}

// A headword can hold its forms in one string (`el: ["ο, η, το"]`): each counts, as the list line is read.
const isListed = (k: KnownConcept, basic: BasicWords, code: string) => (k.concept.headwords[code] ?? []).some((h) => fmList(h).some((w) => basic[code]?.has(fold(w, code))));

/** The concept as Learn and the counts see it: without the headword and the cards of each language that lists it. */
export function withoutBasic<T extends KnownConcept>(k: T, basic: BasicWords): T {
  const out = Object.keys(k.concept.headwords).filter((code) => isListed(k, basic, code));
  if (!out.length) return k;
  const headwords = Object.fromEntries(Object.entries(k.concept.headwords).filter(([code]) => !out.includes(code)));
  return { ...k, basic: out, concept: { ...k.concept, headwords }, cards: k.cards.filter((c) => !out.includes(c.lang)) };
}

/** For the browser: the word stays listed, but has no cards in a basic language and nothing there is called missing. */
export function forBrowser<T extends KnownConcept & { missing?: { lang: string }[] }>(k: T, basic: BasicWords): T {
  const w = withoutBasic(k, basic);
  return w === k ? k : { ...k, basic: w.basic, cards: w.cards, missing: k.missing?.filter((m) => !w.basic!.includes(m.lang)) };
}

/** You know these: every listed word, and the forms of their notes, count as met in practice sentences. */
export function basicFormsOf(known: readonly KnownConcept[], basic: BasicWords, code: string): Set<string> {
  const texts = [...(basic[code] ?? [])];
  for (const k of known) if (isListed(k, basic, code)) texts.push(...(k.concept.headwords[code] ?? []), ...(k.concept.forms[code] ?? []));
  return new Set(texts.flatMap((t) => words(t, code).map((w) => fold(w.word, code))));
}
