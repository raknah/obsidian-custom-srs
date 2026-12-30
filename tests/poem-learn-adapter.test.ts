// Learning a poem in Obsidian, against the stubs: what is asked, heard, logged and written.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, notices, obsidian, type El } from './adapter.ts';
import { noteVault, plain } from './note-vault.ts';

type AnyClass = new (...a: unknown[]) => any;
obsidian.Scope = class { all: ((e: unknown) => unknown)[] = []; register(_m: string[] | null, _k: string | null, f: (e?: unknown) => unknown) { this.all.push(f); } };
const { PoemView, Poems } = adapter<{ PoemView: AnyClass; Poems: AnyClass }>('src/obsidian/poem-view.ts');
const { PoemLearnView } = adapter<{ PoemLearnView: AnyClass }>('src/obsidian/poem-learn-view.ts');
const { PoemLessons } = adapter<{ PoemLessons: AnyClass }>('src/obsidian/poem-lessons.ts');
const { PoemVoice } = adapter<{ PoemVoice: AnyClass }>('src/obsidian/poem-voice.ts');
const tick = (ms = 8) => new Promise((r) => setTimeout(r, ms));
const NOTE = '---\ncards: poem\nlanguage: de\ntitle: Mond\nauthor: Someone\n---\n![[m.mp3]]\n\nDer Mond ist da.\nIch bin noch wach.\n\nKomm bald.\n\n## Meaning\nThe moon is here.\nI am still awake.\n\nCome soon.\n\n## Words\n- wach: awake\n';
beforeEach(() => { notices.length = 0; });

async function world(note = NOTE, more: Record<string, string> = {}) {
  const v = noteVault({ 'p/mond.md': note, 'media/m.mp3': 'x', ...more }), p = v.p, opened: unknown[] = [], heard: (number | string | null)[] = [];
  const { DEFAULT_VOCAB } = adapter<any>('src/core/vocab.ts');
  p.engine.settings = { scheduler: { learnAhead: 20 } }; void DEFAULT_VOCAB;
  p.poems = new Poems(p); p.lessons = new PoemLessons(p); p.lessons.settleSoon = () => {};
  p.app.vault.on = () => ({}); p.app.metadataCache.on = () => ({});
  p.app.metadataCache.getFirstLinkpathDest = (l: string) => v.file(`media/${l}`); p.app.vault.getResourcePath = (f: { path: string }) => `app://${f.path}`;
  p.app.workspace = { requestSaveLayout() {} };
  Object.assign(p, { refreshPanel() {}, bottomBar: { update() {} }, openNoteAt: async (x: string) => { opened.push(x); }, openPoems: async (...x: unknown[]) => { opened.push(x); }, openPoemLearn: async (x: string) => { opened.push(['learn', x]); } });
  await p.lessons.readAll();
  const learn = async (path: string | null = 'p/mond.md', extra = 0) => {
    const leaf = { app: p.app, detach() { opened.push('closed'); } }, view = new PoemLearnView(leaf, p); view.app ??= p.app; view.leaf ??= leaf;
    view.voice.play = async (_p: unknown, step: number) => { heard.push(step); }; view.voice.say = (t: string) => { heard.push(t); };
    await view.onOpen(); view.begin(path, extra); await tick();
    const el = view.contentEl as El, key = async (k: string) => { view.onKey({ key: k, code: '', target: null, preventDefault() {} }); await tick(); };
    return { view, el, key, text: () => el.all().map((e) => e.text).filter(Boolean).join(' | ') };
  };
  return { ...v, p, opened, heard, learn, types: () => v.events.map((e: any) => e.type) };
}
const press = async (el: El, label: string) => { const b = el.all().find((e) => e.tag === 'button' && [e, ...e.all()].some((x) => x.text === label)); assert.ok(b, `no button ${label}`); await b.onclick({ preventDefault() {}, stopPropagation() {} }); await tick(); };

test('a new sentence is met with its meaning and its voice, then its first letters, then said and rated; the next has it as its cue', async () => {
  const w = await world(); await w.p.lessons.begin('p/mond.md');
  assert.deepEqual(w.types(), ['poem.added']);
  const { el, key, text, view } = await w.learn();
  assert.match(text(), /How Mond begins.*Der Mond ist da\..*The moon is here/); assert.deepEqual(w.heard, [0]);
  await press(el, 'Cover it');
  assert.ok(!text().includes('Der Mond')); assert.deepEqual(el.querySelectorAll('.csrs-poem-gap').map((g) => g.all().map((x) => x.text).join('')), ['D', 'M', 'i', 'd']);
  await key('h'); assert.match(text(), /Der Mond ist da/); await key(' '); await key(' ');
  assert.match(text(), /Der Mond ist da.*Again.*Good/); assert.deepEqual(w.heard, [0, 0, 0]);
  assert.ok(!w.types().includes('poem.review')); await key('4');
  assert.deepEqual(w.types(), ['poem.added', 'poem.review']);
  assert.match(text(), /Der Mond ist da\..*Ich bin noch wach\..*awake/); assert.equal(w.heard.at(-1), 1);
  assert.equal(view.progress().detail, '2 of 2');
});

test('one that was not known comes back in the same session, from its cue alone; undo takes it back', async () => {
  const w = await world(); await w.p.lessons.begin('p/mond.md'); const { key, text } = await w.learn();
  await key(' '); await key(' '); await key('1'); await key(' '); await key(' '); await key('4');
  assert.match(text(), /What comes next\?|How does Mond begin\?/); assert.ok(!text().includes('Der Mond ist da'));
  await key('h'); assert.ok(!text().includes('Der Mond ist da'));
  await key('z'); assert.equal(w.types().at(-1), 'poem.undone'); assert.match(text(), /Ich bin noch wach/);
});

test('at the end: how far you are, one more if you want, and a moment for a line you know, kept in the note', async () => {
  const w = await world(); await w.p.lessons.begin('p/mond.md'); const { el, key, text } = await w.learn();
  for (let i = 0; i < 2; i++) { await key(' '); await key(' '); await key('4'); }
  assert.match(text(), /2 of 3 sentences of Mond by heart/); assert.match(text(), /When would you say this\?/);
  assert.equal(w.disk.get('p/mond.md'), NOTE);
  el.querySelector('textarea')!.type('on a night shift'); await press(el, 'Save');
  assert.ok(w.disk.get('p/mond.md')!.endsWith('## When to say it\n- Der Mond ist da.: on a night shift\n'));
  const q = w.p.lessons.today().queue; assert.deepEqual(plain(q.map((x: any) => [x.card.kind, x.card.cue])), [['quote', 'on a night shift']]);
  await press(el, 'One more sentence'); await key(' '); // the quote of today comes first or the line: both are asked
  assert.ok(/night shift|Komm|What comes next/.test(text()));
});

test('a quote is asked by its moment, without saying which poem; its first answer puts it into the log', async () => {
  const w = await world(`${NOTE}\n## When to say it\n- Ich bin noch wach: when someone asks if they woke you\n`); await w.p.lessons.begin('p/mond.md');
  { const { key } = await w.learn(); for (let i = 0; i < 2; i++) { await key(' '); await key(' '); await key('4'); } }
  const { key, text } = await w.learn(null);
  assert.match(text(), /when someone asks if they woke you/); assert.ok(!/Mond|noch wach/.test(text()));
  await key(' '); assert.match(text(), /Ich bin noch wach.*Someone, Mond/); assert.equal(w.heard.at(-1), 'Ich bin noch wach');
  await key('3');
  assert.deepEqual(w.types().slice(-2), ['poem.added', 'poem.review']);
  assert.equal(w.events.at(-2).data.cards[0].id, w.events.at(-1).data.card);
});

test('reading logs nothing; By heart begins it, Stop learning ends the asking and keeps the history', async () => {
  const w = await world(); assert.equal(w.p.lessons.today().queue.length, 0); assert.deepEqual(w.events, []);
  await w.p.lessons.begin('p/mond.md'); await w.p.lessons.begin('p/mond.md');
  assert.deepEqual(w.types(), ['poem.added'], 'begun once');
  await w.p.lessons.review(w.p.lessons.today().queue[0].card, 4, 1000, null); await w.p.lessons.stop('p/mond.md');
  assert.equal(w.p.lessons.today().learning, 0);
  await w.p.lessons.begin('p/mond.md'); assert.equal(w.p.lessons.progress('p/mond.md').known, 1);
});

test('a line corrected in the note is followed once; on a device that does not decide, not at all', async () => {
  const w = await world(); await w.p.lessons.begin('p/mond.md'); await w.p.lessons.review(w.p.lessons.today().queue[1].card, 4, 1000, null);
  w.disk.set('p/mond.md', NOTE.replace('noch wach.', 'noch immer wach.')); await w.p.lessons.noteChanged({ path: 'p/mond.md' });
  w.p.engine.keeps = false; await w.p.lessons.follow(); assert.ok(!w.types().includes('poem.moved'));
  w.p.engine.keeps = true; await w.p.lessons.follow(); await w.p.lessons.follow();
  assert.equal(w.types().filter((t: string) => t === 'poem.moved').length, 1);
  assert.equal(w.p.lessons.progress('p/mond.md').known, 1);
  w.p.lessons.renamed('p/mond.md', 'q/n.md'); assert.equal(w.p.lessons.progress('q/n.md').known, 1);
});

/** A recording of 10 s: a voice at the times given. */
function sound(w: Awaited<ReturnType<typeof world>>, voice: [number, number][]) {
  const rate = 8000, samples = new Float32Array(rate * 10); for (const [a, b] of voice) for (let i = a * rate; i < b * rate; i++) samples[i] = Math.sin(i * 0.7) / 2;
  const players: any[] = []; w.p.app.vault.readBinary = async () => new ArrayBuffer(1);
  const v = new PoemVoice(w.p.app, { decode: async () => ({ samples, rate }), look: 2, player: (url: string) => { const x = { url, currentTime: 0, paused: false, play: async () => {}, pause() { x.paused = true; } }; players.push(x); return x; } });
  return { v, players };
}

test('the recording begins at the poem and not at its introduction; one sentence stops where it ends', async () => {
  const w = await world(), p = await w.p.poems.read('p/mond.md'), { v, players } = sound(w, [[0.2, 1.6], [3.5, 4.5], [5, 6.1], [7.5, 8.2]]); let over = 0;
  await v.play(p, null, () => over++);
  assert.ok(Math.abs(players[0].currentTime - 3.38) < 0.05, String(players[0].currentTime));
  await v.play(p, 1, () => over++);
  assert.ok(players[0].paused); assert.ok(Math.abs(players[1].currentTime - 4.88) < 0.05);
  players[1].currentTime = 6; await tick(); assert.equal(over, 0);
  players[1].currentTime = 6.4; await tick(); assert.equal(over, 1); assert.ok(players[1].paused);
});

test('your own marks stand above what was found, as long as they fit the poem', async () => {
  const w = await world(), p = await w.p.poems.read('p/mond.md'), { v } = sound(w, [[0.2, 1.6], [3.5, 4.5], [5, 6.1], [7.5, 8.2]]), at = [{ from: 1, to: 2 }, { from: 2, to: 3 }, { from: 3, to: 4 }];
  assert.deepEqual((await v.heard({ ...p, times: at })).spans, at);
  assert.ok((await v.heard({ ...p, times: at.slice(1) })).spans[0].from > 3);
});

test('marking: a press at each sentence, and only the note’s properties change', async () => {
  const w = await world(), view = new PoemView({ app: w.p.app, detach() {} }, w.p); view.app ??= w.p.app; let t = 0;
  view.voice.raw = () => () => t; view.voice.heard = async () => ({ runs: [], spans: null });
  await view.onOpen(); await view.setState({ poem: 'p/mond.md' }, {}); await tick();
  view.mark(view.poem); for (const x of [1, 2, 3, 4]) { t = x; view.tap(); } await tick();
  assert.equal(w.disk.get('p/mond.md'), NOTE.replace('author: Someone\n', 'author: Someone\nsentences-at: 1-2 2-3 3-4\n'));
});

test('from memory: covered, uncovered sentence by sentence, nothing rated', async () => {
  const w = await world(), view = new PoemView({ app: w.p.app, detach() {} }, w.p); view.app ??= w.p.app;
  await view.onOpen(); await view.setState({ poem: 'p/mond.md' }, {}); await tick();
  const el = view.contentEl as El, lines = () => el.querySelectorAll('.csrs-poem-line').filter((l) => !l.hasClass('is-covered')).length;
  view.fromMemory(); assert.equal(lines(), 0);
  await press(el, 'Next sentence'); assert.equal(lines(), 1); await press(el, 'Next sentence'); await press(el, 'Next sentence'); assert.equal(lines(), 3);
  await press(el, 'Done'); assert.equal(lines(), 3); assert.deepEqual(w.events, []);
});
