// src/core must stay pure: no Obsidian, no Node built-ins, only relative imports inside src/core.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './helpers.ts';

test('src/core imports only from src/core', () => {
  const dir = join(ROOT, 'src/core');
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.ts'))) {
    const src = readFileSync(join(dir, f), 'utf-8');
    for (const m of src.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)) {
      // The one outside module allowed: the FSRS-6 algorithm, pure arithmetic (ts-fsrs, MIT, pinned in package.json).
      if (m[1] === 'ts-fsrs/models/fsrs-6') continue;
      assert.match(m[1], /^\.\/[\w-]+\.ts$/, `${f} imports ${m[1]}`);
    }
    assert.doesNotMatch(src, /\brequire\(/, f);
  }
});
