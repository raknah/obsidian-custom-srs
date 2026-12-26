// Random action sequences. Each run does a few hundred
// of your actions in a random order (sign off and undo it, rate and undo, drill, flag and unflag, tag, exclude, edit,
// rename, delete and restore, settings good and bad, time passing across midnight) and checks after every step:
//  - the log only grows (no byte of an earlier line changes) and every line parses;
//  - the Learn queue is sane (one entry per canvas, only canvases in the vault, New only if signed off, counts add up);
//  - undoing a rating, or flagging then unflagging, gives back exactly the queue and schedules before it;
// and every 25 steps and at the end that a second engine built from the log alone agrees with the live one, and
// that opening it wrote nothing (the live engine had already logged everything). A failure prints the seed and step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../src/core/engine.ts';
import { SrsFiles } from '../src/core/files.ts';
import { parseLog } from '../src/core/log.ts';
import { FLAGS } from '../src/core/replay.ts';
import { MemStore } from './stores.ts';

const DIR = '.srs';
const SCOPE = { haem: ['parent'], path: [], epi: [] };
const t = (id: string, text: string, x = 0) => ({ id, type: 'text', text, x, y: 0, width: 300, height: 100 });

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let x = Math.imul(a ^ (a >>> 15), 1 | a); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)] };
}

/** The vault: a parent and a few atomics in two subjects, each with a handful of cards. */
function startVault(): Map<string, Record<string, unknown>> {
  const v = new Map<string, Record<string, unknown>>();
  const names = ['a1', 'a2', 'a3', 'a4'];
  v.set('year 4/haematology/parent.canvas', { nodes: [t('p1', `## Parent\n${names.map((n) => `[[${n}.canvas|${n}]]`).join(' ')}`)], edges: [] });
  for (const n of names) v.set(`year 4/haematology/individual/${n}.canvas`, { nodes: [t(`${n}x`, `## ${n}\nclaim one`), t(`${n}y`, 'claim two', 400), t(`${n}z`, 'claim three', 800)], edges: [] });
  v.set('year 4/pathophysiology/individual/b1.canvas', { nodes: [t('b1x', '## b1\nclaim'), t('b1y', 'other', 400)], edges: [] });
  return v;
}

/** What must survive a rebuild: the queue, every schedule, and each canvas's lifecycle, flag, tags and note. */
function snap(e: Engine): string {
  const items = [...e.schedule.items].sort(([a], [b]) => (a < b ? -1 : 1));
  const canv = Object.entries(e.state.canvases).sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, c]) => [k, !!c.signoff, !!c.queued, c.excluded, c.flag, c.tags, c.note]);
  return JSON.stringify({ q: e.learnQueue(), items, canv, paths: Object.entries(e.state.paths).sort() });
}

/** The queue and schedules only (what a rating or a flag may touch). */
const sched = (e: Engine) => JSON.stringify({ q: e.learnQueue().queue, items: [...e.schedule.items].sort(([a], [b]) => (a < b ? -1 : 1)) });

/** Errors your actions may meet on purpose (a canvas you deleted, one not in the queue): anything else fails the test. */
const EXPECTED = /is not a tracked canvas|is not in the queue|has not had its first pass|is not a rating/;

/** What the runs did, by action (succeeded / refused on purpose), so a run that does nothing cannot pass unnoticed. */
const done = new Map<string, [number, number]>();
let followed = 0;
const count = (what: string, ok: boolean) => { const k = what.split(' ')[0] + (what.includes('then undo') ? '+undo' : ''); const c = done.get(k) ?? [0, 0]; c[ok ? 0 : 1]++; done.set(k, c); };

async function run(seed: number, steps: number): Promise<void> {
  const r = rng(seed);
  const store = new MemStore();
  let now = Date.UTC(2026, 11, 22, 6, 30);
  const offset = () => 120;
  let n = 0;
  const make = (s: MemStore, tag: string) => new Engine({ files: new SrsFiles(s, DIR, 'mac'), scope: SCOPE, now: () => now, offset, newCid: () => `c_${tag}${++n}` });
  const vault = startVault();
  const gone = new Map<string, Record<string, unknown>>(); // deleted canvases, to restore later
  const eng = make(store, '');
  await eng.open([...vault].map(([path, json]) => ({ path, json })));
  let logText = () => [...store.files].filter(([p]) => p.startsWith(DIR + '/log.')).map(([p, x]) => p + '\n' + x).join('\n');
  let before = logText();
  const where = (i: number, what: string) => `seed ${seed}, step ${i}: ${what}`;

  const rebuildMatches = async (i: number, what: string) => {
    for (const p of eng.dirtyPaths()) await eng.canvasClosed(p);
    const copy = new MemStore();
    for (const [k, x] of store.files) copy.files.set(k, x);
    const fresh = make(copy, 'r');
    const logBefore = [...copy.files].filter(([p]) => p.startsWith(DIR + '/log.')).map(([, x]) => x).join('');
    await fresh.open([...vault].map(([path, json]) => ({ path, json })));
    const logAfter = [...copy.files].filter(([p]) => p.startsWith(DIR + '/log.')).map(([, x]) => x).join('');
    assert.equal(logAfter, logBefore, where(i, `opening a rebuilt engine wrote to the log after ${what}`));
    assert.equal(snap(fresh), snap(eng), where(i, `state rebuilt from the log differs from the live state after ${what}`));
  };

  for (let i = 0; i < steps; i++) {
    const paths = [...vault.keys()];
    const any = r.pick(paths);
    const q = eng.learnQueue();
    const roll = r.next();
    let what = '';
    try {
      if (roll < 0.14) { what = `sign off ${any}`; await eng.markReviewed(any); }
      else if (roll < 0.19) { what = `undo sign-off ${any}`; if (eng.canvasOf(any)?.signoff) await eng.unsign(any); }
      else if (roll < 0.42) {
        const e = q.queue.length && r.next() < 0.85 ? q.queue[0].path : any;
        const rating = r.pick(['again', 'hard', 'good', 'easy']);
        const ids = ((vault.get(e)?.nodes ?? []) as { id: string }[]).map((x) => x.id);
        const missed = rating === 'again' ? ids.filter(() => r.next() < 0.5) : [];
        what = `rate ${e} ${rating}`;
        // An edit still open on this canvas is recorded first by rate itself (and is not part of the rating's undo).
        if (eng.dirtyPaths().includes(e)) await eng.canvasClosed(e);
        const s0 = sched(eng);
        await eng.rate(e, rating, 1000 + r.int(60_000), missed);
        if (r.next() < 0.2) {
          what += ' then undo';
          await eng.undoLastReview();
          assert.equal(sched(eng), s0, where(i, 'undo did not give back the queue and schedules'));
        }
      }
      else if (roll < 0.47) { what = `drill ${any}`; await eng.drill(any, r.pick(['again', 'good']), 5000); }
      else if (roll < 0.55) {
        const color = r.pick([...FLAGS, null]);
        what = `flag ${any} ${color}`;
        const s0 = sched(eng);
        await eng.setFlag([any], color);
        assert.equal(sched(eng), s0, where(i, 'a flag changed the queue or a schedule'));
        if (r.next() < 0.4) { what += ' then unflag'; await eng.setFlag([any], null); assert.equal(eng.canvasOf(any)?.flag ?? null, null, where(i, 'unflag left a flag')); }
      }
      else if (roll < 0.59) { what = `tag ${any}`; await eng.setTag([any], r.pick(['renal', 'exam']), r.next() < 0.6); }
      else if (roll < 0.62) { what = `exclude ${any}`; await eng.setExcluded(any, r.next() < 0.5); }
      else if (roll < 0.72) {
        // Your edit: add, remove or reword a card; open here (judged on close) or elsewhere (judged now).
        const json = structuredClone(vault.get(any)!) as { nodes: { id: string; text: string }[] };
        const k = r.int(3);
        if (k === 0) json.nodes.push(t(`e${i}`, `new claim ${i}`, 1200) as never);
        else if (k === 1 && json.nodes.length > 1) json.nodes.splice(1 + r.int(json.nodes.length - 1), 1);
        else json.nodes[r.int(json.nodes.length)].text += ` (edited ${i})`;
        vault.set(any, json as never);
        const openHere = r.next() < 0.5;
        what = `edit ${any}${openHere ? ' (open here)' : ''}`;
        await eng.canvasChanged(any, json as never, openHere);
        if (openHere && r.next() < 0.6) await eng.canvasClosed(any);
      }
      else if (roll < 0.76) {
        const dir = any.slice(0, any.lastIndexOf('/') + 1);
        const to = `${dir}renamed-${i}.canvas`;
        what = `rename ${any} to ${to}`;
        vault.set(to, vault.get(any)!); vault.delete(any);
        await eng.renamed(any, to);
      }
      else if (roll < 0.78 && vault.size > 3) { what = `delete ${any}`; gone.set(any, vault.get(any)!); vault.delete(any); await eng.deleted(any); }
      else if (roll < 0.80 && gone.size) {
        const [p, json] = r.pick([...gone]);
        what = `restore ${p}`; gone.delete(p); vault.set(p, json); await eng.canvasChanged(p, json, false);
      }
      else if (roll < 0.81 && vault.size > 3) {
        // Moved on disk: Obsidian reports a create and a delete, in either order; sometimes edited on the way.
        const to = `${any.slice(0, any.lastIndexOf('/') + 1)}moved-${i}.canvas`;
        const json = structuredClone(vault.get(any)!) as { nodes: { id: string; text?: string }[] };
        const how = r.int(3);
        if (how === 2) json.nodes.push(t(`mv${i}`, `added on the way ${i}`, 1600) as never);
        what = `move ${any} to ${to}`;
        const cid = eng.canvasOf(any)?.cid, fpHash = eng['live'].get(any)?.content_hash;
        // Only a unique match is followed: another canvas, there or gone, that held the same content makes it a question for you.
        const sameSeen = Object.values(eng.state.canvases).filter((c) => c.path !== null && c.path !== any
          && [eng['hashAt'].get(c.path), c.last_hash, c.signoff?.fingerprint?.content_hash].includes(fpHash)).length;
        const alone = sameSeen === 0 && json.nodes.length > 0;
        const mine = !!eng.canvasOf(any)?.signoff;
        vault.set(to, json as never); vault.delete(any);
        if (how === 1) { await eng.canvasChanged(to, json as never, false); await eng.deleted(any); }
        else { await eng.deleted(any); await eng.canvasChanged(to, json as never, false); }
        if (how < 2 && alone && mine) { assert.equal(eng.canvasOf(to)?.cid, cid, where(i, 'a move on disk lost the history')); followed++; }
      }
      else if (roll < 0.82) {
        // A redesign: the first card leaves for a new atomic, a portal comes in its place. The due date must hold.
        const at = eng.itemOf(any), json = structuredClone(vault.get(any)!) as { nodes: { id: string; text?: string }[] };
        const atomic = `year 4/haematology/individual/new-${i}.canvas`;
        what = `redesign ${any}`;
        for (const p of eng.dirtyPaths()) await eng.canvasClosed(p);
        const due = eng.itemOf(any)?.due;
        const out = json.nodes.splice(json.nodes.length > 1 ? 1 : 0, 1);
        json.nodes.push({ id: `pt${i}`, type: 'file', file: atomic, x: 0, y: 900, width: 300, height: 300 } as never);
        const born = { nodes: [...out, t(`at${i}`, `made for ${i}`, 400)], edges: [] };
        vault.set(atomic, born as never); vault.set(any, json as never);
        await eng.canvasChanged(atomic, born as never, false);
        await eng.canvasChanged(any, json as never, false);
        if (at) assert.equal(eng.itemOf(any)?.due, due, where(i, 'a redesign moved the due date'));
        assert.equal(eng.canvasOf(atomic)!.signoff, null, where(i, 'a new atomic was not unread'));
      }
      else if (roll < 0.825) {
        // A script regenerates every node id: no event, no schedule change.
        what = `new ids ${any}`;
        for (const p of eng.dirtyPaths()) await eng.canvasClosed(p);
        const s0 = sched(eng);
        const json = structuredClone(vault.get(any)!) as { nodes: { id: string }[] };
        json.nodes.forEach((x, k) => { x.id = `g${i}-${k}`; });
        vault.set(any, json as never);
        await eng.canvasChanged(any, json as never, false);
        assert.equal(sched(eng), s0, where(i, 'new node ids changed a schedule'));
      }
      else if (roll < 0.85) {
        // Settings, some of them nonsense: a bad value must be ignored, never break scheduling.
        const [key, value] = r.pick<[string, unknown]>([
          ['scheduler.newPerDay', r.int(4)], ['scheduler.newPerDay', -3], ['scheduler.newPerDay', 'lots'],
          ['scheduler.learnAhead', r.pick([0, 20, 90])], ['scheduler.learnAhead', null],
          ['scheduler.learningSteps', r.pick([[1, 10], [10], [], [-5, 'x'], 'ten'])],
          ['scheduler.relearningSteps', r.pick([[10], [], null])],
          ['scheduler.retention', r.pick([0.9, 0.85, 1.7, -1, 'x'])],
          ['scheduler.weights', r.pick([null, [1, 2, 3], Array(21).fill(9999)])],
          ['daily.capMinutes', r.pick([30, 0, -10, 'x'])],
        ]);
        what = `setting ${key} = ${JSON.stringify(value)}`;
        await eng.setSetting(key, value);
      }
      else {
        // Time passes: a few minutes (learning steps), hours, or past midnight into the next days.
        const mins = r.pick([1, 5, 11, 30, 180, 60 * 14, 60 * 24, 60 * 24 * 3]);
        what = `wait ${mins} min`;
        now += mins * 60_000;
      }
      count(what, true);
    } catch (e) {
      if (!EXPECTED.test((e as Error).message)) throw new Error(where(i, `${what} threw: ${(e as Error).stack}`));
      count(what, false);
    }

    // The log only grows, and every line parses.
    const after = logText();
    for (const [p, x] of store.files) {
      if (!p.startsWith(DIR + '/log.')) continue;
      const parsed = parseLog(x, p);
      assert.deepEqual(parsed.findings, [], where(i, `log has bad lines after ${what}`));
      assert.equal(parsed.partialTail, false, where(i, 'log does not end with a newline'));
    }
    assert.ok(after.length >= before.length && after.startsWith(before.split('\n')[0]), where(i, `log shrank after ${what}`));
    for (const [p, x] of store.files) if (p.startsWith(DIR + '/log.')) {
      const old = before.split(p + '\n')[1]?.split(`\n${DIR}/log.`)[0];
      if (old) assert.ok(x.startsWith(old), where(i, `an earlier line of ${p} changed after ${what}`));
    }
    before = after;

    // The queue is sane.
    const lq = eng.learnQueue();
    const seen = new Set<string>();
    for (const e of lq.queue) {
      assert.ok(!seen.has(e.path), where(i, `${e.path} twice in the queue after ${what}`));
      seen.add(e.path);
      assert.ok(vault.has(e.path), where(i, `${e.path} is in the queue but not in the vault after ${what}`));
      const c = eng.canvasOf(e.path);
      assert.ok(c && !c.excluded, where(i, `${e.path} queued but excluded or unknown after ${what}`));
      if (e.bucket === 'new') assert.ok(c.signoff, where(i, `${e.path} is New but not signed off after ${what}`));
      if (e.bucket === 'learning') assert.ok(e.at && Number.isFinite(Date.parse(e.at)), where(i, `learning entry without a time after ${what}`));
    }
    const counted = lq.counts.new + lq.counts.learning + lq.counts.due;
    assert.equal(counted, lq.queue.length, where(i, `counts ${JSON.stringify(lq.counts)} do not add up to ${lq.queue.length} after ${what}`));
    for (const it of eng.schedule.items.values()) {
      assert.ok(/^\d{4}-\d\d-\d\d$/.test(it.due), where(i, `a schedule has due ${it.due} after ${what}`));
      if (it.state === 'learning' || it.state === 'relearning') assert.ok(it.due_at && Number.isFinite(Date.parse(it.due_at)), where(i, `learning without due_at after ${what}`));
    }
    assert.deepEqual(eng.schedule.problems.filter((p) => !/not queued|not understood/.test(p.problem)), [], where(i, `schedule problems after ${what}`));

    if (i % 25 === 24) await rebuildMatches(i, what);
  }
  await rebuildMatches(steps, 'the last step');
}

// FUZZ_SEEDS=200 FUZZ_STEPS=500 node --test tests/fuzz.test.ts for a long run; npm run check uses 8 seeds of 300.
const SEEDS = Number(process.env.FUZZ_SEEDS) || 8;
const STEPS = Number(process.env.FUZZ_STEPS) || 300;
test(`random actions, ${SEEDS} seeds of ${STEPS} steps: log only grows, queue sane, undo and unflag exact, rebuild agrees`, async () => {
  for (let seed = 1; seed <= SEEDS; seed++) await run(seed, STEPS);
  assert.ok(followed > SEEDS / 4, `only ${followed} moves on disk were checked`);
  const ratedOk = done.get('rate')?.[0] ?? 0;
  assert.ok(ratedOk > SEEDS * STEPS * 0.05, `only ${ratedOk} ratings went through: the run is not testing much`);
  for (const k of ['sign', 'rate+undo', 'flag', 'edit', 'rename', 'delete', 'restore', 'setting', 'wait', 'drill']) assert.ok((done.get(k)?.[0] ?? 0) > 0, `no ${k} went through`);
  if (process.env.FUZZ_STATS) console.log([...done].map(([k, [a, b]]) => `${k} ${a}/${b}`).join(', '));
});
