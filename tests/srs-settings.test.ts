// Custom SRS's page of settings: found by Obsidian's own settings search (since 1.13), and still drawn by itself in an older Obsidian.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, findable, obsidian, page, type El } from './adapter.ts';
import { Engine } from '../src/core/engine.ts';
import { SrsFiles } from '../src/core/files.ts';
import { GENERAL_SUBJECTS } from '../src/core/subjects.ts';
import { MemStore } from './stores.ts';

const Main = adapter<any>('src/obsidian/main.ts').default, { SrsSettingTab } = adapter<any>('src/obsidian/settings.ts');
const rest = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function open(o: { engine?: boolean } = {}) {
  const p = new Main({ workspace: { getLeavesOfType: () => [] } }); p.saveSettings = async () => {}; p.refresh = () => {}; p.paintWindow = () => {};
  if (o.engine !== false) {
    let now = Date.UTC(2026, 11, 29, 8), n = 0;
    p.engine = new Engine({ files: new SrsFiles(new MemStore(), '.srs', 'mac'), scope: { haem: [], path: [], epi: [] }, subjects: GENERAL_SUBJECTS, now: () => (now += 1000), offset: () => 120, newCid: () => `c_${++n}` });
    await p.engine.open([]);
  }
  const tab = new SrsSettingTab(p.app, p);
  const row = (name: string): El => tab.containerEl.all().find((e: El) => e.dataset.setting === name);
  return { p, tab, row };
}

test('a setting of every section is found by its name', async () => {
  const { tab } = await open();
  for (const name of ['Rating buttons', 'Exam date', 'Target recall', 'New canvases a day', 'Folders to include', 'Studying now', 'Subjects come from', 'Add a language', 'Often forgotten', 'DeepL key', 'Local model server', 'New facts a day', 'Scan the vault', 'Red', 'Folder for the log']) assert.ok(findable(tab, name).includes(name), name);
  assert.ok(findable(tab, 'cloze').includes('Cloze deletions'));
  assert.ok(findable(tab, 'dataview').includes('Card tag'), 'by a word of its description');
});

test('before the log is loaded the search works, and afterwards it finds more without being told', async () => {
  const s = await open({ engine: false });
  assert.ok(findable(s.tab, 'DeepL key').length); assert.deepEqual([...findable(s.tab, 'Target recall')], []);
  const kept = s.tab.getSettingDefinitions(); s.p.engine = (await open()).p.engine; await rest();
  s.tab.getSettingDefinitions = () => kept; assert.deepEqual([...findable(s.tab, 'Target recall')], ['Target recall']);
});

test('a page opened again from the same list shows what was changed meanwhile', async () => {
  const s = await open(); s.tab.page = 'learn'; s.tab.update();
  assert.equal(s.row('Hide text until Show').querySelector('.toggle')!.checked, true);
  await s.row('Hide text until Show').querySelector('.toggle')!.set(false); await rest();
  const kept = s.tab.settingItems; s.tab.getSettingDefinitions = () => kept; s.tab.update();
  assert.equal(s.row('Hide text until Show').querySelector('.toggle')!.checked, false);
});

test('an older Obsidian draws the cards and each section by itself, with the same rows', async () => {
  const was = obsidian.requireApiVersion; obsidian.requireApiVersion = () => false;
  try {
    const s = await open(); s.tab.containerEl = page(); s.tab.display();
    const cards = s.tab.containerEl.querySelectorAll('.csrs-settings-card'); assert.equal(cards.length, 9);
    const pages = s.tab.getSettingDefinitions().at(-1).items;
    for (const x of pages) {
      s.tab.go(x.id);
      const drawn = s.tab.containerEl.all().map((e: El) => e.dataset.setting).filter(Boolean);
      for (const g of x.items) for (const r of g.items) if (r.name) assert.ok(drawn.includes(r.name), `${x.name}: ${r.name}`);
    }
  } finally { obsidian.requireApiVersion = was; }
});

test('the dot of a flag shows its colour, though Obsidian draws a row before it is on the page', async () => {
  const s = await open(); s.tab.page = 'flags'; s.tab.update();
  assert.equal(s.row('Red').querySelector('.color-picker')!.value, '#fb464c');
});

test('Newest first is a switch, off at the start, kept in the log, and facts follow it', async () => {
  const s = await open(); s.tab.page = 'learn'; s.tab.update();
  assert.ok(findable(s.tab, 'newest').includes('Newest first'));
  const t = s.row('Newest first').querySelector('.toggle')!;
  assert.equal(t.checked, false); assert.equal(s.p.factSettings().newestFirst, false);
  await t.set(true); await rest();
  assert.deepEqual(s.p.engine.events.filter((e: any) => e.type === 'setting.set').map((e: any) => e.data), [{ key: 'scheduler.newestFirst', value: true }]);
  assert.equal(s.p.factSettings().newestFirst, true);
});
