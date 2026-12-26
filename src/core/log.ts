/**
 * The event log: the source of truth. One JSON object per line, never edited.
 * One file per device (`log.<dev>.jsonl`), appended to only by its own device, merged on read.
 * Pure: parsing and merging work on text; file access is in files.ts.
 */

/** Version of the event format (`v`). A line from a newer one is still read, and the plugin then writes nothing. */
export const LOG_SCHEMA = 1;

export interface SrsEvent {
  v: number;
  /** Unique and sortable: a ULID. */
  id: string;
  /** Local time with offset, e.g. 2026-12-19T19:40:00+02:00. */
  ts: string;
  dev: string;
  type: string;
  unit: { kind: string; id: string } | null;
  data: Record<string, unknown>;
}

export interface LogFinding { file: string; line: number; problem: string }

// ---- ids --------------------------------------------------------------------------------------

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export interface IdSource { now(): number; random(n: number): Uint8Array }

/** The computer's clock and randomness; tests pass their own. */
export const systemIds: IdSource = {
  now: () => Date.now(),
  random: (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)),
};

/** ULID generator: 48-bit milliseconds then 80 random bits, monotonic within one millisecond. */
export function ulidFactory(src: IdSource = systemIds): () => string {
  let lastMs = -1;
  let lastRand: number[] = [];
  return () => {
    let ms = src.now();
    if (ms <= lastMs) {
      ms = lastMs;
      // increment the 80-bit random part (16 base-32 digits) so ids stay strictly increasing
      let i = lastRand.length - 1;
      while (i >= 0 && lastRand[i] === 31) lastRand[i--] = 0;
      if (i < 0) throw new Error('ULID random part overflowed within one millisecond');
      lastRand[i]++;
    } else {
      const bytes = src.random(10);
      let bits = 0n;
      for (const b of bytes) bits = (bits << 8n) | BigInt(b);
      lastRand = Array.from({ length: 16 }, (_, k) => Number((bits >> BigInt(5 * (15 - k))) & 31n));
      lastMs = ms;
    }
    let t = '';
    for (let k = 9, x = ms; k >= 0; k--, x = Math.floor(x / 32)) t = CROCKFORD[x % 32] + t;
    return t + lastRand.map((d) => CROCKFORD[d]).join('');
  };
}

/** Local time with offset, seconds precision, as your scripts write it. */
export function localIso(ms: number, offsetMinutes = -new Date(ms).getTimezoneOffset()): string {
  const d = new Date(ms + offsetMinutes * 60000);
  const p = (n: number, w = 2) => String(Math.abs(n)).padStart(w, '0');
  const sign = offsetMinutes >= 0 ? '+' : '-';
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}` +
    `${sign}${p(Math.trunc(Math.abs(offsetMinutes) / 60))}:${p(Math.abs(offsetMinutes) % 60)}`;
}

// ---- file names -------------------------------------------------------------------------------

const DEV_RX = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** A device id is part of a file name: lower case letters, digits and dashes, at most 32. */
export const validDevice = (dev: string): boolean => DEV_RX.test(dev);
export const logFileName = (dev: string): string => `log.${dev}.jsonl`;
/** `log.<dev>.jsonl` is a device log; any other `log*.jsonl` (an iCloud conflict copy such as `log.mac 2.jsonl`) is read too and reported. */
export const LOG_FILE_RX = /^log.*\.jsonl$/;
/** The device a log file belongs to; null for a conflict copy. */
export function deviceOfLogFile(name: string): string | null {
  const m = /^log\.([a-z0-9][a-z0-9-]{0,31})\.jsonl$/.exec(name);
  return m ? m[1] : null;
}

/** Not a device but a history brought in from another program (tools/german/import-progress.ts writes log.anki-import.jsonl). */
export const isImport = (dev: string): boolean => dev.endsWith('-import');
/** A device as you know it: the computer's name, or iPhone. The last four characters of an id only keep two alike apart. */
export function deviceName(dev: string): string {
  const n = dev.replace(/-[0-9a-f]{4}$/, '');
  return ({ iphone: 'iPhone', ipad: 'iPad' } as Record<string, string>)[n] ?? n[0].toUpperCase() + n.slice(1);
}

// ---- parsing ----------------------------------------------------------------------------------

/** An event's time: a local ISO time with its offset, as localIso writes it. Anything else could not be scheduled. */
const TS_RX = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?$/u;

function isEvent(x: unknown): x is SrsEvent {
  if (!x || typeof x !== 'object') return false;
  const e = x as Record<string, unknown>;
  // The time is checked only on lines of a schema this version knows: a line from a newer version must still be
  // read, so that the newer schema is seen and everything turns read only (files.ts), whatever its fields look like.
  const knownTime = typeof e.ts === 'string' && (typeof e.v !== 'number' || e.v > LOG_SCHEMA || (TS_RX.test(e.ts) && Number.isFinite(Date.parse(e.ts))));
  return typeof e.v === 'number' && typeof e.id === 'string' && knownTime && typeof e.dev === 'string' &&
    typeof e.type === 'string' && (e.data === undefined || (typeof e.data === 'object' && e.data !== null)) &&
    (e.unit === undefined || e.unit === null || (typeof e.unit === 'object' && typeof (e.unit as Record<string, unknown>).id === 'string'));
}

export interface ParsedLog {
  events: SrsEvent[];
  findings: LogFinding[];
  /** The file does not end with a newline: the next append must start a new line. */
  partialTail: boolean;
}

/**
 * Parse one log file. A bad last line without a trailing newline is a partial write: skipped and
 * reported. Any other bad line is reported and skipped too (nothing silent, nothing fatal).
 */
export function parseLog(text: string, file: string): ParsedLog {
  const events: SrsEvent[] = [];
  const findings: LogFinding[] = [];
  const lines = text.split('\n');
  const partialTail = text.length > 0 && !text.endsWith('\n');
  lines.forEach((line, i) => {
    if (line.trim() === '') return;
    const last = i === lines.length - 1;
    let obj: unknown;
    try { obj = JSON.parse(line); } catch { obj = undefined; }
    if (isEvent(obj)) {
      events.push({ ...obj, unit: obj.unit ?? null, data: obj.data ?? {} });
    } else {
      findings.push({ file, line: i + 1, problem: last && partialTail ? 'partial last line (interrupted write), skipped' : 'unreadable line, skipped' });
    }
  });
  return { events, findings, partialTail };
}

export const serialiseEvent = (e: SrsEvent): string => JSON.stringify(e) + '\n';

/**
 * Merge device logs: order by id (ULIDs sort by time), then device; an id seen twice (a conflict
 * copy of the same file) is kept once. Identical input in any file order gives identical output.
 */
export function mergeLogs(logs: SrsEvent[][]): { events: SrsEvent[]; duplicates: number; clash: string[] } {
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  // The full serialisation breaks the last tie, so two different events with one id always merge the same way.
  const all = logs.flat().map((e) => ({ e, s: JSON.stringify(e) }))
    .sort((a, b) => cmp(a.e.id, b.e.id) || cmp(a.e.dev, b.e.dev) || cmp(a.s, b.s));
  const out: SrsEvent[] = [];
  const clash: string[] = [];
  let duplicates = 0;
  let prevS = '';
  for (const { e, s } of all) {
    const prev = out[out.length - 1];
    if (prev && prev.id === e.id) {
      duplicates++;
      if (prevS !== s) clash.push(e.id);
      continue;
    }
    out.push(e);
    prevS = s;
  }
  return { events: out, duplicates, clash };
}

/** The identity whose history holds `id`: follows merges, however many (the limit only guards against a circle in a damaged log). */
export function resolveAlias(aliases: Record<string, string>, id: string): string {
  for (let i = 0; i < 64 && aliases[id]; i++) id = aliases[id];
  return id;
}

/**
 * Events in force: the log minus reviews you undid. Only a
 * `review`, and the sign-off that came with it, can be undone; nothing is ever deleted from the log.
 */
export function withoutUndone(events: readonly SrsEvent[]): SrsEvent[] {
  const undone = new Set<string>();
  for (const e of events) if (e.type === 'review.undone' && Array.isArray(e.data.events)) for (const id of e.data.events) if (typeof id === 'string') undone.add(id);
  if (!undone.size) return events as SrsEvent[];
  return events.filter((e) => !(undone.has(e.id) && (e.type === 'review' || (e.type === 'signoff' && e.data.with_review === true))));
}

