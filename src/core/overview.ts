/**
 * What the Canvases page says about each subject, for exactly the canvases that count: every number on
 * a page obeys the page's title. Pure: works on the engine's subject views and two questions about a path.
 */
import type { GroupView, SubjectView } from './engine.ts';

export interface ReadNext { kind: 'group' | 'subject'; subject: string; key: string; label: string; left: number; cids: string[] }

export interface SubjectSummary {
  id: string; label: string;
  /** Canvases that count here, how many of them are read (signed off, not changed since), and how many are cards in Learn. */
  total: number; read: number; inReview: number;
  /** Every canvas of the subject, whatever counts now. */
  all: number;
  /** Unread or changed canvases, in reading order: groups in order, then canvases in no group. */
  unread: string[];
  next: ReadNext | null;
}

const isUnread = (s: string) => s === 'draft' || s === 'changed';

/** Canvases of a group still to read, in its order. */
export function unreadIn(g: GroupView, include: (path: string) => boolean): string[] {
  return [...new Set(g.members.filter((m) => m.cid && m.path && include(m.path) && isUnread(m.state)).map((m) => m.cid!))];
}

/** One summary per subject. `include`: does this canvas count on the page; `inLearn`: is it a card in Learn. */
export function summarise(views: readonly SubjectView[], include: (path: string) => boolean, inLearn: (path: string) => boolean): SubjectSummary[] {
  return views.map((v) => {
    const seen = new Map<string, { cid: string | null; state: string }>();
    for (const g of v.groups) for (const m of g.members) if (m.path && include(m.path)) seen.set(m.path, m);
    for (const m of v.loose) if (include(m.path)) seen.set(m.path, m);
    const rows = [...seen];
    const open = v.groups.map((g) => ({ g, cids: unreadIn(g, include) })).filter((x) => x.cids.length);
    // The group closest to finished comes first; ties keep the subject's order.
    const near = [...open].sort((a, b) => a.cids.length - b.cids.length)[0];
    const loose = v.loose.filter((m) => m.cid && include(m.path) && isUnread(m.state)).map((m) => m.cid!);
    const unread = [...new Set([...open.flatMap((x) => x.cids), ...loose])];
    return {
      id: v.id, label: v.label, all: v.all, total: rows.length,
      read: rows.filter(([, m]) => !isUnread(m.state)).length,
      inReview: rows.filter(([p]) => inLearn(p)).length,
      unread,
      next: near ? { kind: 'group' as const, subject: v.id, key: near.g.parent, label: near.g.parent, left: near.cids.length, cids: near.cids }
        : loose.length ? { kind: 'subject' as const, subject: v.id, key: v.id, label: v.label, left: loose.length, cids: loose } : null,
    };
  }).filter((x) => x.total > 0);
}

/** Minutes each kind takes on each day, with the height each day's column gets (0 to 1 of the busiest). */
export function weekOf(canvases: readonly number[], words: readonly number[], facts: readonly number[] = []): { canvases: number; words: number; facts: number; total: number; height: number }[] {
  const totals = canvases.map((c, i) => c + (words[i] ?? 0) + (facts[i] ?? 0));
  const max = Math.max(...totals, 0);
  return totals.map((total, i) => ({ canvases: canvases[i], words: words[i] ?? 0, facts: facts[i] ?? 0, total, height: max > 0 ? total / max : 0 }));
}
