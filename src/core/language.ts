/**
 * Language cards: identity, exposure, reviews and the daily queue.
 * Everything here is folded from the one append-only log; nothing is stored that the log cannot rebuild.
 * Pure: no Obsidian, no file system, no clock (days and randomness are passed in).
 *
 * Events (unit = the concept, or null for sentence cards):
 *   concept.seen    {path, headwords}      a concept note was first seen; its id is the unit id
 *   concept.moved   {from, to, how}        renamed in Obsidian, or matched at start-up
 *   vocab.exposed   {lang}                 first meeting in Learn: from here the concept's cards exist
 *   vocab.review    {card, rating, ms, predicted}
 *   vocab.english   {card | null, lang, where}   you pressed Show English
 *   vocab.memory    {chars}                you saved a memory into the note
 *   sentence.saved  {card, lang, text, source}   a practice sentence became a card
 *   vocab.known     {lang, word, known}    a word of the base language you know already: never offered (false: offered again)
 *   vocab.wrote     {lang, chars}          you wrote a sentence with the word (the text lives in the note)
 *   vocab.looking   {lang, text, open, words}     a feeling you have no word for yet (open: false = no longer looking)
 *   vocab.undone    {events: [id]}         undo of reviews
 */
import { fsrsModel, fsrsParamsOf, nextPosition, NEW_POSITION, msOf, type CardState, type FsrsParams, type Position, type StepRating } from './steps.ts';
import type { SrsEvent } from './log.ts';
import { FLAGS } from './replay.ts';
import { addDays, daysBetween } from './schedule.ts';
import { sha1Hex } from './sha1.ts';
import { nextOwn, wordKey, type OwnSource } from './own-words.ts';
import { inWordSets, studied, wordSetsOf, words, type Concept, type Direction, type PlannedCard, type VocabSettings } from './vocab.ts';

export const LANGUAGE_TYPES = new Set([
  'concept.seen', 'concept.moved', 'concept.merged', 'vocab.exposed', 'vocab.review', 'vocab.english', 'vocab.memory', 'sentence.saved', 'vocab.undone', 'flag',
  'vocab.known', 'vocab.wrote', 'vocab.looking',
]);

export type Grade = 1 | 2 | 3 | 4;

export interface ConceptRecord { id: string; path: string | null; headwords: Record<string, string[]>; first_seen: string }
export interface ReviewRecord { event: string; day: string; rating: Grade; /** Local time of the rating (learning steps). */ at?: string }
export interface SentenceRecord { card: string; lang: string; text: string; source: string; at: string }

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
  /** Card id -> flag colour. */
  flags: Record<string, string>;
  /** Language -> word (wordKey) -> the word as written and the day you said you know it. */
  known: Record<string, Record<string, { word: string; day: string }>>;
  /** Language -> descriptions still without a word, oldest first. */
  looking: Record<string, { text: string; at: string; /** How many words could be picked from then. */ words: number }[]>;
  /** Concept id -> how many sentences you wrote with it. */
  wrote: Record<string, number>;
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const day = (ts: string) => ts.slice(0, 10);

export function cardIdOf(concept: string, lang: string, direction: Direction): string { return `${concept}:${lang}:${direction}`; }
export function parseCardId(card: string): { concept: string; lang: string; direction: Direction } | null {
  const m = /^(.+):([a-z]{2,3}(?:-[a-z0-9]+)?):(say|hear|read)$/i.exec(card);
  return m ? { concept: m[1], lang: m[2], direction: m[3] as Direction } : null;
}
/** A saved sentence's card: the language and the sentence's text (normalised), so the same sentence saved twice is one card. */
export function sentenceCardId(lang: string, text: string): string {
  return `s:${lang}:${sha1Hex(text.normalize('NFC').trim().replace(/\s+/g, ' ')).slice(0, 16)}`;
}

export function emptyLanguage(): LanguageState {
  return { concepts: {}, paths: {}, aliases: {}, exposed: {}, reviews: {}, english: {}, sentences: {}, flags: {}, known: {}, looking: {}, wrote: {} };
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

function apply(st: LanguageState, e: SrsEvent): void {
  if (!LANGUAGE_TYPES.has(e.type)) return;
  const resolve = (id: string) => st.aliases[id] ?? id;
  const unit = e.unit?.kind === 'concept' ? resolve(e.unit.id) : null;
  switch (e.type) {
    case 'flag': {
      // A word or sentence card's flag; canvases fold theirs in replay.ts.
      if (e.unit?.kind !== 'card') return;
      const p = e.unit.id.startsWith('s:') ? null : parseCardId(e.unit.id);
      const id = p ? cardIdOf(resolve(p.concept), p.lang, p.direction) : e.unit.id;
      const color = str(e.data.color);
      if (color && FLAGS.includes(color)) st.flags[id] = color; else delete st.flags[id];
      return;
    }
    case 'concept.seen': {
      const path = str(e.data.path);
      if (!unit || !path) return;
      const owner = st.paths[path];
      if (owner && owner !== unit && !st.concepts[unit]) { st.aliases[unit] = owner; return; }
      if (!st.concepts[unit]) st.concepts[unit] = { id: unit, path, headwords: (e.data.headwords as Record<string, string[]>) ?? {}, first_seen: e.ts };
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
      c.path = to;
      st.paths[to] = c.id;
      return;
    }
    case 'vocab.exposed': {
      const lang = str(e.data.lang);
      if (!unit || !lang) return;
      (st.exposed[unit] ??= {})[lang] ??= day(e.ts);
      return;
    }
    case 'vocab.review': {
      const card = str(e.data.card);
      const r = Number(e.data.rating);
      if (!card || ![1, 2, 3, 4].includes(r)) return;
      const p = card.startsWith('s:') ? null : parseCardId(card);
      const id = p ? cardIdOf(resolve(p.concept), p.lang, p.direction) : card;
      (st.reviews[id] ??= []).push({ event: e.id, day: day(e.ts), rating: r as Grade, at: e.ts });
      return;
    }
    case 'vocab.english': {
      const key = str(e.data.card) ?? `lang:${str(e.data.lang) ?? '?'}`;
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
      if (unit) st.wrote[unit] = (st.wrote[unit] ?? 0) + 1;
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
      if (card && lang && text && !st.sentences[card]) st.sentences[card] = { card, lang, text, source: str(e.data.source) ?? 'mine', at: e.ts };
      return;
    }
  }
}

// ---- identity at start-up ------------------------------------------------------------------------

export interface SeenConcept { path: string; headwords: Record<string, string[]> }
export type IdentityAction =
  | { kind: 'seen'; path: string; headwords: Record<string, string[]> }
  | { kind: 'moved'; id: string; from: string | null; to: string }
  | { kind: 'merged'; id: string; into: string };

/** Whether anything but its first sighting was logged for this concept. */
function hasHistory(st: LanguageState, id: string): boolean {
  if (st.exposed[id] && Object.keys(st.exposed[id]).length) return true;
  return Object.keys(st.reviews).some((card) => card.startsWith(`${id}:`) && st.reviews[card].length > 0);
}

/**
 * What to log for the concept notes found now. A note at a known path keeps its id. A new path whose
 * headwords equal those of exactly one known concept whose note has vanished is that concept, moved
 * outside Obsidian; anything less certain is a new concept (the old one keeps its history, never merged).
 */
export function identify(st: LanguageState, found: readonly SeenConcept[]): IdentityAction[] {
  const out: IdentityAction[] = [];
  const present = new Set(found.map((f) => f.path));
  const key = (h: Record<string, string[]>) => JSON.stringify(Object.keys(h).sort().map((k) => [k, h[k]]));
  const vanished = Object.values(st.concepts).filter((c) => !c.path || !present.has(c.path));
  const byKey = new Map<string, ConceptRecord[]>();
  for (const c of vanished) byKey.set(key(c.headwords), [...(byKey.get(key(c.headwords)) ?? []), c]);
  const newcomers = found.filter((f) => !(f.path in st.paths));
  const newByKey = new Map<string, number>();
  for (const f of newcomers) newByKey.set(key(f.headwords), (newByKey.get(key(f.headwords)) ?? 0) + 1);
  for (const f of newcomers) {
    const k = key(f.headwords);
    const cands = byKey.get(k) ?? [];
    if (cands.length === 1 && newByKey.get(k) === 1 && Object.keys(f.headwords).length) out.push({ kind: 'moved', id: cands[0].id, from: cands[0].path, to: f.path });
    else out.push({ kind: 'seen', path: f.path, headwords: f.headwords });
  }
  if (!byKey.size) return out; // nothing vanished: nothing to repair
  // Repair: a note already logged as new, with no history of its own, while a vanished concept with the same
  // words has one: it was a rename seen too early. Fold the new identity into the old.
  const used = new Set(out.filter((a) => a.kind === 'moved').map((a) => (a as { id: string }).id));
  for (const f of found) {
    const owner = st.paths[f.path];
    if (!owner || !byKey.has(key(f.headwords)) || hasHistory(st, owner)) continue;
    const cands = (byKey.get(key(f.headwords)) ?? []).filter((c) => c.id !== owner && !used.has(c.id) && hasHistory(st, c.id));
    if (cands.length === 1 && Object.keys(f.headwords).length) { out.push({ kind: 'merged', id: owner, into: cands[0].id }); used.add(cands[0].id); }
  }
  return out;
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
    due = pos.state === 'review' ? addDays(r.day, Math.min(p.maxInterval, Math.max(1, Math.round(A.next_interval(s, p.retention))))) : pos.dueAt!.slice(0, 10);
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
  /** Due but beyond today's time, or held back as siblings. */
  waiting: number;
  /** Of those, the due cards of each language held back by the daily minutes alone: what *Keep going* brings. */
  over: Record<string, number>;
  /** Per language: the three counts, new concepts still allowed today, concepts not yet met, met, and what tomorrow brings as New. */
  perLanguage: Record<string, { due: number; new: number; learning: number; newLeft: number; unmet: number; met: number; newTomorrow: number }>;
  /**
   * Concepts to meet next, per language, in the order Learn offers them: from the ticked word sets, within New a day.
   * A word from the base language's list has no note yet: `word` says which, and concept and path are empty.
   */
  next: Record<string, { concept: string; path: string; word?: string }[]>;
}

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
 * Today's language work. Only languages ticked Learning now count. Meeting a concept makes its cards
 * New at once; the first rating starts the learning steps. `now` (local ISO) decides which learning cards are
 * due; `learnAhead` minutes lets one due soon come early. With `siblings`, a concept shows one card a day apart
 * from its learning repeats: a concept with a card already rated today shows no other new or due card.
 * The daily minutes limit due cards; those already answered today have used their part of it (`since`: only from then on).
 */
export function languageToday(st: LanguageState, known: readonly KnownConcept[], s: VocabSettings, today: string, memo?: ScheduleMemo,
  now = `${today}T23:59:59`, learnAhead = 20, own: OwnSource | null = null, since: LimitSince = {}): LanguageToday {
  const langs = studied(s).filter((l) => l.now && l.code);
  const live = new Set(langs.map((l) => l.code));
  const P = { vocab: fsrsParamsOf(s.fsrs?.vocab), sentence: fsrsParamsOf(s.fsrs?.sentence) };
  const K = { vocab: JSON.stringify(P.vocab), sentence: JSON.stringify(P.sentence) };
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
  const place = (q: Omit<QueueCard, 'bucket' | 'overdue'>) => {
    const sc = q.schedule;
    if (sc.state === 'new') fresh.push({ ...q, bucket: 'new', overdue: 0 });
    else if (sc.state === 'learning' || sc.state === 'relearning') {
      if (msOf(sc.dueAt!) <= horizon) learning.push({ ...q, bucket: 'learning', overdue: 0 });
      else if (sc.due <= today) later.push({ card: q.card, at: sc.dueAt! });
    } else if (daysBetween(sc.due, today) >= 0) due.push({ ...q, bucket: 'due', overdue: daysBetween(sc.due, today) });
  };
  const metToday: Record<string, number> = {};
  for (const k of known) {
    for (const code of Object.keys(k.concept.headwords)) {
      if (!live.has(code)) continue;
      const met = st.exposed[k.id]?.[code];
      if (!met) { perLanguage[code].unmet++; continue; }
      perLanguage[code].met++;
      if (met === today) metToday[code] = (metToday[code] ?? 0) + 1;
      for (const plan of k.cards.filter((c) => c.lang === code)) {
        const card = cardIdOf(k.id, code, plan.direction);
        const sched = memoSchedule(memo, card, met, st.reviews[card] ?? [], P.vocab, K.vocab);
        place({ card, kind: 'vocab', lang: code, concept: k.id, path: k.concept.path, plan, schedule: sched });
      }
    }
  }
  for (const sen of Object.values(st.sentences)) {
    if (!live.has(sen.lang)) continue;
    const sched = memoSchedule(memo, sen.card, day(sen.at), st.reviews[sen.card] ?? [], P.sentence, K.sentence);
    place({ card: sen.card, kind: 'sentence', lang: sen.lang, concept: null, path: null, sentence: sen, schedule: sched });
  }
  learning.sort((a, b) => (a.schedule.dueAt! < b.schedule.dueAt! ? -1 : a.schedule.dueAt! > b.schedule.dueAt! ? 1 : a.card < b.card ? -1 : 1));
  due.sort(dueOrder);
  fresh.sort((a, b) => (a.schedule.start < b.schedule.start ? -1 : a.schedule.start > b.schedule.start ? 1 : a.card < b.card ? -1 : 1));
  const { pool, cap } = dayLimits(s);
  const took = dueAnswered(st, today, pool, P, since);
  const over: Record<string, number> = {};
  const queue: QueueCard[] = [...learning];
  const taken = new Set<string>(learning.map((c) => c.concept).filter((c): c is string => c !== null));
  let waiting = 0;
  const held = new Map<string, string>(); // concept -> language: new cards held back today, one of which comes tomorrow
  for (const c of [...due, ...fresh]) {
    const sib = s.siblings && c.concept !== null && (taken.has(c.concept) || ratedToday.has(c.concept));
    if (sib || (c.bucket === 'due' && took[pool(c.lang)] >= cap[pool(c.lang)])) { waiting++; if (!sib) over[c.lang] = (over[c.lang] ?? 0) + 1; if (c.bucket === 'new' && c.concept) held.set(c.concept, c.lang); continue; }
    queue.push(c);
    if (c.bucket === 'due') took[pool(c.lang)]++;
    if (c.concept) taken.add(c.concept);
  }
  const counts = { new: 0, learning: 0, due: 0 };
  for (const c of queue) { counts[c.bucket]++; perLanguage[c.lang][c.bucket]++; }
  const next: LanguageToday['next'] = {};
  for (const l of langs) {
    if (pool(l.code) === 'own') {
      const n = nextOwn(st, known, s, today, metToday[l.code] ?? 0, own);
      next[l.code] = n.items;
      perLanguage[l.code].newLeft = n.left;
      perLanguage[l.code].unmet += n.unmetListed;
      perLanguage[l.code].newTomorrow = n.tomorrow + [...held.values()].filter((x) => x === l.code).length;
      continue;
    }
    perLanguage[l.code].newLeft = Math.max(0, s.newPerDay - (metToday[l.code] ?? 0));
    const sets = wordSetsOf(s, l.code);
    const open = known
      .filter((k) => k.concept.headwords[l.code] && !st.exposed[k.id]?.[l.code] && inWordSets(k.concept, sets, l.code))
      // Words you added yourself (no rank) first, then a frequency list's words, most frequent first.
      .sort((a, b) => (a.concept.rank?.[l.code] ?? 0) - (b.concept.rank?.[l.code] ?? 0) || (a.concept.path < b.concept.path ? -1 : 1));
    next[l.code] = open.slice(0, perLanguage[l.code].newLeft).map((k) => ({ concept: k.id, path: k.concept.path }));
    // For "Tomorrow: 10 new" once today is done. Words offered today but not learned are among these, so none is counted twice.
    perLanguage[l.code].newTomorrow = Math.min(Math.max(0, s.newPerDay), open.length) + [...held.values()].filter((x) => x === l.code).length;
  }
  later.sort((a, b) => (a.at < b.at ? -1 : 1));
  return { queue, due: queue, counts, later, waiting, over, perLanguage, next };
}

/** The base language has minutes of its own; the others share theirs. How many due cards each lets through a day. */
function dayLimits(s: VocabSettings): { pool: (code: string) => 'own' | 'others'; cap: { own: number; others: number } } {
  const capOf = (minutes: number) => Math.max(1, Math.floor((minutes * 60) / Math.max(1, s.secondsPerCard)));
  return { pool: (code) => (s.study?.on && code === s.base.code ? 'own' : 'others'), cap: { own: capOf(s.study?.minutes ?? 10), others: capOf(s.dailyMinutes) } };
}

/** When you last pressed *Keep going*, for the base language and for the others (local ISO). A press lasts for its day. */
export interface LimitSince { own?: string; others?: string }

/**
 * Due cards answered today, which have used up their part of the daily minutes. A card counts once, at its first answer
 * today, and only if it was due then: New cards and learning steps are not limited, so they take nothing either.
 */
function dueAnswered(st: LanguageState, today: string, pool: (code: string) => 'own' | 'others', P: { vocab: FsrsParams; sentence: FsrsParams }, since: LimitSince): { own: number; others: number } {
  const out = { own: 0, others: 0 };
  for (const [card, rs] of Object.entries(st.reviews)) {
    const first = rs.find((r) => r.day === today);
    if (!first) continue;
    const sen = st.sentences[card], id = sen ? null : parseCardId(card);
    const lang = sen?.lang ?? id?.lang;
    const start = sen ? day(sen.at) : id && st.exposed[id.concept]?.[id.lang];
    if (!lang || !start) continue;
    const from = since[pool(lang)];
    if (from && first.at && from.slice(0, 10) === today && Date.parse(first.at) <= Date.parse(from)) continue;
    const before = rs.filter((r) => r.day < today);
    if (before.length && scheduleCard(start, before, sen ? P.sentence : P.vocab).state === 'review') out[pool(lang)]++;
  }
  return out;
}

/** Due cards in the order they are given: longest due first, then fewest reviews (newer cards need the early repetitions), then by id. */
const dueOrder = (a: { card: string; schedule: CardSchedule }, b: { card: string; schedule: CardSchedule }): number =>
  (a.schedule.due < b.schedule.due ? -1 : a.schedule.due > b.schedule.due ? 1 : 0) || a.schedule.reviews - b.schedule.reviews || (a.card < b.card ? -1 : 1);

/**
 * Word and sentence cards that reach you on each of the next days, once today's queue is done: those falling due, and
 * those waiting behind the daily limit, dealt out by the rules of `languageToday`. Day 0 is left at 0: the caller uses
 * the queue itself, so the chart and the number above it cannot disagree. New words, and cards that come back after an
 * answer still to be given, are not guessed at.
 */
export function languageForecast(st: LanguageState, known: readonly KnownConcept[], s: VocabSettings, today: string, days = 7, memo?: ScheduleMemo, since: LimitSince = {}): number[] {
  const out = Array.from({ length: days }, () => 0);
  const live = new Set(studied(s).filter((l) => l.now && l.code).map((l) => l.code));
  const P = { vocab: fsrsParamsOf(s.fsrs?.vocab), sentence: fsrsParamsOf(s.fsrs?.sentence) };
  const K = { vocab: JSON.stringify(P.vocab), sentence: JSON.stringify(P.sentence) };
  const inToday = new Set(languageToday(st, known, s, today, memo, undefined, undefined, null, since).queue.map((q) => q.card));
  type Ahead = { card: string; lang: string; concept: string | null; schedule: CardSchedule };
  let pool: Ahead[] = [];
  const steps: Ahead[] = []; // learning steps: no limit applies to them
  const place = (c: Ahead) => {
    if (c.schedule.state === 'new' || inToday.has(c.card) || daysBetween(today, c.schedule.due) >= days) return;
    if (c.schedule.state === 'review') pool.push(c);
    else if (c.schedule.due > today) steps.push(c);
  };
  for (const k of known) for (const plan of k.cards) {
    const met = live.has(plan.lang) ? st.exposed[k.id]?.[plan.lang] : undefined;
    if (!met) continue;
    const card = cardIdOf(k.id, plan.lang, plan.direction);
    place({ card, lang: plan.lang, concept: k.id, schedule: memoSchedule(memo, card, met, st.reviews[card] ?? [], P.vocab, K.vocab) });
  }
  for (const sen of Object.values(st.sentences)) if (live.has(sen.lang)) {
    place({ card: sen.card, lang: sen.lang, concept: null, schedule: memoSchedule(memo, sen.card, day(sen.at), st.reviews[sen.card] ?? [], P.sentence, K.sentence) });
  }
  pool.sort(dueOrder);
  const limit = dayLimits(s);
  for (let i = 1; i < days; i++) {
    const now = addDays(today, i), took = { own: 0, others: 0 }, taken = new Set<string>(), rest: Ahead[] = [];
    for (const c of steps) if (c.schedule.due === now) { out[i]++; if (c.concept) taken.add(c.concept); }
    for (const c of pool) {
      const p = limit.pool(c.lang);
      if (c.schedule.due > now || took[p] >= limit.cap[p] || (s.siblings && c.concept !== null && taken.has(c.concept))) { rest.push(c); continue; }
      took[p]++; out[i]++;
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
  const P = { vocab: fsrsParamsOf(s.fsrs?.vocab), sentence: fsrsParamsOf(s.fsrs?.sentence) };
  const K = { vocab: JSON.stringify(P.vocab), sentence: JSON.stringify(P.sentence) };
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
          const sc = memoSchedule(memo, id, met, st.reviews[id] ?? [], P.vocab, K.vocab);
          return { card: id, direction: p.direction, due: sc.due, reviews: sc.reviews, lapses: sc.lapses, last: sc.last, state: sc.state };
        }) : [];
        return { code, met, ipa: sec?.ipa ?? null, audio: sec?.audio.length ?? 0, sentences: sec?.sentences.length ?? 0, cards,
          missing: (k.missing ?? []).filter((m) => m.lang === code).map((m) => `${m.direction}: ${m.reason}`),
          ...(k.basic?.includes(code) ? { basic: true } : {}) };
      }),
    };
  }).sort((a, b) => (a.english.toLowerCase() < b.english.toLowerCase() ? -1 : 1));
  const sentences = Object.values(st.sentences).map((x) => {
    const sc = memoSchedule(memo, x.card, day(x.at), st.reviews[x.card] ?? [], P.sentence, K.sentence);
    return { card: x.card, lang: x.lang, text: x.text, source: x.source, saved: day(x.at), due: sc.due, reviews: sc.reviews, lapses: sc.lapses, state: sc.state };
  }).sort((a, b) => (a.saved > b.saved ? -1 : 1));
  return { words, sentences };
}
