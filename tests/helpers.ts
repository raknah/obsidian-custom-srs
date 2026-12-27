// Paths and readers of the fixtures (copies of real canvases, read only), shared by the tests.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const FIXTURE_CANVASES = join(ROOT, 'fixtures/canvases');
export const FIXTURE_DATA = join(ROOT, 'fixtures/data');

export function readJson<T = unknown>(p: string): T {
  return JSON.parse(readFileSync(p, 'utf-8')) as T;
}

/** Relative paths of every .canvas under dir, in byte order (as `LC_ALL=C sort`). */
export function listCanvases(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (e.endsWith('.canvas')) out.push(relative(dir, p));
    }
  };
  walk(dir);
  return out.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

/** Round-trip through JSON so absent keys and undefined compare as Python's output does. */
export const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
