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
async function onPhone(run: (p: any, d: ReturnType<typeof disk>, saved: any[]) => Promise<void>, settings: unknown = { folder: '.srs', logSeen: true }, local: Record<string, unknown> = {}) {
  Object.assign(obsidian.Platform, { isMobile: true, isPhone: true, isIosApp: true });
  try {
    const Main = adapter<{ default: new (app: unknown) => any }>('src/obsidian/main.ts').default, d = disk(), saved: any[] = [];
    const p = new Main({
      vault: { adapter: d, getFiles: () => [new TFile(A.path)], getMarkdownFiles: () => [], cachedRead: async () => JSON.stringify(A.json), on: () => ({}), getAbstractFileByPath: () => null }, metadataCache: { on: () => ({}) },
      workspace: { onLayoutReady() {}, on: () => ({}), getLeavesOfType: () => [] }, loadLocalStorage: (k: string) => local[k] ?? null, saveLocalStorage: (k: string, v: unknown) => { local[k] = v; },
    });
    p.loadData = async () => (typeof settings === 'function' ? settings() : settings) && JSON.parse(JSON.stringify(typeof settings === 'function' ? settings() : settings)); p.saveData = async (x: unknown) => { saved.push(JSON.parse(JSON.stringify(x))); };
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

// ---- two devices at once: nothing both of them write ------------------------------------------------------

const J = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The events of a type in a phone's own log. */
const told = (d: ReturnType<typeof disk>, dev: string, type: string): any[] => (d.files.get(`.srs/log.${dev}.jsonl`) ?? '').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === type);

test('a phone never writes data.json: what is changed there goes through its own log, and the computer takes it over', async () => {
  const w = devices(), mac = new MemStore(), m = w.mk(mac, 'surface-0001'), local: Record<string, unknown> = {};
  await m.open([A]);
  let file: any = { folder: '.srs', logSeen: true, vocab: { listenTimes: 3, dailyMinutes: 20 }, recallView: 'off' };
  let events: any[] = [], dev = '';
  await onPhone(async (p, d, saved) => {
    d.dirs.add('.srs'); for (const [f, t] of mac.files) d.files.set(f, t);
    await p.onload(); await p.start(); dev = p.device;
    p.data.vocab = { ...p.data.vocab, listenTimes: 1, mic: true }; p.data.panel = { lang: 'el' }; await p.saveSettings(); await pause(5);
    assert.deepEqual(saved, []); // the shared file is left alone
    events = told(d, dev, 'settings.changed');
    assert.deepEqual(J(p.engine.state.findings), []); // and no page warns of it
    assert.deepEqual(events.map((e) => e.data.changes), [[{ path: ['vocab', 'listenTimes'], was: 3, now: 1 }]]); // the language shown and the microphone are this device's own
  }, () => file, local);
  // Started again before the computer has been on: nothing is forgotten.
  await onPhone(async (p) => {
    await p.onload();
    assert.deepEqual([p.data.vocab.listenTimes, p.data.vocab.mic, p.data.panel.lang, p.data.vocab.dailyMinutes], [1, true, 'el', 20]);
  }, () => file, local);
  // The computer: once, and not over what was changed there meanwhile.
  const { takeChanges } = adapter<any>('src/core/settings-relay.ts');
  file.vocab.dailyMinutes = 30;
  const next = takeChanges(file, events, 'surface-0001');
  assert.deepEqual(J(next.vocab), { listenTimes: 1, dailyMinutes: 30 });
  assert.equal(takeChanges(next, events, 'surface-0001'), null);
  assert.equal(takeChanges({ ...file, vocab: { listenTimes: 5 } }, events, 'surface-0001').vocab.listenTimes, 5);
  // Taken over there and changed again there: the phone follows.
  file = { ...J(next), vocab: { listenTimes: 2, dailyMinutes: 30 } };
  await onPhone(async (p) => { await p.onload(); assert.deepEqual([p.data.vocab.listenTimes, p.data.panel.lang], [2, 'el']); }, () => file, local);
});

test('a sentence kept on the phone is a card at once; its line in the shared note is written by the computer, once', async () => {
  const note = '# German sentences\n\n- Das ist gut.\n', v = noteVault({ 'w/Hund.md': word('Hund'), 'l/german.md': note });
  await v.look();
  v.p.engine.keeps = false;
  const de = { code: 'de', name: 'German', dir: 'ltr' };
  assert.equal(await v.lc.saveSentence(de, 'Der Hund schläft heute.', 'mine', 'The dog is asleep today.'), true);
  assert.equal(v.disk.get('l/german.md'), note);
  const mine = () => Object.values(v.lc.state().sentences).filter((x: any) => x.text === 'Der Hund schläft heute.');
  assert.equal(mine().length, 1);
  await v.restart(); assert.equal(mine().length, 1); // no line yet does not mean it was deleted
  assert.equal(await v.lc.sentenceEnglish(de, 'Der Hund schläft heute.'), 'The dog is asleep today.');
  v.p.engine.keeps = true;
  await v.restart(); await v.lc.writeWaiting(); await v.lc.writeWaiting();
  assert.equal(v.disk.get('l/german.md')!.split('Der Hund schläft heute.').length, 2);
  assert.match(v.disk.get('l/german.md')!, /Das ist gut/);
  assert.equal(mine().length, 1);
  // From now on it is a line like any other: deleted there, the card is gone.
  v.disk.set('l/german.md', note); await v.look();
  assert.equal(mine().length, 0);
});

test('a second copy of a word note that iCloud made is no second word, and is shown in Vault check', async () => {
  const v = noteVault({ 'w/Hund.md': word('Hund') });
  await v.look(); await v.study('w/Hund.md', 2);
  v.disk.set('w/Hund 2.md', word('Hund', 'x: 1\n')); v.disk.set('w/Katze 2.md', word('Katze'));
  const n = v.events.length; await v.look();
  assert.deepEqual(v.events.slice(n).map((e) => e.data.path), ['w/Katze 2.md']);
  assert.deepEqual(J(v.lc.check().copies), ['w/Hund 2.md']);
  assert.equal(v.reviews('w/Hund.md'), 2);
});

test('a session left open follows the other device: what was answered there is not asked again', () => {
  const { VocabView } = adapter<{ VocabView: { prototype: any } }>('src/obsidian/vocab-view.ts');
  let drawn = 0;
  const q = (card: string) => ({ card, lang: 'de', bucket: 'due', schedule: {} });
  const v = Object.assign(Object.create(VocabView.prototype), { mode: 'review', i: 1, queue: [q('a'), q('b'), q('c'), { meet: true, concept: 'k', lang: 'el' }, q('d')], revealed: false, begun: true, history: [{}], next() {}, draw() { drawn++; } });
  v.elsewhere({ cards: new Set(['a', 'c']), met: new Set(['k:el']) });
  assert.deepEqual([v.queue.map((x: any) => x.card ?? x.concept), drawn], [['a', 'b', 'd'], 0]); // the card on screen stays as it is
  v.revealed = true; v.elsewhere({ cards: new Set(['b']), met: new Set() });
  assert.equal(v.queue.length, 3); // you have seen its answer: you may rate it
  v.revealed = false; v.elsewhere({ cards: new Set(['b']), met: new Set() });
  assert.deepEqual([v.queue.map((x: any) => x.card), drawn], [['a', 'd'], 1]);
});

test('coming back to the app reads the other logs even when they look unchanged; a session with words does not keep them out', async () => {
  const w = devices(), mac = new MemStore(), m = w.mk(mac, 'surface-0001');
  await m.open([A]); await m.markReviewed(A.path);
  await onPhone(async (p, d) => {
    d.dirs.add('.srs'); for (const [f, t] of mac.files) d.files.set(f, t);
    await p.onload(); await p.start();
    await m.rate(A.path, 'easy', 1000);
    const log = '.srs/log.surface-0001.jsonl', stat = d.stat; let asked = 0;
    d.stat = async () => ({ type: 'file', ctime: 0, mtime: 1, size: 1 }) as any; // iOS may show the old file until it is read
    const read = d.read; d.read = async (f: string) => { if (f === log) asked++; return read(f); };
    p.running = () => ({ title: 'New words' });
    await pause(20); asked = 0; // the look at start-up is over
    await p.pull(true); const first = asked; assert.ok(first >= 1);
    d.files.set(log, mac.files.get(log)!); await p.pull(true);
    assert.equal(p.engine.canvasOf(A.path).reviews.length, 1);
    d.stat = stat;
  });
});

test('a phone whose settings are still in iCloud waits for them and then starts by itself', async () => {
  const w = devices(), mac = new MemStore(), m = w.mk(mac, 'surface-0001'); await m.open([A]);
  let file: any = null;
  await onPhone(async (p, d, saved) => {
    d.dirs.add('.srs'); for (const [f, t] of mac.files) d.files.set(f, t);
    await p.onload(); await p.start();
    assert.equal(p.engine, null); assert.ok(p.loadError);
    await p.settingsHere(); assert.equal(p.engine, null);
    file = { folder: '.srs', logSeen: true }; await p.settingsHere();
    assert.ok(p.engine); assert.equal(p.loadError, null); assert.deepEqual(saved, []);
  }, () => file);
});

test('the computer takes over what a phone changed as soon as its log comes: written once, and used at once', async () => {
  const Main = adapter<{ default: { prototype: any } }>('src/obsidian/main.ts').default, { SharedFile } = adapter<any>('src/core/settings-merge.ts');
  let disk: any = { folder: '.srs', vocab: { listenTimes: 3 } }, writes = 0, waiting = 0;
  const e = { id: '1', dev: 'iphone-11a5', type: 'settings.changed', data: { key: 'K1', changes: [{ path: ['vocab', 'listenTimes'], was: 3, now: 1 }, { path: ['folder'], was: '.srs', now: 'x' }] } };
  const events: any[] = [];
  const p = Object.assign(Object.create(Main.prototype), { app: { workspace: { getLeavesOfType: () => [] } }, device: 'surface-0001', languages: { readAgainSoon() {}, writeWaiting: async () => { waiting++; } }, session: null, paintCustomColors() {}, refresh() {}, serial: async (f: () => unknown) => f(),
    file: new SharedFile(async () => J(disk), async (d: unknown) => { writes++; disk = J(d); }),
    engine: { events, keeps: true, arrived: [], pull: async () => { if (events.length) return 0; events.push(e); p.engine.arrived = [e]; return 1; } } });
  p.data = await p.file.load();
  await p.pull(); await p.pull();
  assert.deepEqual(disk, { folder: '.srs', vocab: { listenTimes: 1 }, synced: { 'iphone-11a5': 'K1' } });
  assert.deepEqual([p.data.vocab.listenTimes, writes, waiting], [1, 1, 1]);
});

test('a small page: the panel is a whole page on a phone and stays in the sidebar on a computer; explanations stay on the computer', async () => {
  const Main = adapter<{ default: { prototype: any } }>('src/obsidian/main.ts').default, { row } = adapter<any>('src/obsidian/parts.ts');
  const root = { id: 'root' }, side = { id: 'side' };
  const go = async (phone: boolean, open: 'drawer' | 'page' | null, atEmpty: boolean) => {
    obsidian.Platform.isMobile = obsidian.Platform.isPhone = phone;
    try {
      const did: string[] = [], leaf = (name: string, where: unknown, type = 'x') => ({ name, getRoot: () => where, detach: () => did.push(`${name} closed`), setViewState: async () => { did.push(`${name} filled`); }, view: { getViewType: () => type } });
      const mine = open && leaf(open, open === 'page' ? root : side);
      const workspace = { rootSplit: root, getLeavesOfType: () => (mine ? [mine] : []), getMostRecentLeaf: () => leaf('here', root, atEmpty ? 'empty' : 'markdown'), getLeaf: () => leaf('new tab', root), getRightLeaf: () => leaf('sidebar', side), revealLeaf: async (l: { name: string }) => { did.push(`${l.name} shown`); }, setActiveLeaf: (l: { name: string }) => { did.push(`${l.name} active`); } };
      await Main.prototype.openView.call({ app: { workspace } });
      return did;
    } finally { obsidian.Platform.isMobile = obsidian.Platform.isPhone = false; }
  };
  assert.deepEqual(await go(true, 'drawer', false), ['drawer closed', 'new tab filled', 'new tab shown', 'new tab active']);
  assert.deepEqual(await go(true, null, true), ['here filled', 'here shown', 'here active']); // an empty tab is used, not left behind
  assert.deepEqual(await go(true, 'page', false), ['page shown', 'page active']);
  assert.deepEqual(await go(false, null, true), ['sidebar filled', 'sidebar shown']);
  assert.deepEqual(await go(false, 'drawer', true), ['drawer shown']);
  const texts = (phone: boolean) => { obsidian.Platform.isPhone = phone; try { const el = page(); row(el, { title: 'New word', hint: 'One you came across' }); row(el, { title: 'Words', sub: '10 met', hint: 'x' }); return el.all().map((e: any) => e.text).filter(Boolean); } finally { obsidian.Platform.isPhone = false; } };
  assert.deepEqual(texts(true), ['New word', 'Words', '10 met']);
  assert.deepEqual(texts(false), ['New word', 'One you came across', 'Words', '10 met']);
});
