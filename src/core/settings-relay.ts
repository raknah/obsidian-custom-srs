/**
 * Settings changed on a phone. data.json is one file for all devices, and iCloud keeps the copy written
 * last: two devices writing it is a conflict. So a phone beside a computer never writes it. What you change there is
 * logged in the phone's own log as `settings.changed`, holds on the phone at once, and the computer writes it into
 * data.json when the log arrives. `synced` in data.json says up to which key each device's changes were taken.
 */
import { changesBetween, isObject, withChanges, type Change, type Json } from './settings-merge.ts';
import type { SrsEvent } from './log.ts';
export { changesBetween };

/** Kept in the phone's own storage: what is only its own, and what it has told but not yet seen in data.json. */
export interface Kept { here: Change[]; passed: { key: string; changes: Change[] }[] }

/** Only this device's: the language on screen, an unfinished drill, its microphone, what it found in the notes. */
const HERE = [['panel', 'lang'], ['drill'], ['vocab', 'mic'], ['listUsed']];
/** Never from a phone: where the log is, and the bookkeeping. */
const NEVER = [['folder'], ['logSeen'], ['newLog'], ['synced']];
const under = (path: readonly string[], at: readonly string[]): boolean => at.every((k, i) => path[i] === k);

export function keptFrom(x: unknown): Kept {
  const o = isObject(x) ? x : {}, change = (c: unknown): c is Change => isObject(c) && Array.isArray(c.path) && c.path.length > 0 && c.path.every((k) => typeof k === 'string');
  return {
    here: Array.isArray(o.here) ? o.here.filter(change) : [],
    passed: Array.isArray(o.passed) ? o.passed.filter((p): p is Kept['passed'][number] => isObject(p) && typeof p.key === 'string' && Array.isArray(p.changes) && p.changes.every(change)) : [],
  };
}

/** The changes of one save: `here` joined to what is kept, `pass` to be told to the computer under `key`. */
export function keep(kept: Kept, changes: readonly Change[], key: () => string): Kept {
  const mine = changes.filter((c) => HERE.some((h) => under(c.path, h)));
  // Something above these was changed as a whole: the parts are told apart.
  const pass = changes.filter((c) => !mine.includes(c) && !NEVER.some((n) => under(c.path, n)));
  const here = [...kept.here.filter((k) => !mine.some((c) => under(k.path, c.path))), ...mine.map(({ path, now }) => ({ path, now }))];
  return { here, passed: pass.length ? [...kept.passed, { key: key(), changes: pass }] : kept.passed };
}

const upTo = (data: Json, dev: string): string => { const s = isObject(data.synced) ? data.synced[dev] : undefined; return typeof s === 'string' ? s : ''; };

/** What the computer has taken over need not be kept. */
export function trimmed(kept: Kept, data: Json, dev: string): Kept { const k = upTo(data, dev); return { ...kept, passed: kept.passed.filter((p) => p.key > k) }; }

/** data.json as this phone has it: with its own changes on top. */
export function withKept(data: Json, kept: Kept, dev: string): Json {
  let out = data;
  for (const p of trimmed(kept, data, dev).passed) out = withChanges(out, p.changes);
  return withChanges(out, kept.here, true);
}

/**
 * On the computer: the settings with what other devices changed since, or null when there is nothing. A setting changed
 * on both sides meanwhile stays as it is here (DEFAULT).
 */
export function takeChanges(data: Json, events: readonly SrsEvent[], me: string): Json | null {
  let out: Json | null = null;
  for (const e of events) {
    if (e.type !== 'settings.changed' || e.dev === me || typeof e.data.key !== 'string' || e.data.key <= upTo(out ?? data, e.dev)) continue;
    const changes = keptFrom({ passed: [{ key: e.data.key, changes: e.data.changes }] }).passed[0]?.changes ?? [];
    const next = withChanges(out ?? data, changes.filter((c) => !NEVER.some((n) => under(c.path, n))));
    out = { ...next, synced: { ...(isObject(next.synced) ? next.synced : {}), [e.dev]: e.data.key } };
  }
  return out;
}
