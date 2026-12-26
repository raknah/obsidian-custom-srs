// The add-word window, run against stubs: what is asked, what is written, and what is never overwritten.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, El, notices, obsidian, TFile } from './adapter.ts';
import { WordSearch, readDictionary, type OwnEntry } from '../src/core/word-search.ts';
import { DEFAULT_VOCAB, parseConcept } from '../src/core/vocab.ts';

obsidian.Scope = class { keys: Record<string, () => unknown> = {}; register(m: string[], k: string, f: () => unknown) { this.keys[[...m, k].join('+')] = f; } };
const { NewWordModal } = adapter<{ NewWordModal: new (app: unknown, plugin: unknown, word?: string) => any }>('src/obsidian/new-word-modal.ts');
const DICT = readDictionary('θάλασσα\tn\t500\nπίνω\tv\t460\nπεινώ\tv\t400\nσπίτι\tn\t600\n');
const HOUSE = '---\ncards: vocab\nel: το σπίτι\n---\n\n## el\n- Πάω σπίτι.\n\n## Memory\nmine\n\n## en\nhouse\n';
const LANGS = [{ code: 'el', name: 'Greek', dir: 'ltr' as const, now: true }, { code: 'de', name: 'German', dir: 'ltr' as const, now: true }];
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

function world(o: { wait?: (url: string) => Promise<void> | undefined; model?: string } = {}) {
  const files = new Map<string, string>([['languages/vocabulary/vocabulary-house.md', HOUSE]]), store = new Map<string, unknown>(), asked: string[] = [];
  const S = { ...DEFAULT_VOCAB, languages: LANGS };
  const concepts = () => [...files].map(([p, t]) => { const fm = Object.fromEntries((t.split('---')[1] ?? '').split('\n').map((l) => l.split(': ')).filter((x) => x.length === 2)); return parseConcept(p, t, fm, S).concept!; }).filter(Boolean);
  obsidian.requestUrl = async (r: { url: string; body?: string }) => {
    const u = decodeURIComponent(r.url); asked.push(u); await o.wait?.(u);
    const ok = (json: unknown) => ({ status: 200, json, text: JSON.stringify(json), headers: {} });
    if (u.includes('/definition/θάλασσα')) return ok({ el: [{ partOfSpeech: 'Noun', definitions: [{ definition: 'sea' }] }] });
    if (u.includes('/definition/πίνω')) return ok({ el: [{ partOfSpeech: 'Verb', definitions: [{ definition: 'to drink' }] }] });
    if (u.includes('page=θάλασσα')) return ok({ parse: { text: '<h2 id="Greek"></h2><span class="IPA">/ˈθalasa/</span><h3 id="Noun"></h3><abbr title="feminine gender">f</abbr><ol></ol>' } });
    if (u.includes('tatoeba')) return ok({ results: [{ id: 1, text: 'Η θάλασσα είναι μπλε.', user: { username: 'a' }, license: 'CC0', translations: [[{ lang: 'eng', text: 'The sea is blue.' }]] }] });
    if (u.includes('/chat/')) return ok({ choices: [{ message: { content: o.model ?? 'x' } }] });
    return { status: 404, json: null, text: '', headers: {} };
  };
  const vault = {
    adapter: {}, getAbstractFileByPath: (p: string) => (files.has(p) ? new TFile(p) : null), getResourcePath: () => 'x',
    create: async (p: string, t: string) => { if (files.has(p)) throw new Error('exists'); files.set(p, t); return new TFile(p); },
  };
  const app = { scope: {}, vault, loadLocalStorage: (k: string) => store.get(k) ?? null, saveLocalStorage: (k: string, v: unknown) => store.set(k, v), fileManager: { processFrontMatter: async () => {} } };
  const plugin = {
    app, vocabSettings: () => S, noteCardSettings: () => ({ property: 'cards' }), openNoteAt: async () => {},
    wordSearch: async (code: string) => new WordSearch(code, concepts().flatMap((c): OwnEntry[] => (c.headwords[code] ?? []).map((w) => ({ path: c.path, word: w, forms: [], english: c.base }))), code === 'el' ? DICT : []),
    languages: { mine: new Set<string>(), deeplKey: '', allConcepts: concepts, ensureFolder: async () => {}, resourceUrl: () => null, editNote: async (p: string, f: (t: string) => string) => { files.set(p, f(files.get(p)!)); } },
  };
  const open = async (word = '') => { const m = new NewWordModal(app, plugin, word); m.onOpen(); await tick(); const el = m.contentEl as El;
    const box = el.querySelector('input.csrs-add-box')!;
    return { m, el, box, enter: async (t: string) => { box.type(t); box.fire('keydown', { key: 'Enter' }); await tick(20); }, press: (k: string) => m.scope.keys[k]() }; };
  return { files, asked, open, store };
}

test('typed in Latin letters, Enter, Cmd+Enter: one note with article, sound, example and its English; ready for the next', async () => {
  const w = world(), a = await w.open();
  await a.enter('8alassa');
  assert.equal(a.el.querySelector('input.csrs-add-word')!.value, 'η θάλασσα');
  a.press('Mod+Enter'); a.press('Mod+Enter'); await tick(20);
  assert.equal(w.files.size, 2, 'pressed twice, written once');
  const t = w.files.get('languages/vocabulary/vocabulary-sea.md')!;
  assert.match(t, /^el: η θάλασσα$/m); assert.match(t, /\/ˈθalasa\//); assert.match(t, /- Η θάλασσα είναι μπλε\.\n {4}- The sea is blue\./);
  assert.doesNotMatch(t, /^## de/m, 'only the language he typed');
  assert.equal(a.box.value, ''); assert.equal(a.el.querySelector('input.csrs-add-word'), null);
  assert.equal(a.el.querySelectorAll('.csrs-add-row').length, 1);
  assert.match(notices.at(-1)!, /η θάλασσα added/);
});

test('two words that sound the same are asked about; letters that are no Greek word are never written as one', async () => {
  const w = world(), a = await w.open();
  await a.enter('pino');
  assert.equal(a.el.querySelectorAll('.csrs-add-hit').length, 2);
  assert.equal(w.asked.length, 0, 'nothing is looked up before he chooses');
  await a.enter('hospital');
  assert.match(a.el.querySelector('.csrs-add-says')!.all().map((e) => e.text).join(' '), /No Greek word/);
  a.press('Mod+Enter'); await tick();
  assert.equal(w.files.size, 1);
});

test('a word you have opens at once, and only what it lacks is added', async () => {
  const w = world(), a = await w.open();
  await a.enter('spiti');
  assert.ok(a.el.querySelector('.csrs-newword-known'));
  assert.ok(!w.asked.some((u) => u.includes('definition')));
  a.press('Mod+Enter'); await tick();
  assert.equal(w.files.get('languages/vocabulary/vocabulary-house.md'), HOUSE, 'nothing to add, nothing written');
  a.el.querySelector('input.csrs-add-example')!.type('Το σπίτι είναι μικρό.');
  a.press('Mod+Enter'); await tick(20);
  assert.equal(w.files.get('languages/vocabulary/vocabulary-house.md'), HOUSE.replace('- Πάω σπίτι.\n', '- Πάω σπίτι.\n- Το σπίτι είναι μικρό.\n'));
});

test('an answer to an earlier word is dropped', async () => {
  let free!: () => void;
  const held = new Promise<void>((r) => { free = r; });
  const w = world({ wait: (u) => (u.includes('/definition/πίνω') ? held : undefined) }), a = await w.open();
  await a.enter('πίνω');
  await a.enter('θάλασσα');
  free(); await tick(20);
  assert.equal(a.el.querySelector('input.csrs-add-word')!.value, 'η θάλασσα');
});

test('the local model comes late and never over what you typed or what the dictionary said', async () => {
  let free!: () => void;
  const held = new Promise<void>((r) => { free = r; });
  const w = world({ wait: (u) => (u.includes('/chat/') ? held : undefined), model: '{"english":"ocean","kind":"noun","pictures":["waves"]}' }), a = await w.open();
  await a.enter('θάλασσα');
  a.el.querySelector('input.csrs-add-english')!.type('the sea');
  free(); await tick(20);
  assert.equal(a.el.querySelector('input.csrs-add-english')!.value, 'the sea');
});

test('Escape clears first and closes only an empty window', async () => {
  const a = await world().open();
  let closed = 0; a.m.close = () => { closed++; };
  await a.enter('θάλασσα');
  a.press('Escape'); assert.deepEqual([closed, a.box.value], [0, '']);
  a.press('Escape'); assert.equal(closed, 1);
});

// The fourth review, 2026-12-25.
test('a word note moved or renamed in this session is still found when its word is typed', async () => {
  const Main = adapter<any>('src/obsidian/main.ts').default;
  const w = world(), S = { ...DEFAULT_VOCAB, languages: LANGS }, A = 'languages/vocabulary/vocabulary-house.md', B = 'languages/vocabulary/home/vocabulary-house.md';
  let at = A;
  const concept = () => parseConcept(at, HOUSE, { cards: 'vocab', el: 'το σπίτι' }, S).concept!;
  const main = new Main({}); main.manifest = { dir: 'x' };
  main.app = { vault: { adapter: { read: async () => '' } } }; main.vocabSettings = () => S; main.languages = { allConcepts: () => [concept()] };
  const a = await w.open(); a.m.plugin.wordSearch = (c: string) => main.wordSearch(c); a.m.plugin.languages.allConcepts = () => [concept()];
  await a.enter('σπίτι'); assert.ok(a.el.querySelector('.csrs-newword-known'), 'found before the move');
  a.press('Escape'); at = B;
  await a.enter('σπίτι');
  assert.ok(a.el.querySelector('.csrs-newword-known'), `after the move the window shows: ${JSON.stringify(a.el.all().map((e: any) => e.text).filter(Boolean).slice(-6))}`);
});
test('a headword you corrected in the note is known by its new spelling', async () => {
  const Main = adapter<any>('src/obsidian/main.ts').default;
  const S = { ...DEFAULT_VOCAB, languages: LANGS }; let hw = 'το σπιτη';
  const main = new Main({}); main.manifest = { dir: 'x' };
  main.app = { vault: { adapter: { read: async () => '' } } }; main.vocabSettings = () => S;
  main.languages = { allConcepts: () => [parseConcept('a.md', HOUSE, { cards: 'vocab', el: hw }, S).concept!] };
  await main.wordSearch('el'); hw = 'το σπίτι';
  assert.equal((await main.wordSearch('el')).own('σπίτι'), 'a.md');
});
test('a suggestion whose note is gone says so', async () => {
  const w = world(), a = await w.open();
  a.m.showOwn('languages/vocabulary/gone.md');
  assert.match(a.el.querySelector('.csrs-add-says')!.all().map((e) => e.text).join(' '), /moved or deleted/);
});
test('the next word typed while the first is being saved stays in the box', async () => {
  let free!: () => void; const held = new Promise<void>((r) => { free = r; });
  const w = world(), a = await w.open();
  await a.enter('θάλασσα');
  const make = a.m.app.vault.create; a.m.app.vault.create = async (p: string, t: string) => { await held; return make(p, t); };
  a.press('Mod+Enter'); await tick();
  a.box.type('πίνω'); free(); await tick(20);
  assert.equal(w.files.size, 2); assert.equal(a.box.value, 'πίνω');
});
test('another word written over the proposed one does not keep its IPA', async () => {
  const w = world(), a = await w.open();
  await a.enter('θάλασσα');
  a.el.querySelector('input.csrs-add-word')!.type('το πέλαγος');
  a.press('Mod+Enter'); await tick(20);
  const t = w.files.get('languages/vocabulary/vocabulary-sea.md')!;
  assert.doesNotMatch(t, /ˈθalasa/, t); assert.doesNotMatch(t, /Η θάλασσα είναι/, t);
});
test('a corrected article keeps the IPA and the example, and so does the proposed word typed back', async () => {
  const w = world(), a = await w.open();
  await a.enter('θάλασσα');
  const f = a.el.querySelector('input.csrs-add-word')!;
  f.type('το πέλαγος'); f.type('την θάλασσα');
  a.press('Mod+Enter'); await tick(20);
  const t = w.files.get('languages/vocabulary/vocabulary-sea.md')!;
  assert.match(t, /ˈθalasa/); assert.match(t, /Η θάλασσα είναι/);
});
test('an example you wrote yourself stays when you change the word', async () => {
  const w = world(), a = await w.open();
  await a.enter('θάλασσα');
  a.el.querySelector('input.csrs-add-example')!.type('Το πέλαγος είναι βαθύ.');
  a.el.querySelector('input.csrs-add-word')!.type('το πέλαγος');
  a.press('Mod+Enter'); await tick(20);
  assert.match(w.files.get('languages/vocabulary/vocabulary-sea.md')!, /Το πέλαγος είναι βαθύ/);
});
test('a second accepted form (a | b) means the same in a note that exists as in a new one', async () => {
  const S = { ...DEFAULT_VOCAB, languages: LANGS }, w = world(), a = await w.open();
  const fm: any = { cards: 'vocab', el: 'το σπίτι' };
  a.m.app.fileManager.processFrontMatter = async (_f: unknown, g: (x: any) => void) => g(fm);
  await a.m.merge('languages/vocabulary/vocabulary-house.md', { english: 'house', headwords: { de: 'der Arzt | die Ärztin' }, ipa: {}, sentences: {}, credits: [] }, {});
  const c = parseConcept('a.md', w.files.get('languages/vocabulary/vocabulary-house.md')!, fm, S).concept!;
  assert.deepEqual([...c.headwords.de], ['der Arzt', 'die Ärztin']);
});
