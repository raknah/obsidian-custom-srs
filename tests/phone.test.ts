// Custom SRS on a phone: its own log through Obsidian's files, the vault's bookkeeping left to the computer,
// and what other devices wrote read again while it runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../src/core/engine.ts';
import { SrsFiles } from '../src/core/files.ts';
import { VaultStore } from '../src/obsidian/vault-store.ts';
import { GENERAL_SUBJECTS } from '../src/core/subjects.ts';
import { MemStore } from './stores.ts';

const DIR = '.srs', SCOPE = { haem: [], path: [], epi: [] };
const canvas = (text: string) => ({ nodes: [{ id: 'a', type: 'text', text, x: 0, y: 0, width: 200, height: 100 }], edges: [] });
const A = { path: 'med/a.canvas', json: canvas('**Alpha** is first') }, B = { path: 'med/b.canvas', json: canvas('**Beta** is second') };

/** Each device has its own disk, as with iCloud; `sync` brings one device's files to the other. */
function devices() {
  let now = Date.UTC(2026, 11, 25, 8), n = 0;
  const mk = (s: MemStore, dev: string, helper = false) => new Engine({
    files: new SrsFiles(s, DIR, dev, { helper }), scope: SCOPE, subjects: GENERAL_SUBJECTS, now: () => (now += 1000), offset: () => 120, newCid: () => `c_${dev}${++n}`,
  });
  const sync = (from: MemStore, to: MemStore, what = /./) => { for (const [p, t] of from.files) if (what.test(p)) to.files.set(p, t); };
  return { mk, sync, wait: (ms: number) => { now += ms; } };
}
const lines = (s: MemStore, dev: string) => (s.files.get(`${DIR}/log.${dev}.jsonl`) ?? '').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { type: string });

test('a phone that starts on synced files writes nothing: no canvas is new, moved or changed to it', async () => {
  const w = devices(), mac = new MemStore(), phone = new MemStore();
  const m = w.mk(mac, 'mac'); await m.open([A]); await m.markReviewed(A.path);
  w.sync(mac, phone);
  const before = phone.snapshot(), p = w.mk(phone, 'phone', true);
  // B has arrived before the log that knows it, and A was changed on the Mac.
  await p.open([{ path: A.path, json: canvas('**Alpha** is quite another thing altogether now') }, B]);
  await p.canvasChanged(B.path, B.json, false); await p.deleted(B.path); await p.noteEdited('x.md');
  assert.deepEqual(phone.snapshot(), before);
  assert.equal(p.canvasOf(A.path)?.signoff !== null, true);
});

test('state.json and status.json are written by the computer only; the phone writes its own log', async () => {
  const w = devices(), mac = new MemStore(), phone = new MemStore();
  const m = w.mk(mac, 'mac'); await m.open([A]); await m.markReviewed(A.path);
  w.sync(mac, phone);
  const before = phone.snapshot(), p = w.mk(phone, 'phone', true);
  await p.open([A]); await p.rate(A.path, 'good', 5000);
  const changed = [...phone.files].filter(([f, t]) => before.get(f) !== t).map(([f]) => f);
  assert.deepEqual(changed, [`${DIR}/log.phone.jsonl`]);
  assert.deepEqual(lines(phone, 'phone').map((e) => e.type), ['review']);
});

test('a phone that is the only device does everything itself', async () => {
  const w = devices(), phone = new MemStore(), p = w.mk(phone, 'phone', true);
  await p.open([A]);
  assert.deepEqual(lines(phone, 'phone').map((e) => e.type), ['canvas.seen']);
  assert.ok(phone.files.has(`${DIR}/state.json`));
});

test('the computer is known from state.json alone, while its log is still on the way', async () => {
  const w = devices(), mac = new MemStore(), phone = new MemStore();
  const m = w.mk(mac, 'mac'); await m.open([A, B]);
  await new SrsFiles(mac, DIR, 'mac').load(); // counts the events into state.json
  w.sync(mac, phone, /state\.json/);
  const p = w.mk(phone, 'phone', true); await p.open([A, B]);
  assert.equal(phone.files.has(`${DIR}/log.phone.jsonl`), false);
  assert.match(p.vaultCheck().notices.join(' '), /Waiting for sync from: mac/);
});

test('signing off on the phone queues that canvas and no other; one the computer has not met yet can be signed off too', async () => {
  const w = devices(), mac = new MemStore(), phone = new MemStore();
  const m = w.mk(mac, 'mac'); await m.open([A]);
  w.sync(mac, phone);
  const p = w.mk(phone, 'phone', true); await p.open([A, B]);
  await p.markReviewed(A.path);
  assert.deepEqual(lines(phone, 'phone').map((e) => e.type), ['signoff', 'queue.join']);
  await p.markReviewed(B.path);
  assert.deepEqual(lines(phone, 'phone').slice(2).map((e) => e.type), ['canvas.seen', 'signoff', 'queue.join']);
  // Meanwhile the Mac met B by itself. Together there is one B, signed off.
  await m.canvasChanged(B.path, B.json, false);
  w.sync(phone, mac, /log\.phone/);
  assert.ok(await m.pull());
  assert.ok(m.canvasOf(B.path)?.signoff);
  assert.equal(Object.values(m.state.canvases).filter((c) => c.path === B.path).length, 1);
});

test('what the other device answered is read again without a restart, and only once', async () => {
  const w = devices(), mac = new MemStore(), phone = new MemStore();
  const m = w.mk(mac, 'mac'); await m.open([A]); await m.markReviewed(A.path);
  w.sync(mac, phone);
  const p = w.mk(phone, 'phone', true); await p.open([A]);
  assert.equal(await p.pull(), 0);
  await p.rate(A.path, 'good', 4000);
  w.sync(phone, mac, /log\.phone/);
  const queued = m.canvasOf(A.path)!.reviews.length;
  assert.equal(await m.pull(), 1);
  assert.equal(m.canvasOf(A.path)!.reviews.length, queued + 1);
  assert.equal(m.schedule.items.get(m.canvasOf(A.path)!.cid)?.due, p.schedule.items.get(p.canvasOf(A.path)!.cid)?.due);
  assert.equal(await m.pull(), 0);
  // A restart comes to the same.
  const again = w.mk(mac, 'mac'); await again.open([A]);
  assert.deepEqual(again.state.canvases, m.state.canvases);
});

test('a log that reads empty or shorter while it is being synced takes nothing away', async () => {
  const w = devices(), mac = new MemStore(), phone = new MemStore(), log = `${DIR}/log.phone.jsonl`;
  const m = w.mk(mac, 'mac'); await m.open([A]); await m.markReviewed(A.path);
  w.sync(mac, phone);
  const p = w.mk(phone, 'phone', true); await p.open([A]); await p.rate(A.path, 'good', 4000);
  w.sync(phone, mac, /log\.phone/); await m.pull();
  const n = m.events.length, whole = mac.files.get(log)!;
  mac.evicted.add(log); assert.equal(await m.pull(), 0);
  mac.evicted.clear(); mac.files.set(log, whole.slice(0, 20)); assert.equal(await m.pull(), 0);
  assert.equal(m.events.length, n);
});

test('when the other device last answered', async () => {
  const w = devices(), mac = new MemStore(), phone = new MemStore();
  const m = w.mk(mac, 'surface-0001'); await m.open([A]); await m.markReviewed(A.path); await m.rate(A.path, 'good', 1000);
  assert.deepEqual(m.others(), []);
  w.sync(mac, phone);
  const p = w.mk(phone, 'iphone-12ab', true); await p.open([A]);
  assert.deepEqual(p.others().map((x) => x.name), ['Surface']);
  assert.equal(p.others()[0].at, m.events.filter((e) => e.type === 'review').at(-1)!.ts);
  await p.rate(A.path, 'good', 1000); w.sync(phone, mac, /iphone/); await m.pull();
  assert.deepEqual(m.others().map((x) => x.name), ['iPhone']);
});

// ---- Obsidian's files ----------------------------------------------------------------------------

/** As strict as a phone: a missing folder cannot be listed and a missing file cannot be appended to. */
function disk() {
  const files = new Map<string, string>(), dirs = new Set<string>(['']);
  const need = (p: string) => { if (!files.has(p)) throw new Error(`no file ${p}`); };
  const a = {
    files, dirs,
    exists: async (p: string) => files.has(p) || dirs.has(p),
    list: async (d: string) => { if (!dirs.has(d)) throw new Error(`no folder ${d}`); return { files: [...files.keys()].filter((f) => f.slice(0, Math.max(0, f.lastIndexOf('/'))) === d), folders: [] }; },
    read: async (p: string) => { need(p); return files.get(p)!; }, stat: async (p: string) => (files.has(p) ? { type: 'file', ctime: 0, mtime: 1, size: files.get(p)!.length } : null),
    write: async (p: string, t: string) => { files.set(p, t); }, writeBinary: async (p: string) => { files.set(p, 'bytes'); },
    append: async (p: string, t: string) => { need(p); files.set(p, files.get(p)! + t); },
    remove: async (p: string) => { need(p); files.delete(p); },
    mkdir: async (p: string) => { const up = p.slice(0, Math.max(0, p.lastIndexOf('/'))); if (!dirs.has(up)) throw new Error(`no folder ${up}`); dirs.add(p); },
  };
  return a;
}

test('the log on a phone: made, added to, listed and read through Obsidian', async () => {
  const d = disk(), s = new VaultStore(d);
  assert.deepEqual(await s.list('year 4/_srs'), []);
  assert.equal(await s.read('year 4/_srs/log.phone.jsonl'), null);
  await s.mkdir('year 4/_srs');
  await s.append('year 4/_srs/log.phone.jsonl', 'one\n'); await s.append('year 4/_srs/log.phone.jsonl', 'two\n');
  assert.equal(await s.read('year 4/_srs/log.phone.jsonl'), 'one\ntwo\n');
  assert.deepEqual(await s.list('year 4/_srs'), ['log.phone.jsonl']);
  assert.notEqual(await s.stamp('year 4/_srs/log.phone.jsonl'), null);
});

test('a log that is still in iCloud is there but empty, and is never started again over it', async () => {
  const d = disk(), s = new VaultStore(d);
  d.dirs.add('.srs'); d.files.set('.srs/.log.mac.jsonl.icloud', 'placeholder'); d.files.set('.srs/.log.phone.jsonl.icloud', 'placeholder');
  assert.deepEqual((await s.list('.srs')).sort(), ['log.mac.jsonl', 'log.phone.jsonl']);
  assert.equal(await s.read('.srs/log.mac.jsonl'), '');
  await assert.rejects(s.append('.srs/log.phone.jsonl', 'x\n'), /not downloaded/);
  assert.equal(d.files.has('.srs/log.phone.jsonl'), false);
});

test('a log that was there and is gone is not begun again', async () => {
  const d = disk(), s = new VaultStore(d);
  d.dirs.add('.srs'); await s.append('.srs/log.phone.jsonl', 'one\n');
  d.files.delete('.srs/log.phone.jsonl');
  await assert.rejects(s.append('.srs/log.phone.jsonl', 'two\n'), /gone/);
});

test('no canvas and nothing outside the vault', async () => {
  const s = new VaultStore(disk());
  for (const p of ['a.canvas', '../x', '/etc/x', 'a/../../x']) await assert.rejects(s.append(p, 'x'));
});

test('the phone does not write while its own log cannot be read', async () => {
  const s = new MemStore(), own = `${DIR}/log.phone.jsonl`;
  s.files.set(own, 'something'); s.evicted.add(own);
  const l = await new SrsFiles(s, DIR, 'phone', { helper: true }).load();
  assert.match(l.readOnly ?? '', /reads empty/);
});

// ---- the plugin itself ---------------------------------------------------------------------------

import { adapter, obsidian, page, TFile } from './adapter.ts';

/** Custom SRS on a phone: there is no Node (tests/adapter.ts refuses fs, os and path), and files go through Obsidian. */
async function onPhone(run: (p: any, d: ReturnType<typeof disk>, saved: any[]) => Promise<void>, settings: unknown = { folder: '.srs', logSeen: true }) {
  Object.assign(obsidian.Platform, { isMobile: true, isPhone: true, isIosApp: true });
  try {
    const Main = adapter<{ default: new (app: unknown) => any }>('src/obsidian/main.ts').default, d = disk(), local: Record<string, unknown> = {}, saved: any[] = [];
    const p = new Main({
      vault: { adapter: d, getFiles: () => [new TFile(A.path)], getMarkdownFiles: () => [], cachedRead: async () => JSON.stringify(A.json), on: () => ({}), getAbstractFileByPath: () => null }, metadataCache: { on: () => ({}) },
      workspace: { onLayoutReady() {}, on: () => ({}), getLeavesOfType: () => [] }, loadLocalStorage: (k: string) => local[k] ?? null, saveLocalStorage: (k: string, v: unknown) => { local[k] = v; },
    });
    p.loadData = async () => settings; p.saveData = async (x: unknown) => { saved.push(JSON.parse(JSON.stringify(x))); };
    p.paintWindow = () => {}; p.refresh = () => {};
    await run(p, d, saved);
  } finally { Object.assign(obsidian.Platform, { isMobile: false, isPhone: false, isIosApp: false }); }
}

test('Custom SRS starts on a phone with the history from the computer, answers, and picks up what comes later', async () => {
  const w = devices(), mac = new MemStore(), m = w.mk(mac, 'surface-0001');
  await m.open([A]); await m.markReviewed(A.path);
  await onPhone(async (p, d) => {
    d.dirs.add('.srs'); for (const [f, t] of mac.files) d.files.set(f, t);
    await p.onload(); await p.start();
    assert.equal(p.loadError, null);
    assert.match(p.device, /^iphone-[0-9a-f]{4}$/);
    const before = [...d.files.keys()].sort();
    assert.deepEqual(before, [...mac.files.keys()].sort());
    await p.engine.rate(A.path, 'good', 3000);
    assert.deepEqual([...d.files.keys()].filter((f) => !before.includes(f)), [`.srs/log.${p.device}.jsonl`]);
    await m.rate(A.path, 'easy', 1000); d.files.set('.srs/log.surface-0001.jsonl', mac.files.get('.srs/log.surface-0001.jsonl')!);
    p.session = {}; await p.pull(); // not while you review
    assert.equal(p.engine.canvasOf(A.path).reviews.length, 1);
    p.session = null; await p.pull();
    assert.equal(p.engine.canvasOf(A.path).reviews.length, 2);
  });
});

test('the log folder is not moved from a phone', async () => {
  await onPhone(async (p) => { p.engine = {}; await assert.rejects(p.moveStorage(), /on the computer/); });
});

// ---- words ---------------------------------------------------------------------------------------

import { noteVault, word } from './note-vault.ts';

test('word notes that arrive before their history are not taken for new or moved ones; a word added on the phone counts at once', async () => {
  const v = noteVault({ 'w/Hund.md': word('Hund'), 'w/Katze.md': word('Katze') });
  await v.look(); await v.study('w/Hund.md', 3);
  const n = v.events.length;
  v.p.engine.keeps = false;
  await v.restart();
  v.disk.set('w/Haus.md', word('Haus')); v.disk.delete('w/Katze.md'); v.disk.set('w/tiere/Katze.md', word('Katze'));
  await v.look();
  assert.equal(v.events.length, n);
  assert.equal(v.reviews('w/Hund.md'), 3);
  v.disk.set('w/Baum.md', word('Baum')); v.lc.mine.add('w/Baum.md');
  await v.look();
  assert.deepEqual(v.events.slice(n).map((e) => [e.type, e.data.path]), [['concept.seen', 'w/Baum.md']]);
});

test('on a phone a word card has Undo as a button, once there is something to undo; on the computer Z does it', () => {
  const { VocabView } = adapter<{ VocabView: { prototype: any } }>('src/obsidian/vocab-view.ts');
  const buttons = (mobile: boolean, history: unknown[]): string[] => {
    obsidian.Platform.isMobile = mobile;
    try {
      const card = page(), top = card.createDiv({ cls: 'csrs-vtop' }); let undone = 0;
      const v = Object.assign(Object.create(VocabView.prototype), { plugin: { flagName: () => '' }, history, basicButton() {}, undo: async () => { undone++; } });
      Object.defineProperty(v, 'lc', { value: { flagOf: () => 0 } });
      v.cardTools(card, { bucket: 'new', card: 'x' });
      const all = top.all().filter((e: any) => e.attrs?.['aria-label'] || e.getAttribute?.('aria-label')), undo = all.find((e: any) => e.getAttribute('aria-label') === 'Undo');
      if (undo) { undo.onclick?.(); undo.fire?.('click'); assert.ok(undone >= 1); }
      return all.map((e: any) => e.getAttribute('aria-label'));
    } finally { obsidian.Platform.isMobile = false; }
  };
  assert.deepEqual(buttons(true, [{}]), ['Undo', 'Flag']);
  assert.deepEqual(buttons(true, []), ['Flag']);
  assert.deepEqual(buttons(false, [{}]), ['Flag (Cmd+1 to 7)']);
});

test('an answer to a fact or to a poem is a last answer too, undone or not, as for words', async () => {
  for (const kind of ['fact', 'poem']) {
    const w = devices(), mac = new MemStore(), phone = new MemStore();
    const m = w.mk(mac, 'mac'); await m.open([A]);
    const p = w.mk(phone, 'iphone-12ab', true); await p.open([A]);
    const [r] = await p.logOther([{ type: `${kind}.review`, unit: null, data: { card: 'x', rating: 3, ms: 1, predicted: null } }]);
    await p.logOther([{ type: `${kind}.undone`, unit: null, data: { events: [r.id] } }]);
    w.sync(phone, mac, /iphone/); await m.pull();
    assert.deepEqual(m.others(), [{ name: 'iPhone', at: r.ts }], kind);
  }
});
