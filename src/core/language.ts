/**
 * Language cards: identity, exposure, reviews and the daily queue.
 * Everything here is folded from the one append-only log; nothing is stored that the log cannot rebuild.
 * Pure: no Obsidian, no file system, no clock (days and randomness are passed in).
 *
 * Events (unit = the concept, or null for sentence cards):
 *   concept.seen    {path, headwords}      a concept note was first seen; its id is the unit id
 *   concept.moved   {from, to, how}        renamed in Obsidian, or matched at start-up
 *   concept.changed {headwords}            the note's words now: a language added, a headword corrected
 *   concept.merged  {into}                 two ids were one word: this one's history counts for the other
 *   concept.released {path}                your answer: the note at this path is another word now; this one keeps its history
 *   concept.distinct {from: [id]}          your answer: these notes are not this word
 *   vocab.exposed   {lang, how}            first meeting in Learn: from here the concept's cards exist; how 'read': you kept
 *                                          the word while reading (`readRule` says when it is asked)
 *   vocab.review    {card, rating, ms, predicted, seen, swap}   `seen`: on a sentence of the course, how often it had been shown. `swap`: the word it was asked with, if not its own.
 *                                          Without it the rating is from before 2026-12-27 (`COUNTED_AS_SEEN`)
 *   vocab.english   {card | null, lang, where}   you pressed Show English
 *   vocab.memory    {chars}                you saved a memory into the note
 *   sentence.saved  {card, lang, text, source, english}   a practice sentence became a card; with its English you are asked from that
 *   sentence.met    {card, lang, text, english, fresh, known, enough}   `known`: asked before you saw it, and you said it; `enough`: you want no more showings. `fresh`: words in it new to you (`showingsFor`). You met a sentence of the course: its card, with the text as it was
 *   sentence.seen   {card, lang, swap, text, brings, enough}   a sentence of the course was shown whole once more, before it is asked; `brings`: one you know, with the new word `swap` in it
 *   sentence.waits  {card, lang, text, source, english}   saved on a phone: the computer writes its line into the note
 *   sentence.written {card}                it has
 *   sentence.changed {card, text}          you edited the sentence in its note: the card says the same
 *   vocab.known     {lang, word, known}    a word of the base language you know already: never offered (false: offered again)
 *   vocab.wrote     {lang, chars, card, beside}   you wrote a sentence with the word (the text lives in the note). `card`: in a language with a course,
 *                                          the card of the sentence you made (make-sentence.ts); `beside`: the second word asked for
 *   vocab.looking   {lang, text, open, words}     a feeling you have no word for yet (open: false = no longer looking)
 *   vocab.undone    {events: [id]}         undo of reviews
 *   flag            {color}                a flag on a word or sentence card
 */
import { fsrsModel, fsrsParamsOf, nextPosition, NEW_POSITION, msOf, type CardState, type FsrsParams, type Position, type StepRating } from './steps.ts';
import type { SrsEvent } from './log.ts';
import { FLAGS } from './replay.ts';
import { addDays, daysBetween } from './schedule.ts';
import { sha1Hex } from './sha1.ts';
import { lookupWord } from './media.ts';
import { levSimilarity } from './similarity.ts';
import { nextOwn, wordKey, type OwnSource } from './own-words.ts';
import { courseLeft, courseMetOn, passedOver, type Course, type CourseItem } from './course.ts';
import { toMake, type MadeRecord, type MakeWork } from './make-sentence.ts';
import { asideOf, DEFAULT_STUDY, inWordSets, studied, wordSetsOf, words, type Concept, type Direction, type PlannedCard, type VocabSettings } from './vocab.ts';

const LANGUAGE_TYPES = new Set([
  'concept.seen', 'concept.moved', 'concept.merged', 'vocab.exposed', 'vocab.review', 'vocab.english', 'vocab.memory', 'sentence.saved', 'vocab.undone', 'flag',
  'vocab.known', 'vocab.wrote', 'vocab.looking', 'concept.changed', 'concept.released', 'concept.distinct', 'sentence.changed', 'sentence.met', 'sentence.seen', 'sentence.waits', 'sentence.written',
]);

export type Grade = 1 | 2 | 3 | 4;

export interface ConceptRecord {
  id: string; path: string | null; first_seen: string;
  /** When the log last had something to say of its note (seen, moved, reworded): it was there then. */
  noted: string;
  /** Per language, since when its words are what they are. */
  since: Record<string, string>;
  /** The words as last read, and per language the wordings before that: a note is recognised by any of them. */
  headwords: Record<string, string[]>; earlier?: Record<string, string[][]>;
}
export interface ReviewRecord { event: string; day: string; rating: Grade; /** Local time of the rating (learning steps). */ at?: string }
/** `source`: 'mine', 'generated', or 'course' for a sentence of the course, which has no line in a note but its English here. */
export interface SentenceRecord {
  card: string; lang: string; text: string; source: string; at: string; english?: string;
  /** A course sentence: how often it was shown whole, how often on the last of those days, whether it has been asked, and how often it is shown again after "not yet". */
  /** Words in it that you had not yet held on to when you met it. */
  fresh?: number;
  seen?: number; seenOn?: { day: string; n: number }; asked?: boolean; owed?: number;
  /** No more showings before it is asked: you said it before you ever saw it (`known`), or that you know it. */
  enough?: boolean; known?: boolean;
  /** The word it was last asked with ('' its own), when it was last asked with each, and the new words it brought, with when (sentence-swaps.ts). */
  swap?: string; swaps?: Record<string, string>; brought?: Record<string, string>;
}

/** A sentence is shown at most so often in one day before it is asked, so that it is met again after a night. DEFAULT. */
export const SEEN_A_DAY = 3;
/** After "not yet" it is shown so often before it is asked again. DEFAULT. */
const LOOK_AGAIN = 2;
/** Before 2026-12-27 a sentence was asked after one showing. Those ratings came too early: until so many showings they count as showings. */
const COUNTED_AS_SEEN = 5;

/** Made of words you know, a sentence is shown so often; once more for each word that is new, up to your setting. DEFAULT. */
const SEEN_KNOWN = 2;
/** How often a sentence is shown whole in all. The more of it you know, the sooner you build it yourself. */
export function showingsFor(fresh: number | undefined, first: number): number {
  const most = Math.min(10, Math.max(1, Math.round(first) || 1));
  return fresh === undefined ? most : Math.min(most, SEEN_KNOWN + fresh);
}
/** How many of a sentence's words, as they stand in it, are in no sentence you have met. One met a minute ago is not new: a sentence that joins two others
 * brings only what joins them, and putting the parts together is the exercise. A known word in a new form is new. `before`: sentences you will have met by then. */
export function freshWords(st: LanguageState, lang: string, text: string, before: readonly string[] = [], known: ReadonlySet<string> = new Set()): number {
  return freshIn(formsOf([...metTexts(st, lang), ...before], lang), lang, text, known);
}
const metTexts = (st: LanguageState, lang: string): string[] => Object.values(st.sentences).filter((s) => s.source === 'course' && s.lang === lang).map((s) => s.text);
/** Every word form of some sentences. */
export function formsOf(texts: readonly string[], lang: string): Set<string> {
  const out = new Set<string>();
  for (const s of texts) for (const w of words(s, lang)) out.add(w.word.normalize('NFC').toLocaleLowerCase(lang));
  return out;
}
const freshIn = (held: ReadonlySet<string>, lang: string, text: string, known: ReadonlySet<string>): number => [...formsOf([text], lang)].filter((f) => !held.has(f) && !known.has(f)).length;
/** For sentences you meet one after the other: how many new words each has once those before it are met. */
export function freshEach(st: LanguageState, lang: string, texts: readonly string[], known: ReadonlySet<string> = new Set()): number[] {
  const held = formsOf(metTexts(st, lang), lang);
  return texts.map((t) => { const n = freshIn(held, lang, t, known); for (const f of formsOf([t], lang)) held.add(f); return n; });
}
/** How often a sentence is still shown before it may be asked. One you saved yourself is asked at once. */
export function showings(s: SentenceRecord, first: number): number {
  if (s.source !== 'course') return 0;
  return Math.max(s.owed ?? 0, s.asked || s.enough ? 0 : showingsFor(s.fresh, first) - (s.seen ?? 1));
}
/** Of those, the ones for today. */
export function showingsToday(s: SentenceRecord, first: number, today: string): number {
  const left = showings(s, first);
  if (s.asked || !left) return left;
  return Math.max(0, Math.min(left, SEEN_A_DAY - (s.seenOn?.day === today ? s.seenOn.n : 0)));
}
function sighted(s: SentenceRecord, on: string): SentenceRecord {
  return { ...s, seen: (s.seen ?? 1) + 1, seenOn: { day: on, n: s.seenOn?.day === on ? s.seenOn.n + 1 : 1 }, owed: Math.max(0, (s.owed ?? 0) - 1) };
}

export interface LanguageState {
  concepts: Record<string, ConceptRecord>;
  /** Current path -> concept id. */
  paths: Record<string, string>;
  /** A concept id seen twice for one path (two devices before syncing): later id -> earlier id. */
  aliases: Record<string, string>;
  /** Concept id -> language code -> day of the first meeting. */
  exposed: Record<string, Record<string, string>>;
  /** Card id -> its reviews in order. */
  reviews: Record<string, ReviewRecord[]>;
  /** Card id (or 'lang:<code>' for a reveal outside a card) -> times English was shown. */
  english: Record<string, number>;
  sentences: Record<string, SentenceRecord>;
  /** Card id -> a sentence saved on a phone whose line is not in its note yet. */
  waits: Record<string, { card: string; lang: string; text: string; source: string; english?: string }>;
  /** Card id -> flag colour. */
  flags: Record<string, string>;
  /** Language -> word (wordKey) -> the word as written and the day you said you know it. */
  known: Record<string, Record<string, { word: string; day: string }>>;
  /** Language -> descriptions still without a word, oldest first. */
  looking: Record<string, { text: string; at: string; /** How many words could be picked from then. */ words: number }[]>;
  /** Concept id -> how many sentences you wrote with it. */
  wrote: Record<string, number>;
  /** Concept id -> language -> the sentences of your own you made with it, and per language how many a day. */
  made: Record<string, Record<string, MadeRecord>>;
  madeOn: Record<string, Record<string, number>>;
  /** Concepts you first met by keeping the word while reading, in the order you kept them. */
  read: Record<string, true>;
  /** Concept id -> ids of notes you said are not this word. */
  distinct: Record<string, string[]>;
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
export const day = (ts: string) => ts.slice(0, 10);

/** A word card: the concept, the language and the direction asked (say, hear, read). */
export function cardIdOf(concept: string, lang: string, direction: Direction): string { return `${concept}:${lang}:${direction}`; }
/** What another device answered, met or was shown, so that an open session does not ask it again. */
export interface Elsewhere { cards: Set<string>; met: Set<string> }
export function answeredIn(events: readonly SrsEvent[], me: string): Elsewhere {
  const out: Elsewhere = { cards: new Set(), met: new Set() };
  for (const e of events) {
    if (e.dev === me) continue;
    const card = str(e.data.card);
    if (card && /^(vocab\.review|sentence\.(met|seen)|fact\.review|poem\.review)$/.test(e.type)) out.cards.add(card);
    if (e.type === 'vocab.exposed' && e.unit?.kind === 'concept' && str(e.data.lang)) out.met.add(`${e.unit.id}:${str(e.data.lang)}`);
  }
  return out;
}
/** A session's queue without what was answered elsewhere. What is on screen stays while `hold`. */
export function without<T>(queue: readonly T[], i: number, hold: boolean, is: (x: T) => boolean): T[] {
  return queue.filter((x, k) => k < i || (hold && k === i) || !is(x));
}

/** The parts of a word card's id; null for a sentence card and anything else. */
export function parseCardId(card: string): { concept: string; lang: string; direction: Direction } | null {
  const m = /^(.+):([a-z]{2,3}(?:-[a-z0-9]+)?):(say|hear|read)$/i.exec(card);
  return m ? { concept: m[1], lang: m[2], direction: m[3] as Direction } : null;
}
/** A saved sentence's card: the language and the sentence's text (normalised), so the same sentence saved twice is one card. */
export function sentenceCardId(lang: string, text: string): string {
  return `s:${lang}:${sha1Hex(text.normalize('NFC').trim().replace(/\s+/g, ' ')).slice(0, 16)}`;
}

export function emptyLanguage(): LanguageState {
  return { concepts: {}, paths: {}, aliases: {}, exposed: {}, reviews: {}, english: {}, sentences: {}, waits: {}, flags: {}, known: {}, looking: {}, wrote: {}, made: {}, madeOn: {}, read: {}, distinct: {} };
}

/** The whole fold: every language event, undone ones left out. */
export function replayLanguage(events: readonly SrsEvent[]): LanguageState {
  const st = emptyLanguage();
  const undone = new Set<string>();
  for (const e of events) if (e.type === 'vocab.undone' && Array.isArray(e.data.events)) for (const id of e.data.events) if (typeof id === 'string') undone.add(id);
  for (const e of events) if (!undone.has(e.id)) apply(st, e);
  return st;
}

/**
 * The fast path: events appended after those already folded into `st` (which it changes). Returns false,
 * leaving `st` untouched, when an added event is an undo, which needs the whole fold (`replayLanguage`).
 */
export function extendLanguage(st: LanguageState, added: readonly SrsEvent[]): boolean {
  if (added.some((e) => e.type === 'vocab.undone' || e.type === 'concept.merged')) return false; // rare: fold again from the start
  for (const e of added) apply(st, e);
  return true;
}

const sameWords = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
/** Take the words of a note as they are now; wordings replaced are kept, languages missing now stay. */
function reword(c: ConceptRecord, now: Record<string, string[]>, at: string): void {
  const headwords = { ...c.headwords };
  for (const [code, list] of Object.entries(now)) {
    const was = headwords[code];
    if (was && !sameWords(was, list) && !c.earlier?.[code]?.some((x) => sameWords(x, was))) c.earlier = { ...c.earlier, [code]: [...(c.earlier?.[code] ?? []), was] };
    if (!was || !sameWords(was, list)) c.since = { ...c.since, [code]: at };
    headwords[code] = list;
  }
  c.headwords = headwords;
}

/** What was logged for `dup` before it was known to be `id` counts for `id`. */
function absorb(st: LanguageState, dup: string, id: string): void {
  const cards = <T>(of: Record<string, T>, join: (mine: T | undefined, its: T) => T) => {
    for (const card of Object.keys(of)) {
      const p = card.startsWith('s:') ? null : parseCardId(card);
      if (p?.concept !== dup) continue;
      const to = cardIdOf(id, p.lang, p.direction);
      of[to] = join(of[to], of[card]);
      delete of[card];
    }
  };
  cards(st.reviews, (mine = [], its) => [...mine, ...its].sort((a, b) => (a.event < b.event ? -1 : a.event > b.event ? 1 : 0)));
  cards(st.english, (mine = 0, its) => mine + its);
  cards(st.flags, (_mine, its) => its); // the note you have now
  // Met by reading only if neither was met by writing: that one was asked at once, and goes on so.
  const twice = Object.keys(st.exposed[dup] ?? {}).some((lang) => st.exposed[id]?.[lang]);
  if (twice && !st.read[dup]) delete st.read[id];
  if (!twice && st.read[dup]) st.read[id] = true;
  delete st.read[dup];
  for (const [lang, d] of Object.entries(st.exposed[dup] ?? {})) { const mine = (st.exposed[id] ??= {}); if (!mine[lang] || d < mine[lang]) mine[lang] = d; }
  delete st.exposed[dup];
  if (st.wrote[dup]) st.wrote[id] = (st.wrote[id] ?? 0) + st.wrote[dup];
  delete st.wrote[dup];
  for (const [lang, m] of Object.entries(st.made[dup] ?? {})) {
    const its = (st.made[id] ??= {}), mine = its[lang];
    its[lang] = mine ? { n: mine.n + m.n, at: m.at > mine.at ? m.at : mine.at, beside: [...mine.beside, ...m.beside] } : m;
  }
  delete st.made[dup];
  if (st.distinct[dup]) st.distinct[id] = [...(st.distinct[id] ?? []), ...st.distinct[dup]];
  delete st.distinct[dup];
  for (const k of Object.keys(st.distinct)) st.distinct[k] = [...new Set(st.distinct[k].map((x) => (x === dup ? id : x)))];
}

function apply(st: LanguageState, e: SrsEvent): void {
  if (!LANGUAGE_TYPES.has(e.type)) return;
  const resolve = (id: string) => st.aliases[id] ?? id;
  const ofCard = (card: string) => { const p = card.startsWith('s:') ? null : parseCardId(card); return p ? cardIdOf(resolve(p.concept), p.lang, p.direction) : card; };
  const unit = e.unit?.kind === 'concept' ? resolve(e.unit.id) : null;
  switch (e.type) {
    case 'flag': {
      // A word or sentence card's flag; canvases fold theirs in replay.ts.
      if (e.unit?.kind !== 'card') return;
      const id = ofCard(e.unit.id);
      const color = str(e.data.color);
      if (color && FLAGS.includes(color)) st.flags[id] = color; else delete st.flags[id];
      return;
    }
    case 'concept.seen': {
      const path = str(e.data.path);
      if (!unit || !path) return;
      const owner = st.paths[path];
      if (owner && owner !== unit && !st.concepts[unit]) { st.aliases[unit] = owner; return; }
      if (!st.concepts[unit]) st.concepts[unit] = { id: unit, path, headwords: (e.data.headwords as Record<string, string[]>) ?? {}, first_seen: e.ts, noted: e.ts, since: Object.fromEntries(Object.keys((e.data.headwords as Record<string, string[]>) ?? {}).map((k) => [k, e.ts])) };
      st.paths[path] = unit;
      return;
    }
    case 'concept.merged': {
      // A duplicate identity folded into the original: every event of
      // the duplicate counts for the original from now on, and the original takes its path.
      const into = str(e.data.into);
      if (!unit || !into || unit === resolve(into)) return;
      const target = st.concepts[resolve(into)];
      const dup = st.concepts[unit];
      if (!target) return;
      st.aliases[unit] = target.id;
      absorb(st, unit, target.id);
      target.noted = e.ts;
      if (dup) reword(target, dup.headwords, e.ts);
      if (dup?.path) { if (target.path && st.paths[target.path] === target.id) delete st.paths[target.path]; target.path = dup.path; st.paths[dup.path] = target.id; }
      delete st.concepts[unit];
      for (const k of Object.keys(st.aliases)) if (st.aliases[k] === unit) st.aliases[k] = target.id;
      return;
    }
    case 'concept.moved': {
      const c = unit ? st.concepts[unit] : undefined;
      const to = str(e.data.to);
      if (!c || !to) return;
      if (c.path && st.paths[c.path] === c.id) delete st.paths[c.path];
      const there = st.concepts[st.paths[to]];
      if (there && there.id !== c.id) there.path = null; // its note is gone or was renamed: the path is not its any more
      c.path = to; c.noted = e.ts;
      st.paths[to] = c.id;
      return;
    }
    case 'concept.changed': {
      const c = unit ? st.concepts[unit] : undefined;
      if (c && e.data.headwords && typeof e.data.headwords === 'object') { c.noted = e.ts; reword(c, e.data.headwords as Record<string, string[]>, e.ts); }
      return;
    }
    case 'concept.released': {
      const c = unit ? st.concepts[unit] : undefined, path = str(e.data.path);
      if (!c || !path || st.paths[path] !== c.id) return;
      delete st.paths[path];
      c.path = null;
      return;
    }
    case 'concept.distinct': {
      if (unit && Array.isArray(e.data.from)) st.distinct[unit] = [...new Set([...(st.distinct[unit] ?? []), ...(e.data.from as unknown[]).filter((x): x is string => typeof x === 'string').map(resolve)])];
      return;
    }
    case 'vocab.exposed': {
      const lang = str(e.data.lang);
      if (!unit || !lang) return;
      const met = (st.exposed[unit] ??= {});
      if (met[lang]) return;
      met[lang] = day(e.ts);
      if (e.data.how === 'read') st.read[unit] = true;
      return;
    }
    case 'vocab.review': {
      const card = str(e.data.card);
      const r = Number(e.data.rating);
      if (!card || ![1, 2, 3, 4].includes(r)) return;
      const id = ofCard(card), sen = st.sentences[id];
      if (sen?.source === 'course') {
        if (typeof e.data.seen !== 'number' && (sen.seen ?? 1) < COUNTED_AS_SEEN) { st.sentences[id] = sighted(sen, day(e.ts)); return; }
        const swap = str(e.data.swap) ?? '';
        st.sentences[id] = { ...sen, asked: true, owed: r === 1 ? LOOK_AGAIN : 0, swap, swaps: { ...sen.swaps, [swap]: e.ts } };
      }
      (st.reviews[id] ??= []).push({ event: e.id, day: day(e.ts), rating: r as Grade, at: e.ts });
      return;
    }
    case 'vocab.english': {
      const card = str(e.data.card), key = card ? ofCard(card) : `lang:${str(e.data.lang) ?? '?'}`;
      st.english[key] = (st.english[key] ?? 0) + 1;
      return;
    }
    case 'vocab.known': {
      const lang = str(e.data.lang), word = str(e.data.word);
      if (!lang || !word) return;
      const k = (st.known[lang] ??= {});
      if (e.data.known === false) delete k[wordKey(word)]; else k[wordKey(word)] = { word, day: day(e.ts) };
      return;
    }
    case 'vocab.wrote': {
      if (!unit) return;
      st.wrote[unit] = (st.wrote[unit] ?? 0) + 1;
      const lang = str(e.data.lang), beside = str(e.data.beside);
      if (!lang || !str(e.data.card)) return;
      const was = st.made[unit]?.[lang], on = (st.madeOn[lang] ??= {});
      (st.made[unit] ??= {})[lang] = { n: (was?.n ?? 0) + 1, at: e.ts, beside: [...(was?.beside ?? []), ...(beside ? [resolve(beside)] : [])] };
      on[day(e.ts)] = (on[day(e.ts)] ?? 0) + 1;
      return;
    }
    case 'vocab.looking': {
      const lang = str(e.data.lang), text = str(e.data.text)?.trim();
      if (!lang || !text) return;
      const rest = (st.looking[lang] ?? []).filter((x) => x.text !== text);
      st.looking[lang] = e.data.open === false ? rest : [...rest, { text, at: e.ts, words: Number(e.data.words) || 0 }];
      return;
    }
    case 'sentence.saved': {
      const card = str(e.data.card), lang = str(e.data.lang), text = str(e.data.text);
      if (card && lang && text && !st.sentences[card]) st.sentences[card] = { card, lang, text, source: str(e.data.source) ?? 'mine', at: e.ts, ...(typeof e.data.english === 'string' ? { english: e.data.english } : {}) }; // '' = made, with nothing there to read it
      return;
    }
    case 'sentence.waits': {
      const card = str(e.data.card), lang = str(e.data.lang), text = str(e.data.text);
      if (card && lang && text) st.waits[card] = { card, lang, text, source: str(e.data.source) ?? 'mine', ...(typeof e.data.english === 'string' ? { english: e.data.english } : {}) };
      return;
    }
    case 'sentence.written': { delete st.waits[str(e.data.card) ?? '']; return; }
    case 'sentence.met': {
      const card = str(e.data.card), lang = str(e.data.lang), text = str(e.data.text);
      if (card && lang && text && !st.sentences[card]) st.sentences[card] = { card, lang, text, source: 'course', at: e.ts, english: str(e.data.english) ?? '', ...(typeof e.data.fresh === 'number' && e.data.fresh >= 0 ? { fresh: e.data.fresh } : {}), seen: 1, seenOn: { day: day(e.ts), n: 1 }, asked: false, owed: 0,
        ...(e.data.known === true || e.data.enough === true ? { enough: true } : {}), ...(e.data.known === true ? { known: true } : {}) };
      return;
    }
    case 'sentence.seen': {
      const sen = st.sentences[str(e.data.card) ?? ''];
      if (sen?.source !== 'course') return;
      const swap = str(e.data.swap);
      st.sentences[sen.card] = e.data.brings === true && swap ? { ...sen, brought: { [swap]: e.ts, ...sen.brought } } : { ...sighted(sen, day(e.ts)), ...(e.data.enough === true ? { enough: true, owed: 0 } : {}) };
      return;
    }
    case 'sentence.changed': {
      const sen = st.sentences[str(e.data.card) ?? ''], text = str(e.data.text);
      if (sen && text) st.sentences[sen.card] = { ...sen, text };
      return;
    }
  }
}

// ---- identity at start-up ------------------------------------------------------------------------

export interface SeenConcept { path: string; headwords: Record<string, string[]> }
export type IdentityAction =
  | { kind: 'seen'; path: string; headwords: Record<string, string[]> }
  | { kind: 'moved'; id: string; from: string | null; to: string }
  | { kind: 'changed'; id: string; headwords: Record<string, string[]> }
  | { kind: 'merged'; id: string; into: string };
/** What only you can say: `replaced`, the note at this path is another word than the history says; `moved`, a word whose
 *  note is gone may be one of these newer notes. */
export interface WordQuestion { kind: 'replaced' | 'moved'; id: string; was: Record<string, string[]>; paths: string[] }

const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const plainWord = (h: string) => lookupWord(h).normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();
/** Close enough to be one word corrected: das Apfel, der Apfel, der Äpfel. Under it you are asked (0.75 is a DEFAULT). */
const alike = (a: readonly string[], b: readonly string[]) => a.some((x) => b.some((y) => plainWord(x) === plainWord(y) || levSimilarity(plainWord(x), plainWord(y)) >= 0.75));
const wordings = (c: ConceptRecord, code: string): string[][] => [...(c.headwords[code] ? [c.headwords[code]] : []), ...(c.earlier?.[code] ?? [])];
const common = (c: ConceptRecord, f: SeenConcept) => Object.keys(f.headwords).filter((k) => c.headwords[k]);
const related = (c: ConceptRecord, f: SeenConcept) => common(c, f).some((k) => wordings(c, k).some((w) => alike(w, f.headwords[k])));

/** The languages in which a note says something else than was last read, or that are new in it. */
const newsIn = (c: ConceptRecord, f: SeenConcept) => Object.keys(f.headwords).filter((k) => !c.headwords[k] || !sameWords(c.headwords[k], f.headwords[k]));
const pick = (f: SeenConcept, codes: readonly string[]) => Object.fromEntries(codes.map((k) => [k, f.headwords[k]]));

/** Concepts with more logged than a first sighting. */
function studiedConcepts(st: LanguageState): Set<string> {
  const out = new Set(Object.keys(st.exposed).filter((id) => Object.keys(st.exposed[id]).length));
  for (const [card, rs] of Object.entries(st.reviews)) { const p = rs.length ? parseCardId(card) : null; if (p) out.add(p.concept); }
  return out;
}

/** Which note is which word. `exists`: whether a file is still there, so that a note only unreadable is not taken for gone. */
/**
 * Until when a word's note was surely there. One look at a whole vault is logged over some seconds, so what the log
 * says within a minute counts as together (DEFAULT).
 */
const thereUntil = (c: ConceptRecord) => Date.parse(c.noted) + 60_000;

function lookOver(st: LanguageState, found: readonly SeenConcept[], exists: (path: string) => boolean, codes: readonly string[] | null) {
  const history = studiedConcepts(st);
  const present = new Set(found.map((f) => f.path));
  const ownerOf = (f: SeenConcept): ConceptRecord | undefined => st.concepts[st.paths[f.path]];
  const changed: IdentityAction[] = [];
  const settled: SeenConcept[] = [], loose: SeenConcept[] = [], ousted = new Set<string>();
  for (const f of found) {
    const c = ownerOf(f);
    if (!c) { loose.push(f); continue; }
    const news = newsIn(c, f);
    if (news.length && common(c, f).length && !related(c, f)) { loose.push(f); ousted.add(c.id); continue; }
    settled.push(f);
    if (news.length) changed.push({ kind: 'changed', id: c.id, headwords: pick(f, news) });
  }
  const gone = (c: ConceptRecord) => !c.path || st.paths[c.path] !== c.id || (!present.has(c.path) && !exists(c.path));
  const free = Object.values(st.concepts).filter((c) => ousted.has(c.id) || gone(c));

  // A free word fits a note when every language it had says the same there, in a wording it has had; languages may be added.
  const index = new Map<string, ConceptRecord[]>();
  const keyOf = (code: string, list: readonly string[]) => `${code} ${JSON.stringify(list)}`;
  for (const c of free) for (const code of Object.keys(c.headwords)) for (const w of wordings(c, code)) { const k = keyOf(code, w), l = index.get(k); if (l) l.push(c); else index.set(k, [c]); }
  const fits = (c: ConceptRecord, f: SeenConcept) => Object.keys(c.headwords).every((k) => (f.headwords[k] ? wordings(c, k).some((w) => sameWords(w, f.headwords[k])) : codes !== null && !codes.includes(k)));
  const fitting = (f: SeenConcept) => [...new Set(Object.entries(f.headwords).flatMap(([k, l]) => index.get(keyOf(k, l)) ?? []))].filter((c) => c.id !== st.paths[f.path] && fits(c, f));

  // One word, one note: first those whose file kept its name, then what is left, each only when nothing else fits.
  const placed = new Map<SeenConcept, ConceptRecord>(), taken = new Set<string>();
  let open = loose.flatMap((f) => fitting(f).map((c) => ({ f, c })));
  for (const pass of [(x: { f: SeenConcept; c: ConceptRecord }) => !!x.c.path && baseName(x.c.path) === baseName(x.f.path), () => true]) {
    const now = open.filter(pass), perNote = new Map<SeenConcept, number>(), perWord = new Map<string, number>();
    for (const x of now) { perNote.set(x.f, (perNote.get(x.f) ?? 0) + 1); perWord.set(x.c.id, (perWord.get(x.c.id) ?? 0) + 1); }
    for (const x of now) if (perNote.get(x.f) === 1 && perWord.get(x.c.id) === 1) { placed.set(x.f, x.c); taken.add(x.c.id); }
    open = open.filter((x) => !placed.has(x.f) && !taken.has(x.c.id));
  }
  const moved: IdentityAction[] = [], seen: IdentityAction[] = [], replaced: SeenConcept[] = [];
  for (const f of loose) {
    const c = placed.get(f), owner = ownerOf(f);
    if (c) {
      moved.push({ kind: 'moved', id: c.id, from: c.path, to: f.path });
      const news = newsIn(c, f);
      if (news.length) changed.push({ kind: 'changed', id: c.id, headwords: pick(f, news) });
    }
    else if (!owner || taken.has(owner.id)) seen.push({ kind: 'seen', path: f.path, headwords: f.headwords });
    else if (history.has(owner.id)) replaced.push(f);
    else changed.push({ kind: 'changed', id: owner.id, headwords: f.headwords });
  }
  // Repair: a note already logged as new, with no history of its own, while a word that is gone has one: it was a rename
  // seen too early, or a copy whose original you deleted. Fold the new identity into the old.
  const merged: IdentityAction[] = [], beside = new Map<string, string[]>();
  if (free.length) for (const f of settled) {
    const owner = ownerOf(f)!;
    if (history.has(owner.id)) continue;
    const cands = fitting(f).filter((c) => !taken.has(c.id) && !ousted.has(c.id) && history.has(c.id) && !st.distinct[c.id]?.includes(owner.id));
    // Two notes that stood side by side saying the same may be two words spelled alike: asked, not taken.
    const news = newsIn(owner, f), became = (k: string) => (news.includes(k) ? Infinity : Date.parse(owner.since[k] ?? owner.first_seen));
    const together = cands.filter((c) => Object.keys(c.headwords).every((k) => became(k) <= thereUntil(c)));
    for (const c of together) beside.set(c.id, [...(beside.get(c.id) ?? []), f.path]);
    if (cands.length === 1 && !together.length) { merged.push({ kind: 'merged', id: owner.id, into: cands[0].id }); taken.add(cands[0].id); }
  }
  return { actions: [...moved, ...changed, ...seen, ...merged], replaced, beside, lost: free.filter((c) => history.has(c.id) && !taken.has(c.id) && !ousted.has(c.id)) };
}

/**
 * What to log for the concept notes found now. A note at a known path keeps its id while its words are the same or a
 * correction of them. A note elsewhere is a known word when that word's own note is gone and every language it had says
 * the same in the new one, and nothing else fits. Anything less certain is new, or asked (`questionsAbout`).
 */
export function identify(st: LanguageState, found: readonly SeenConcept[], exists: (path: string) => boolean = () => false, codes: readonly string[] | null = null): IdentityAction[] {
  return lookOver(st, found, exists, codes).actions;
}

/** What `identify` will not guess. A word never studied has nothing to lose and is not asked about. */
export function questionsAbout(st: LanguageState, found: readonly SeenConcept[], exists: (path: string) => boolean = () => false, codes: readonly string[] | null = null): WordQuestion[] {
  const { replaced, lost, beside } = lookOver(st, found, exists, codes);
  const out: WordQuestion[] = replaced.map((f) => ({ kind: 'replaced', id: st.paths[f.path], was: st.concepts[st.paths[f.path]].headwords, paths: [f.path] }));
  if (!lost.length) return out;
  // Your last sign of the word: a study, or its note being there (reviews from Anki are older than the note).
  const last = new Map<string, number>(lost.map((c) => [c.id, thereUntil(c)])), note = (id: string, at: number) => { last.set(id, Math.max(last.get(id) ?? 0, at)); };
  for (const [id, by] of Object.entries(st.exposed)) for (const d of Object.values(by)) note(id, Date.parse(`${d}T00:00:00Z`));
  for (const [card, rs] of Object.entries(st.reviews)) { const p = parseCardId(card), r = rs[rs.length - 1]; if (p && r) note(p.concept, Date.parse(r.at ?? `${r.day}T00:00:00Z`)); }
  const newest = found.flatMap((f) => { const c = st.concepts[st.paths[f.path]]; return c ? [{ f, c, at: Date.parse(c.first_seen) }] : []; }).sort((a, b) => b.at - a.at);
  for (const c of lost) {
    const paths = beside.get(c.id) ?? [];
    // Otherwise only a note first seen after that can be the word, moved.
    for (const n of newest) { if (n.at <= (last.get(c.id) ?? 0)) break; if (n.c.id !== c.id && (related(c, n.f) || (!!c.path && baseName(c.path) === baseName(n.f.path))) && !st.distinct[c.id]?.includes(n.c.id) && !paths.includes(n.f.path)) paths.push(n.f.path); }
    if (paths.length) out.push({ kind: 'moved', id: c.id, was: c.headwords, paths: paths.sort() });
  }
  return out;
}

// ---- saved sentences and their note --------------------------------------------------------------

/** As written, but for spacing and the marks that disarm a template (note-text.ts). */
export const plainSentence = (t: string) => t.normalize('NFC').replace(/\u200b/g, '').trim().replace(/\s+/g, ' ');

/** The card a sentence is, or would be. The id comes from the text it was first saved with, so an edited one is found by its text. */
export function sentenceCardFor(st: LanguageState, lang: string, text: string): { card: string; known: boolean } {
  const want = plainSentence(text);
  const have = Object.values(st.sentences).find((s) => s.lang === lang && plainSentence(s.text) === want);
  if (have) return { card: have.card, known: true };
  const id = sentenceCardId(lang, text);
  let card = id;
  for (let n = 2; st.sentences[card]; n++) card = `${id}-${n}`;
  return { card, known: false };
}

/** The lines of a sentence note as this device last saw them (`seen`), and those a change is compared with (`was`). */
export interface SentenceMemory { seen: string[]; was: string[] }

/**
 * Saved sentences against the lines of their note. A line that stands where a card's line stood, and reads almost like
 * it, is that card, edited (0.6 is a DEFAULT; never guessed between two). A similar line anywhere else, or typed after
 * the card's line was deleted, is another sentence: a deleted sentence gives its history to no other. A card with no line left is gone until its line is back.
 */
export function followSentences(cards: readonly SentenceRecord[], lines: readonly { text: string }[], memory: SentenceMemory | null = null):
  { changed: { card: string; text: string }[]; gone: string[]; memory: SentenceMemory } {
  const now = lines.map((l) => plainSentence(l.text)), was = memory?.was ?? [];
  const nowSet = new Set(now), wasSet = new Set(was), known = new Set(cards.map((c) => plainSentence(c.text)));
  /** Where a line stands: between the nearest lines above and below that are in both readings. */
  const placeIn = (list: readonly string[]) => {
    const other = list === now ? wasSet : nowSet, up: (string | null)[] = [], down: (string | null)[] = [];
    let k: string | null = null;
    for (let i = 0; i < list.length; i++) { up[i] = k; if (other.has(list[i])) k = list[i]; }
    k = null;
    for (let i = list.length - 1; i >= 0; i--) { down[i] = k; if (other.has(list[i])) k = list[i]; }
    return new Map(list.map((t, i) => [t, JSON.stringify([up[i], down[i]])]));
  };
  const stood = placeIn(was), stands = placeIn(now);
  const left = cards.filter((c) => !nowSet.has(plainSentence(c.text)));
  const fresh = [...nowSet].filter((t) => !known.has(t) && !wasSet.has(t));
  const near = left.flatMap((c) => { const t = plainSentence(c.text); return fresh.filter((x) => stood.has(t) && stood.get(t) === stands.get(x) && levSimilarity(t, x) >= 0.6).map((text) => ({ card: c.card, text })); });
  const changed = near.filter((x) => near.every((y) => y === x || (y.card !== x.card && y.text !== x.text)));
  const done = new Set(changed.map((x) => x.card)), taken = new Set(changed.map((x) => x.text));
  const gone = left.filter((c) => !done.has(c.card));
  // You may be half way through typing: while an unlike line stands in its place, the old one is remembered beside it.
  const same = !!memory && memory.seen.length === now.length && memory.seen.every((t, i) => t === now[i]);
  const held = gone.map((c) => plainSentence(c.text)).filter((t) => stood.has(t));
  const next = same && !changed.length ? was : now.flatMap((t) => (fresh.includes(t) && !taken.has(t) ? [...held.filter((h) => stood.get(h) === stands.get(t) && !nowSet.has(h)), t] : [t]));
  return { changed, gone: gone.map((c) => c.card), memory: { seen: now, was: [...new Set(next)] } };
}

// ---- scheduling -----------------------------------------------------------------------------------

export interface CardSchedule {
  /** Day the card first became available (the day of the first meeting, or the day a sentence was saved). */
  start: string;
  /** Day it is due; for a learning card, the day of `dueAt`. */
  due: string;
  reviews: number;
  lapses: number;
  /** FSRS memory after the last review; null before the first. */
  s: number | null;
  d: number | null;
  last: string | null;
  /** Anki-style state, its step, and a learning card's due time. */
  state: CardState;
  step: number;
  dueAt: string | null;
}

/** The day a memory of this strength falls to the target. */
const dayDue = (s: number, last: string, p: FsrsParams): string => addDays(last, Math.min(p.maxInterval, Math.max(1, Math.round(fsrsModel(p.weights).next_interval(s, p.retention)))));

/** The FSRS settings of a language's cards: your for all of them, with a lower target where the language is on the side. */
export function paramsOf(s: Pick<VocabSettings, 'fsrs' | 'languages'>, kind: 'vocab' | 'sentence', lang: string): FsrsParams {
  const p = fsrsParamsOf(s.fsrs?.[kind]), a = asideOf(s, lang);
  return a ? { ...p, retention: Math.min(p.retention, a.recall) } : p;
}
/** The same, worked out once per language, each with a key for the memo. */
function rulesOf(s: VocabSettings): (kind: 'vocab' | 'sentence', lang: string) => { p: FsrsParams; key: string } {
  const had = new Map<string, { p: FsrsParams; key: string }>();
  return (kind, lang) => {
    const k = `${kind} ${lang}`, was = had.get(k);
    if (was) return was;
    const p = paramsOf(s, kind, lang), x = { p, key: JSON.stringify(p) };
    had.set(k, x);
    return x;
  };
}

const RATING: Record<Grade, StepRating> = { 1: 'again', 2: 'hard', 3: 'good', 4: 'easy' };

/** FSRS-6 with Anki's learning steps, no fuzz (replay is exact), as the canvases use. */
export function scheduleCard(start: string, reviews: readonly ReviewRecord[], params: Partial<FsrsParams> | number = {}): CardSchedule {
  const p = fsrsParamsOf(typeof params === 'number' ? { retention: params } : params);
  const A = fsrsModel(p.weights);
  let s: number | null = null, d: number | null = null, last: string | null = null, lapses = 0, due = start;
  let pos: Position = NEW_POSITION;
  for (const r of reviews) {
    const t = last ? Math.max(0, daysBetween(last, r.day)) : 0;
    const m = A.next_state(s !== null && d !== null ? { stability: s, difficulty: d } : null, t, r.rating);
    s = m.stability; d = m.difficulty; last = r.day;
    const next = nextPosition(pos, RATING[r.rating], r.at ?? `${r.day}T12:00:00`, p);
    if (next.lapse) lapses++;
    pos = next.pos;
    due = pos.state === 'review' ? dayDue(s, r.day, p) : pos.dueAt!.slice(0, 10);
  }
  return { start, due, reviews: reviews.length, lapses, s, d, last, state: pos.state, step: pos.step, dueAt: pos.dueAt };
}

/** Predicted recall of a card on `today` (null before its first review). */
export function recallOf(c: CardSchedule, today: string, weights: number[] | null = null): number | null {
  return c.s === null || !c.last ? null : fsrsModel(weights).forgetting_curve(Math.max(0, daysBetween(c.last, today)), c.s);
}

/** Minutes to the next showing for each rating, for the buttons (a learning step, or whole days). */
export function previewRatings(c: CardSchedule, now: string, params: Partial<FsrsParams>, reviews: readonly ReviewRecord[]): Record<Grade, number> {
  const out = {} as Record<Grade, number>;
  for (const g of [1, 2, 3, 4] as Grade[]) {
    const next = scheduleCard(c.start, [...reviews, { event: 'preview', day: now.slice(0, 10), rating: g, at: now }], params);
    out[g] = next.dueAt ? Math.max(0, (msOf(next.dueAt) - msOf(now)) / 60_000) : daysBetween(now.slice(0, 10), next.due) * 1440;
  }
  return out;
}

// ---- the queue -------------------------------------------------------------------------------------

export type Bucket = 'learning' | 'due' | 'new';

export interface QueueCard {
  card: string;
  kind: 'vocab' | 'sentence';
  lang: string;
  concept: string | null;
  path: string | null;
  plan?: PlannedCard;
  sentence?: SentenceRecord;
  schedule: CardSchedule;
  overdue: number;
  /** Which count it belongs to: in its steps, graduated and due, or never rated. */
  bucket: Bucket;
  /** A sentence of the course not to be asked yet: it is shown whole, so often today. */
  show?: number;
}

export interface LanguageToday {
  /** The session's cards in order: learning cards that are due (or within the learn-ahead), then due, then new. */
  queue: QueueCard[];
  /** Same as `queue`. */
  due: QueueCard[];
  /** New, Learning and Due in `queue`. */
  counts: { new: number; learning: number; due: number };
  /** Learning cards due later today, beyond the learn-ahead, with their times. */
  later: { card: string; at: string }[];
  /** Due but beyond today's time, held back as siblings, or words you read beyond those begun in a day. */
  waiting: number;
  /** Of those, the due cards of each language held back by the daily minutes alone: what *Keep going* brings. */
  over: Record<string, number>;
  /** Per language on the side, the next cards for the asking, those you have most likely forgotten first: no count holds them. */
  more: Record<string, QueueCard[]>;
  /** Of `over`, the sentences of the course. */
  overSentences: Record<string, number>;
  /** Sentences of the course to meet today, per language. */
  meet: Record<string, CourseItem[]>;
  /** Per foreign language, for *10 more*: how many new sentences and words could still come beyond today's, and how many you met today. */
  ahead: Record<string, { sentences: number; words: number; sentencesToday: number; wordsToday: number }>;
  /** Sentences of your own to make now, per language with a course. */
  make: Record<string, MakeWork>;
  /** Per language: the three counts, new concepts still allowed today, concepts not yet met, met, and what tomorrow brings as New. */
  perLanguage: Record<string, { due: number; new: number; learning: number; newLeft: number; unmet: number; met: number; newTomorrow: number }>;
  /**
   * Concepts to meet next, per language, in the order Learn offers them: from the ticked word sets, within New a day.
   * A word from the base language's list, or of a sentence you have met, may have no note yet: `word` says which, and concept and path are empty.
   */
  next: Record<string, { concept: string; path: string; word?: string }[]>;
}

/** A language's course, and the words you look up rather than learns, which are never offered from its sentences. */
export interface CourseSource { course: Course; basic: ReadonlySet<string> }
export type CourseSources = ReadonlyMap<string, CourseSource>;

/** What you asked for today beyond the recommended number of new sentences and words, by language. */
export type Extra = Record<string, { sentences?: number; words?: number }>;
/** How many a press of *10 more* comes to in all: ten more than you have met, wherever you met them. */
export const MORE = 10;
export const extraFor = (met: number, perDay: number, by = MORE): number => Math.max(0, met - Math.max(0, perDay)) + by;

/** `basic`: languages whose word here is in your basic words list, so it has no headword and no cards in them. */
export interface KnownConcept { id: string; concept: Concept; cards: PlannedCard[]; basic?: string[] }

/** Schedules kept between calls, by card; an entry is reused only while its start, reviews and settings are unchanged. */
export type ScheduleMemo = Map<string, { key: string; s: CardSchedule }>;

function memoSchedule(memo: ScheduleMemo | undefined, card: string, start: string, reviews: readonly ReviewRecord[], p: FsrsParams, pkey: string): CardSchedule {
  if (!memo) return scheduleCard(start, reviews, p);
  const key = `${start}|${reviews.length}|${reviews.length ? reviews[reviews.length - 1].event : ''}|${pkey}`;
  const hit = memo.get(card);
  if (hit && hit.key === key) return hit.s;
  const sc = scheduleCard(start, reviews, p);
  memo.set(card, { key, s: sc });
  return sc;
}

/**
 * When a word you kept while reading is asked: from the day you kept it, or the day after with `sameDay` off:
 * Understand, for at most `firstPerDay` words a day, the oldest first; Use on a later day than the first answer to
 * Understand. Where a word has only one of the two cards, that one is the first. `held`: its New cards not asked today;
 * `over`: words whose turn has not come; `tomorrow`: cards that become New tomorrow, once today's are answered.
 */
function readRule(st: LanguageState, known: readonly KnownConcept[], s: VocabSettings, today: string): { held: Set<string>; over: number; tomorrow: number } {
  const out = { held: new Set<string>(), over: 0, tomorrow: 0 }, ids = Object.keys(st.read), code = s.base.code;
  if (!s.study?.on || !ids.length) return out;
  const order = new Map(ids.map((id, i) => [id, i])), first = (card: string) => st.reviews[card]?.[0]?.day;
  const waits: { card: string; met: string; at: number; more: boolean }[] = [];
  let begun = 0;
  for (const k of known) {
    const at = order.get(k.id), met = st.exposed[k.id]?.[code];
    if (at === undefined || !met || !k.concept.headwords[code]) continue;
    const id = (d: Direction) => cardIdOf(k.id, code, d), has = k.cards.filter((c) => c.lang === code).map((c) => id(c.direction));
    // By any answer, also to a card the note no longer makes.
    const began = [first(id('read')), first(id('say'))].filter((d) => d !== undefined).sort()[0];
    const fresh = has.filter((card) => !first(card));
    if (began === undefined) {
      const lead = fresh.includes(id('read')) ? id('read') : fresh[0];
      for (const card of fresh) out.held.add(card);
      if (lead) waits.push({ card: lead, met, at, more: fresh.length > 1 });
    } else if (began === today) {
      begun++;
      for (const card of fresh) { out.held.add(card); out.tomorrow++; }
    }
  }
  const perDay = Math.max(0, s.study.firstPerDay ?? DEFAULT_STUDY.firstPerDay);
  waits.sort((a, b) => (a.met < b.met ? -1 : a.met > b.met ? 1 : a.at - b.at));
  const ripe = s.study.sameDay === false ? waits.filter((w) => w.met < today) : waits, now = ripe.slice(0, Math.max(0, perDay - begun));
  for (const w of now) { out.held.delete(w.card); if (w.more) out.tomorrow++; }
  out.over = ripe.length - now.length;
  out.tomorrow += Math.min(perDay, waits.length - now.length);
  return out;
}

/**
 * Today's language work. Only languages ticked Learning now count. Meeting a concept makes its cards
 * New at once; the first rating starts the learning steps. `now` (local ISO) decides which learning cards are
 * due; `learnAhead` minutes lets one due soon come early. With `siblings`, a concept shows one card a day apart
 * from its learning repeats: a concept with a card already rated today shows no other new or due card.
 * The daily minutes limit due cards; those already answered today have used their part of it (`since`: only from then on).
 * A language on the side comes after the others, with a share of its own; what is beyond that is in `more`.
 * New sentences and words come up to the recommended number a day, and as many more as you asked for (`extra`).
 */
export function languageToday(st: LanguageState, known: readonly KnownConcept[], s: VocabSettings, today: string, memo?: ScheduleMemo,
  now = `${today}T23:59:59`, learnAhead = 20, own: OwnSource | null = null, since: LimitSince = {}, courses: CourseSources = new Map(), extra: Extra = {}): LanguageToday {
  const langs = studied(s).filter((l) => l.now && l.code);
  const live = new Set(langs.map((l) => l.code));
  const rules = rulesOf(s), asides = new Map(langs.flatMap((l) => { const a = asideOf(s, l.code); return a ? [[l.code, a] as const] : []; }));
  const horizon = msOf(now) + learnAhead * 60_000;
  const perLanguage: LanguageToday['perLanguage'] = {};
  for (const l of langs) perLanguage[l.code] = { due: 0, new: 0, learning: 0, newLeft: 0, unmet: 0, met: 0, newTomorrow: 0 };
  const learning: QueueCard[] = [], due: QueueCard[] = [], fresh: QueueCard[] = [];
  const later: LanguageToday['later'] = [];
  const ratedToday = new Set<string>();
  for (const [card, rs] of Object.entries(st.reviews)) if (rs.some((r) => r.day === today)) {
    const p = parseCardId(card);
    if (p) ratedToday.add(p.concept);
  }
  /** Of a language on the side: `now` those its own target calls for, `rest` those only the usual one does, or never answered. */
  const side = new Map([...asides.keys()].map((l) => [l, { now: [] as QueueCard[], rest: [] as QueueCard[] }]));
  const place = (q: Omit<QueueCard, 'bucket' | 'overdue'>) => {
    const sc = q.schedule, a = asides.get(q.lang), its = side.get(q.lang);
    if (a && its) {
      if (sc.state === 'new') { if (sc.start < a.since) { its.rest.push({ ...q, bucket: 'new', overdue: 0 }); return; } }
      else if (sc.state === 'review') {
        const x = { ...q, bucket: 'due' as const, overdue: Math.max(0, daysBetween(sc.due, today)) };
        if (sc.due <= today) its.now.push(x); else if (dayDue(sc.s!, sc.last!, fsrsParamsOf(s.fsrs?.[q.kind])) <= today) its.rest.push(x);
        return;
      } else if (sc.last! < today && sc.due < today) { its.now.push({ ...q, bucket: 'learning', overdue: 0 }); return; } // left in its steps on another day
    }
    if (sc.state === 'new') fresh.push({ ...q, bucket: 'new', overdue: 0 });
    else if (sc.state === 'learning' || sc.state === 'relearning') {
      if (msOf(sc.dueAt!) <= horizon) learning.push({ ...q, bucket: 'learning', overdue: 0 });
      else if (sc.due <= today) later.push({ card: q.card, at: sc.dueAt! });
    } else if (daysBetween(sc.due, today) >= 0) due.push({ ...q, bucket: 'due', overdue: daysBetween(sc.due, today) });
  };
  const metToday: Record<string, number> = {}, read = readRule(st, known, s, today);
  for (const k of known) {
    for (const code of Object.keys(k.concept.headwords)) {
      if (!live.has(code)) continue;
      const met = st.exposed[k.id]?.[code];
      if (!met) { perLanguage[code].unmet++; continue; }
      perLanguage[code].met++;
      // A word you read is asked by a number of its own: it takes no place from the words you write with.
      if (met === today && !(st.read[k.id] && code === s.base.code)) metToday[code] = (metToday[code] ?? 0) + 1;
      for (const plan of k.cards.filter((c) => c.lang === code)) {
        const card = cardIdOf(k.id, code, plan.direction);
        if (read.held.has(card)) continue;
        const sched = memoSchedule(memo, card, met, st.reviews[card] ?? [], rules('vocab', code).p, rules('vocab', code).key);
        place({ card, kind: 'vocab', lang: code, concept: k.id, path: k.concept.path, plan, schedule: sched });
      }
    }
  }
  for (const sen of Object.values(st.sentences)) {
    if (!live.has(sen.lang)) continue;
    const sched = memoSchedule(memo, sen.card, day(sen.at), st.reviews[sen.card] ?? [], rules('sentence', sen.lang).p, rules('sentence', sen.lang).key);
    if (showings(sen, s.seenFirst)) {
      const show = showingsToday(sen, s.seenFirst, today), q = { card: sen.card, kind: 'sentence' as const, lang: sen.lang, concept: null, path: null, sentence: sen, schedule: sched, overdue: 0, show };
      if (!show) perLanguage[sen.lang].newTomorrow++;
      else if (sen.asked) learning.push({ ...q, bucket: 'learning' }); else fresh.push({ ...q, bucket: 'new' });
      continue;
    }
    // One you have made today is asked from tomorrow: you have just built it.
    if (sen.source === 'mine' && sen.english !== undefined && day(sen.at) === today && sched.state === 'new') { perLanguage[sen.lang].newTomorrow++; continue; }
    place({ card: sen.card, kind: 'sentence', lang: sen.lang, concept: null, path: null, sentence: sen, schedule: sched });
  }
  const dueAt = (q: QueueCard) => (q.schedule.dueAt ? msOf(q.schedule.dueAt) : 0);
  learning.sort((a, b) => dueAt(a) - dueAt(b) || (a.card < b.card ? -1 : 1));
  due.sort(sentencesFirst);
  fresh.sort((a, b) => (a.schedule.start < b.schedule.start ? -1 : a.schedule.start > b.schedule.start ? 1 : a.card < b.card ? -1 : 1));
  const { pool, cap } = dayLimits(s);
  const took = dueAnswered(st, today, s, since);
  const over: Record<string, number> = {}, overSentences: Record<string, number> = {};
  const queue: QueueCard[] = [...learning];
  const taken = new Set<string>(learning.map((c) => c.concept).filter((c): c is string => c !== null));
  let waiting = read.over;
  const held = new Map<string, string>(); // concept -> language: new cards held back today, one of which comes tomorrow
  for (const c of [...due, ...fresh]) {
    const sib = s.siblings && c.concept !== null && (taken.has(c.concept) || ratedToday.has(c.concept));
    if (sib || (c.bucket === 'due' && (took[pool(c.lang)] ?? 0) >= cap(pool(c.lang)))) { waiting++; if (!sib) { over[c.lang] = (over[c.lang] ?? 0) + 1; if (isCourse(c)) overSentences[c.lang] = (overSentences[c.lang] ?? 0) + 1; } if (c.bucket === 'new' && c.concept) held.set(c.concept, c.lang); continue; }
    queue.push(c);
    if (c.bucket === 'due') took[pool(c.lang)] = (took[pool(c.lang)] ?? 0) + 1;
    if (c.concept) taken.add(c.concept);
  }
  const more: Record<string, QueueCard[]> = {};
  for (const [lang, its] of side) {
    const known = new Map([...its.now, ...its.rest].map((q) => [q.card, recallOf(q.schedule, today, rules(q.kind, q.lang).p.weights) ?? 2])); // never answered: last
    const forgotten = (a: QueueCard, b: QueueCard) => known.get(a.card)! - known.get(b.card)! || dueOrder(a, b);
    const most = cap(pool(lang)), here = (q: QueueCard) => s.siblings && q.concept !== null && (taken.has(q.concept) || ratedToday.has(q.concept));
    const left: QueueCard[] = [], next: QueueCard[] = [];
    let n = took[pool(lang)] ?? 0;
    for (const q of its.now.sort(forgotten)) {
      if (here(q)) continue;
      if (n >= most) { left.push(q); continue; }
      queue.push(q); n++;
      if (q.concept) taken.add(q.concept);
    }
    // Sentences of a course have a session of their own: those left come with the share of the next days.
    for (const q of [...left, ...its.rest].filter((x) => !isCourse(x)).sort(forgotten)) {
      if (next.length >= most) break;
      if (here(q)) continue;
      next.push(q);
      if (q.concept) taken.add(q.concept);
    }
    more[lang] = next;
  }
  const counts = { new: 0, learning: 0, due: 0 };
  for (const c of queue) { counts[c.bucket]++; perLanguage[c.lang][c.bucket]++; }
  const next: LanguageToday['next'] = {}, meet: LanguageToday['meet'] = {}, make: LanguageToday['make'] = {}, ahead: LanguageToday['ahead'] = {};
  for (const l of langs) {
    const a = asides.get(l.code), its = courses.get(l.code), from = a ? undefined : its; // on the side nothing new comes by itself
    const perDay = a ? 0 : Math.max(0, s.newSentences), left = its ? courseLeft(its.course, st, passedOver(its.course, l.begin)) : [], sentencesToday = its ? courseMetOn(its.course, st, today) : 0;
    meet[l.code] = left.slice(0, Math.max(0, perDay + (extra[l.code]?.sentences ?? 0) - sentencesToday));
    const wordsToday = metToday[l.code] ?? 0;
    ahead[l.code] = { sentences: left.length - meet[l.code].length, words: 0, sentencesToday, wordsToday };
    if (from) make[l.code] = toMake(st, known, from, s.makeSentences, today, (card, start, rs, kind) => memoSchedule(memo, card, start, rs, rules(kind, l.code).p, rules(kind, l.code).key));
    if (pool(l.code) === 'own') {
      const n = nextOwn(st, known, s, today, metToday[l.code] ?? 0, own);
      next[l.code] = n.items;
      perLanguage[l.code].newLeft = n.left;
      perLanguage[l.code].unmet += n.unmetListed;
      perLanguage[l.code].newTomorrow = n.tomorrow + read.tomorrow + [...held.values()].filter((x) => x === l.code).length;
      continue;
    }
    perLanguage[l.code].newLeft = Math.max(0, s.newPerDay + (extra[l.code]?.words ?? 0) - wordsToday);
    const sets = wordSetsOf(s, l.code);
    const open = known
      .filter((k) => k.concept.headwords[l.code] && !st.exposed[k.id]?.[l.code] && inWordSets(k.concept, sets, l.code) && (!a || addedOn(st, k.id, l.code) >= a.since))
      // Words you added yourself (no rank) first, then a frequency list's words, most frequent first.
      .sort((a, b) => (a.concept.rank?.[l.code] ?? 0) - (b.concept.rank?.[l.code] ?? 0) || (a.concept.path < b.concept.path ? -1 : 1));
    // First the words of your sentences, then your own (DEFAULT): what you have just heard is learnt while it is fresh.
    const here = from && sets.some((x) => x.on && x.kind === 'sentences') ? sentenceWords(st, known, from) : [], had = new Set(here.map((x) => x.concept).filter(Boolean));
    const all = [...here, ...open.filter((k) => !had.has(k.id)).map((k) => ({ concept: k.id, path: k.concept.path }))];
    next[l.code] = all.slice(0, perLanguage[l.code].newLeft);
    ahead[l.code].words = all.length - next[l.code].length;
    // For "Tomorrow: 10 new" once today is done. Words offered today but not learned are among these, so none is counted twice.
    perLanguage[l.code].newTomorrow += Math.min(Math.max(0, s.newPerDay), all.length) + Math.min(perDay, left.length) + [...held.values()].filter((x) => x === l.code).length;
  }
  later.sort((a, b) => msOf(a.at) - msOf(b.at));
  return { queue, due: queue, counts, later, waiting, over, more, overSentences, meet, ahead, make, perLanguage, next };
}

/** The day a note got its word in a language. */
const addedOn = (st: LanguageState, id: string, code: string): string => (st.concepts[id]?.since[code] ?? st.concepts[id]?.first_seen ?? '').slice(0, 10);

/** A sentence you made yourself, with its English: asked from that, like those of the course. */
export const fromEnglish = (s: SentenceRecord): boolean => s.source === 'mine' && !!s.english;
/** Sentences to make now, in one language or all. */
export const makesNow = (w: Pick<LanguageToday, 'make'> | null, lang?: string): number => Object.entries(w?.make ?? {}).reduce((n, [c, x]) => n + (!lang || c === lang ? x.items.length : 0), 0);
const isCourse = (q: { sentence?: SentenceRecord }) => q.sentence?.source === 'course';
/** Sentences have the first claim on the daily minutes. */
const sentencesFirst = (a: QueueCard, b: QueueCard) => Number(isCourse(b)) - Number(isCourse(a)) || dueOrder(a, b);

/** A word as it is compared: without its article, whatever its capitals. */
export const bareWord = (h: string, code: string): string => fold(lookupWord(h), code);
/** The bare words of a note's headwords: one written as a pair ("αρέσω, μου αρέσει") is each of them. */
export const bareWords = (heads: readonly string[], code: string): string[] => heads.flatMap((h) => h.split(',')).filter((h) => h.trim()).map((h) => bareWord(h, code));

/** A sentence with one of its words (counted between spaces) left out, its punctuation kept. '' when nothing would be missing. */
export function gapInSentence(text: string, at: number, code: string): string {
  const parts = text.split(/\s+/), w = words(parts[at] ?? '', code)[0];
  if (!w || parts.length < 2) return '';
  parts[at] = `${parts[at].slice(0, w.index)}[…]${parts[at].slice(w.index + w.word.length)}`;
  return parts.join(' ');
}

/** The words of the sentences you have met, in the order you met them, that you have not met as words. One without a note is named by its key in the course. */
function sentenceWords(st: LanguageState, known: readonly KnownConcept[], { course, basic }: CourseSource): LanguageToday['next'][string] {
  const code = course.lang, notes = new Map<string, KnownConcept>(), out: LanguageToday['next'][string] = [], done = new Set<string>(), taken = new Set<string>();
  for (const k of known) for (const w of bareWords(k.concept.headwords[code] ?? [], code)) {
    const was = notes.get(w);
    // Of two notes for one word the one you have met, else the more frequent.
    const better = (a: KnownConcept, b: KnownConcept) => Number(!!st.exposed[b.id]?.[code]) - Number(!!st.exposed[a.id]?.[code]) || (a.concept.rank?.[code] ?? 0) - (b.concept.rank?.[code] ?? 0);
    if (!was || better(k, was) < 0) notes.set(w, k);
  }
  const byCard = new Map(course.items.map((x) => [`s:${code}:c-${x.id}`, x]));
  const met = Object.values(st.sentences).filter((s) => s.source === 'course' && s.lang === code)
    .flatMap((s) => [{ at: s.at, keys: byCard.get(s.card)?.words ?? [] }, ...Object.entries(s.brought ?? {}).map(([k, at]) => ({ at, keys: [k] }))]).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  // What you said before you ever saw it you know, and so its words.
  for (const s of Object.values(st.sentences)) if (s.known && s.source === 'course' && s.lang === code) for (const key of byCard.get(s.card)?.words ?? []) if (key) done.add(key);
  for (const s of met) for (const key of s.keys) {
    if (key === null || done.has(key) || !Object.hasOwn(course.lexicon, key)) continue;
    done.add(key);
    const w = bareWord(course.lexicon[key].head, code), k = notes.get(w);
    if (basic.has(w) || basic.has(fold(key, code)) || (k && st.exposed[k.id]?.[code])) continue;
    if (k && taken.has(k.id)) continue; // two words of the course, one note
    if (k) taken.add(k.id);
    out.push(k ? { concept: k.id, path: k.concept.path } : { concept: '', path: '', word: key });
  }
  return out;
}

/** The base language has minutes of its own, and so has each language on the side (33); the others share theirs. How many due cards each lets through a day. */
function dayLimits(s: VocabSettings): { pool: (code: string) => string; cap: (pool: string) => number } {
  const capOf = (minutes: number) => Math.max(1, Math.floor((minutes * 60) / Math.max(1, s.secondsPerCard)));
  const caps: Record<string, number> = { own: capOf(s.study?.minutes ?? 10), others: capOf(s.dailyMinutes) };
  for (const l of s.languages) { const a = asideOf(s, l.code); if (a) caps[`aside ${l.code}`] = capOf(a.minutes); }
  return { pool: (code) => (s.study?.on && code === s.base.code ? 'own' : caps[`aside ${code}`] ? `aside ${code}` : 'others'), cap: (pool) => caps[pool] };
}

/** When you last pressed *Keep going*, for the base language and for the others (local ISO). A press lasts for its day. */
export interface LimitSince { own?: string; others?: string }

/**
 * Due cards answered today, which have used up their part of the daily minutes. A card counts once, at its first answer
 * today, and only if it was due then: New cards and learning steps are not limited, so they take nothing either. In a
 * language on the side every card you had answered before does: what you asked for yourself is your work in it for today.
 */
function dueAnswered(st: LanguageState, today: string, s: VocabSettings, since: LimitSince): Record<string, number> {
  const out: Record<string, number> = {}, { pool } = dayLimits(s), rules = rulesOf(s);
  for (const [card, rs] of Object.entries(st.reviews)) {
    const first = rs.find((r) => r.day === today);
    if (!first) continue;
    const sen = st.sentences[card], id = sen ? null : parseCardId(card);
    const lang = sen?.lang ?? id?.lang;
    const start = sen ? day(sen.at) : id && st.exposed[id.concept]?.[id.lang];
    if (!lang || !start) continue;
    const p = pool(lang), from = p === 'own' || p === 'others' ? since[p] : undefined;
    if (from && first.at && from.slice(0, 10) === today && Date.parse(first.at) <= Date.parse(from)) continue;
    const before = rs.filter((r) => r.day < today);
    if (before.length && (p.startsWith('aside ') || scheduleCard(start, before, rules(sen ? 'sentence' : 'vocab', lang).p).state === 'review')) out[p] = (out[p] ?? 0) + 1;
  }
  return out;
}

/** Due cards in the order they are given: longest due first, then fewest reviews (newer cards need the early repetitions), then by id. */
const dueOrder = (a: { card: string; schedule: CardSchedule }, b: { card: string; schedule: CardSchedule }): number =>
  (a.schedule.due < b.schedule.due ? -1 : a.schedule.due > b.schedule.due ? 1 : 0) || a.schedule.reviews - b.schedule.reviews || (a.card < b.card ? -1 : 1);

/**
 * Word and sentence cards that reach you on each of the next days, once today's queue is done: those falling due, and
 * those waiting behind the daily limit, dealt out by the rules of `languageToday`. Day 0 is left at 0: the caller uses
 * the queue itself, so the chart and the number above it cannot disagree. New words, those you read among them, and cards
 * that come back after an answer still to be given, are not guessed at: `newTomorrow` counts what is New.
 */
export function languageForecast(st: LanguageState, known: readonly KnownConcept[], s: VocabSettings, today: string, days = 7, memo?: ScheduleMemo, since: LimitSince = {}): number[] {
  const out = Array.from({ length: days }, () => 0);
  const live = new Set(studied(s).filter((l) => l.now && l.code).map((l) => l.code));
  const rules = rulesOf(s), limit = dayLimits(s), aside = (lang: string) => limit.pool(lang).startsWith('aside ');
  const inToday = new Set(languageToday(st, known, s, today, memo, undefined, undefined, null, since).queue.map((q) => q.card));
  type Ahead = { card: string; lang: string; concept: string | null; schedule: CardSchedule; sentence?: SentenceRecord };
  let pool: Ahead[] = [];
  const steps: Ahead[] = []; // learning steps: no limit applies to them
  const place = (c: Ahead) => {
    if (c.schedule.state === 'new' || inToday.has(c.card) || daysBetween(today, c.schedule.due) >= days) return;
    if (c.schedule.state === 'review' || (aside(c.lang) && c.schedule.due <= today)) pool.push(c);
    else if (c.schedule.due > today) steps.push(c);
  };
  for (const k of known) for (const plan of k.cards) {
    const met = live.has(plan.lang) ? st.exposed[k.id]?.[plan.lang] : undefined;
    if (!met) continue;
    const card = cardIdOf(k.id, plan.lang, plan.direction);
    place({ card, lang: plan.lang, concept: k.id, schedule: memoSchedule(memo, card, met, st.reviews[card] ?? [], rules('vocab', plan.lang).p, rules('vocab', plan.lang).key) });
  }
  for (const sen of Object.values(st.sentences)) if (live.has(sen.lang)) {
    // Shown again tomorrow: what is left after today's showings.
    if (showings(sen, s.seenFirst)) { if (!sen.asked && days > 1 && showings(sen, s.seenFirst) > showingsToday(sen, s.seenFirst, today)) out[1]++; continue; }
    place({ card: sen.card, lang: sen.lang, concept: null, sentence: sen, schedule: memoSchedule(memo, sen.card, day(sen.at), st.reviews[sen.card] ?? [], rules('sentence', sen.lang).p, rules('sentence', sen.lang).key) });
  }
  pool.sort((a, b) => Number(aside(a.lang)) - Number(aside(b.lang)) || Number(isCourse(b)) - Number(isCourse(a)) || dueOrder(a, b));
  for (let i = 1; i < days; i++) {
    const now = addDays(today, i), took: Record<string, number> = {}, taken = new Set<string>(), rest: Ahead[] = [];
    for (const c of steps) if (c.schedule.due === now) { out[i]++; if (c.concept) taken.add(c.concept); }
    for (const c of pool) {
      const p = limit.pool(c.lang);
      if (c.schedule.due > now || (took[p] ?? 0) >= limit.cap(p) || (s.siblings && c.concept !== null && taken.has(c.concept))) { rest.push(c); continue; }
      took[p] = (took[p] ?? 0) + 1; out[i]++;
      if (c.concept) taken.add(c.concept);
    }
    pool = rest;
  }
  return out;
}

// ---- exposure ---------------------------------------------------------------------------------------

const fold = (w: string, code: string) => { try { return w.normalize('NFC').toLocaleLowerCase(code); } catch { return w.normalize('NFC').toLowerCase(); } };

/** Every word form you have met in a language: the words of met headwords, their listed forms, saved sentences, and `also`. */
export function exposedForms(st: LanguageState, known: readonly KnownConcept[], code: string, also: Iterable<string> = []): Set<string> {
  const out = new Set<string>(also);
  for (const k of known) {
    if (!st.exposed[k.id]?.[code]) continue;
    for (const h of k.concept.headwords[code] ?? []) for (const w of words(h, code)) out.add(fold(w.word, code));
    for (const f of k.concept.forms[code] ?? []) out.add(fold(f, code));
  }
  for (const sen of Object.values(st.sentences)) if (sen.lang === code) for (const w of words(sen.text, code)) out.add(fold(w.word, code));
  return out;
}

export interface CheckedWord { word: string; index: number; known: boolean }

/** The words of a sentence, each marked known or not. Numbers count as known. */
export function checkSentence(text: string, code: string, known: ReadonlySet<string>): { words: CheckedWord[]; unknown: string[] } {
  const ws = words(text, code).map((w) => ({ ...w, known: /^\p{N}+$/u.test(w.word) || known.has(fold(w.word, code)) }));
  return { words: ws, unknown: [...new Set(ws.filter((w) => !w.known).map((w) => w.word))] };
}

// ---- pictures ---------------------------------------------------------------------------------------

/** Pictures for one showing: shuffled every time, at most four for a collage, one otherwise. */
export function pickPictures<T>(pictures: readonly T[], mode: 'collage' | 'one', random: () => number): T[] {
  const a = [...pictures];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, mode === 'collage' ? 4 : 1);
}

// ---- browser ------------------------------------------------------------------------------

export interface BrowseCard { card: string; direction: string; due: string; reviews: number; lapses: number; last: string | null; state: CardState }
export interface BrowseWord {
  id: string | null; path: string; english: string; pos: string | null; isFunction: boolean;
  headwords: Record<string, string>; pictures: number; sounds: number; memory: boolean;
  langs: { code: string; met: string | null; ipa: string | null; audio: number; sentences: number; cards: BrowseCard[]; missing: string[]; basic?: boolean }[];
}
export interface BrowseSentence { card: string; lang: string; text: string; source: string; saved: string; due: string; reviews: number; lapses: number; state: CardState }

/** Every vocabulary note and saved sentence with what the log says about it, for the browser. Pure. */
export function browseLanguage(st: LanguageState, known: readonly (KnownConcept & { missing?: { lang: string; direction: string; reason: string }[] })[], s: VocabSettings, memo?: ScheduleMemo): { words: BrowseWord[]; sentences: BrowseSentence[] } {
  const rules = rulesOf(s);
  const words: BrowseWord[] = known.map((k) => {
    const c = k.concept;
    const codes = [...new Set([...s.languages.map((l) => l.code), ...Object.keys(c.headwords)])].filter((code) => c.headwords[code]?.length);
    return {
      id: k.id, path: c.path, english: c.base.split('\n')[0].trim(), pos: c.pos, isFunction: c.isFunction,
      headwords: Object.fromEntries(codes.map((code) => [code, c.headwords[code][0]])),
      pictures: c.pictures.length, sounds: c.sounds?.length ?? 0, memory: !!c.memory.trim(),
      langs: codes.map((code) => {
        const met = k.id ? st.exposed[k.id]?.[code] ?? null : null;
        const sec = c.sections[code];
        const cards: BrowseCard[] = met && k.id ? k.cards.filter((p) => p.lang === code).map((p) => {
          const id = cardIdOf(k.id, code, p.direction);
          const sc = memoSchedule(memo, id, met, st.reviews[id] ?? [], rules('vocab', code).p, rules('vocab', code).key);
          return { card: id, direction: p.direction, due: sc.due, reviews: sc.reviews, lapses: sc.lapses, last: sc.last, state: sc.state };
        }) : [];
        return { code, met, ipa: sec?.ipa ?? null, audio: sec?.audio.length ?? 0, sentences: sec?.sentences.length ?? 0, cards,
          missing: (k.missing ?? []).filter((m) => m.lang === code).map((m) => `${m.direction}: ${m.reason}`),
          ...(k.basic?.includes(code) ? { basic: true } : {}) };
      }),
    };
  }).sort((a, b) => (a.english.toLowerCase() < b.english.toLowerCase() ? -1 : 1));
  const sentences = Object.values(st.sentences).map((x) => {
    const sc = memoSchedule(memo, x.card, day(x.at), st.reviews[x.card] ?? [], rules('sentence', x.lang).p, rules('sentence', x.lang).key);
    return { card: x.card, lang: x.lang, text: x.text, source: x.source, saved: day(x.at), due: sc.due, reviews: sc.reviews, lapses: sc.lapses, state: sc.state };
  }).sort((a, b) => (a.saved > b.saved ? -1 : 1));
  return { words, sentences };
}
