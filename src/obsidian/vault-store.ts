/**
 * Store for the plugin's own files on a phone or tablet, through Obsidian's own file functions: there is no
 * Node there. On a computer store.ts does the same with an atomic replace. Never used for canvases.
 *
 * A file that is still in iCloud stands as `.name.icloud`: it is listed under its name and reads as empty, which files.ts
 * takes as "not here yet", never as "no history".
 */
import type { Store } from '../core/files.ts';

/** The part of Obsidian's DataAdapter this needs. */
export interface Disk {
  exists(p: string): Promise<boolean>;
  list(dir: string): Promise<{ files: string[] }>;
  stat(p: string): Promise<{ mtime: number; size: number } | null>;
  read(p: string): Promise<string>;
  write(p: string, text: string): Promise<void>;
  writeBinary(p: string, data: ArrayBuffer): Promise<void>;
  append(p: string, text: string): Promise<void>;
  remove(p: string): Promise<void>;
  mkdir(p: string): Promise<void>;
}

const cut = (p: string): [string, string] => { const i = p.lastIndexOf('/'); return i < 0 ? ['', p] : [p.slice(0, i), p.slice(i + 1)]; };
/** Where iCloud's stand-in for a file is. */
const waiting = (p: string): string => { const [dir, name] = cut(p); return `${dir ? `${dir}/` : ''}.${name}.icloud`; };

export class VaultStore implements Store {
  private readonly disk: Disk;
  /** Files read or written since the start: one of these that is gone was moved, and is not begun again. */
  private readonly known = new Set<string>();
  constructor(disk: Disk) { this.disk = disk; }

  private at(p: string): string {
    if (p.startsWith('/') || p.split('/').includes('..')) throw new Error(`path outside the vault: ${p}`);
    if (p.endsWith('.canvas')) throw new Error(`refusing to touch a canvas: ${p}`);
    return p;
  }

  async list(dir: string): Promise<string[]> {
    if (!await this.disk.exists(this.at(dir))) return [];
    const names = (await this.disk.list(dir)).files.map((f) => cut(f)[1]);
    return [...new Set(names.map((n) => /^\.(.+)\.icloud$/.exec(n)?.[1] ?? n))];
  }

  /** Files of a folder that are still in iCloud. Asking for one makes iOS fetch it. */
  async away(dir: string): Promise<string[]> {
    if (!await this.disk.exists(this.at(dir))) return [];
    const names = (await this.disk.list(dir)).files.map((f) => cut(f)[1]), out: string[] = [];
    for (const n of names) {
      const real = /^\.(.+)\.icloud$/.exec(n)?.[1];
      if (!real || names.includes(real)) continue;
      out.push(real);
      await this.disk.read(`${dir}/${real}`).catch(() => undefined);
    }
    return out;
  }

  async read(p: string): Promise<string | null> {
    if (!await this.disk.exists(this.at(p))) return await this.disk.exists(waiting(p)) ? '' : null;
    const text = await this.disk.read(p);
    this.known.add(p);
    return text;
  }

  async stamp(p: string): Promise<string | null> {
    const s = await this.disk.stat(this.at(p));
    return s && `${s.mtime} ${s.size}`;
  }

  async append(p: string, text: string): Promise<void> {
    if (await this.disk.exists(this.at(p))) await this.disk.append(p, text);
    else if (await this.disk.exists(waiting(p))) throw new Error(`${p} is not downloaded from iCloud yet`);
    else if (this.known.has(p)) throw new Error(`${p} is gone; nothing was written`);
    else await this.disk.write(p, text);
    this.known.add(p);
  }

  /** Not atomic here. What is replaced this way is rebuilt from the logs when it is damaged; a log never is. */
  async writeAtomic(p: string, text: string): Promise<void> { await this.disk.write(this.at(p), text); }
  async writeAtomicBytes(p: string, data: Uint8Array): Promise<void> { await this.disk.writeBinary(this.at(p), data.slice().buffer); }
  async remove(p: string): Promise<void> { await this.disk.remove(this.at(p)); }

  async mkdir(dir: string): Promise<void> {
    const parts = this.at(dir).split('/').filter(Boolean);
    for (let i = 1; i <= parts.length; i++) { const p = parts.slice(0, i).join('/'); if (!await this.disk.exists(p)) await this.disk.mkdir(p); }
  }
}
