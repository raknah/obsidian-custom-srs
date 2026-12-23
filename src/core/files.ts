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
 * Every load replays the full log: state.json is never trusted over the log, so a stale or damaged
 * snapshot cannot cause a wrong count. Writes are serialised and atomic where the file is replaced.
 */
import { deviceOfLogFile, logFileName, LOG_FILE_RX, LOG_SCHEMA, mergeLogs, parseLog, serialiseEvent, validDevice, type SrsEvent } from './log.ts';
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
export async function gunzip(data: Uint8Array): Promise<string> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  return await new Response(stream).text();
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

  constructor(store: Store, dir: string, dev: string) {
    if (!validDevice(dev)) throw new Error(`invalid device id ${JSON.stringify(dev)}`);
    this.store = store;
    this.dir = dir;
    this.dev = dev;
  }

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
      for (const name of names) {
        const path = `${this.dir}/${name}`;
        const text = await this.store.read(path);
        const dev = deviceOfLogFile(name);
        if (dev === null) findings.push({ file: name, problem: 'not a device log (an iCloud conflict copy?): read and merged, left in place' });
        const expected = prevState?.devices?.[dev ?? ''] ?? 0;
        if (!text) {
          // An evicted iCloud file reads as nothing: unavailable, not empty.
          if (expected > 0) short(name, dev, `unavailable: reads empty but held ${expected} events (not downloaded from iCloud yet?)`);
          continue;
        }
        const parsed = parseLog(text, name);
        for (const f of parsed.findings) findings.push(f);
        if (name === logFileName(this.dev)) this.partialTail = parsed.partialTail;
        if (dev !== null && parsed.events.length < expected) {
          short(name, dev, `${parsed.events.length} events, fewer than the ${expected} seen before (not fully synced, or damaged)`);
        }
        const newer = parsed.events.find((e) => e.v > LOG_SCHEMA);
        if (newer) readOnly ??= `${name} has events of schema ${newer.v}; this version knows ${LOG_SCHEMA}: update the plugin`;
        logs.push(parsed.events);
      }
      if (prevState && prevState.schema > STATE_SCHEMA) {
        readOnly ??= `state.json has schema ${prevState.schema}; this version knows ${STATE_SCHEMA}: update the plugin`;
      }
      const merged = mergeLogs(logs);
      if (merged.duplicates) findings.push({ file: '*', problem: `${merged.duplicates} duplicate events merged once` });
      for (const id of merged.clash) findings.push({ file: '*', problem: `event ${id} appears twice with different content` });
      const state = replay(merged.events);
      this.readOnly = readOnly;
      // A device log that is still missing (synced later) must not lower what state.json expects of it.
      const floor = prevState?.devices ?? {};
      if (!readOnly) await this.writeStateNow(state, merged.events, prevState?.schema, findings, floor);
      return { state, events: merged.events, findings, readOnly, incomplete };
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

  /** Replace state.json with the given state (after a replay). */
  writeState(state: SrsState, events: SrsEvent[]): Promise<void> {
    return this.q.run(async () => {
      if (this.readOnly) throw new Error(`refusing to write: ${this.readOnly}`);
      await this.checkFolder();
      await this.writeStateNow(state, events, STATE_SCHEMA, [], {});
    });
  }

  /** Replace status.json. */
  writeStatus(status: unknown): Promise<void> {
    return this.q.run(async () => {
      if (this.readOnly) return;
      if (this.hadLog && !(await this.store.list(this.dir)).some((n) => LOG_FILE_RX.test(n))) return;
      await this.store.mkdir(this.dir);
      await this.store.writeAtomic(`${this.dir}/status.json`, stableStringify(status) + '\n');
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
    const seen: Record<string, number> = {};
    for (const e of events) seen[e.dev] = (seen[e.dev] ?? 0) + 1;
    for (const [d, n] of Object.entries(seen)) devices[d] = Math.max(devices[d] ?? 0, n);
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
