// Guards added 2026-12-22 for robustness: a value from a damaged or hand-edited file never reaches the scheduler,
// and settings that decide scheduling live in the log so a rebuild (or another device) gets the same answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLog } from '../src/core/log.ts';
import { CLAMP_PARAMETERS, W17_W18_Ceiling } from 'ts-fsrs';
import { DEFAULT_WEIGHTS, fsrsParamsOf, parseWeights, WEIGHT_BOUNDS, weightProblem } from '../src/core/steps.ts';
import { replayLanguage } from '../src/core/language.ts';
import { Engine } from '../src/core/engine.ts';
import { SrsFiles } from '../src/core/files.ts';
import { MemStore } from './stores.ts';

const line = (o: object) => JSON.stringify({ v: 1, id: 'e1', dev: 'mac', type: 'setting.set', data: {}, ...o });

test('a log line whose time is not an ISO time is reported and skipped, not scheduled', () => {
  const good = line({ id: 'a', ts: '2026-12-22T10:00:00+02:00' });
  for (const ts of ['yesterday', '2026-13-45', '2026-13-45T10:00:00+02:00', '', '22/12/2026 10:00']) {
    const r = parseLog(`${good}\n${line({ id: 'b', ts })}\n`, 'log.mac.jsonl');
    assert.equal(r.events.length, 1, ts);
    assert.equal(r.findings.length, 1, ts);
  }
});

test('FSRS weights outside FSRS-6\'s own ranges are refused (ts-fsrs would clamp them without a word)', () => {
  assert.deepEqual(WEIGHT_BOUNDS, CLAMP_PARAMETERS(W17_W18_Ceiling, true), 'the copied ranges match the installed ts-fsrs');
  const bad = [...DEFAULT_WEIGHTS]; bad[4] = 50; // w4, initial difficulty, must lie in 1 to 10
  assert.match(weightProblem(bad)!, /^w4 = 50 /);
  assert.equal(typeof parseWeights(bad.join(', ')), 'string');
  assert.equal(weightProblem([...DEFAULT_WEIGHTS]), null);
  assert.deepEqual(fsrsParamsOf({ weights: bad }).weights, fsrsParamsOf({}).weights, 'a bad set falls back to the default');
  assert.deepEqual(fsrsParamsOf({ weights: [1, 2, 3] }).weights, fsrsParamsOf({}).weights);
  assert.deepEqual(fsrsParamsOf({ weights: Array(21).fill(Number.NaN) }).weights, fsrsParamsOf({}).weights);
});

test('a word card flag with an unknown colour is ignored; null clears it', () => {
  const ev = (id: string, color: unknown) => ({ v: 1, id, ts: '2026-12-22T10:00:00+02:00', dev: 'mac', type: 'flag', unit: { kind: 'card', id: 's:el:abc' }, data: { color } });
  assert.deepEqual(replayLanguage([ev('a', 'red')]).flags, { 's:el:abc': 'red' });
  assert.deepEqual(replayLanguage([ev('a', 'red'), ev('b', 'beige')]).flags, {});
  assert.deepEqual(replayLanguage([ev('a', 'red'), ev('b', null)]).flags, {});
});

test('word FSRS settings are read back from the log after a restart', async () => {
  const store = new MemStore();
  const make = () => new Engine({ files: new SrsFiles(store, '.srs', 'mac'), scope: { haem: [], path: [], epi: [] }, now: () => Date.UTC(2026, 11, 22, 8), offset: () => 120 });
  const a = make();
  await a.open([]);
  await a.setSetting('fsrs.vocab', fsrsParamsOf({ retention: 0.85, learningSteps: [2, 15] }));
  const b = make();
  await b.open([]);
  const got = fsrsParamsOf(b.loggedValue('fsrs.vocab') as object);
  assert.equal(got.retention, 0.85);
  assert.deepEqual(got.learningSteps, [2, 15]);
  assert.equal(b.loggedValue('fsrs.sentence'), undefined, 'never set: the device falls back to data.json, then the defaults');
});
