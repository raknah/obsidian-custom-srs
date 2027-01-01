/**
 * The order of a sentence session. A sentence is shown whole several times, over more than a day (`showings` in
 * language.ts); then it is asked from its English until it leaves the learning steps, coming back after so many others
 * rather than after so many minutes, so that the session never waits. What a rating does to the schedule is FSRS as everywhere (steps.ts). Pure.
 */
import type { CourseItem } from './course.ts';
import { SEEN_A_DAY, previewRatings, scheduleCard, showings, showingsToday, type CardSchedule, type Grade, type QueueCard, type ReviewRecord, type SentenceRecord } from './language.ts';
import { nextPosition, type FsrsParams, type Position } from './steps.ts';

/** The sentence with another word, by its key in the lexicon. `brings`: you have not met that word. */
export interface Swap { word: string; brings: boolean }
/** `swap`: the version this step is about, the sentence itself if there is none. `next`: the version if it is said and returns today (sentence-swaps.ts). */
interface Versions { swap?: string; next?: Swap }
/** `need`: how often it is shown in all. `first`: it is asked before you have seen it. */
export type Step = { kind: 'meet'; item: CourseItem; need?: number; first?: boolean } & Versions | { kind: 'ask'; card: string; schedule: CardSchedule } & Versions
  /** Shown whole again: so often today, and whether it is asked today after that. */
  | { kind: 'see'; card: string; show: number; then: boolean; schedule: CardSchedule } & Versions
  /** A sentence you know, with a new word in it: shown whole once, then asked. */
  | { kind: 'bring'; card: string; swap: string; schedule: CardSchedule };

/** A sentence just met, or failed, returns after this many others; the next time after more. DEFAULTs. */
const RETURN_FIRST = 3, RETURN_THEN = 8;
/** *Hard* on the first step: between the two, as Anki's Hard is the mean of the first two steps. DEFAULT. */
const RETURN_HARD = 5;
/** One new sentence after this many due ones, while there are any. DEFAULT. */
const DUE_PER_NEW = 2;

/**
 * What is being learned first (asked for the first time is part of it), then what is due and what is only shown again in
 * turn, so that saying from memory and listening take turns, with new sentences between; then the rest of the new.
 */
export function arrange(asks: readonly QueueCard[], fresh: readonly CourseItem[], first = 1, need: (x: CourseItem) => number = () => first): Step[] {
  const step = (q: QueueCard): Step => (q.show ? { kind: 'see', card: q.card, show: q.show, then: !!q.sentence && showings(q.sentence, first) <= q.show, schedule: q.schedule } : { kind: 'ask', card: q.card, schedule: q.schedule });
  const waits = (q: QueueCard) => q.bucket === 'due' || (q.bucket === 'new' && !!q.show);
  const out = asks.filter((q) => !waits(q)).map(step), rest = fresh.map((item): Step => ({ kind: 'meet', item, need: need(item) }));
  const due = asks.filter((q) => q.bucket === 'due'), again = asks.filter((q) => q.bucket === 'new' && q.show), turns: QueueCard[] = [];
  while (due.length || again.length) turns.push(...due.splice(0, 1), ...again.splice(0, 1));
  turns.forEach((q, i) => {
    out.push(step(q));
    if ((i + 1) % DUE_PER_NEW === 0 && rest.length) out.push(rest.shift()!);
  });
  return [...out, ...rest];
}

/** After how many others a sentence returns in this session, rated so; null once it has left the learning steps. */
export function returnAfter(s: CardSchedule, rated: Grade = 3): number | null {
  return s.state === 'review' ? null : s.state === 'new' || s.step === 0 ? (rated === 2 ? RETURN_HARD : RETURN_FIRST) : RETURN_THEN;
}

/** What each rating would do: `after` so many others it returns in this session (never more than there are), or in `minutes`. */
export function previewSentence(s: CardSchedule, now: string, params: Partial<FsrsParams>, reviews: readonly ReviewRecord[], others: number): Record<Grade, { after: number } | { minutes: number }> {
  const minutes = previewRatings(s, now, params, reviews), out = {} as ReturnType<typeof previewSentence>;
  for (const g of [1, 2, 3, 4] as Grade[]) {
    const after = returnAfter(scheduleCard(s.start, [...reviews, { event: 'preview', day: now.slice(0, 10), rating: g, at: now }], params), g);
    // After Again it is shown whole first, even if its steps were taken out in Settings.
    out[g] = after === null && g !== 1 ? { minutes: minutes[g] } : { after: Math.min(after ?? RETURN_FIRST, others) };
  }
  return out;
}

/** What follows a showing: shown again, asked, or nothing more today; and after how many others. */
export function afterShowing(s: SentenceRecord, first: number, today: string, schedule: CardSchedule): { step: Step; after: number } | null {
  const show = showingsToday(s, first, today), left = showings(s, first), after = (s.seenOn?.n ?? 1) <= 1 || s.owed ? RETURN_FIRST : RETURN_THEN;
  if (show) return { step: { kind: 'see', card: s.card, show, then: left <= show, schedule }, after };
  return left ? null : { step: { kind: 'ask', card: s.card, schedule }, after };
}

/**
 * What comes back after a step, given what would come back without versions: the same version until it was said well (`good`: Good or Easy),
 * then the next. A new word is shown before it is asked.
 */
export function whatFollows(s: Step, back: { step: Step; after: number } | null, good: boolean, schedule?: CardSchedule): { step: Step; after: number } | null {
  if (s.kind === 'bring') return { step: { kind: 'ask', card: s.card, schedule: schedule ?? s.schedule, swap: s.swap }, after: RETURN_FIRST };
  if (!back || back.step.kind === 'meet' || back.step.kind === 'bring') return back;
  const { step, after } = back;
  if (s.kind !== 'ask' || !good) return { step: { ...step, swap: s.swap, next: s.next }, after };
  if (!s.next) return { step: { ...step, swap: s.swap }, after };
  return { step: s.next.brings ? { kind: 'bring', card: s.card, swap: s.next.word, schedule: step.schedule } : { ...step, swap: s.next.word }, after };
}

/** Is it asked from its English? Otherwise it is shown whole. */
export const isAsked = (s: Step | undefined): boolean => s?.kind === 'ask' || (s?.kind === 'meet' && !!s.first);

/** The queue with `step` put back `after` steps from now, or at the end when there are fewer. */
export function putBack(queue: readonly Step[], i: number, step: Step, after: number): Step[] {
  const at = Math.min(i + 1 + after, queue.length);
  return [...queue.slice(0, at), step, ...queue.slice(at)];
}

/** How many times you will press on until the end, if every answer is Good. */
export function stepsLeft(queue: readonly Step[], i: number, p: FsrsParams): number {
  const goods = (from: Position): number => {
    let pos = from, n = 0;
    do { pos = nextPosition(pos, 'good', '2026-01-01T12:00:00', p).pos; n++; } while (pos.state !== 'review');
    return n;
  };
  // A new word that comes when the sentence returns is one more showing.
  const asked = (x: Versions, from: Position): number => { const n = goods(from); return n + (x.next?.brings && n > 1 ? 1 : 0); };
  const anew: Position = { state: 'new', step: 0, dueAt: null };
  return queue.slice(i).reduce((n, x) => n + (x.kind === 'meet' ? (x.first ? asked(x, anew) : Math.min(x.need ?? 1, SEEN_A_DAY) + ((x.need ?? 1) <= SEEN_A_DAY ? asked(x, anew) : 0)) : x.kind === 'see' ? x.show + (x.then ? asked(x, x.schedule) : 0) : x.kind === 'bring' ? 1 + goods(x.schedule) : asked(x, x.schedule)), 0);
}
