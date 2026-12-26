// data.json is one file on several devices: saving changes only what was changed here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { merged, SharedFile } from '../src/core/settings-merge.ts';

test('what was not changed here is taken from the disk, whatever it is there', () => {
  const base = { places: { a: { page: 1 }, b: { page: 5 } }, size: 1, list: [1] };
  const mine = { places: { a: { page: 1 }, b: { page: 6 } }, size: 1, list: [1, 2] };
  const disk = { places: { a: { page: 9 }, b: { page: 5 }, c: { page: 2 } }, size: 2, list: [1] };
  assert.deepEqual(merged(base, mine, disk), { places: { a: { page: 9 }, b: { page: 6 }, c: { page: 2 } }, size: 2, list: [1, 2] });
});

test('taken away here is gone; taken away there is gone unless it was changed here', () => {
  assert.deepEqual(merged({ a: 1, b: 1, c: 1 }, { b: 1, c: 2 }, { a: 1, c: 1 }), { c: 2 });
  assert.deepEqual(merged({ a: { x: 1 } }, { a: null }, { a: { x: 1 } }), { a: null });
});

test('two saves one after the other, and a file that is not there or cannot be read', async () => {
  let disk: unknown = { n: { a: 1 }, other: 1 };
  const f = new SharedFile(async () => { if (disk === 'broken') throw new Error('bad JSON'); return disk && JSON.parse(JSON.stringify(disk)); }, async (d) => { disk = JSON.parse(JSON.stringify(d)); });
  const mine: any = await f.load();
  mine.n.a = 2; const one = f.save(mine); mine.n.b = 3; const two = f.save(mine);
  await Promise.all([one, two]);
  assert.deepEqual(disk, { n: { a: 2, b: 3 }, other: 1 });
  disk = { n: { a: 2, b: 3 }, other: 7 }; // the other device
  mine.n.a = 4; await f.save(mine);
  assert.deepEqual(disk, { n: { a: 4, b: 3 }, other: 7 });
  await f.save(mine); // unchanged since: `other` stays, though it is still 1 in memory
  assert.deepEqual(disk, { n: { a: 4, b: 3 }, other: 7 });
  let next: unknown; await f.changed(mine, (x) => { next = x; }); assert.deepEqual(next, { n: { a: 4, b: 3 }, other: 7 });
  disk = null; await f.save(mine); assert.deepEqual(disk, { n: { a: 4, b: 3 }, other: 1 });
  disk = 'broken'; await f.save(mine); assert.deepEqual(disk, { n: { a: 4, b: 3 }, other: 1 });
});
