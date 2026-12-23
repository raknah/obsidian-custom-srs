/**
 * Store for the plugin's own files in `_srs/`, on desktop: Node's fs through the vault's base path,
 * because a rename is the only atomic replace (Obsidian's adapter.write is not documented as atomic).
 * Never used for canvases: the plugin reads canvases through the vault API and never writes them.
 */
import { promises as fs } from 'fs';
import * as nodePath from 'path';
import type { Store } from '../core/files.ts';

export class FsStore implements Store {
  readonly base: string;
  constructor(base: string) { this.base = base; }

  private full(p: string): string {
    const f = nodePath.resolve(this.base, p);
    if (!f.startsWith(nodePath.resolve(this.base) + nodePath.sep)) throw new Error(`path outside the vault: ${p}`);
    if (f.endsWith('.canvas')) throw new Error(`refusing to touch a canvas: ${p}`);
    return f;
  }

  async list(dir: string): Promise<string[]> {
    try {
      return (await fs.readdir(this.full(dir), { withFileTypes: true })).filter((d) => d.isFile()).map((d) => d.name);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
  }

  async read(p: string): Promise<string | null> {
    try {
      return await fs.readFile(this.full(p), 'utf-8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }

  async append(p: string, text: string): Promise<void> { await fs.appendFile(this.full(p), text, 'utf-8'); }

  async writeAtomic(p: string, text: string): Promise<void> {
    const f = this.full(p);
    const tmp = `${f}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmp, text, 'utf-8');
    await fs.rename(tmp, f);
  }

  async writeAtomicBytes(p: string, data: Uint8Array): Promise<void> {
    const f = this.full(p);
    const tmp = `${f}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, f);
  }

  async remove(p: string): Promise<void> { await fs.unlink(this.full(p)); }

  async mkdir(dir: string): Promise<void> { await fs.mkdir(this.full(dir), { recursive: true }); }
}
