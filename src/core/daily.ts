/**
 * Today's reviews under a cap in minutes: canvas sizes vary
 * widely, so a count of canvases says nothing
 * about the load. Pure.
 */
import { withoutUndone, type SrsEvent } from './log.ts';
import { addDays, type ItemSchedule } from './schedule.ts';

export interface DailySettings {
  /** Cap outside a Plan (DEFAULT 60). A Plan's daily SRS minutes replace it. */
  capMinutes: number;
  /** Seconds per node until enough reviews are measured (DEFAULT 5, a guess). */
  seedSecondsPerNode: number;
  /** Reviews needed before your measured pace replaces the seed (DEFAULT 20). */
  minMeasured: number;
}

export const DEFAULT_DAILY: Readonly<DailySettings> = Object.freeze({ capMinutes: 60, seedSecondsPerNode: 5, minMeasured: 20 });

export interface Pace { secondsPerNode: number; measured: number; source: 'seed' | 'measured' }

/** Your pace: the median of (time spent / nodes) over `review` events that log both. */
export function reviewPace(events: readonly SrsEvent[], s: DailySettings = DEFAULT_DAILY): Pace {
  const xs: number[] = [];
  for (const e of withoutUndone(events)) {
    if (e.type !== 'review') continue;
    const ms = e.data.ms, nodes = e.data.nodes;
    if (typeof ms === 'number' && typeof nodes === 'number' && ms > 0 && nodes > 0) xs.push(ms / 1000 / nodes);
  }
  if (xs.length < s.minMeasured) return { secondsPerNode: s.seedSecondsPerNode, measured: xs.length, source: 'seed' };
  xs.sort((a, b) => a - b);
  const m = xs.length >> 1;
  const median = xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2;
  return { secondsPerNode: median, measured: xs.length, source: 'measured' };
}

export interface DayItem { cid: string; due: string; minutes: number; daysOverdue: number }
export interface DayPlan { today: DayItem[]; carried: DayItem[]; minutes: number; capMinutes: number; pace: Pace }

/**
 * Due items (due on or before today), most overdue first (ties by cid, so the order is stable),
 * taken while they fit under the cap. The first item is always taken, so one large canvas cannot
 * block the queue. The rest carry to the next day in the same order. `used`: minutes of due items already reviewed
 * today, which count towards the cap.
 */
export function planDay(today: string, items: ReadonlyMap<string, ItemSchedule>, nodesOf: (cid: string) => number,
  pace: Pace, capMinutes: number, used = 0): DayPlan {
  const due: DayItem[] = [];
  for (const [cid, it] of items) {
    if (it.due > today) continue;
    const overdue = Math.round((Date.parse(today) - Date.parse(it.due)) / 86_400_000);
    due.push({ cid, due: it.due, minutes: (nodesOf(cid) * pace.secondsPerNode) / 60, daysOverdue: overdue });
  }
  due.sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0));
  const todayList: DayItem[] = [];
  let minutes = 0, i = 0;
  for (; i < due.length; i++) {
    if ((todayList.length > 0 || used > 0) && used + minutes + due[i].minutes > capMinutes) break;
    todayList.push(due[i]);
    minutes += due[i].minutes;
  }
  return { today: todayList, carried: due.slice(i), minutes, capMinutes, pace };
}

/** `planDay` for today and the days after it: what one day carries over joins what falls due on the next. */
export function planDays(today: string, days: number, items: ReadonlyMap<string, ItemSchedule>, nodesOf: (cid: string) => number,
  pace: Pace, capMinutes: number, used = 0): DayPlan[] {
  const left = new Map(items);
  return Array.from({ length: days }, (_, i) => {
    const p = planDay(addDays(today, i), left, nodesOf, pace, capMinutes, i ? 0 : used);
    for (const x of p.today) left.delete(x.cid);
    return p;
  });
}
