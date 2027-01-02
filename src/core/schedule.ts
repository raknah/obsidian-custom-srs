/**
 * Scheduling. Pure. The log holds ratings, times and change effects, never scheduler
 * state: `scheduleAll` folds the events into due dates, so a different algorithm can replay the
 * same history later and nothing is lost.
 *
 * Every number and rule below is a DEFAULT unless SPEC says SETTLED, and lives in SchedulerSettings.
 */
import { resolveAlias, withoutUndone, type SrsEvent } from './log.ts';
import type { ScheduleEffect } from './diff.ts';
import { fsrsModel, nextPosition, type CardState, type Position } from './steps.ts';

// ---- dates (local calendar days, 'YYYY-MM-DD', taken from the event's own local timestamp) -------

const dayOf = (ts: string): string => ts.slice(0, 10);
const toUtc = (day: string) => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10));
/** `day` moved by `n` calendar days. */
export function addDays(day: string, n: number): string {
  return new Date(toUtc(day) + n * 86_400_000).toISOString().slice(0, 10);
}
/** YYYY-MM-DD and on the calendar: 30 February would silently become 2 March. */
export function realDay(d: string): boolean { return /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(toUtc(d)) && addDays(d, 0) === d; }
/** Calendar days from `a` to `b`; negative when `b` is earlier. */
export const daysBetween = (a: string, b: string): number => Math.round((toUtc(b) - toUtc(a)) / 86_400_000);

/**
 * Newest first: by `day`, the latest first, those without one ('') last. Cards of one day keep the order they
 * came in, so a parent still stands before its parts and the same cards always give the same order.
 */
export function newestFirst<T>(items: readonly T[], day: (x: T) => string): T[] {
  return items.map((x) => ({ x, d: day(x) })).sort((a, b) => (a.d > b.d ? -1 : a.d < b.d ? 1 : 0)).map(({ x }) => x);
}

// ---- settings ---------------------------------------------------------------------------------

export type Rating = 'again' | 'hard' | 'good' | 'easy';

export interface SchedulerSettings {
  /** Expanding ladder in days (DEFAULT 1, 3, 7, 14, 30). Past the last rung each step doubles. */
  ladder: number[];
  /** 'four' (Again, Hard, Good, Easy) or 'two' (fail = Again, pass = Good). DEFAULT four. */
  buttons: 'four' | 'two';
  /** The exam the interval cap looks to. Null (DEFAULT) turns the cap off. */
  examDate: string | null;
  /** Intervals never stretch past the point where this many reviews still fit before the exam (DEFAULT 4). */
  reviewsBeforeExam: number;
  /** A queued canvas Claude changed is due this many days after the change (SETTLED "due at once", DEFAULT 0 = today). */
  claudeChangeDueDays: number;
  /** 'fsrs-6' or 'ladder'. Changing it replays the whole log with the other one. */
  algorithm: 'fsrs-6' | 'ladder';
  /** FSRS: the recall probability a canvas is due at (DEFAULT 0.9). */
  retention: number;
  /** FSRS: starting difficulty rises by `sizeWeight` per doubling of nodes above `sizeRef` (DEFAULT 8 nodes, 1.5; a heuristic). */
  sizeRef: number;
  sizeWeight: number;
  /** FSRS-6 weights (21); null = the published defaults. */
  weights: number[] | null;
  /** Learning steps in minutes for a New canvas. */
  learningSteps: number[];
  /** Relearning steps in minutes after Again on a graduated canvas (DEFAULT 10). */
  relearningSteps: number[];
  /** Longest interval in days (DEFAULT 36500). */
  maxInterval: number;
  /** New canvases a day; 0 = no limit (DEFAULT 0: signing off already sets the pace). */
  newPerDay: number;
  /** Cards never answered, canvases and facts: the latest day first. DEFAULT off: canvases as signed off, facts from each deck in turn. */
  newestFirst: boolean;
  /** A learning card due within this many minutes may be shown when nothing else is left (DEFAULT 20, Anki's). */
  learnAhead: number;
}

export const DEFAULT_SCHEDULER: Readonly<SchedulerSettings> = Object.freeze({
  ladder: [1, 3, 7, 14, 30],
  buttons: 'four',
  examDate: null,
  reviewsBeforeExam: 4,
  claudeChangeDueDays: 0,
  algorithm: 'fsrs-6',
  retention: 0.9,
  sizeRef: 8,
  sizeWeight: 1.5,
  weights: null,
  learningSteps: [10],
  relearningSteps: [10],
  maxInterval: 36500,
  newPerDay: 0,
  newestFirst: false,
  learnAhead: 20,
});

/** A rating from the log as one of the four, pass and fail included. Null for one the settings do not allow. */
export function normaliseRating(r: string, s: SchedulerSettings): Rating | null {
  const x = r.toLowerCase();
  if (x === 'pass') return 'good';
  if (x === 'fail') return 'again';
  if (s.buttons === 'two' && (x === 'hard' || x === 'easy')) return null;
  return x === 'again' || x === 'hard' || x === 'good' || x === 'easy' ? x : null;
}

// ---- the algorithm, behind an interface so another can replace it -------------------------------

export interface ItemSchedule {
  /** Rung on the ladder. Joining the queue is rung 0, so it is due after the first rung. */
  step: number;
  due: string;
  last_review: string | null;
  reviews: number;
  lapses: number;
  /** FSRS memory: stability (days until recall falls to 90 percent), difficulty (1 to 10), and the day it was last updated. */
  s?: number;
  d?: number;
  anchor?: string;
  /** FSRS per card: node id -> stability, difficulty, day last updated. When present, the canvas
   *  is due when the mean predicted recall of its cards falls to the target. */
  cards?: Record<string, CardMemory>;
  /** Anki-style state. Absent = 'review'. */
  state?: CardState;
  /** Current learning or relearning step. */
  ls?: number;
  /** A learning card's due time (local ISO); `due` is its day. */
  due_at?: string | null;
  /** Nodes on the canvas when it joined: sets the starting difficulty at the first rating. */
  n?: number;
  /** Day of the first rating (New cards a day counts these). */
  first?: string;
}

export interface CardMemory { s: number; d: number; a: string }

/** What a review says about single cards: the cards on the canvas then, and those you marked missed. */
export interface CardReview { ids: readonly string[]; missed: readonly string[] }

export interface Algorithm {
  readonly id: string;
  /** `size`: nodes on the canvas when it joined (the last sign-off). */
  join(day: string, s: SchedulerSettings, size: number): ItemSchedule;
  /** Predicted recall on `day`, if the algorithm models it (the mean over cards when it tracks cards). */
  recall?(item: ItemSchedule, day: string, s?: SchedulerSettings): number | null;
  /** Bring the tracked cards in line with the canvas: new ids start as learned on `day`, missing ids are dropped,
   *  `reset` ids (edited cards) start again. Returns the item with its due date recomputed. */
  syncCards?(item: ItemSchedule, ids: readonly string[], day: string, s: SchedulerSettings, size: number, reset?: readonly string[]): ItemSchedule;
  /** `at`: the rating's local time, for learning steps (DEFAULT noon of `day`). */
  rate(item: ItemSchedule, rating: Rating, day: string, s: SchedulerSettings, cards?: CardReview, at?: string): ItemSchedule;
  /** Weaken the item after a change; returns the new step (strength). */
  cut(item: ItemSchedule, share: number): ItemSchedule;
}

/** Interval in days for a rung: the ladder, then doubling past its end. */
export function rungDays(step: number, ladder: readonly number[]): number {
  const k = Math.max(0, step);
  return k < ladder.length ? ladder[k] : ladder[ladder.length - 1] * 2 ** (k - ladder.length + 1);
}

/**
 * The exam cap: the longest interval that still leaves room for `reviewsBeforeExam` reviews before
 * the exam. In the last days (fewer days left than reviews) no interval can keep that promise, and
 * the cap is one day.
 */
export function examCap(day: string, s: SchedulerSettings): number | null {
  if (!s.examDate) return null;
  const left = daysBetween(day, s.examDate);
  if (left <= 0) return null; // after the exam the cap no longer applies
  return Math.max(1, Math.floor(left / s.reviewsBeforeExam));
}

const ladderAlgorithm: Algorithm = {
  id: 'ladder-v1',
  join(day, s) {
    return { step: 0, due: addDays(day, rungDays(0, s.ladder)), last_review: null, reviews: 0, lapses: 0 };
  },
  rate(item, rating, day, s) {
    // Again: back to the first rung. Hard: same rung again. Good: next rung. Easy: two rungs.
    const step = rating === 'again' ? 0 : rating === 'hard' ? item.step : rating === 'good' ? item.step + 1 : item.step + 2;
    let days = rungDays(step, s.ladder);
    const cap = examCap(day, s);
    if (cap !== null) days = Math.min(days, cap);
    return {
      step, due: addDays(day, days), last_review: day, reviews: item.reviews + 1,
      lapses: item.lapses + (rating === 'again' ? 1 : 0),
    };
  },
  cut(item, share) {
    // Strength is the rung; a change of share x keeps (1 - x) of it, rounded (DEFAULT).
    if (item.step <= 0 || share <= 0) return item;
    return { ...item, step: Math.round(item.step * (1 - Math.min(share, 1))) };
  },
};

/**
 * FSRS-6 (ts-fsrs 6.0.1, MIT; weights from settings, short-term stability on, no fuzz, so replay is exact).
 * Since SPEC 16 a joined canvas is New: no memory until your first rating, then Anki's learning
 * steps; graduated canvases are due by day. Starting difficulty rises with canvas size, so big canvases
 * grow their intervals more slowly (heuristic, a setting). The default weights were fitted to fact cards.
 */
export function fsrsAlgorithm(fixed?: readonly number[]): Algorithm {
  const model = (s: SchedulerSettings) => fsrsModel(fixed ?? s.weights);
  const grade = { again: 1, hard: 2, good: 3, easy: 4 } as const;
  const clampD = (d: number) => Math.min(10, Math.max(1, d));
  const capped = (days: number, day: string, s: SchedulerSettings) => {
    const cap = examCap(day, s);
    return Math.max(1, Math.min(s.maxInterval || 36500, cap !== null ? Math.min(days, cap) : days));
  };
  const interval = (stab: number, day: string, s: SchedulerSettings) => capped(Math.round(model(s).next_interval(stab, s.retention)), day, s);
  const startD = (s: SchedulerSettings, size: number) =>
    clampD(model(s).next_state(null, 0, grade.good).difficulty + s.sizeWeight * Math.max(0, Math.log2(Math.max(1, size) / s.sizeRef)));
  const fresh = (day: string, s: SchedulerSettings, size: number): CardMemory => ({ s: model(s).next_state(null, 0, grade.good).stability, d: startD(s, size), a: day });
  /** Mean predicted recall `plus` days after `day`. Returns a function of `plus`: each card's age on `day` is
   *  worked out once, not on every step of the search below (that date arithmetic was most of the cost). */
  const recallCurve = (cards: Record<string, CardMemory>, day: string, s: SchedulerSettings) => {
    const a = model(s);
    const v = Object.values(cards).map((c) => ({ age: Math.max(0, daysBetween(c.a, day)), s: c.s }));
    return (plus: number) => v.reduce((m, c) => m + a.forgetting_curve(c.age + plus, c.s), 0) / v.length;
  };
  /** Days after `day` until the mean recall of the cards falls to the target, rounded to the nearest day as
   *  FSRS rounds a single interval, so a canvas whose cards are all alike gets the canvas-level interval. */
  const cardDays = (cards: Record<string, CardMemory>, day: string, s: SchedulerSettings) => {
    const r = recallCurve(cards, day, s);
    if (r(0) <= s.retention) return capped(1, day, s);
    let lo = 0, hi = 1;
    while (hi < 36500 && r(hi) > s.retention) { lo = hi; hi *= 2; }
    for (let k = 0; k < 40; k++) { const mid = (lo + hi) / 2; if (r(mid) > s.retention) lo = mid; else hi = mid; }
    return capped(Math.round(hi), day, s);
  };
  const graduated = (item: ItemSchedule) => (item.state ?? 'review') === 'review';
  const withDue = (item: ItemSchedule, day: string, s: SchedulerSettings): ItemSchedule =>
    graduated(item) && item.cards && Object.keys(item.cards).length ? { ...item, due: addDays(day, cardDays(item.cards, day, s)) } : item;
  return {
    id: 'fsrs-6',
    join(day, _s, size) {
      return { step: 0, due: day, last_review: null, reviews: 0, lapses: 0, state: 'new', ls: 0, due_at: null, n: size };
    },
    recall(item, day, s = DEFAULT_SCHEDULER) {
      if (item.state === 'new') return null;
      if (item.cards && Object.keys(item.cards).length) return recallCurve(item.cards, day, s)(0);
      if (item.s === undefined || item.anchor === undefined) return null;
      return model(s).forgetting_curve(Math.max(0, daysBetween(item.anchor, day)), item.s);
    },
    syncCards(item, ids, day, s, size, reset = []) {
      // A New canvas has no memory yet: its cards start at its first rating.
      if (item.state === 'new') return item;
      const cards: Record<string, CardMemory> = {};
      for (const id of ids) cards[id] = item.cards?.[id] && !reset.includes(id) ? item.cards[id] : fresh(day, s, size);
      return withDue({ ...item, cards }, day, s);
    },
    rate(item, rating, day, s, review, at = `${day}T12:00:00`) {
      const a = model(s);
      const prev = item.s !== undefined && item.d !== undefined ? { stability: item.s, difficulty: item.d } : null;
      const t = item.anchor ? Math.max(0, daysBetween(item.anchor, day)) : 0;
      const first = a.next_state(prev, t, grade[rating]);
      // The first rating starts the canvas harder the bigger it is (the size heuristic, a setting).
      const m = prev ? first : { ...first, difficulty: clampD(first.difficulty + startD(s, item.n ?? s.sizeRef) - a.next_state(null, 0, grade.good).difficulty) };
      const pos: Position = { state: item.state ?? 'review', step: item.ls ?? 0, dueAt: item.due_at ?? null };
      const { pos: np, lapse } = nextPosition(pos, rating, at, s);
      const learning = np.state !== 'review';
      const next: ItemSchedule = {
        step: item.step + (rating === 'again' ? 0 : 1),
        due: learning ? dayOf(np.dueAt!) : addDays(day, interval(m.stability, day, s)), last_review: day,
        reviews: item.reviews + 1, lapses: item.lapses + (lapse ? 1 : 0), s: m.stability, d: m.difficulty, anchor: day,
        state: np.state, ls: np.step, due_at: np.dueAt, ...(item.n !== undefined ? { n: item.n } : {}), first: item.first ?? day,
      };
      if (!item.cards && !review) return next;
      // Per card: a card you marked missed is rated Again; the rest take the canvas rating, except that Again with
      // misses marked means the misses were the failure, so the rest count as Hard (DEFAULT).
      const ids = review?.ids ?? Object.keys(item.cards ?? {});
      const missed = new Set(review?.missed ?? []);
      const rest: Rating = rating === 'again' && missed.size ? 'hard' : rating;
      const cards: Record<string, CardMemory> = {};
      const d0 = a.next_state(null, 0, grade.good).difficulty;
      for (const id of ids) {
        const c = item.cards?.[id];
        const g = grade[missed.has(id) ? 'again' : rest];
        const ms = c ? a.next_state({ stability: c.s, difficulty: c.d }, Math.max(0, daysBetween(c.a, day)), g) : a.next_state(null, 0, g);
        cards[id] = { s: ms.stability, d: c ? ms.difficulty : clampD(ms.difficulty + (startD(s, ids.length) - d0)), a: day };
      }
      return withDue({ ...next, cards }, day, s);
    },
    cut(item, share) {
      // Canvas level: an edit of share x keeps (1 - x) of the stability. Per card, edits reset the edited cards instead.
      if (item.s === undefined || share <= 0) return item;
      return { ...item, s: Math.max(0.1, item.s * (1 - Math.min(share, 1))) };
    },
  };
}

const FSRS = fsrsAlgorithm();
/** The algorithm in force. FSRS reads its weights from the settings passed to each call. */
export const algorithmFor = (s: Pick<SchedulerSettings, 'algorithm'>): Algorithm => (s.algorithm === 'ladder' ? ladderAlgorithm : FSRS);

// ---- folding the log ----------------------------------------------------------------------------

export interface ScheduleResult {
  items: Map<string, ItemSchedule>;
  /** Events the scheduler could not use (unknown rating, rating before joining): reported, not fatal. */
  problems: { event: string; problem: string }[];
  algorithm: string;
}

/**
 * Due dates for every queued canvas, from the merged log. `aliases` comes from replay (a cid created
 * twice for one path). Effects of changes:
 *  - your change applied (`change.detected` action apply, or a sign-off carrying `effect`): cut the
 *    strength, and bring the due date forward to `due_within_days` if that is sooner;
 *  - Claude's change to a queued canvas (action await-signoff, origin claude): cut, due at once;
 *  - an unstamped change held for sign-off (origin outside-unstamped): schedule unchanged;
 *  - neither a change nor a sign-off ever moves a due date later: only a rating does;
 *  - an effect with `keep_due` (a redesign into atomics, cards only removed): the cards follow the canvas, the due
 *    date stays, through the sign-off that accepts it, until the next rating.
 */
export function scheduleAll(all: readonly SrsEvent[], settings: Partial<SchedulerSettings> = {},
  aliases: Record<string, string> = {}, algo?: Algorithm): ScheduleResult {
  const events = withoutUndone(all);
  const s: SchedulerSettings = { ...DEFAULT_SCHEDULER, ...settings };
  const algorithm = algo ?? algorithmFor(s);
  const size = new Map<string, number>();
  /** Card ids per canvas from the last fingerprint seen (sign-off or applied change). */
  const cardIds = new Map<string, string[]>();
  const idsOf = (fp: unknown) => ((fp as { nodes?: { id: string; kind: string }[] } | undefined)?.nodes ?? [])
    .filter((n) => n.kind === 'text' || n.kind === 'file').map((n) => n.id);
  // A change of cards may bring the canvas back sooner, never later: only a rating postpones it. The day worked out
  // from the cards is tomorrow at the earliest, so an edit used to take a due canvas out of today.
  const sync = (cid: string, day: string, reset: readonly string[] = []) => {
    const it = items.get(cid);
    const ids = cardIds.get(cid);
    if (!it || !ids?.length || !algorithm.syncCards) return;
    const next = algorithm.syncCards(it, ids, day, s, size.get(cid) ?? s.sizeRef, reset);
    items.set(cid, { ...next, due: minDay(it.due, next.due) });
  };
  const items = new Map<string, ItemSchedule>();
  const excluded = new Set<string>();
  const problems: ScheduleResult['problems'] = [];
  const resolve = (cid: string) => resolveAlias(aliases, cid);
  // Cuts already applied for a change still awaiting sign-off. A later write is diffed against the
  // same sign-off, so its cut includes the earlier one: apply only the increase.
  const heldCut = new Map<string, number>();
  /** Due dates held by `keep_due`, and the due date before the first change that still awaits sign-off. */
  const kept = new Set<string>();
  const heldDue = new Map<string, string>();
  const setDue = (cid: string, due: string | undefined) => { const it = items.get(cid); if (it && due !== undefined) items.set(cid, { ...it, due }); };
  /** Node ids regenerated by a script or a paste: each card keeps its memory under its new id. */
  const renameCards = (cid: string, map: unknown) => {
    const it = items.get(cid);
    if (!it?.cards || !map || typeof map !== 'object') return;
    const cards = { ...it.cards };
    for (const [from, to] of Object.entries(map as Record<string, unknown>)) {
      if (typeof to !== 'string' || !cards[from] || cards[to]) continue;
      cards[to] = cards[from];
      delete cards[from];
    }
    items.set(cid, { ...it, cards });
  };
  const applyEffect = (cid: string, effect: ScheduleEffect | undefined, day: string, dueNow: boolean, held = false) => {
    const it = items.get(cid);
    if (!it) return;
    let share = effect?.strength_cut ?? 0;
    if (held) {
      const before = heldCut.get(cid) ?? 0;
      heldCut.set(cid, Math.max(before, share));
      share = before >= 1 ? 0 : Math.max(0, (share - before) / (1 - before));
    }
    let next = effect ? algorithm.cut(it, share) : it;
    let due = next.due;
    if (dueNow) due = addDays(day, s.claudeChangeDueDays);
    else if (effect && effect.due_within_days !== null) due = minDay(due, addDays(day, effect.due_within_days));
    next = { ...next, due: minDay(next.due, due) };
    items.set(cid, next);
  };

  for (const e of events) {
    if (e.unit?.kind !== 'canvas') continue;
    const cid = resolve(e.unit.id);
    const day = dayOf(e.ts);
    switch (e.type) {
      case 'queue.join':
        if (!items.has(cid)) { items.set(cid, algorithm.join(day, s, size.get(cid) ?? s.sizeRef)); sync(cid, day); }
        break;
      case 'canvas.excluded': excluded.add(cid); break;
      case 'canvas.included': excluded.delete(cid); break;
      case 'review': {
        const it = items.get(cid);
        const r = normaliseRating(String(e.data.rating), s);
        if (!it) { problems.push({ event: e.id, problem: 'review of a canvas that is not queued' }); break; }
        if (!r) { problems.push({ event: e.id, problem: `rating ${JSON.stringify(e.data.rating)} not understood` }); break; }
        // A review made under a study plan carries that plan's deadline (null = none), which replaces the global one.
        const ids = Array.isArray(e.data.card_ids) ? (e.data.card_ids as string[]) : null;
        if (ids) cardIds.set(cid, ids);
        renameCards(cid, e.data.cards_renamed);
        const cards: CardReview | undefined = ids ? { ids, missed: Array.isArray(e.data.missed) ? (e.data.missed as string[]) : [] } : undefined;
        items.set(cid, algorithm.rate(items.get(cid)!, r, day, 'deadline' in e.data ? { ...s, examDate: (e.data.deadline as string | null) ?? null } : s, cards, e.ts));
        heldCut.delete(cid); heldDue.delete(cid); kept.delete(cid);
        break;
      }
      case 'change.detected': {
        const action = e.data.action, origin = e.data.origin;
        const effect = e.data.effect as ScheduleEffect | undefined;
        // Per card (step 13): the cards you or Claude edited start again; the canvas-level cut below stays for canvases without cards.
        const held = action === 'await-signoff' && origin === 'claude';
        const before = items.get(cid)?.due;
        if (held && before !== undefined && !heldDue.has(cid)) heldDue.set(cid, before);
        if (action === 'apply' || held) {
          renameCards(cid, e.data.cards_renamed);
          if (e.data.fingerprint) cardIds.set(cid, idsOf(e.data.fingerprint));
          sync(cid, day, Array.isArray(e.data.cards_reset) ? (e.data.cards_reset as string[]) : []);
        }
        if (effect?.keep_due && (action === 'apply' || held)) {
          // A change awaiting sign-off is compared with what you signed, so it answers for the earlier ones too.
          setDue(cid, held ? heldDue.get(cid) : before);
          kept.add(cid);
          break;
        }
        if (action === 'apply' || held) kept.delete(cid);
        if (action === 'apply') applyEffect(cid, effect, day, false);
        else if (held) applyEffect(cid, effect, day, true, true);
        break;
      }
      case 'signoff':
        { const n = (e.data.fingerprint as { nodes?: unknown[] } | undefined)?.nodes?.length; if (n) size.set(cid, n); }
        if (e.data.fingerprint) {
          const effect = e.data.effect as ScheduleEffect | undefined;
          const hold = kept.has(cid) || effect?.keep_due ? items.get(cid)?.due : undefined;
          renameCards(cid, e.data.cards_renamed);
          cardIds.set(cid, idsOf(e.data.fingerprint));
          sync(cid, day);
          setDue(cid, hold);
        }
        heldDue.delete(cid); kept.delete(cid);
        // A sign-off after a held change carries the effect of the diff you have now accepted.
        if (e.data.effect && !e.data.with_review && !(e.data.effect as ScheduleEffect).keep_due) applyEffect(cid, e.data.effect as ScheduleEffect, day, false, true);
        heldCut.delete(cid);
        break;
    }
  }
  for (const cid of excluded) items.delete(cid);
  return { items, problems, algorithm: algorithm.id };
}

const minDay = (a: string, b: string) => (a <= b ? a : b);
