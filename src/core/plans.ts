/**
 * Study plans: a named selection of subjects and or tags, an optional deadline, and a
 * daily review budget. Plans live in the log (`plan.saved`, `plan.deleted`, `plan.set`), so every
 * device sees them and a replay knows which plan was active when.
 */
import { carriesTags } from './meta.ts';

export interface StudyPlan {
  id: string;
  name: string;
  /** Subject ids; empty = every subject. */
  subjects: string[];
  /** Tags a canvas must all carry; empty = no tag condition. */
  tags: string[];
  /** YYYY-MM-DD: the day the first pass should be finished (Today shows how many a day that needs). Null = none. */
  deadline: string | null;
  /** The deadline is an exam: intervals of canvases in the plan leave room for the set number of reviews before it.
   *  DEFAULT false (a break ending is not an exam). Without it, the global exam date applies. */
  examCap?: boolean;
  /** Daily review budget in minutes while this plan is active. */
  minutes: number;
  /** Also take canvases outside the current curriculum (earlier years). DEFAULT false. */
  earlier?: boolean;
  /** The curricula ticked when the plan was saved. Choosing the plan
   *  ticks them again. Absent in plans saved before 2026-12-22: the ticks stay as they are. */
  curricula?: string[];
  /** Whether canvases in no curriculum count, remembered with them. */
  noCurriculum?: boolean;
}

/** Whether something read from the log is a usable plan. */
export function validPlan(p: unknown): p is StudyPlan {
  const x = p as StudyPlan;
  return !!x && typeof x.id === 'string' && x.id !== '' && typeof x.name === 'string' && Array.isArray(x.subjects) && Array.isArray(x.tags)
    && (x.deadline === null || /^\d{4}-\d{2}-\d{2}$/.test(String(x.deadline))) && typeof x.minutes === 'number' && x.minutes > 0 && (x.examCap === undefined || typeof x.examCap === 'boolean')
    && (x.earlier === undefined || typeof x.earlier === 'boolean')
    && (x.curricula === undefined || (Array.isArray(x.curricula) && x.curricula.every((c) => typeof c === 'string')))
    && (x.noCurriculum === undefined || typeof x.noCurriculum === 'boolean');
}

/** Whether a canvas with these subjects and tags falls inside the plan. */
export function inPlan(plan: StudyPlan, subjects: readonly string[], tags: readonly string[]): boolean {
  if (plan.subjects.length && !subjects.some((s) => plan.subjects.includes(s))) return false;
  return carriesTags(tags, plan.tags);
}
