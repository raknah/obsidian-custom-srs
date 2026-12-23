// Store implementations for tests: in memory, and on real files (what a Node tool would use).
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Store } from '../src/core/files.ts';

export class MemStore implements Store {
  files = new Map<string, string>();
  /** Paths that list but read as empty, as an evicted iCloud file does. */
  evicted = new Set<string>();
  async list(dir: string) {
    const pre = dir + '/';
    return [...this.files.keys()].filter((p) => p.startsWith(pre) && !p.slice(pre.length).includes('/')).map((p) => p.slice(pre.length));
  }
  async read(path: string) {
    if (!this.files.has(path)) return null;
    return this.evicted.has(path) ? '' : this.files.get(path)!;
  }
  async append(path: string, text: string) { this.files.set(path, (this.files.get(path) ?? '') + text); }
  async writeAtomic(path: string, text: string) { this.files.set(path, text); }
  /** Bytes kept alongside the text map, so list() sees them. */
  bytes = new Map<string, Uint8Array>();
  async writeAtomicBytes(path: string, data: Uint8Array) { this.bytes.set(path, data); this.files.set(path, ''); }
  async remove(path: string) { this.files.delete(path); this.bytes.delete(path); }
  async mkdir() {}
  snapshot() { return new Map(this.files); }
}

export class NodeStore implements Store {
  readonly root: string;
  constructor(root: string) { this.root = root; }
  private p(x: string) { return join(this.root, x); }
  async list(dir: string) { return existsSync(this.p(dir)) ? readdirSync(this.p(dir), { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name) : []; }
  async read(path: string) { return existsSync(this.p(path)) ? readFileSync(this.p(path), 'utf-8') : null; }
  async append(path: string, text: string) { appendFileSync(this.p(path), text, 'utf-8'); }
  async writeAtomic(path: string, text: string) {
    const tmp = this.p(path) + '.tmp';
    writeFileSync(tmp, text, 'utf-8');
    renameSync(tmp, this.p(path));
  }
  async writeAtomicBytes(path: string, data: Uint8Array) {
    const tmp = this.p(path) + '.tmp';
    writeFileSync(tmp, data);
    renameSync(tmp, this.p(path));
  }
  async remove(path: string) { rmSync(this.p(path)); }
  async mkdir(dir: string) { mkdirSync(this.p(dir), { recursive: true }); }
}
