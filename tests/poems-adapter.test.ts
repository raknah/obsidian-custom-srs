// The poems in Obsidian, against the stubs: the page, wandering, a word, what is written and what never is.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, notices, obsidian, type El } from './adapter.ts';
import { noteVault } from './note-vault.ts';

type AnyClass = new (...a: unknown[]) => any;
obsidian.Scope = class { all: ((e: unknown) => unknown)[] = []; keys: Record<string, () => unknown> = {}; register(m: string[] | null, k: string | null, f: (e?: unknown) => unknown) { if (k) this.keys[[...(m ?? []), k].join('+')] = f; else this.all.push(f); } };
const { PoemView, Poems } = adapter<{ PoemView: AnyClass; Poems: AnyClass }>('src/obsidian/poem-view.ts');
const { PoemModal } = adapter<{ PoemModal: AnyClass }>('src/obsidian/poem-modal.ts');
const tick = (ms = 8) => new Promise((r) => setTimeout(r, ms));

const poemNote = (title: string, more = '') => `---\ncards: poem\nlanguage: de\ntitle: ${title}\nauthor: Someone\n---\n${title} eins\nzwei drei\n\nvier\n${more}`;
const FULL = poemNote('Mond', '\n## Meaning\nmoon one\ntwo three\n\nfour\n\n## Words\n- zwei: two *old*\n\n## Today\n- Komm gut nach Hause: Get home safely\n');
let asked: string[] = [], reply: Record<string, unknown> = {};
beforeEach(() => {
  asked = []; reply = {}; notices.length = 0;
  obsidian.requestUrl = async (r: { url: string }) => {
    const u = decodeURIComponent(r.url).replaceAll('+', ' '); asked.push(u);
    const k = Object.keys(reply).find((x) => u.includes(x));
    if (!k) return { status: 404, json: null, text: '', headers: {}, arrayBuffer: new ArrayBuffer(0) };
    return { status: 200, json: reply[k], text: '', headers: { 'content-type': 'audio/mpeg' }, arrayBuffer: new ArrayBuffer(5000) };
  };
});

function world(files: Record<string, string>) {
  const v = noteVault(files), p = v.p, words: unknown[] = [], opened: string[] = [];
  p.poems = new Poems(p);
  p.app.vault.createBinary = async (path: string) => { v.disk.set(path, 'sound'); };
  p.app.vault.on = () => ({}); p.app.metadataCache.on = () => ({});
  p.app.metadataCache.getFirstLinkpathDest = (l: string) => v.file(l) ?? v.file(`languages/media/${l}`); p.app.vault.getResourcePath = (f: { path: string }) => `app://${f.path}`;
  p.app.workspace = { onLayoutReady: (f: () => void) => f(), requestSaveLayout() {} };
  Object.assign(p, { newWord: (w: string, l: string) => words.push([w, l]), openNoteAt: async (x: string) => { opened.push(x); }, openPoems: async (x: string) => { opened.push(`page ${x}`); } });
  const open = async (state: Record<string, unknown> = {}) => { const view = new PoemView({ app: p.app, detach() {} }, p); await view.onOpen(); await view.setState(state, {}); await tick(); return { view, el: view.contentEl as El }; };
  return { ...v, p, words, opened, open };
}
const texts = (el: El, cls: string) => el.querySelectorAll(`.${cls}`).map((e) => [e.text, ...e.all().map((x) => x.text)].join(''));
const press = async (el: El, label: string | RegExp) => { const b = el.all().find((e) => e.tag === 'button' && [e, ...e.all()].some((x) => (typeof label === 'string' ? x.text === label || x.attrs['aria-label'] === label : label.test(x.text)))); assert.ok(b, `no button ${label}`); await b.onclick({ preventDefault() {}, stopPropagation() {} }); await tick(); };

test('a poem is alone on its page; Meaning opens each line under its own, and closes again', async () => {
  const w = world({ 'x/mond.md': FULL }), { el } = await w.open({ poem: 'x/mond.md' });
  assert.deepEqual(texts(el, 'csrs-poem-line'), ['Mond eins', 'zwei drei', 'vier']);
  assert.deepEqual(texts(el, 'csrs-poem-mean'), []);
  assert.ok(!el.all().some((e) => e.text.includes('Komm gut')), 'what is said today waits for Meaning');
  await press(el, 'Meaning');
  assert.deepEqual(texts(el, 'csrs-poem-mean'), ['moon one', 'two three', 'four']);
  assert.ok(el.all().some((e) => e.text === 'Komm gut nach Hause'));
  await press(el, 'Meaning');
  assert.deepEqual(texts(el, 'csrs-poem-mean'), []);
});

test('nothing about poems is ever logged, counted or written by looking', async () => {
  const w = world({ 'x/mond.md': FULL, 'x/b.md': poemNote('B'), 'x/c.md': poemNote('C') }), before = JSON.stringify([...w.disk]), { el } = await w.open();
  for (let i = 0; i < 5; i++) { await press(el, 'Another'); await press(el, 'Meaning'); }
  assert.deepEqual(w.events, []); assert.equal(JSON.stringify([...w.disk]), before); assert.deepEqual(asked, []);
});

test('Another meets each poem before one returns; the page keeps its poem for the next start', async () => {
  const w = world({ 'x/a.md': poemNote('A'), 'y/b.md': poemNote('B'), 'z/c.md': poemNote('C'), 'z/other.md': '---\ncards: vocab\n---\nno' }), { el, view } = await w.open();
  const now = () => view.getState().poem as string, seen = [now()];
  for (let i = 0; i < 2; i++) { await press(el, 'Another'); seen.push(now()); }
  assert.deepEqual([...seen].sort(), ['x/a.md', 'y/b.md', 'z/c.md']);
  const again = await w.open(view.getState());
  assert.equal(again.view.getState().poem, seen[2]);
});

test('a word says what it means and that it is old, and goes to your words in the poem’s language', async () => {
  const w = world({ 'x/mond.md': FULL }), { el } = await w.open({ poem: 'x/mond.md' });
  const word = (t: string) => el.querySelectorAll('.csrs-poem-w').find((e) => e.text === t)!;
  word('zwei').onclick({ stopPropagation() {} }); await tick();
  const strip = texts(el, 'csrs-poem-word')[0];
  assert.match(strip, /two/); assert.match(strip, /nobody says/i);
  await press(el, 'Add to my words');
  assert.deepEqual(w.words, [['zwei', 'de']]);
  w.p.data.vocab = { languages: [] };
  word('drei').onclick({ stopPropagation() {} }); await tick();
  assert.ok(!el.all().some((e) => e.text === 'Add to my words'), 'a language he is not learning has no word notes');
});

test('emphasis in a gloss is drawn, not shown as asterisks; the fade is for opening the meaning, not for every drawing', async () => {
  const w = world({ 'x/mond.md': FULL.replace('two *old*', 'two; today *zwo* *old*') }), { el } = await w.open({ poem: 'x/mond.md' });
  await press(el, 'Meaning');
  assert.ok(el.querySelector('.csrs-poem-body')!.hasClass('is-opening'));
  el.querySelectorAll('.csrs-poem-w').find((e) => e.text === 'zwei')!.onclick({}); await tick();
  assert.ok(!el.querySelector('.csrs-poem-body')!.hasClass('is-opening'));
  const strip = el.querySelector('.csrs-poem-word')!;
  assert.ok(!strip.all().some((e) => e.text.includes('*'))); assert.equal(strip.querySelector('em')!.text, 'zwo');
});

test('your line goes into the note when you save it, and only that', async () => {
  const w = world({ 'x/mond.md': FULL }), { el } = await w.open({ poem: 'x/mond.md' });
  await press(el, 'Meaning');
  const box = el.querySelector('textarea')!; box.type('A lit window');
  assert.equal(w.disk.get('x/mond.md'), FULL);
  await press(el, 'Save');
  assert.equal(w.disk.get('x/mond.md'), `${FULL.trimEnd()}\n\n## What I see\nA lit window\n`);
});

test('a change to the note is on the page, but never takes away what you are typing', async () => {
  const w = world({ 'x/mond.md': FULL }), { el, view } = await w.open({ poem: 'x/mond.md' });
  w.disk.set('x/mond.md', FULL.replace('Mond eins', 'Mond zehn')); await view.noteChanged('x/mond.md'); await tick();
  assert.equal(texts(el, 'csrs-poem-line')[0], 'Mond zehn');
  await press(el, 'Meaning');
  const box = el.querySelector('textarea')!; box.type('half a tho');
  w.disk.set('x/mond.md', FULL); await view.noteChanged('x/mond.md'); await tick();
  assert.equal(el.querySelector('textarea')!.value, 'half a tho');
});

test('a note Obsidian has not indexed yet is drawn again when it has', async () => {
  const w = world({ 'x/mond.md': FULL }), real = w.p.app.metadataCache.getFileCache;
  w.p.app.metadataCache.getFileCache = () => null;
  const { el, view } = await w.open({ poem: 'x/mond.md' });
  assert.ok(!el.all().some((e) => e.text === 'Someone'));
  w.p.app.metadataCache.getFileCache = real; await view.noteChanged('x/mond.md'); await tick();
  assert.ok(el.all().some((e) => e.text === 'Someone'));
});

test('a recording that was stopped does not switch off the next one', async () => {
  const w = world({ 'x/mond.md': FULL.replace('Mond eins', '![[m.mp3]]\n\nMond eins'), 'media/m.mp3': '' }); w.p.app.metadataCache.getFirstLinkpathDest = () => w.file('media/m.mp3');
  const { el, view } = await w.open({ poem: 'x/mond.md' }), ends: (() => void)[] = [];
  view.voice.play = async (_p: unknown, _s: null, ended: () => void) => { ends.push(ended); };
  await press(el, 'Listen'); await press(el, 'Stop'); await press(el, 'Listen');
  ends[0](); await tick();
  assert.ok(el.all().some((e) => e.text === 'Stop'));
  await view.setState({ poem: 'x/mond.md' }, {}); ends[1](); await tick();
  assert.ok(el.all().some((e) => e.text === 'Listen'), 'it ends also when the page was drawn again');
});

test('with no poem there is a way to one; a note that lost its poem says so', async () => {
  const none = await world({}).open();
  assert.ok(none.el.button(/^$/) || true); assert.ok(none.el.all().some((e) => e.text === 'Find a poem'));
  const w = world({ 'x/a.md': '---\ncards: poem\n---\n' }), { el } = await w.open({ poem: 'x/a.md' });
  assert.ok(el.all().some((e) => /no poem in it/.test(e.text)));
});

test('a poem without a meaning can be translated on a press: marked, and only once', async () => {
  const w = world({ 'x/a.md': poemNote('A') }), { el } = await w.open({ poem: 'x/a.md' });
  reply = { '/v1/models': { data: [{ id: 'm' }] }, '/chat/': { choices: [{ message: { content: 'one\ntwo three\n\nfour' } }] } };
  await press(el, 'Meaning'); assert.deepEqual(asked, []);
  await press(el, /^Translate/); await tick(30);
  assert.match(w.disk.get('x/a.md')!, /## Meaning\n\*machine\*\none\ntwo three\n\nfour/);
  assert.deepEqual(texts(el, 'csrs-poem-mean'), ['one', 'two three', 'four']);
  assert.ok(el.all().some((e) => /machine/i.test(e.text)));
});

const PAGE = { parse: { title: 'Herbst (Rilke)', text: '<span id="ws-author">Rainer Maria Rilke</span><span id="ws-year">1906</span><div class="poem"><p>Die Blätter fallen<br />\nwie vοn weit</p></div><audio data-durationhint="51" data-mwtitle="H.ogg"><source src="//upload.wikimedia.org/H.ogg.mp3" type="audio/mpeg" /></audio>' } };
const COMMONS = { query: { pages: [{ title: 'File:H.ogg', imageinfo: [{ url: 'https://upload.wikimedia.org/H.ogg', descriptionurl: 'https://commons.wikimedia.org/wiki/File:H.ogg', extmetadata: { Artist: { value: 'A Reader' }, LicenseShortName: { value: 'CC BY-SA 3.0' } } }] }] } };
const modal = async (w: ReturnType<typeof world>) => { const m = new PoemModal(w.p.app, w.p); m.onOpen(); await tick(); return { m, el: m.contentEl as El }; };
const choose = async (el: El, t: RegExp) => { const r = el.all().find((e) => e.onclick && e.tag !== 'button' && [e, ...e.all()].some((x) => t.test(x.text))); assert.ok(r, `nothing called ${t}`); r.onclick({ preventDefault() {}, stopPropagation() {} }); await tick(20); };

test('a suggestion is fetched when picked, shown to be corrected, and becomes a note with its source and a credited voice', async () => {
  const w = world({}), { el, m } = await modal(w);
  assert.deepEqual(asked, [], 'suggestions ask nobody');
  reply = { 'page=Herbst (Rilke)': PAGE, 'commons.wikimedia.org/w/api.php': COMMONS, 'upload.wikimedia.org': {} };
  await choose(el, /^Herbst$/);
  assert.equal(w.disk.size, 0, 'nothing is written before Add');
  const box = el.querySelector('textarea')!;
  assert.equal(box.value, 'Die Blätter fallen\nwie vοn weit');
  assert.ok(el.all().some((e) => /vοn/.test(e.text) && e.tag !== 'textarea'), 'the word with a Greek letter in it is named');
  box.type('Die Blätter fallen\nwie von weit');
  await press(el, 'Add'); await tick(30);
  const t = w.disk.get('languages/poems/poem-herbst.md')!;
  assert.match(t, /cards: poem\nlanguage: de\ntitle: "Herbst"\nauthor: "Rainer Maria Rilke"\nyear: "1906"\nsource: "\[Wikisource\]\(https:\/\/de\.wikisource\.org\/wiki\/Herbst_%28Rilke%29\)"/);
  assert.match(t, /A Reader, CC BY-SA 3\.0/); assert.match(t, /!\[\[Herbst commons \w{6}\.mp3\]\]/); assert.match(t, /wie von weit\n$/);
  assert.equal(m.shut, true); assert.deepEqual(w.opened, ['page languages/poems/poem-herbst.md']);
});

test('a poem you have is among your own, and no longer a suggestion', async () => {
  const w = world({ 'x/h.md': '---\ncards: poem\nlanguage: de\ntitle: Herbst\nsource: [Wikisource](https://de.wikisource.org/wiki/Herbst_%28Rilke%29)\n---\nDie Blätter' }), { el, m } = await modal(w);
  const rows = el.querySelectorAll('.csrs-r-title').map((e) => e.text);
  assert.equal(rows.filter((t) => t === 'Herbst').length, 1); assert.equal(rows[0], 'Herbst'); assert.ok(rows.includes('Mondnacht'));
  await choose(el, /^Herbst$/);
  assert.equal(m.shut, true); assert.deepEqual(w.opened, ['page x/h.md']); assert.deepEqual(asked, []);
});

test('without its recording the poem is still added, and you are told', async () => {
  const w = world({}), { el } = await modal(w);
  reply = { 'page=Herbst (Rilke)': PAGE };
  await choose(el, /^Herbst$/); await press(el, 'Add'); await tick(30);
  assert.ok(w.disk.has('languages/poems/poem-herbst.md')); assert.ok(notices.some((n) => /recording/i.test(n)), notices.join());
});

test('a second poem of the same name gets its own note; the first is never overwritten', async () => {
  const w = world({ 'languages/poems/poem-herbst.md': 'mine' });
  const path = await w.p.poems.keep({ lang: 'de', title: 'Herbst', author: '', year: '', source: '', text: 'x' }, null);
  assert.equal(path, 'languages/poems/poem-herbst (2).md'); assert.equal(w.disk.get('languages/poems/poem-herbst.md'), 'mine');
});

test('a search asks only when you press Enter; a page with editions leads on, and its voice comes along', async () => {
  const w = world({}), { el } = await modal(w), box = el.querySelector('input')!;
  reply = { 'list=search': { query: { search: [{ title: 'Il pleure', snippet: 'x' }] } } };
  box.type('verlaine'); await tick(); assert.deepEqual(asked, []);
  box.fire('keydown', { key: 'Enter' }); await tick(20);
  assert.equal(asked.length, 1);
  reply = { 'page=Il pleure': { parse: { title: 'Il pleure', text: `<ul><li><a href="/wiki/R" title="Romances/Il pleure">x</a></li></ul>${PAGE.parse.text.slice(PAGE.parse.text.indexOf('<audio'))}` } } };
  await choose(el, /^Il pleure$/);
  reply = { 'page=Romances/Il pleure': { parse: { title: 'Romances/Il pleure', text: '<div class="poem"><p>Il pleure</p></div>' } } };
  await choose(el, /^Romances\/Il pleure$/);
  assert.equal(el.querySelector('textarea')!.value, 'Il pleure');
  assert.ok(el.all().some((e) => /recording/i.test(e.text)));
});

test('no answer is said, and leaves what you typed', async () => {
  const w = world({}), { el } = await modal(w), box = el.querySelector('input')!;
  box.type('rilke'); box.fire('keydown', { key: 'Enter' }); await tick(20);
  assert.ok(el.all().some((e) => /Wikisource answered 404/.test(e.text)));
  assert.equal(el.querySelector('input')!.value, 'rilke');
});
