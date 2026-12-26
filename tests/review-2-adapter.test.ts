// The second review of 2026-12-24, the Obsidian side (stubbed: tests/adapter.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, TFile } from './adapter.ts';
import { noteVault, plain, word } from './note-vault.ts';

const DE = { code: 'de', name: 'German', dir: 'ltr', now: true };
const texts = (w: any) => Object.values(w.lc.state().sentences).map((s: any) => s.text);

/** The plugin's own vault listeners, with an engine that only writes down what it is told, and a queue you can hold. */
function listeners() {
  const Main = adapter<{ default: new (app: any) => any }>('src/obsidian/main.ts').default;
  const on: Record<string, (...a: any[]) => void> = {}, told: any[][] = [], held: (() => Promise<unknown>)[] = [];
  const text = new Map<TFile, string>();
  const app: any = { vault: { on: (t: string, f: any) => { on[t] = f; }, cachedRead: async (f: TFile) => text.get(f) ?? '{}', getAbstractFileByPath: (p: string) => [...text.keys()].find((f) => f.path === p) ?? null, getFiles: () => [...text.keys()] },
    workspace: { on() {}, getLeavesOfType: () => [] }, metadataCache: {} };
  const p = new Main(app); p.app = app; p.run = (f: () => Promise<unknown>) => { held.push(f); }; p.refresh = () => {};
  p.renameBurst = () => {}; p.followFolder = () => {};
  const tell = (k: string) => async (...a: any[]) => { told.push([k, ...a]); };
  p.engine = { renamed: tell('renamed'), deleted: tell('deleted'), noteEdited: tell('noteEdited'), canvasChanged: async (path: string) => { told.push(['changed', path]); } };
  const files: string[] = [];
  p.languages = { renamed: tell('word renamed'), deleted() {}, fileChanged: (path: string) => { files.push(path); } };
  p.registerVaultEvents();
  const move = (f: TFile, to: string) => { const old = f.path; f.path = to; on.rename(f, old); };
  return { on, told, text, files, move, p, go: async () => { for (const f of held.splice(0)) await f(); } };
}

test('changes that wait in the queue keep the name the file had then', async () => {
  const w = listeners(), f = new TFile('a.canvas'), m = new TFile('v/a.md');
  w.text.set(f, '{}'); w.text.set(m, '');
  w.on.modify(f); w.move(f, 'b.canvas'); w.move(f, 'c.canvas'); w.move(m, 'v/b.md'); w.move(m, 'v/c.md'); w.on.delete(f);
  await w.go();
  assert.deepEqual(w.told, [['changed', 'a.canvas'], ['renamed', 'a.canvas', 'b.canvas'], ['renamed', 'b.canvas', 'c.canvas'], ['word renamed', 'v/a.md', 'v/b.md'], ['word renamed', 'v/b.md', 'v/c.md'], ['deleted', 'c.canvas']]);
});

test('a course file is heard of when it comes, changes, moves and goes', () => {
  const w = listeners(), f = new TFile('l/c.json');
  w.on.create(f); w.on.modify(f); w.move(f, 'l/d.json'); w.on.delete(f);
  assert.deepEqual(w.files, ['l/c.json', 'l/c.json', 'l/c.json', 'l/d.json', 'l/d.json']);
});

test('an embedded note edited, then renamed before its turn: both names get the new text', async () => {
  const w = listeners(), n = new TFile('n.md'); w.text.set(n, 'new'); w.p.embedded.set('n.md', 'old');
  w.on.modify(n); w.move(n, 'm.md'); await w.go();
  assert.equal(w.p.embedded.get('n.md'), 'new'); assert.equal(w.p.embedded.get('m.md'), 'new');
  assert.deepEqual(w.told.filter((x) => x[0] === 'noteEdited').map((x) => x[1]), ['n.md', 'm.md']);
});

test('a sentence typed over two lines stays a card', async () => {
  const w = noteVault({}); await w.look(); await w.lc.saveSentence(DE, 'Ich trinke Wasser.\nEs ist kalt.', 'mine'); await w.look();
  assert.deepEqual(texts(w), ['Ich trinke Wasser. Es ist kalt.']);
  assert.equal(await w.lc.saveSentence(DE, 'Ich trinke Wasser. Es ist kalt.', 'mine'), false, 'known already');
});

test('the sentence note renamed: new sentences go into it, and the old cards stay', async () => {
  const w = noteVault({}); await w.look();
  await w.lc.saveSentence(DE, 'Ich trinke Wasser.', 'mine', 'I drink water.'); await w.look();
  await w.move('l/german.md', 'l/deutsch.md'); await w.look();
  assert.equal(await w.lc.sentenceEnglish(DE, 'Ich trinke Wasser.'), 'I drink water.');
  await w.lc.saveSentence(DE, 'Morgen fahren wir nach Berlin.', 'mine'); await w.look();
  assert.deepEqual(texts(w), ['Ich trinke Wasser.', 'Morgen fahren wir nach Berlin.']); assert.deepEqual([...w.disk.keys()], ['l/deutsch.md']);
  await w.move('l/deutsch.md', 'l/german.md'); assert.deepEqual(plain(w.p.data.vocab.sentenceNotes), {}, 'back at its usual name: nothing to remember');
});

test('the languages folder renamed: sentences go on in the moved note', async () => {
  const w = noteVault({}); await w.look(); await w.lc.saveSentence(DE, 'Ich trinke Wasser.', 'mine'); await w.look();
  const Main = adapter<{ default: new (app: any) => any }>('src/obsidian/main.ts').default, main = new Main(w.p.app);
  main.data = w.p.data; main.data.folder = '.srs'; main.data.vocab = { sentenceNote: 'l/{language}.md' }; main.saveSettings = async () => {};
  main.followFolder('l', 'lang'); w.p.data = main.data;
  await w.move('l/german.md', 'lang/german.md'); await w.look();
  await w.lc.saveSentence(DE, 'Morgen fahren wir nach Berlin.', 'mine'); await w.look();
  assert.deepEqual([...w.disk.keys()], ['lang/german.md']); assert.equal(texts(w).length, 2);
});

test('a sentence deleted, and a similar one typed later: no history changes hands, also over a restart', async () => {
  const w = noteVault({}); await w.look(); await w.lc.saveSentence(DE, 'Ich trinke Wasser.', 'mine'); await w.look();
  const at = 'l/german.md', edit = (a: string, b: string) => { w.disk.set(at, w.disk.get(at)!.replace(a, b)); };
  edit('Wasser', 'kaltes Wasser'); await w.restart();
  assert.deepEqual(texts(w), ['Ich trinke kaltes Wasser.'], 'edited while Obsidian was closed: followed');
  const line = w.disk.get(at)!.split('\n').find((l) => l.startsWith('- '))!;
  edit(`${line}\n`, ''); await w.look(); await w.restart();
  w.disk.set(at, `${w.disk.get(at)}${line.replace('Wasser', 'Kaffee')}\n`); await w.look();
  assert.deepEqual(texts(w), []);
});

test('an outdated question cannot be answered: nothing is logged, and you are told', async () => {
  const w = noteVault({ 'v/a.md': word('der Apfel') }); await w.look(); const id = w.lc.state().paths['v/a.md'], n = w.events.length;
  for (const [q, path] of [[{ kind: 'moved', id, was: {}, paths: ['v/gone.md'] }, 'v/gone.md'], [{ kind: 'moved', id, was: {}, paths: ['v/a.md'] }, null], [{ kind: 'replaced', id, was: {}, paths: ['v/a.md'] }, 'v/a.md']] as const)
    await assert.rejects(w.lc.answer(q, path), /look again/);
  assert.equal(w.events.length, n);
});
