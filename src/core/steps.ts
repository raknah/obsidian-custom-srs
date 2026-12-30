/**
 * Anki-style card states and learning steps, shared by every card type.
 * Pure: no Obsidian, no clock. Times are the log's local ISO strings.
 *
 * A card is New until its first rating. Then, as in Anki v3:
 *  - Again: back to the first step.
 *  - Hard: repeat the step (on the first step, the mean of the first two, or 1.5 times a single step, at most a day more).
 *  - Good: the next step; after the last one the card graduates.
 *  - Easy: graduates at once.
 * Again on a graduated card is a lapse: it goes into the relearning steps (or straight back to days if there are none).
 */
import { FSRS6Algorithm, FSRS6_DEFAULT_WEIGHTS, FSRS6_MODEL_BOUNDS } from 'ts-fsrs/models/fsrs-6';

export type CardState = 'new' | 'learning' | 'review' | 'relearning';
export type StepRating = 'again' | 'hard' | 'good' | 'easy';

/** FSRS settings for one card type. */
export interface FsrsParams {
  /** 21 FSRS-6 weights; null = the published defaults. */
  weights: number[] | null;
  /** Recall probability a card is due at. */
  retention: number;
  /** Learning steps in minutes (Anki writes them 1m 10m 1h 1d). */
  learningSteps: number[];
  /** Relearning steps in minutes, after Again on a graduated card. */
  relearningSteps: number[];
  /** Longest interval in days. */
  maxInterval: number;
}

/** Forgotten so often after it was learned, a card needs something to hold on to; again after as many more. The drill *Often missed* takes the same number. DEFAULT. */
export const OFTEN = 3;
/** The card is back after such a miss: its answer says so, until it is learned again. */
export const keepsSlipping = (s: { state: string; lapses: number }): boolean => s.state === 'relearning' && s.lapses > 0 && s.lapses % OFTEN === 0;

/** Anki's defaults for short cards (vocabulary, sentences, facts): steps 1m 10m, relearning 10m. */
export const DEFAULT_SHORT_CARD: Readonly<FsrsParams> = Object.freeze({ weights: null, retention: 0.9, learningSteps: [1, 10], relearningSteps: [10], maxInterval: 36500 });

/** Saved params over the defaults, each field checked, so a damaged or partial data.json still gives a working scheduler. */
export function fsrsParamsOf(saved: Partial<FsrsParams> | undefined, base: Readonly<FsrsParams> = DEFAULT_SHORT_CARD): FsrsParams {
  const x = saved ?? {};
  const steps = (v: unknown, d: readonly number[]) => (Array.isArray(v) && v.every((n) => typeof n === 'number' && n > 0) ? [...v as number[]] : [...d]);
  return {
    weights: usableWeights(x.weights) ?? (base.weights ? [...base.weights] : null),
    retention: typeof x.retention === 'number' && x.retention > 0.5 && x.retention < 1 ? x.retention : base.retention,
    learningSteps: steps(x.learningSteps, base.learningSteps),
    relearningSteps: steps(x.relearningSteps, base.relearningSteps),
    maxInterval: typeof x.maxInterval === 'number' && x.maxInterval >= 1 ? Math.round(x.maxInterval) : base.maxInterval,
  };
}

export const DEFAULT_WEIGHTS: readonly number[] = FSRS6_DEFAULT_WEIGHTS;

/** 21 finite weights that FSRS-6 accepts, or null: a value from a damaged or hand-edited file never reaches the scheduler. */
function usableWeights(w: unknown): number[] | null {
  if (!Array.isArray(w) || w.length !== 21 || !w.every((x) => typeof x === 'number' && Number.isFinite(x))) return null;
  return weightProblem(w) ? null : [...w as number[]];
}

/**
 * FSRS-6's own range for each weight, copied from ts-fsrs 6.0.1 (CLAMP_PARAMETERS with short-term on). ts-fsrs clamps
 * a value outside it without a word; here it is refused. tests/guards.test.ts checks this copy against ts-fsrs.
 */
export const WEIGHT_BOUNDS: readonly (readonly [number, number])[] = [
  [0.001, 100], [0.001, 100], [0.001, 100], [0.001, 100], [1, 10], [0.001, 4], [0.001, 4], [0.001, 0.75], [0, 4.5], [0, 0.8], [0.001, 3.5],
  [0.001, 5], [0.001, 0.25], [0.001, 0.9], [0, 4], [0, 1], [1, 6], [0, 2], [0, 2], [0.01, 0.8], [0.1, 0.8],
];

/** Why these 21 weights cannot be used, or null. Weights are counted from w0, as in FSRS papers and Anki. */
export function weightProblem(w: readonly number[]): string | null {
  for (let i = 0; i < w.length; i++) {
    const [lo, hi] = WEIGHT_BOUNDS[i] ?? [-Infinity, Infinity];
    if (w[i] < lo || w[i] > hi) return `w${i} = ${w[i]} is outside FSRS-6's range ${lo} to ${hi}.`;
  }
  return null;
}

/** Where a card sits after a rating, apart from its memory. */
export interface Position {
  state: CardState;
  /** Index of the current learning or relearning step. */
  step: number;
  /** When a learning card is next due (local ISO); null when graduated (due by day). */
  dueAt: string | null;
}

/** The step after a rating in a list of steps; 'graduate' when the card leaves the steps. */
function stepAfter(steps: readonly number[], current: number, rating: StepRating): { step: number; minutes: number } | 'graduate' {
  if (!steps.length) return 'graduate';
  const cur = Math.min(Math.max(0, current), steps.length - 1);
  switch (rating) {
    case 'again': return { step: 0, minutes: steps[0] };
    case 'hard': {
      if (cur > 0) return { step: cur, minutes: steps[cur] };
      const m = steps.length > 1 ? (steps[0] + steps[1]) / 2 : Math.min(steps[0] * 1.5, steps[0] + 1440);
      return { step: 0, minutes: Math.round(m) };
    }
    case 'good': return cur + 1 >= steps.length ? 'graduate' : { step: cur + 1, minutes: steps[cur + 1] };
    case 'easy': return 'graduate';
  }
}

/**
 * The next position after `rating` at time `at`. A New card counts as being on the first learning step
 * (so Good moves it to the second step, as in Anki). `lapse` is true when a graduated card was failed.
 */
export function nextPosition(prev: Position, rating: StepRating, at: string, p: Pick<FsrsParams, 'learningSteps' | 'relearningSteps'>):
  { pos: Position; lapse: boolean } {
  if (prev.state === 'review') {
    if (rating !== 'again') return { pos: { state: 'review', step: 0, dueAt: null }, lapse: false };
    if (!p.relearningSteps.length) return { pos: { state: 'review', step: 0, dueAt: null }, lapse: true };
    return { pos: { state: 'relearning', step: 0, dueAt: addMinutes(at, p.relearningSteps[0]) }, lapse: true };
  }
  const steps = prev.state === 'relearning' ? p.relearningSteps : p.learningSteps;
  const r = stepAfter(steps, prev.state === 'new' ? 0 : prev.step, rating);
  if (r === 'graduate') return { pos: { state: 'review', step: 0, dueAt: null }, lapse: false };
  return { pos: { state: prev.state === 'relearning' ? 'relearning' : 'learning', step: r.step, dueAt: addMinutes(at, r.minutes) }, lapse: false };
}

/** A card never rated. */
export const NEW_POSITION: Readonly<Position> = Object.freeze({ state: 'new', step: 0, dueAt: null });

/** `at` plus `minutes`, keeping its UTC offset, so the day of the result is the local day. */
function addMinutes(at: string, minutes: number): string {
  const m = /^(\d{4}-\d\d-\d\d)T(\d\d):(\d\d)(?::(\d\d))?(?:\.\d+)?(Z|[+-]\d\d:\d\d)?$/u.exec(at);
  if (!m) throw new Error(`not a timestamp: ${at}`);
  // Arithmetic on the local wall time: the offset is kept as written (a DST change mid-step is off by an hour at most).
  const local = Date.UTC(+m[1].slice(0, 4), +m[1].slice(5, 7) - 1, +m[1].slice(8, 10), +m[2], +m[3], +(m[4] ?? 0)) + Math.round(minutes * 60_000);
  const d = new Date(local);
  const p = (n: number) => String(n).padStart(2, '0');
  const zone = !m[5] ? '' : m[5] === 'Z' ? 'Z' : m[5];
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}${zone}`;
}

/**
 * The queue with the card whose step has ended brought to `i`, the one waiting longest first, as Anki does: a card
 * answered *Again* comes back after its minute and not behind everything else. What lies before `i` stays (Undo counts on it).
 */
export function stepOver<T>(queue: readonly T[], i: number, dueAt: (x: T) => string | null, now: number): T[] {
  let at = -1, first = Infinity;
  for (let j = i; j < queue.length; j++) {
    const due = dueAt(queue[j]), t = due === null ? NaN : msOf(due);
    if (t <= now && t < first) { at = j; first = t; }
  }
  return at <= i ? [...queue] : [...queue.slice(0, i), queue[at], ...queue.slice(i, at), ...queue.slice(at + 1)];
}

/** Milliseconds since the epoch for a local ISO time. */
export function msOf(at: string): number { return Date.parse(at); }

/** "1m 10m 1h 1d" -> minutes. Bare numbers are minutes. Null when a part is not understood. */
export function parseSteps(text: string): number[] | null {
  const out: number[] = [];
  for (const part of text.trim().split(/[\s,]+/u).filter(Boolean)) {
    const m = /^(\d+(?:\.\d+)?)([smhd]?)$/u.exec(part.toLowerCase());
    if (!m) return null;
    const n = Number(m[1]);
    const mins = m[2] === 's' ? n / 60 : m[2] === 'h' ? n * 60 : m[2] === 'd' ? n * 1440 : n;
    if (!(mins > 0)) return null;
    out.push(Math.round(mins * 100) / 100);
  }
  return out;
}

/** Minutes -> "1m 10m 1h 1d". */
export function formatSteps(steps: readonly number[]): string { return steps.map(formatMinutes).join(' '); }

function formatMinutes(mins: number): string {
  if (mins >= 1440 && mins % 1440 === 0) return `${mins / 1440}d`;
  if (mins >= 60 && mins % 60 === 0) return `${mins / 60}h`;
  if (mins < 1) return `${Math.round(mins * 60)}s`;
  return `${Math.round(mins * 100) / 100}m`;
}

/** A label for a gap on a rating button: "10m", "1h", "3d", "2mo", "1.4y". */
export function gapLabel(minutes: number): string {
  if (minutes < 60) return `${Math.max(1, Math.round(minutes))}m`;
  if (minutes < 1440) return `${Math.round(minutes / 60)}h`;
  const days = Math.round(minutes / 1440);
  if (days < 30) return `${days}d`;
  if (days < 365) return `${Math.round(days / 30)}mo`;
  return `${Math.round((days / 365) * 10) / 10}y`;
}

/** Weights typed in settings: 21 numbers separated by commas or spaces. Returns an error message when not. */
export function parseWeights(text: string): number[] | string {
  const t = text.trim();
  if (!t) return 'Empty: use Reset to go back to the defaults.';
  const xs = t.split(/[\s,]+/u).filter(Boolean).map(Number);
  if (xs.some((x) => !Number.isFinite(x))) return 'Only numbers, separated by commas or spaces.';
  if (xs.length !== 21) return `FSRS-6 needs 21 weights; this has ${xs.length}.`;
  const why = weightProblem(xs);
  if (why) return why;
  try { new FSRS6Algorithm(xs, true, FSRS6_MODEL_BOUNDS); } catch (e) { return String((e as Error).message ?? e); }
  return xs;
}

const models = new Map<string, FSRS6Algorithm>();
/** The FSRS-6 model for these weights, with same-day (short-term) stability on. Cached. */
export function fsrsModel(weights: readonly number[] | null): FSRS6Algorithm {
  const w = weights && weights.length === 21 ? weights : DEFAULT_WEIGHTS;
  const key = w.join(',');
  let m = models.get(key);
  if (!m) { m = new FSRS6Algorithm([...w], true, FSRS6_MODEL_BOUNDS); models.set(key, m); }
  return m;
}
