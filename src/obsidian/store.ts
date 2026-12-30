/**
 * Loaded on a computer only (a phone has no Node; vault-store.ts is for that).
 *
 * Store for the plugin's own files in `_srs/`, on desktop: Node's fs through the vault's base path,
 * because a rename is the only atomic replace (Obsidian's adapter.write is not documented as atomic).
 * Never used for canvases: the plugin reads canvases through the vault API and never writes them.
 */
import type { Store } from '../core/files.ts';
import { files, paths, system } from '../shared/node.ts';

const fs = files().promises, nodePath = paths();

/** The Store of core/files.ts on this computer's disk. */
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

  async stamp(p: string): Promise<string | null> {
    try { const s = await fs.stat(this.full(p)); return `${s.mtimeMs} ${s.size}`; } catch { return null; }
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

/** This computer's name, for its log file. */
export const computerName = (): string => system().hostname().toLowerCase().replace(/\.local$/, '');

/** Move a folder inside the vault by one rename, and check that every file arrived with its size. Returns how many. */
export async function moveFolder(base: string, from: string, dest: string): Promise<number> {
  const src = nodePath.join(base, from), dst = nodePath.join(base, dest);
  const sizes = async (dir: string, rel = ''): Promise<Map<string, number>> => {
    const out = new Map<string, number>();
    for (const d of await fs.readdir(nodePath.join(dir, rel), { withFileTypes: true })) {
      const r = nodePath.join(rel, d.name);
      if (d.isDirectory()) for (const [k, v] of await sizes(dir, r)) out.set(k, v);
      else out.set(r, (await fs.stat(nodePath.join(dir, r))).size);
    }
    return out;
  };
  const before = await sizes(src);
  const existing = await fs.readdir(dst).catch(() => null);
  if (existing && existing.length) throw new Error(`${dest} already holds files (${existing.slice(0, 3).join(', ')}): nothing moved`);
  if (existing) await fs.rmdir(dst); // an empty folder only
  await fs.mkdir(nodePath.dirname(dst), { recursive: true });
  await fs.rename(src, dst);
  const after = await sizes(dst);
  const lost = [...before].filter(([k, v]) => after.get(k) !== v).map(([k]) => k);
  if (lost.length) throw new Error(`after the move these differ: ${lost.join(', ')}. Nothing was deleted; check ${dest} and ${from}.`);
  return before.size;
}
