/**
 * Facts: scheduling the flashcards written in notes. What the notes say is read by notecards.ts; everything
 * here is folded from the one append-only log, and nothing is ever written into a note.
 * Pure: no Obsidian, no file system, no clock.
 *
 * Events:
 *   fact.added    {cards: [{id, front, path, back, part?}]}          you added them: from here they are asked
 *   fact.aside    {cards: [{…, note?}], reason}                      not to be asked: basic, check (the answer may be wrong) or your
 *   fact.returned {cards: [fact]}                                    set aside before, asked again
 *   fact.review   {card: fact, rating, ms, predicted}
 *   fact.moved    {to: {id, front, path, back, part?}, how}          unit = the fact: its question was reworded
 *   fact.undone   {events}
 *   flag          {color}                                            unit kind 'fact'
 *
 * Identity. A card in a note is known by its question (notecards.ts, `cardId`), so moving or renaming a note, copying a
 * line, reordering lines and correcting an answer change nothing. A fact is the history: it keeps the id its question
 * had when it was added, and `key` says which question it has now. A question edited is followed by `followFacts`: the
 * fact whose question is gone takes the new one when that is plainly the same card, and is never guessed between two.
 * A fact with no question left in the notes is not asked; its history waits until the question is back.
 */
import type { SrsEvent } from './log.ts';
import type { CardTemplate, NoteCard } from './notecards.ts';
import { FLAGS } from './replay.ts';
import { daysBetween, newestFirst } from './schedule.ts';
import { levSimilarity } from './similarity.ts';
import { sha1Hex } from './sha1.ts';
import { fsrsParamsOf, msOf, type FsrsParams } from './steps.ts';
import { scheduleCard, type Bucket, type CardSchedule, type Grade, type ReviewRecord, type ScheduleMemo } from './language.ts';

export type AsideReason = 'basic' | 'check' | 'mine';
/** What the log keeps of a card, to know it again when its question is edited. */
export interface FactCard { id: string; front: string; path: string; back: string; part?: string }
export interface FactRecord {
  id: string;
  /** The card id of its question now. */
  key: string;
  front: string; path: string; back: string; part?: string;
  /** Local time it was added; null for one set aside before it was ever added. */
  added: string | null;
  aside: { reason: AsideReason; at: string; note?: string } | null;
}
export interface FactState {
  facts: Record<string, FactRecord>;
  /** Card id of a question -> its fact. */
  keys: Record<string, string>;
  reviews: Record<string, ReviewRecord[]>;
  flags: Record<string, string>;
}

const TYPES = new Set(['fact.added', 'fact.aside', 'fact.returned', 'fact.review', 'fact.moved', 'fact.undone', 'flag']);
/** Longest question kept in the log: enough to recognise it by. */
const KEEP = 300;
const plain = (s: string) => s.replace(/[*_=`~]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const answerHash = (s: string) => sha1Hex(plain(s)).slice(0, 12);

/** Which part of its place in the note a card asks for: a table's column, or the words a cloze card hides. */
function partOf(c: NoteCard): string | undefined {
  if (c.template === 'table') return c.column ?? '';
  if (c.template !== 'cloze') return undefined;
  const [before, after = ''] = c.front.split('[…]');
  return plain(c.back.slice(before.length, c.back.length - after.length));
}
export function factCard(c: NoteCard): FactCard {
  const part = partOf(c);
  return { id: c.id, front: c.front.slice(0, KEEP), path: c.path, back: answerHash(c.back), ...(part === undefined ? {} : { part }) };
}

// ---- the fold ----------------------------------------------------------------------------------------------------------

const emptyFacts = (): FactState => ({ facts: {}, keys: {}, reviews: {}, flags: {} });

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
function cardOf(x: unknown): (FactCard & { note?: string }) | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>, id = str(o.id), front = str(o.front), path = str(o.path);
  if (!id || front === null || path === null) return null;
  const part = str(o.part), note = str(o.note);
  return { id, front, path, back: str(o.back) ?? '', ...(part === null ? {} : { part }), ...(note ? { note } : {}) };
}

export function replayFacts(events: readonly SrsEvent[]): FactState {
  const st = emptyFacts(), undone = new Set<string>();
  for (const e of events) if (e.type === 'fact.undone' && Array.isArray(e.data.events)) for (const id of e.data.events) if (typeof id === 'string') undone.add(id);
  for (const e of events) if (!undone.has(e.id)) apply(st, e);
  return st;
}

/** Events appended after those in `st`, which it changes. False, and `st` untouched, when one is an undo: fold again. */
export function extendFacts(st: FactState, added: readonly SrsEvent[]): boolean {
  if (added.some((e) => e.type === 'fact.undone')) return false;
  for (const e of added) apply(st, e);
  return true;
}

/** The fact this card's question belongs to; a new record if it belongs to none. */
function recordOf(st: FactState, c: FactCard): FactRecord {
  const have = st.facts[st.keys[c.id]];
  if (have) return have;
  // The id may be taken by a fact that has since been reworded: this is another question, with a history of its own.
  let id = c.id;
  for (let n = 2; st.facts[id]; n++) id = `${c.id}-${n}`;
  const { id: key, ...rest } = c;
  st.keys[key] = id;
  return (st.facts[id] = { id, key, ...rest, added: null, aside: null });
}

function apply(st: FactState, e: SrsEvent): void {
  if (!TYPES.has(e.type)) return;
  const cards = Array.isArray(e.data?.cards) ? (e.data.cards as unknown[]) : [];
  switch (e.type) {
    case 'fact.added':
      for (const c of cards.map(cardOf)) if (c) { const { note: _, ...card } = c, f = recordOf(st, card); f.added ??= e.ts; f.aside = null; }
      return;
    case 'fact.aside': {
      const r = str(e.data.reason), reason: AsideReason = r === 'basic' || r === 'check' ? r : 'mine';
      for (const c of cards.map(cardOf)) if (c) { const { note, ...card } = c; recordOf(st, card).aside = { reason, at: e.ts, ...(note ? { note } : {}) }; }
      return;
    }
    case 'fact.returned':
      for (const id of cards) { const f = typeof id === 'string' ? st.facts[id] : undefined; if (f) { f.aside = null; f.added ??= e.ts; } }
      return;
    case 'fact.review': {
      const id = str(e.data.card), r = Number(e.data.rating);
      if (!id || ![1, 2, 3, 4].includes(r)) return;
      (st.reviews[id] ??= []).push({ event: e.id, day: e.ts.slice(0, 10), rating: r as Grade, at: e.ts });
      return;
    }
    case 'fact.moved': {
      const f = e.unit?.kind === 'fact' ? st.facts[e.unit.id] : undefined, to = cardOf(e.data.to);
      if (!f || !to) return;
      const there = st.facts[st.keys[to.id]];
      if (there && there !== f) {
        if (st.reviews[there.id]?.length) return; // that question has a history of its own
        delete st.facts[there.id];
      }
      if (st.keys[f.key] === f.id) delete st.keys[f.key];
      const { id: key, note: _, ...rest } = to;
      delete f.part;
      Object.assign(f, { key, ...rest });
      st.keys[key] = f.id;
      return;
    }
    case 'flag': {
      if (e.unit?.kind !== 'fact') return;
      const color = str(e.data.color);
      if (color && FLAGS.includes(color)) st.flags[e.unit.id] = color; else delete st.flags[e.unit.id];
      return;
    }
  }
}

// ---- edited questions --------------------------------------------------------------------------------------------------

/** A question reworded in its own note, and one reworded in a note that was also moved (DEFAULTs). */
const SAME_NOTE = 0.6, ELSEWHERE = 0.85;
/** How much better than the next best a match must be (DEFAULT). */
const CLEARLY = 0.1;
const base = (p: string) => p.slice(p.lastIndexOf('/') + 1);
/** One line to another form of one line is the same card; a table's row or a cloze is not. */
const familyOf = (t: CardTemplate): string => (t === 'inline' || t === 'reversed' || t === 'multiline' ? 'line' : t);

/** What the notes hold now: every card once, with each place it stands and the earliest date of its notes. */
export interface FactCards { byId: Map<string, NoteCard>; places: Map<string, { path: string; line: number }[]> }
export function gather(cards: readonly NoteCard[]): FactCards {
  const byId = new Map<string, NoteCard>(), places: FactCards['places'] = new Map();
  for (const c of [...cards].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line))) {
    const l = places.get(c.id);
    if (l) {
      l.push({ path: c.path, line: c.line });
      const was = byId.get(c.id)!;
      if (c.created && !(was.created && was.created <= c.created)) byId.set(c.id, { ...was, created: c.created });
    } else { byId.set(c.id, c); places.set(c.id, [{ path: c.path, line: c.line }]); }
  }
  return { byId, places };
}

/** How surely a new card is this fact reworded; 0 when it is not. */
function likeness(f: FactRecord, c: NoteCard, k: FactCard): number {
  if ((f.part ?? null) !== (k.part ?? null)) return 0;
  const near = c.path === f.path || base(c.path) === base(f.path);
  const a = plain(f.front), b = plain(k.front);
  const words = 1 - Math.abs(a.length - b.length) / Math.max(a.length, b.length, 1) < (near ? 0.2 : 0.5) ? 0 : levSimilarity(a, b);
  // The answer untouched is strong evidence, but one answer can serve two questions: the wording must still agree a little.
  if (f.back && f.back === k.back && words >= (near ? 0.3 : SAME_NOTE)) return 1 + words;
  return words >= (near ? SAME_NOTE : ELSEWHERE) ? words : 0;
}

/**
 * Facts whose question is gone, and the new question each has become. `read`: the notes read; `exists`: whether a note is
 * there at all, so that a note left out by the settings or not yet synced is not taken for one whose question was edited.
 */
export function followFacts(st: FactState, now: FactCards, read: ReadonlySet<string>, exists: (path: string) => boolean = () => false): { fact: string; to: FactCard }[] {
  const lost = lostFacts(st, now).filter((f) => read.has(f.path) || !exists(f.path));
  if (!lost.length) return [];
  const fresh = [...now.byId.values()].filter((c) => !st.keys[c.id]).map((c) => ({ c, k: factCard(c), family: familyOf(c.template) }));
  const pairs: { f: FactRecord; k: FactCard; score: number }[] = [];
  for (const f of lost) for (const x of fresh) {
    // A record does not say its template; only a part (column, hidden words) or none, which is what matters here.
    if ((x.family === 'line' || x.family === 'heading') !== (f.part === undefined)) continue;
    const score = likeness(f, x.c, x.k);
    if (score) pairs.push({ f, k: x.k, score });
  }
  // The best for both, and clearly so. Rounds: once a sure pair is settled, what is left may become sure.
  const out: { fact: string; to: FactCard }[] = [];
  let open = pairs;
  for (;;) {
    const sure = open.filter((x) => open.every((y) => y === x || (y.f !== x.f && y.k !== x.k) || y.score <= x.score - CLEARLY));
    if (!sure.length) return out;
    for (const x of sure) out.push({ fact: x.f.id, to: x.k });
    const done = new Set(sure.map((x) => x.f)), taken = new Set(sure.map((x) => x.k));
    open = open.filter((x) => !done.has(x.f) && !taken.has(x.k));
  }
}

/** Facts with no question left in the notes. */
export const lostFacts = (st: FactState, now: FactCards): FactRecord[] => Object.values(st.facts).filter((f) => !now.byId.has(f.key));

// ---- decks -------------------------------------------------------------------------------------------------------------

export interface FactSettings {
  /** New facts a day. DEFAULT 10. */
  newPerDay: number;
  /** Due facts beyond these minutes wait for the next day. DEFAULT 15. */
  dailyMinutes: number;
  /** DEFAULT 10 s, an estimate. */
  secondsPerCard: number;
  /** What a deck is: the note's top folder or its first tag. DEFAULT 'auto': folders, unless one folder holds more than half of the cards. */
  decks: 'auto' | 'folders' | 'tags';
  /** Decks not studied now. */
  off: string[];
  /** Cards not yet seen are added by themselves. DEFAULT off: you add them. */
  auto: boolean;
  /** New facts: the latest first, by the day you added them, then by the date of their note. DEFAULT off: from each deck in turn. */
  newestFirst: boolean;
  fsrs: Partial<FsrsParams>;
}
export const DEFAULT_FACTS: Readonly<FactSettings> = Object.freeze({ newPerDay: 10, dailyMinutes: 15, secondsPerCard: 10, decks: 'auto', off: [], auto: false, newestFirst: false, fsrs: {} });

/** Saved settings over the defaults, each checked. */
export function factSettingsOf(saved: unknown): FactSettings {
  const x = (saved && typeof saved === 'object' ? saved : {}) as Partial<Record<keyof FactSettings, unknown>>;
  const num = (v: unknown, d: number, min: number) => (typeof v === 'number' && Number.isFinite(v) && v >= min ? v : d);
  return {
    newPerDay: Math.floor(num(x.newPerDay, DEFAULT_FACTS.newPerDay, 0)), dailyMinutes: num(x.dailyMinutes, DEFAULT_FACTS.dailyMinutes, 1), secondsPerCard: num(x.secondsPerCard, DEFAULT_FACTS.secondsPerCard, 1),
    decks: x.decks === 'folders' || x.decks === 'tags' ? x.decks : 'auto', off: Array.isArray(x.off) ? x.off.filter((o): o is string => typeof o === 'string') : [], auto: x.auto === true, newestFirst: x.newestFirst === true,
    fsrs: x.fsrs && typeof x.fsrs === 'object' ? x.fsrs : {},
  };
}

const folderOf = (path: string) => (path.includes('/') ? path.slice(0, path.indexOf('/')) : '');
export function decksBy(cards: Iterable<NoteCard>, s: Pick<FactSettings, 'decks'>): 'folders' | 'tags' {
  if (s.decks !== 'auto') return s.decks;
  const n = new Map<string, number>();
  let all = 0, tagged = 0;
  for (const c of cards) { all++; if (c.tags.length) tagged++; const f = folderOf(c.path); n.set(f, (n.get(f) ?? 0) + 1); }
  return Math.max(0, ...n.values()) > all / 2 && tagged > all / 2 ? 'tags' : 'folders';
}
/** A card's deck; '' when its note is in no folder, or has no tag. */
export const deckOf = (c: NoteCard, by: 'folders' | 'tags'): string => (by === 'folders' ? folderOf(c.path) : c.tags[0] ?? '');

// ---- today -------------------------------------------------------------------------------------------------------------

export interface FactItem { fact: string; card: NoteCard; deck: string; schedule: CardSchedule; bucket: Bucket; overdue: number }
export interface FactDeck { id: string; cards: number; new: number; learning: number; due: number; /** Day its next card falls due, when none waits now. */ next: string | null }
export interface FactsToday {
  /** Learning cards due now (or within the learn-ahead), then due, then new. */
  queue: FactItem[];
  counts: { new: number; learning: number; due: number };
  /** Learning cards due later today. */
  later: { fact: string; at: string }[];
  /** Due cards held back by the daily minutes alone. */
  over: number;
  newTomorrow: number;
  /** Added cards never answered, today's included. */
  unmet: number;
  decks: FactDeck[];
}

const siblingOf = (c: NoteCard) => (c.template === 'reversed' || c.template === 'cloze' ? `${c.path}#${c.line}` : null);

function schedules(st: FactState, now: FactCards, s: FactSettings, memo?: ScheduleMemo): FactItem[] {
  const by = decksBy(now.byId.values(), s), p = fsrsParamsOf(s.fsrs), pkey = JSON.stringify(p);
  const out: FactItem[] = [];
  for (const card of now.byId.values()) {
    const f = st.facts[st.keys[card.id]];
    if (!f?.added || f.aside) continue;
    const start = f.added.slice(0, 10), rs = st.reviews[f.id] ?? [], key = `${start}|${rs.length}|${rs.at(-1)?.event ?? ''}|${pkey}`;
    const hit = memo?.get(f.id), sc = hit?.key === key ? hit.s : scheduleCard(start, rs, p);
    if (hit?.key !== key) memo?.set(f.id, { key, s: sc });
    out.push({ fact: f.id, card, deck: deckOf(card, by), schedule: sc, bucket: sc.state === 'new' ? 'new' : sc.state === 'review' ? 'due' : 'learning', overdue: 0 });
  }
  return out;
}

const capOf = (s: FactSettings) => Math.max(1, Math.floor((s.dailyMinutes * 60) / s.secondsPerCard));

/** Due cards answered today (not the first answers of new ones, not repeats of their steps); after `since` only, once you pressed Keep going. */
function dueAnswered(st: FactState, today: string, s: FactSettings, since: string | null): number {
  const p = fsrsParamsOf(s.fsrs), from = since?.slice(0, 10) === today ? msOf(since) : -Infinity;
  let n = 0;
  for (const rs of Object.values(st.reviews)) {
    const k = rs.findIndex((r) => r.day === today);
    if (k > 0 && msOf(rs[k].at ?? `${today}T00:00:00`) >= from && scheduleCard(rs[0].day, rs.slice(0, k), p).state === 'review') n++;
  }
  return n;
}

/** One card of each deck in turn, so that ten new ones are not all from the first deck. */
function inTurn(items: FactItem[]): FactItem[] {
  const by = new Map<string, FactItem[]>();
  for (const x of items) { const l = by.get(x.deck); if (l) l.push(x); else by.set(x.deck, [x]); }
  const lists = [...by.values()], out: FactItem[] = [];
  for (let i = 0; out.length < items.length; i++) for (const l of lists) if (l[i]) out.push(l[i]);
  return out;
}

/** The day you added it, then the day its note was made. A note later than that, as when the question was moved there since, says nothing. */
function addedThenMade(st: FactState, x: FactItem): string {
  const added = st.facts[x.fact]?.added?.slice(0, 10) ?? '', made = x.card.created;
  return `${added} ${made && made <= added ? made : ''}`;
}

/** Today's facts. `also` narrows to one deck; `since`: when Keep going was pressed. */
export function factsToday(st: FactState, now: FactCards, s: FactSettings, today: string, at = `${today}T23:59:59`, learnAhead = 20,
  memo?: ScheduleMemo, since: string | null = null, only: string | null = null): FactsToday {
  const off = new Set(s.off), horizon = msOf(at) + learnAhead * 60_000;
  const all = schedules(st, now, s, memo);
  const live = all.filter((x) => (only === null ? !off.has(x.deck) : x.deck === only));
  const learning: FactItem[] = [], due: FactItem[] = [], fresh: FactItem[] = [], later: FactsToday['later'] = [];
  const seen = new Set<string>(); // both directions of a line, or two gaps of one: a day apart
  for (const x of live) if (st.reviews[x.fact]?.some((r) => r.day === today)) { const k = siblingOf(x.card); if (k) seen.add(k); }
  for (const x of live) {
    const sc = x.schedule;
    if (x.bucket === 'new') fresh.push(x);
    else if (x.bucket === 'learning') { if (msOf(sc.dueAt!) <= horizon) learning.push(x); else if (sc.due <= today) later.push({ fact: x.fact, at: sc.dueAt! }); }
    else if (sc.due <= today) due.push({ ...x, overdue: daysBetween(sc.due, today) });
  }
  const order = (a: FactItem, b: FactItem) => (a.fact < b.fact ? -1 : 1);
  learning.sort((a, b) => msOf(a.schedule.dueAt!) - msOf(b.schedule.dueAt!) || order(a, b));
  due.sort((a, b) => b.overdue - a.overdue || order(a, b));
  const begun = Object.values(st.reviews).filter((rs) => rs[0]?.day === today).length;
  const left = Math.max(0, s.newPerDay - begun);
  let room = capOf(s) - dueAnswered(st, today, s, since), over = 0;
  const queue = [...learning];
  for (const x of learning) { const k = siblingOf(x.card); if (k) seen.add(k); }
  const free = (x: FactItem) => { const k = siblingOf(x.card); if (k && seen.has(k)) return false; if (k) seen.add(k); return true; };
  for (const x of due) { if (room <= 0) { over++; continue; } if (!free(x)) continue; queue.push(x); room--; }
  let taken = 0;
  const inOrder = s.newestFirst ? newestFirst(inTurn(fresh), (x) => addedThenMade(st, x)) : inTurn(fresh);
  for (const x of inOrder) { if (taken >= left) break; if (free(x)) { queue.push(x); taken++; } }
  const counts = { new: 0, learning: 0, due: 0 };
  for (const x of queue) counts[x.bucket]++;
  const decks = new Map<string, FactDeck>();
  for (const x of all) {
    const d = decks.get(x.deck) ?? { id: x.deck, cards: 0, new: 0, learning: 0, due: 0, next: null };
    d.cards++;
    if (x.bucket === 'due' && x.schedule.due > today && (!d.next || x.schedule.due < d.next)) d.next = x.schedule.due;
    decks.set(x.deck, d);
  }
  for (const x of queue) decks.get(x.deck)![x.bucket]++;
  return { queue, counts, later: later.sort((a, b) => msOf(a.at) - msOf(b.at)), over, newTomorrow: Math.min(s.newPerDay, fresh.length - taken), unmet: fresh.length,
    decks: [...decks.values()].sort((a, b) => b.cards - a.cards || (a.id < b.id ? -1 : 1)) };
}

/** Due cards on each of the next days, as the daily minutes let them through; day 0 is today. New cards and repeats are not in it. */
export function factsForecast(st: FactState, now: FactCards, s: FactSettings, today: string, days: number, memo?: ScheduleMemo): number[] {
  const off = new Set(s.off), out = new Array<number>(days).fill(0), cap = capOf(s);
  for (const x of schedules(st, now, s, memo)) {
    if (off.has(x.deck) || x.bucket === 'new') continue;
    const i = Math.max(0, daysBetween(today, x.schedule.due));
    if (i < days) out[i]++;
  }
  for (let i = 0; i < days; i++) { const rest = Math.max(0, out[i] - cap); out[i] -= rest; if (i + 1 < days) out[i + 1] += rest; }
  return out;
}

/** Where a card stands, for lists. */
export type Standing = 'found' | 'aside' | 'new' | 'learning' | 'due' | 'later';
export function standing(st: FactState, card: NoteCard, s: FactSettings, today: string, memo?: ScheduleMemo): { is: Standing; fact: FactRecord | null; schedule: CardSchedule | null } {
  const f = st.facts[st.keys[card.id]] ?? null;
  if (f?.aside) return { is: 'aside', fact: f, schedule: null };
  if (!f?.added) return { is: 'found', fact: f, schedule: null };
  const [x] = schedules({ ...st, keys: { [card.id]: f.id } }, { byId: new Map([[card.id, card]]), places: new Map() }, s, memo);
  const sc = x.schedule;
  return { is: x.bucket === 'due' && sc.due > today ? 'later' : x.bucket, fact: f, schedule: sc };
}

// ---- a proposal --------------------------------------------------------------------------------------------------------

/** Cards somebody went through for you and would leave out, in `facts-suggested.json` beside the log. Only your press logs it. */
export interface FactSuggestion { id: string; reason: AsideReason; note?: string }
export function suggestionsOf(text: string): FactSuggestion[] {
  let x: unknown;
  try { x = JSON.parse(text); } catch { return []; }
  const list = (x as { aside?: unknown } | null)?.aside;
  return !Array.isArray(list) ? [] : list.flatMap((y): FactSuggestion[] => {
    const o = (y ?? {}) as Record<string, unknown>, id = str(o.id), note = str(o.note);
    return id ? [{ id, reason: o.reason === 'check' || o.reason === 'basic' ? o.reason : 'mine', ...(note ? { note } : {}) }] : [];
  });
}


// ---- a card as one line of plain text ---------------------------------------------------------------

const GREEK = Object.fromEntries('alpha α beta β gamma γ delta δ epsilon ε varepsilon ε zeta ζ eta η theta θ iota ι kappa κ lambda λ mu μ nu ν xi ξ pi π rho ρ sigma σ tau τ phi φ varphi φ chi χ psi ψ omega ω Gamma Γ Delta Δ Theta Θ Lambda Λ Xi Ξ Pi Π Sigma Σ Phi Φ Psi Ψ Omega Ω infty ∞ cdot · times × approx ≈ propto ∝ to → mapsto ↦ rightarrow → leq ≤ geq ≥ le ≤ ge ≥ neq ≠ in ∈ subseteq ⊆ sum Σ prod Π int ∫ partial ∂ nabla ∇ mid | pm ± langle ⟨ rangle ⟩ lVert ‖ rVert ‖ dots … ldots … top ᵀ sim ~'
  .split(' ').flatMap((x, i, a) => (i % 2 ? [] : [[x, a[i + 1]]]))) as Record<string, string>;
const small = (s: string, from: string, to: string) => ([...s].every((c) => from.includes(c)) ? [...s].map((c) => [...to][[...from].indexOf(c)]).join('') : null);

/** Maths for a list, where nothing is typeset: `$\lambda_h$` reads λₕ. A reading aid, not a translation. */
function plainMath(tex: string): string {
  let s = tex.replace(/\\(?:left|right|displaystyle|quad|qquad|limits|[,;!: ])/g, ' ');
  for (let i = 0; i < 4; i++) s = s.replace(/\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}/g, '$1/$2').replace(/\\sqrt\{([^{}]*)\}/g, '√($1)').replace(/\\(?:text|math\w+|operatorname|hat|bar|vec|dot|tilde)\s*\{([^{}]*)\}/g, '$1');
  return s.replace(/\\([A-Za-z]+)/g, (_, w: string) => GREEK[w] ?? w)
    .replace(/_(?:\{([^{}]*)\}|(\S))/gu, (_, a?: string, b?: string) => small(a ?? b!, '0123456789+-=aehijklmnoprstuvx', '₀₁₂₃₄₅₆₇₈₉₊₋₌ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓ') ?? `_${a ?? b}`)
    .replace(/\^(?:\{([^{}]*)\}|(\S))/gu, (_, a?: string, b?: string) => small(a ?? b!, '0123456789+-=niᵀ', '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼ⁿⁱᵀ') ?? `^${a ?? b}`)
    .replace(/[{}\\]/g, '').replace(/\s+/g, ' ').trim();
}

/** Question or answer as one plain line, for a row that has no room for maths, bold or pictures. */
export function oneLine(s: string): string {
  return s.replace(/!\[\[[^\]]*\]\]/g, 'picture').replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/\$\$?([^$\s](?:[^$]*[^$\s])?)\$\$?(?!\d)/g, (_, t: string) => plainMath(t)).replace(/\*\*|==|`/g, '').replace(/\s+/g, ' ').trim();
}
