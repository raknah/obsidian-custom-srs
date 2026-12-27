/**
 * Learning a poem by heart: one sentence at a time, spaced by the same FSRS as sentences, in the order of the
 * poem. Only a poem you chose to learn is here; the others are read and never asked. Pure: no Obsidian, no clock.
 *
 * Three kinds of card, all read from the note:
 *   line    the sentence before -> this one
 *   quote   the moment for it (## When to say it) -> the words of the poem; asked once you know them
 *   say     what it means (## Today) -> what people say now; asked once you know the poem
 *
 * Identity is that of the facts (facts.ts), whose fold and whose following of edits are used as they are: a card is known
 * by its own words, so a note renamed, moved or copied, and other lines edited, change nothing; its own words corrected are
 * followed by `poem.moved`. The events are those of the facts with `poem.` before them, and unit kind 'poem'.
 * How a poem is cut into sentences decides which card is which: do not change `stepsOf` without carrying the history over.
 */
import type { SrsEvent } from './log.ts';
import type { NoteCard } from './notecards.ts';
import { followFacts, gather, replayFacts, type FactState } from './facts.ts';
import { scheduleCard, type Bucket, type CardSchedule, type ScheduleMemo } from './language.ts';
import { wordsOf, type Poem, type Stanzas } from './poems.ts';
import { daysBetween } from './schedule.ts';
import { sha1Hex } from './sha1.ts';
import { fsrsParamsOf, msOf, type FsrsParams } from './steps.ts';

// ---- the sentences ----------------------------------------------------------------------------------------

export interface PoemStep { lines: string[]; /** Its stanza, and its first line there. */ stanza: number; line: number }
/** More than this is too much to take in at once (DEFAULT). */
const LINES = 3, LETTERS = 110;
/** The end of a sentence or of a half of one: `;` asks in Greek and `·` is its semicolon. Quotes and brackets may close after it. */
const ENDS = /[.!?;:…·;·‧]["'”“»«’)\]–—\s]*$/u, PAUSES = /[,،–—-]["'”“»«’)\]\s]*$/u;

function cut(lines: string[]): string[][] {
  const n = lines.join(' ').length;
  if (lines.length < 2 || (lines.length <= LINES && n <= LETTERS)) return [lines];
  let best = 1, least = Infinity, before = 0;
  for (let i = 1; i < lines.length; i++) {
    before += lines[i - 1].length + 1;
    const cost = Math.abs(before / n - 0.5) + (PAUSES.test(lines[i - 1]) ? 0 : 0.25);
    if (cost < least - 1e-9) { least = cost; best = i; }
  }
  return [...cut(lines.slice(0, best)), ...cut(lines.slice(best))];
}
/** Whole lines, always: a sentence that ends inside a line takes the rest of it along. */
export function stepsOf(stanzas: Stanzas): PoemStep[] {
  const out: PoemStep[] = [];
  stanzas.forEach((s, stanza) => {
    let from = 0;
    s.forEach((l, i) => {
      if (!ENDS.test(l) && i < s.length - 1) return;
      let line = from;
      for (const lines of cut(s.slice(from, i + 1))) { out.push({ lines, stanza, line }); line += lines.length; }
      from = i + 1;
    });
  });
  return out;
}

/** A line with only the first letter of each word: what stands between words is as it is. */
export function gapsOf(line: string): ({ first: string; rest: number } | string)[] {
  return wordsOf(line).map((w) => { if (!w.word) return w.text; const m = /^.\p{M}*/u.exec(w.text)![0]; return { first: m, rest: [...w.text.slice(m.length).replace(/\p{M}/gu, '')].length }; });
}

// ---- the cards ---------------------------------------------------------------------------------------------

export type PoemKind = 'line' | 'quote' | 'say';
export interface PoemCard extends NoteCard { kind: PoemKind; /** Its sentence; of a quote the last it takes words from. */ step: number; cue: string }
export interface Lesson { path: string; title: string; cards: PoemCard[] }

const bare = (s: string) => (s.normalize('NFC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).join(' ');
/** Words of the poem and their moment. A verse may hold a colon itself: the longest beginning that is in the poem wins. */
function whenOf(item: string, all: string): { text: string; when: string } | null {
  const at = [...item.matchAll(/:\s+/gu)].map((m) => ({ text: item.slice(0, m.index).trim(), when: item.slice(m.index + m[0].length).trim() })).filter((x) => x.text && x.when);
  return at.filter((x) => ` ${all} `.includes(` ${bare(x.text)} `)).at(-1) ?? at[0] ?? null;
}

export function cardsOf(p: Poem): PoemCard[] {
  const steps = stepsOf(p.stanzas), said = steps.map((s) => bare(s.lines.join(' '))), all = said.join(' '), out: PoemCard[] = [], have = new Set<string>();
  const card = (kind: PoemKind, front: string, cue: string, step: number, line: number) => {
    const id = sha1Hex(`poem|${kind}|${p.lang}|${bare(front)}`).slice(0, 16), twin = out.find((c) => c.id === id);
    if (twin) { if (kind !== 'line' && !twin.cue.split(' / ').includes(cue)) twin.back = twin.cue = `${twin.cue} / ${cue}`; return; }
    have.add(id);
    // 'table' and its column: what facts.ts keeps apart when it looks for an edited card. The cue is evidence there.
    out.push({ id, template: 'table', column: kind, path: p.path, line, front, back: cue, tags: [], media: [], kind, step, cue });
  };
  steps.forEach((s, i) => card('line', s.lines.join('\n'), i ? steps[i - 1].lines.join('\n') : [p.title, p.author].filter(Boolean).join('\n'), i, i));
  for (const item of p.when) {
    const w = whenOf(item, all);
    if (!w) continue;
    const at = ` ${all} `.indexOf(` ${bare(w.text)} `), end = at < 0 ? all.length : at + bare(w.text).length;
    let sum = 0, step = said.findIndex((x) => (sum += x.length + 1) > end - 1);
    if (step < 0) step = steps.length - 1;
    card('quote', w.text, w.when, step, 1000 + out.length);
  }
  for (const t of p.today) if (t.means) card('say', t.text, t.means, steps.length - 1, 2000 + out.length);
  return out;
}

// ---- the log -----------------------------------------------------------------------------------------------

/** The fold of the facts over the events of poems. */
export function replayPoems(events: readonly SrsEvent[]): FactState {
  return replayFacts(events.filter((e) => e.type.startsWith('poem.')).map((e) => ({ ...e, type: `fact.${e.type.slice(5)}`, unit: e.unit && (e.unit.kind as string) === 'poem' ? { ...e.unit, kind: 'fact' } : e.unit }) as SrsEvent));
}
/** Sentences whose words were corrected, and what each has become. */
export function followPoems(st: FactState, lessons: readonly Lesson[], read: ReadonlySet<string>, exists: (path: string) => boolean = () => false): ReturnType<typeof followFacts> {
  return followFacts(st, gather(lessons.flatMap((l) => l.cards)), read, exists);
}

// ---- today -------------------------------------------------------------------------------------------------

export interface PoemSettings { /** New sentences a day, in all poems together; as many new quotes and phrases. DEFAULT 2. */ newPerDay: number; fsrs: Partial<FsrsParams> }
export interface PoemItem { id: string; card: PoemCard; lesson: Lesson; schedule: CardSchedule; bucket: Bucket }
export interface PoemsToday {
  /** In their steps and due now, then due, then new; the due ones in the order of the poem. */
  queue: PoemItem[];
  counts: { new: number; learning: number; due: number };
  later: { at: string }[];
  /** Poems you are learning. */
  learning: number;
  /** The day the next sentence falls due, when none waits now. */
  next: string | null;
  /** Sentences not met yet, beyond today's. */
  unmet: number;
}

const recordOf = (st: FactState, id: string) => st.facts[st.keys[id]] ?? null;
const learnt = (st: FactState, l: Lesson) => l.cards.some((c) => { const f = c.kind === 'line' && recordOf(st, c.id); return !!f && !!f.added && !f.aside; });
const begunAt = (st: FactState, l: Lesson) => l.cards.map((c) => recordOf(st, c.id)?.added ?? '~').sort()[0] ?? '~';

function itemsOf(st: FactState, l: Lesson, s: PoemSettings, memo?: ScheduleMemo): PoemItem[] {
  const p = fsrsParamsOf(s.fsrs), key0 = JSON.stringify(p);
  return l.cards.flatMap((card) => {
    const f = recordOf(st, card.id);
    if (f?.aside) return [];
    // A sentence corrected keeps the id of its old words: those words, come back as another sentence, have no history yet.
    const id = f?.id ?? (st.facts[card.id] ? `${card.id}-new` : card.id), start = (f?.added ?? '1970-01-01').slice(0, 10), rs = st.reviews[id] ?? [], key = `${start}|${rs.length}|${rs.at(-1)?.event ?? ''}|${key0}`, hit = memo?.get(id);
    const schedule = hit?.key === key ? hit.s : scheduleCard(start, rs, p);
    memo?.set(id, { key, s: schedule });
    return [{ id, card, lesson: l, schedule, bucket: schedule.state === 'new' ? 'new' as const : schedule.state === 'review' ? 'due' as const : 'learning' as const }];
  });
}

/** `only`: one poem. `extra`: new ones beyond the day's number, because you asked for more. */
export function poemsToday(st: FactState, lessons: readonly Lesson[], s: PoemSettings, today: string, at: string, learnAhead = 20, more: { only?: string | null; extra?: number } = {}, memo?: ScheduleMemo): PoemsToday {
  const mine = lessons.filter((l) => learnt(st, l)).map((l) => ({ l, at: begunAt(st, l) })).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.l.path < b.l.path ? -1 : 1)).map((x) => x.l);
  const horizon = msOf(at) + learnAhead * 60_000, learning: PoemItem[] = [], due: PoemItem[] = [], later: PoemsToday['later'] = [], seen = new Set<string>();
  const lines: PoemItem[][] = [], talk: PoemItem[][] = [], met = { line: 0, talk: 0 };
  let next: string | null = null;
  for (const l of mine) {
    const items = itemsOf(st, l, s, memo).filter((x) => !seen.has(x.id) && !!seen.add(x.id)), known = new Set(items.filter((x) => x.card.kind === 'line' && x.bucket === 'due').map((x) => x.card.step));
    const whole = items.every((x) => x.card.kind !== 'line' || x.bucket === 'due');
    for (const x of items) if (st.reviews[x.id]?.[0]?.day === today) met[x.card.kind === 'line' ? 'line' : 'talk']++;
    if (more.only && l.path !== more.only) continue;
    const fresh: PoemItem[] = [], ready: PoemItem[] = [];
    for (const x of items) {
      const sc = x.schedule;
      if (x.bucket === 'new') { if (x.card.kind === 'line') fresh.push(x); else if (x.card.kind === 'say' ? whole : known.has(x.card.step)) ready.push(x); }
      else if (x.bucket === 'learning') { if (msOf(sc.dueAt!) <= horizon) learning.push(x); else if (sc.due <= today) later.push({ at: sc.dueAt! }); }
      else if (daysBetween(sc.due, today) >= 0) due.push(x);
      else if (!next || sc.due < next) next = sc.due;
    }
    lines.push(fresh); talk.push(ready);
  }
  learning.sort((a, b) => msOf(a.schedule.dueAt!) - msOf(b.schedule.dueAt!));
  const take = (lists: PoemItem[][], n: number): PoemItem[] => { const out: PoemItem[] = []; for (let i = 0; out.length < n && lists.some((l) => i < l.length); i++) for (const l of lists) if (l[i] && out.length < n) out.push(l[i]); return out; };
  const extra = more.extra ?? 0, newLines = take(lines, Math.max(0, s.newPerDay - met.line) + extra), newTalk = take(talk, Math.max(0, s.newPerDay - met.talk) + (newLines.length ? 0 : extra));
  const queue = [...learning, ...due, ...newTalk, ...newLines], counts = { new: 0, learning: 0, due: 0 };
  for (const x of queue) counts[x.bucket]++;
  return { queue, counts, later: later.sort((a, b) => msOf(a.at) - msOf(b.at)), learning: mine.length, next, unmet: lines.reduce((k, l) => k + l.length, 0) - newLines.length };
}

/** Of a poem's sentences: all, met at least once, and known (out of their first steps). */
export function progressOf(st: FactState, l: Lesson, s: PoemSettings): { on: boolean; all: number; met: number; known: number } {
  const xs = itemsOf(st, { ...l, cards: l.cards.filter((c) => c.kind === 'line') }, s);
  return { on: learnt(st, l), all: l.cards.filter((c) => c.kind === 'line').length, met: xs.filter((x) => x.bucket !== 'new').length, known: xs.filter((x) => x.bucket === 'due').length };
}
