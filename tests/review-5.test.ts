// Faults found on 2026-12-26 (fifth review): number fields in Settings, and settings that arrive from another device
// while you change one. Stubs, not Obsidian.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, notices, type El } from './adapter.ts';
import { MemStore } from './stores.ts';
import { Engine } from '../src/core/engine.ts';
import { SrsFiles } from '../src/core/files.ts';
import { GENERAL_SUBJECTS } from '../src/core/subjects.ts';
import { SharedFile } from '../src/core/settings-merge.ts';

const J = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const rest = (ms = 5) => new Promise((r) => setTimeout(r, ms));

// ---- number fields ---------------------------------------------------------------------------------------------------

async function settings(section: string) {
  notices.length = 0;
  const { SrsSettingTab } = adapter<any>('src/obsidian/settings.ts'), { DEFAULT_VOCAB } = adapter<any>('src/core/vocab.ts');
  let now = Date.UTC(2026, 11, 26, 8), n = 0, queue: Promise<unknown> = Promise.resolve();
  const eng = new Engine({ files: new SrsFiles(new MemStore(), '.srs', 'mac'), scope: { haem: [], path: [], epi: [] }, subjects: GENERAL_SUBJECTS, now: () => (now += 1000), offset: () => 120, newCid: () => `c_${++n}` });
  await eng.open([]);
  const p: any = { engine: eng, data: {}, saveSettings: async () => {}, refresh() {}, languages: null, run: (t: () => Promise<unknown>) => { queue = queue.then(t); }, vocabSettings: () => ({ ...DEFAULT_VOCAB, ...p.data.vocab }) };
  const tab = new SrsSettingTab({}, p); tab[section](tab.containerEl);
  const field = (name: string, at = 0): El => tab.containerEl.all().find((e: El) => e.dataset.setting === name).querySelectorAll('input')[at];
  /** Typed, and the field left; `wait: false`: the next one follows before the log is written. */
  const put = async (name: string, v: string, o: { at?: number; wait?: boolean } = {}) => { const f = field(name, o.at); f.value = v; f.fire('change'); if (o.wait !== false) { await queue; await rest(1); } };
  return { eng, p, field, put, logged: () => eng.events.filter((e: any) => e.type === 'setting.set').map((e: any) => [e.data.key, e.data.value]) };
}

test('a number changed and changed back on the same page is saved both times', async () => {
  const s = await settings('learnSection'), name = 'Minutes for due canvases';
  await s.put(name, '45'); assert.equal(s.eng.settings.daily.capMinutes, 45);
  await s.put(name, '60'); assert.equal(s.eng.settings.daily.capMinutes, 60);
  await s.put(name, '60'); await s.put(name, '30', { wait: false }); await s.put(name, '60');
  assert.equal(s.eng.settings.daily.capMinutes, 60);
  assert.deepEqual(s.logged(), [45, 60, 30, 60].map((v) => ['daily.capMinutes', v]), 'the same value again writes nothing');
});

test('an exam date set by mistake and emptied again is gone', async () => {
  const s = await settings('learnSection');
  await s.put('Exam date', '2027-01-10'); assert.equal(s.eng.settings.scheduler.examDate, '2027-01-10');
  await s.put('Exam date', ''); assert.equal(s.eng.settings.scheduler.examDate, null);
  await s.put('Exam date', ''); assert.equal(s.logged().length, 2);
});

test('an emptied field is not 0: the value in force comes back, and you are told', async () => {
  const s = await settings('learnSection'), name = 'Learn ahead (minutes)';
  await s.put(name, '15'); await s.put(name, ' ');
  assert.equal(s.eng.settings.scheduler.learnAhead, 15); assert.equal(s.field(name).value, '15'); assert.equal(notices.length, 1);
  await s.put(name, '0'); assert.equal(s.eng.settings.scheduler.learnAhead, 0, 'a 0 he types is one');
});

test('the same for the numbers under Languages; one too large shows what was saved', async () => {
  const s = await settings('languages'), v = () => s.p.data.vocab ?? {};
  await s.put('New words a day', ''); assert.equal(v().newPerDay, undefined); assert.equal(s.field('New words a day').value, '10');
  await s.put('New words a day', '7'); await s.put('New words a day', ''); assert.equal(v().newPerDay, 7); assert.equal(s.field('New words a day').value, '7');
  await s.put('New words a day', '500'); assert.equal(v().newPerDay, 200); assert.equal(s.field('New words a day').value, '200');
  await s.put('New words a day', '0'); assert.equal(v().newPerDay, 0);
  await s.put('Sentences per round', 'many'); assert.equal(v().sentencesPerRound, undefined);
});

// ---- settings from another device ------------------------------------------------------------------------------------

test('a change made while the other device\'s file is being read is kept, and so are the other device\'s', async () => {
  let disk: any = { a: 1, b: 1, c: 1 };
  const f = new SharedFile(async () => { const d = J(disk); await rest(6); return d; }, async (d) => { disk = J(d); }), mine: any = await f.load();
  disk = { a: 1, b: 3 };
  const ext = f.changed(mine, (next) => { for (const k of Object.keys(mine)) delete mine[k]; Object.assign(mine, next); });
  await rest(1); mine.a = 9; await Promise.all([ext, f.save(mine)]);
  assert.deepEqual([disk, mine], [{ a: 9, b: 3 }, { a: 9, b: 3 }]);
});

test('Custom SRS: a settings page that is open goes on with the settings that arrived', async () => {
  const Main = adapter<{ default: { prototype: any } }>('src/obsidian/main.ts').default;
  let disk: any = { folder: '.srs', recallView: 'off', foldSidebar: true, putOff: { day: 'x' } };
  const p = Object.assign(Object.create(Main.prototype), { app: {}, engine: null, languages: null, paintCustomColors() {}, refresh() {},
    file: new SharedFile(async () => { const d = J(disk); await rest(4); return d; }, async (d) => { disk = J(d); }) });
  p.data = await p.file.load();
  const page = p.data; // what the open page holds
  disk = { folder: '.srs', recallView: 'off', foldSidebar: false };
  const ext = p.onExternalSettingsChange(); await rest(1); page.recallView = 'hidden-text'; await Promise.all([ext, p.saveSettings()]);
  assert.deepEqual(disk, { folder: '.srs', recallView: 'hidden-text', foldSidebar: false }); assert.deepEqual(J(p.data), disk);
  page.recallView = 'off'; await p.saveSettings(); assert.equal(disk.recallView, 'off');
});
