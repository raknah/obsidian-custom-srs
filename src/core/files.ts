/**
 * The plugin's own files, behind a small Store interface so the same code runs on Node in
 * tests and on Obsidian's vault adapter. Nothing here touches a canvas.
 *
 *   <dir>/log.<dev>.jsonl   this device's append-only log (the source of truth, with the other devices' logs)
 *   <dir>/state.json        derived snapshot, rewritten from a replay of all logs
 *   <dir>/status.json       read-only export for your scripts (status.ts)
 *   <dir>/backup/           log.<dev>.<date>.jsonl.gz, at most one a day per device; kept: the 7 newest,
 *                           plus the newest of each of the 4 latest weeks before them. gzip since 2026-12-21: a year's log is tens of MB,
 *                           mostly canvas snapshots. Older plain .jsonl copies are handled the same way.
 *
 * On a phone only its own log and that log's backups are written: state.json and status.json are
 * shared, and two devices replacing one file is how iCloud makes conflict copies. The computer writes them.
 *
 * Every load replays the full log: state.json is never trusted over the log, so a stale or damaged
 * snapshot cannot cause a wrong count. Writes are serialised and atomic where the file is replaced.
 */
import { deviceOfLogFile, isImport, logFileName, LOG_FILE_RX, LOG_SCHEMA, mergeLogs, parseLog, serialiseEvent, validDevice, type SrsEvent } from './log.ts';
import { replay, stableStringify, STATE_SCHEMA, type SrsState } from './replay.ts';

export interface Store {
  /** File names directly inside dir ([] if dir is missing). */
  list(dir: string): Promise<string[]>;
  /** File text, or null if the file does not exist. */
  read(path: string): Promise<string | null>;
  append(path: string, text: string): Promise<void>;
  /** Replace the whole file atomically (temp file, then rename). */
  writeAtomic(path: string, text: string): Promise<void>;
  /** The same, for bytes (the gzipped backups). */
  writeAtomicBytes(path: string, data: Uint8Array): Promise<void>;
  /** Used only to rotate the plugin's own backups. */
  remove(path: string): Promise<void>;
  mkdir(dir: string): Promise<void>;
  /** Something that changes whenever the file does, cheaper than reading it. Without it the file is read. */
  stamp?(path: string): Promise<string | null>;
}

export interface FileFinding { file: string; problem: string; line?: number }

export interface Loaded {
  state: SrsState;
  events: SrsEvent[];
  findings: FileFinding[];
  /** Why nothing may be written this session, or null when writing is allowed. */
  readOnly: string | null;
  /** Other devices whose logs hold fewer events than seen before (not synced yet, or damaged). The state is incomplete until they arrive. */
  incomplete: string[];
}

/** Backups kept per device: the newest BACKUP_DAILY, then one per week for BACKUP_WEEKLY weeks. */
export const BACKUP_DAILY = 7;
/** ...and this many of the weeks before them, the newest of each. */
export const BACKUP_WEEKLY = 4;

/** The Monday (YYYY-MM-DD) of the week a day falls in. */
function weekOf(day: string): string {
  const t = Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10));
  const dow = (new Date(t).getUTCDay() + 6) % 7; // Monday 0
  return new Date(t - dow * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Which of one device's backups to delete: keep the BACKUP_DAILY newest dated copies, then, among
 * the older ones, the newest copy of each of the BACKUP_WEEKLY most recent weeks. A name without a
 * date is never deleted. `.jsonl` and `.jsonl.gz` copies of a day count as that day.
 */
export function backupsToRemove(names: readonly string[], prefix: string): string[] {
  const dated = names.map((n) => ({ n, day: n.startsWith(prefix) ? n.slice(prefix.length, prefix.length + 10) : '' }))
    .filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x.day))
    .sort((a, b) => (a.day > b.day ? -1 : a.day < b.day ? 1 : a.n < b.n ? 1 : -1));
  const keep = new Set(dated.slice(0, BACKUP_DAILY).map((x) => x.n));
  const weeks = new Set<string>();
  for (const x of dated.slice(BACKUP_DAILY)) {
    const w = weekOf(x.day);
    if (weeks.has(w) || weeks.size >= BACKUP_WEEKLY) continue;
    weeks.add(w);
    keep.add(x.n);
  }
  return dated.filter((x) => !keep.has(x.n)).map((x) => x.n);
}

/** gzip, with the web-standard CompressionStream (Electron and Node both have it), so src/core stays free of Node imports. */
export async function gzip(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Whether the plugin may start with its log in `folder`, or why not. `here`: that folder holds a log;
 * `elsewhere`: other folders that do. A lost settings file (`saved` false) or a log somewhere else would otherwise look
 * like a new vault: an empty log would be started beside your history. Only you can say, so it stops and asks.
 */
export function logPlace(p: { folder: string; saved: boolean; logSeen: boolean; newLog: boolean; here: boolean; elsewhere: readonly string[] }): string | null {
  const at = p.elsewhere.map((f) => `"${f || '/'}"`).join(', ');
  const then = 'choose in Settings > Custom SRS > Storage, then reload. Nothing was written.';
  if (!p.saved && (p.here || p.elsewhere.length)) {
    return `the settings file (data.json) is missing, but there is a log in ${p.here ? `"${p.folder}"` : at}. If the vault is still syncing, wait and reload. If not: ${then}`;
  }
  if (p.here || (p.newLog && !p.logSeen)) return null;
  if (p.logSeen) return `no log in "${p.folder}", which held it before. ${at ? `Log files are in: ${at}. ${then}` : 'Move the log folder back, or set Settings > Custom SRS > Storage to where it is now, then reload. Nothing was written.'}`;
  return at ? `no log in "${p.folder}", but there is one in ${at}. ${then}` : null;
}

function countByDevice(events: readonly SrsEvent[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of events) out[e.dev] = (out[e.dev] ?? 0) + 1;
  return out;
}

/** Serialise async work in-process: each task starts after the previous one settles. */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(task: () => Promise<T>): Promise<T> {
    const next = this.tail.then(task, task);
    this.tail = next.catch(() => undefined);
    return next;
  }
}

/**
 * One device's access to the log folder: loads and merges every device's log, appends only to its own, and replaces
 * state.json and status.json. Turns read only instead of guessing when the folder is not as it left it.
 */
export class SrsFiles {
  private readonly q = new SerialQueue();
  private partialTail = false;
  private lastBackupDay: string | null = null;
  private readOnly: string | null = null;

  readonly store: Store;
  /** The log folder. Changes only through moveTo (a rename of the folder in Obsidian). */
  dir: string;
  readonly dev: string;
  /** Log files were found when loading or written since: if they vanish later the folder was moved, and nothing
   *  may be written. */
  private hadLog = false;
  /** This device leaves what the devices share, and the vault's bookkeeping, to another one if there is one. */
  private readonly helper: boolean;
  private another = false;
  /** What each log looked like when it was last read, and how long it was. */
  private readonly stamps = new Map<string, string>();
  private readonly lengths = new Map<string, number>();

  constructor(store: Store, dir: string, dev: string, how: { helper?: boolean } = {}) {
    if (!validDevice(dev)) throw new Error(`invalid device id ${JSON.stringify(dev)}`);
    this.store = store;
    this.dir = dir;
    this.dev = dev;
    this.helper = how.helper ?? false;
  }

  /** Whether this device does the vault's bookkeeping: always on a computer; on a phone only when it is alone. */
  get keeps(): boolean { return !this.helper || !this.another; }

  get ownLog(): string { return `${this.dir}/${logFileName(this.dev)}`; }

  /** Read every log, merge, replay, and decide whether writing is safe. */
  load(): Promise<Loaded> {
    return this.q.run(async () => {
      const findings: FileFinding[] = [];
      let readOnly: string | null = null;
      const incomplete: string[] = [];
      const own = logFileName(this.dev);
      const short = (name: string, dev: string | null, why: string) => {
        findings.push({ file: name, problem: why });
        if (name === own) readOnly ??= `${name}: ${why}`;
        else if (dev !== null) incomplete.push(dev);
      };
      const names = (await this.store.list(this.dir)).filter((n) => LOG_FILE_RX.test(n)).sort();
      if (names.length) this.hadLog = true;
      const prevState = await this.readState(findings);
      const logs: SrsEvent[][] = [];
      const empty = new Set<string>();
      for (const name of names) {
        const path = `${this.dir}/${name}`;
        const stamp = await this.store.stamp?.(path);
        const text = await this.store.read(path);
        const dev = deviceOfLogFile(name);
        if (dev === null) findings.push({ file: name, problem: 'not a device log (an iCloud conflict copy?): read and merged, left in place' });
        if (!text) { empty.add(name); continue; }
        if (stamp) this.stamps.set(name, stamp);
        this.lengths.set(name, text.length);
        const parsed = parseLog(text, name);
        for (const f of parsed.findings) findings.push(f);
        if (name === logFileName(this.dev)) this.partialTail = parsed.partialTail;
        const newer = parsed.events.find((e) => e.v > LOG_SCHEMA);
        if (newer) readOnly ??= `${name} has events of schema ${newer.v}; this version knows ${LOG_SCHEMA}: update the plugin`;
        logs.push(parsed.events);
      }
      if (prevState && prevState.schema > STATE_SCHEMA) {
        readOnly ??= `state.json has schema ${prevState.schema}; this version knows ${STATE_SCHEMA}: update the plugin`;
      }
      const merged = mergeLogs(logs);
      // Every device state.json knows, whether or not its file is here: a missing log is no quieter than a short one.
      // Counted over all files, since a conflict copy may hold a device's events that its own file lacks.
      const seen = countByDevice(merged.events);
      this.another = [...Object.keys(prevState?.devices ?? {}), ...Object.keys(seen), ...names.map(deviceOfLogFile)].some((d) => d !== null && d !== this.dev && !isImport(d));
      // Here state.json is the computer's, and may not know this log yet: a log that is there but empty is enough to wait.
      if (this.helper && empty.has(own) && !((prevState?.devices?.[this.dev] ?? 0) > 0)) short(own, this.dev, 'unavailable: reads empty (not downloaded from iCloud yet?)');
      for (const [dev, expected] of Object.entries(prevState?.devices ?? {})) {
        if (!(expected > 0)) continue;
        const name = logFileName(dev), have = seen[dev] ?? 0;
        // An evicted iCloud file reads as nothing: unavailable, not empty.
        if (empty.has(name)) short(name, dev, `unavailable: reads empty but held ${expected} events (not downloaded from iCloud yet?)`);
        else if (have >= expected) continue;
        else if (!names.includes(name)) short(name, dev, `missing, but held ${expected} events (not downloaded from iCloud yet, or moved?). Nothing is lost by waiting: restart once it is back`);
        else short(name, dev, `${have} events, fewer than the ${expected} seen before (not fully synced, or damaged)`);
      }
      if (merged.duplicates) findings.push({ file: '*', problem: `${merged.duplicates} duplicate events merged once` });
      for (const id of merged.clash) findings.push({ file: '*', problem: `event ${id} appears twice with different content` });
      const state = replay(merged.events);
      this.readOnly = readOnly;
      // A device log that is still missing (synced later) must not lower what state.json expects of it.
      const floor = prevState?.devices ?? {};
      if (!readOnly && this.keeps) await this.writeStateNow(state, merged.events, prevState?.schema, findings, floor);
      return { state, events: merged.events, findings, readOnly, incomplete };
    });
  }

  /**
   * What other devices have written since their logs were last read, beyond `held`; null when there is nothing. Events are
   * only ever added: a log that reads empty or shorter while it is being synced takes nothing away.
   * `anew`: read the devices' logs even if they look the same. On a phone the old file can stand there until it is read.
   */
  pull(held: readonly SrsEvent[], anew = false): Promise<{ events: SrsEvent[]; incomplete: string[] } | null> {
    return this.q.run(async () => {
      const own = logFileName(this.dev), got: SrsEvent[] = [];
      for (const name of (await this.store.list(this.dir)).filter((n) => LOG_FILE_RX.test(n) && n !== own)) {
        const path = `${this.dir}/${name}`, stamp = await this.store.stamp?.(path);
        const dev = deviceOfLogFile(name);
        if (stamp && stamp === this.stamps.get(name) && !(anew && dev !== null && !isImport(dev))) continue;
        const text = await this.store.read(path);
        if (!text || (stamp && stamp === this.stamps.get(name) && text.length === this.lengths.get(name))) continue;
        this.lengths.set(name, text.length);
        const { events } = parseLog(text, name), newer = events.find((e) => e.v > LOG_SCHEMA);
        if (newer) this.readOnly ??= `${name} has events of schema ${newer.v}; this version knows ${LOG_SCHEMA}: update the plugin`;
        if (stamp) this.stamps.set(name, stamp);
        for (const e of events) got.push(e);
      }
      if (!got.length) return null;
      const has = new Set(held.map((e) => e.id)), events = got.filter((e) => !has.has(e.id));
      if (!events.length) return null;
      this.another ||= events.some((e) => e.dev !== this.dev && !isImport(e.dev));
      const seen = countByDevice([...held, ...events]), expected = (await this.readState([]))?.devices ?? {};
      return { events, incomplete: Object.keys(expected).filter((d) => d !== this.dev && (seen[d] ?? 0) < expected[d]) };
    });
  }

  /** Append events to this device's log (backing it up first on the first write of a day). */
  append(events: SrsEvent[], today: string): Promise<void> {
    return this.q.run(async () => {
      if (this.readOnly) throw new Error(`refusing to write: ${this.readOnly}`);
      for (const e of events) {
        if (e.v > LOG_SCHEMA) throw new Error(`refusing to write an event of schema ${e.v}`);
        if (e.dev !== this.dev) throw new Error(`event ${e.id} belongs to device ${e.dev}, not ${this.dev}`);
      }
      await this.checkFolder();
      await this.backupIfDue(today);
      const text = (this.partialTail ? '\n' : '') + events.map(serialiseEvent).join('');
      await this.store.mkdir(this.dir);
      // A write that fails may have left half a line: until one succeeds, the next starts on a line of its own.
      this.partialTail = true;
      await this.store.append(this.ownLog, text);
      this.partialTail = false;
      this.hadLog = true;
    });
  }

  /** The folder was renamed or moved in Obsidian: follow it at once, so writes already queued go to the new place
   *  (the folder is already there on disk when Obsidian reports the rename). */
  moveTo(dir: string): void { this.dir = dir; }

  /** Log files were found when loading, or written since. */
  get hasLog(): boolean { return this.hadLog; }

  /** Whether writing has been stopped, and why (null while writing is allowed). */
  get stopped(): string | null { return this.readOnly; }

  /** Stop all writing if the log files that were loaded are no longer in the folder. */
  private async checkFolder(): Promise<void> {
    if (!this.hadLog) return;
    if ((await this.store.list(this.dir)).some((n) => LOG_FILE_RX.test(n))) return;
    this.readOnly = `the log folder "${this.dir}" no longer holds the log (renamed or moved outside Obsidian?). Nothing more is written; set Settings > Custom SRS > Storage to its new place and restart.`;
    throw new Error(`refusing to write: ${this.readOnly}`);
  }

  /** Replace status.json. */
  writeStatus(status: unknown): Promise<void> {
    return this.q.run(async () => {
      if (this.readOnly || !this.keeps) return;
      if (this.hadLog && !(await this.store.list(this.dir)).some((n) => LOG_FILE_RX.test(n))) return;
      await this.store.mkdir(this.dir);
      await this.store.writeAtomic(`${this.dir}/status.json`, stableStringify(status) + '\n');
    });
  }

  /** Content hash of each canvas as last exported (status.json), to recognise one moved while Obsidian was closed.
   *  Only a help for matching: missing or damaged, moves fall back to what the log holds. */
  readHashes(): Promise<Map<string, string>> {
    return this.q.run(async () => {
      const out = new Map<string, string>();
      try {
        const s = JSON.parse((await this.store.read(`${this.dir}/status.json`)) || '{}') as { canvases?: Record<string, { content_hash?: unknown }> };
        for (const [p, c] of Object.entries(s.canvases ?? {})) if (typeof c?.content_hash === 'string') out.set(p, c.content_hash);
      } catch { /* rewritten after the start-up check */ }
      return out;
    });
  }

  private async readState(findings: FileFinding[]): Promise<(SrsState & { devices?: Record<string, number> }) | null> {
    const text = await this.store.read(`${this.dir}/state.json`);
    if (text === null) return null;
    try {
      const s = JSON.parse(text) as SrsState & { devices?: Record<string, number> };
      if (typeof s.schema !== 'number') throw new Error('no schema');
      return s;
    } catch {
      findings.push({ file: 'state.json', problem: 'damaged; rebuilt from the log' });
      return null;
    }
  }

  private async writeStateNow(state: SrsState, events: SrsEvent[], prevSchema: number | undefined, findings: FileFinding[],
    floor: Record<string, number>) {
    await this.store.mkdir(this.dir);
    if (prevSchema !== undefined && prevSchema < STATE_SCHEMA) {
      const old = await this.store.read(`${this.dir}/state.json`);
      if (old !== null) {
        await this.store.mkdir(`${this.dir}/backup`);
        await this.store.writeAtomic(`${this.dir}/backup/state.schema${prevSchema}.json`, old);
        findings.push({ file: 'state.json', problem: `schema ${prevSchema} migrated; old file kept in backup/` });
      }
    }
    const devices: Record<string, number> = { ...floor };
    for (const [d, n] of Object.entries(countByDevice(events))) devices[d] = Math.max(devices[d] ?? 0, n);
    await this.store.writeAtomic(`${this.dir}/state.json`, stableStringify({ ...state, devices }) + '\n');
  }

  private async backupIfDue(today: string): Promise<void> {
    if (this.lastBackupDay === today) return;
    const bdir = `${this.dir}/backup`;
    const prefix = `log.${this.dev}.`;
    const existing = (await this.store.list(bdir)).filter((n) => n.startsWith(prefix) && (n.endsWith('.jsonl') || n.endsWith('.jsonl.gz')));
    const name = `${prefix}${today}.jsonl.gz`;
    if (!existing.includes(name) && !existing.includes(name.slice(0, -3))) {
      const text = await this.store.read(this.ownLog);
      if (text) {
        await this.store.mkdir(bdir);
        await this.store.writeAtomicBytes(`${bdir}/${name}`, await gzip(text));
        existing.push(name);
      }
    }
    for (const old of backupsToRemove(existing, prefix)) await this.store.remove(`${bdir}/${old}`);
    this.lastBackupDay = today;
  }
}
