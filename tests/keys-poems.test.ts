// Poems: the keys the reminder shows are the keys that work, on the page and while learning one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, doc, obsidian, type El } from './adapter.ts';
import { agree, at, eventOf, names, seen, wait, type Stage } from './key-check.ts';
import { noteVault } from './note-vault.ts';

type AnyClass = new (...a: unknown[]) => any;
const { PoemView, Poems } = adapter<{ PoemView: AnyClass; Poems: AnyClass }>('src/obsidian/poem-view.ts');
const { PoemLearnView } = adapter<{ PoemLearnView: AnyClass }>('src/obsidian/poem-learn-view.ts');
const { PoemLessons } = adapter<{ PoemLessons: AnyClass }>('src/obsidian/poem-lessons.ts');
const note = (t: string) => `---\ncards: poem\nlanguage: de\ntitle: ${t}\nauthor: Someone\n---\n![[m.mp3]]\n\nDer ${t} ist da.\nIch bin noch wach.\n\nKomm bald.\n\n## Meaning\nIt is here.\nI am still awake.\n\nCome soon.\n\n## Words\n- wach: awake\n`;
const settle = async () => { for (let i = 0; i < 6; i++) await wait(1); };

function vault(poems = ['Mond']) {
  doc.activeElement = null;
  const v = noteVault({ ...Object.fromEntries(poems.map((t) => [`p/${t}.md`, note(t)])), 'media/m.mp3': 'x' }), p = v.p, calls: unknown[] = [];
  p.engine.settings = { scheduler: { learnAhead: 20 } }; p.poems = new Poems(p); p.lessons = new PoemLessons(p); p.lessons.settleSoon = () => {};
  p.app.vault.on = () => ({}); p.app.metadataCache.on = () => ({}); p.app.metadataCache.getFirstLinkpathDest = (l: string) => v.file(`media/${l}`); p.app.vault.getResourcePath = (f: { path: string }) => `app://${f.path}`;
  p.app.workspace = { requestSaveLayout() {}, onLayoutReady: (f: () => void) => f() };
  Object.assign(p, { refreshPanel() {}, bottomBar: { update() {} }, openNoteAt: async (x: string) => { calls.push(x); }, openPoems: async (...x: unknown[]) => { calls.push(x); }, openPoemLearn: async (x: string) => { calls.push(['learn', x]); }, newWord() {} });
  return { v, p, calls };
}
const stage = (view: any, calls: unknown[], more: () => unknown): Stage => ({ keys: () => view.keys(), press: (k) => { view.onKey(eventOf(k, at(view.contentEl as El))); }, sees: () => JSON.stringify([seen(view.contentEl), calls, more()]) });

async function lesson(before: string[] = []): Promise<Stage> {
  const { v, p, calls } = vault(); await p.lessons.readAll(); await p.lessons.begin('p/Mond.md');
  const leaf = { app: p.app, detach() { calls.push('closed'); } }, view = new PoemLearnView(leaf, p); view.app ??= p.app; view.leaf ??= leaf;
  view.voice.play = async () => { calls.push('heard'); }; view.voice.say = () => { calls.push('heard'); }; view.voice.can = () => true;
  await view.onOpen(); view.begin('p/Mond.md', 0); await settle();
  const s = stage(view, calls, () => [v.events.length, view.i, view.stage]);
  for (const k of before) { await s.press(k); await settle(); }
  return s;
}
test('learning a poem: met, its first letters, the answer, the next cue and the end', async () => {
  assert.ok(names(await agree('met', () => lesson())).includes('Cover it'));
  assert.ok(names(await agree('its first letters', () => lesson([' ']))).includes('Look again'));
  await agree('the answer', () => lesson([' ', ' ']));
  assert.ok(names(await agree('the next one', () => lesson([' ', ' ', '4']))).includes('Undo'));
  assert.ok(names(await agree('asked from its cue', () => lesson([' ', ' ', '1', ' ', ' ', '4']))).includes('First letters'));
  assert.deepEqual([...names(await agree('the end', () => lesson([' ', ' ', '4', ' ', ' ', '4'])))], ['Undo', 'Close']);
});

async function open(poems: string[], act: (view: any, el: El) => unknown = () => {}): Promise<Stage & { view: any }> {
  const { v, p, calls } = vault(poems), view = new PoemView({ app: p.app, detach() {} }, p);
  await p.lessons.readAll(); await view.onOpen(); await view.setState({ poem: `p/${poems[0]}.md` }, {}); await settle();
  view.listen = () => { calls.push('listen'); }; view.tap = () => { calls.push('tap'); };
  await act(view, view.contentEl); await settle();
  return { view, ...stage(view, calls, () => [v.events.length, view.path, view.meaning, !!view.memory, !!view.marking, view.word]) };
}
test('a poem on its page: alone, among others, with a word open, and from memory', async () => {
  assert.ok(!names(await agree('alone', () => open(['Mond']))).includes('Another poem'));
  assert.ok(names(await agree('among others', () => open(['Mond', 'Stern', 'Wald']))).includes('Another poem'));
  assert.ok(names(await agree('after another', () => open(['Mond', 'Stern', 'Wald'], (view) => view.wanderOn()))).includes('The one before'));
  assert.ok(names(await agree('a word', () => open(['Mond'], (_v, el) => { el.querySelectorAll('.csrs-poem-w').find((e) => e.text === 'wach')!.onclick({ stopPropagation() {} }); }))).includes('Close the word'));
  assert.ok(names(await agree('from memory', () => open(['Mond'], (view) => view.fromMemory()))).includes('First letters'));
  await agree('all of it', () => open(['Mond'], async (view) => { view.fromMemory(); for (let i = 0; i < 3; i++) view.uncover(); }));
});
void obsidian;
