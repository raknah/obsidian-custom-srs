/**
 * The order of a sentence session. A sentence is met once, whole; then it is asked from its English until it
 * leaves the learning steps, coming back after so many others rather than after so many minutes, so that the session never
 * waits. What a rating does to the schedule is FSRS as everywhere (steps.ts). Pure.
 */
import type { CourseItem } from './course.ts';
import type { CardSchedule, QueueCard } from './language.ts';
import { nextPosition, type FsrsParams, type Position } from './steps.ts';

export type Step = { kind: 'meet'; item: CourseItem } | { kind: 'ask'; card: string; schedule: CardSchedule };

/** A sentence just met, or failed, returns after this many others; the next time after more. DEFAULTs. */
export const RETURN_FIRST = 3, RETURN_THEN = 8;
/** One new sentence after this many due ones, while there are any. DEFAULT. */
export const DUE_PER_NEW = 2;

/** What is being learned first (met but not yet rated is part of it), then due and new sentences mixed, then the rest of the new. */
export function arrange(asks: readonly QueueCard[], fresh: readonly CourseItem[]): Step[] {
  const step = (q: QueueCard): Step => ({ kind: 'ask', card: q.card, schedule: q.schedule });
  const out = asks.filter((q) => q.bucket !== 'due').map(step), rest = [...fresh];
  asks.filter((q) => q.bucket === 'due').forEach((q, i) => {
    out.push(step(q));
    if ((i + 1) % DUE_PER_NEW === 0 && rest.length) out.push({ kind: 'meet', item: rest.shift()! });
  });
  return [...out, ...rest.map((item): Step => ({ kind: 'meet', item }))];
}

/** After how many others a sentence returns in this session; null once it has left the learning steps. */
export function returnAfter(s: CardSchedule): number | null {
  return s.state === 'review' ? null : s.state === 'new' || s.step === 0 ? RETURN_FIRST : RETURN_THEN;
}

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
  return queue.slice(i).reduce((n, x) => n + (x.kind === 'meet' ? 1 + goods({ state: 'new', step: 0, dueAt: null }) : goods(x.schedule)), 0);
}
