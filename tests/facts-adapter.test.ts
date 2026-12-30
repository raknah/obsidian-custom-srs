// Facts in Obsidian, against the stubs: reading notes, following an edited question, the pages, a session.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, doc, notices, obsidian, page, type El } from './adapter.ts';
import { noteVault, plain } from './note-vault.ts';
import { DEFAULT_NOTECARDS } from '../src/core/notecards.ts';
import { factSettingsOf } from '../src/core/facts.ts';

type AnyClass = new (...a: unknown[]) => any;
const { FactNotes } = adapter<{ FactNotes: AnyClass }>('src/obsidian/facts.ts');
const { FactView } = adapter<{ FactView: AnyClass }>('src/obsidian/fact-view.ts');
const { SrsView } = adapter<{ SrsView: AnyClass }>('src/obsidian/view.ts');
obsidian.MarkdownRenderer.render = async (_a: unknown, t: string, el: El) => { el.setText(t); };

const NOTE = 'library/lens.md', LENS = '# Lens\nWhat holds the lens in place? :: The zonular fibres #flashcard\nWhat happens to the lens in near vision? :: It becomes rounder #flashcard\n';
const HEART = '# Heart\nWhich node sets the rhythm of the heart? :: The sinus node #flashcard\n';

/** Every adapter made here: its timers are cleared even when a test fails, or the run would wait for them. */
const made: { unload(): void }[] = [];
afterEach(() => { for (const x of made.splice(0)) x.unload(); });

function vault(files: Record<string, string> = { [NOTE]: LENS, 'library/heart.md': HEART, 'library/plain.md': 'no card here' }) {
  const v = noteVault(files), p = v.p;
  p.app.metadataCache.getFileCache = (f: { path: string }) => ({ tags: [...(v.disk.get(f.path) ?? '').matchAll(/#[\w/-]+/g)].map((m) => ({ tag: m[0] })) });
  p.app.vault.adapter.read = async (x: string) => { if (!v.disk.has(x)) throw new Error('none'); return v.disk.get(x)!; };
  Object.assign(p, { noteCardSettings: () => DEFAULT_NOTECARDS, factSettings: () => factSettingsOf(p.data.facts), factsNow: () => p.facts.todayWork(), factMinutes: (n: number) => n / 6, refreshPanel() {}, bottomBar: { update() {} }, running: () => null, notice: (t: string) => { notices.push(t); },
    flagName: (f: string) => f, openNoteAt: (path: string, line: number) => { p.opened = `${path}:${line}`; }, openFacts: (d: string | null = null) => { p.asked = d; }, openSettings() {} });
  p.data.folder = '.srs';
  const fc = new FactNotes(p); fc.stillFor = 1e7; p.facts = fc; made.push(fc);
  const edit = async (path: string, text: string) => { v.disk.set(path, text); await fc.noteChanged(v.file(path)); await fc.follow(); };
  const of = (front: string) => [...fc.cards().byId.values()].find((c: any) => c.front === front) as any;
  const types = () => v.events.map((e: any) => e.type);
  return { ...v, p, fc, edit, of, types, panel: async () => { doc.querySelector = () => null; const s = new SrsView({ app: p.app }, p); await s.onOpen(); return s; } };
}
const texts = (el: El) => el.all().map((e) => e.text).filter(Boolean);
const click = async (el: El, text: string | RegExp) => { const b = el.all().find((e) => e.onclick && [e, ...e.all()].some((x) => (typeof text === 'string' ? x.text === text : text.test(x.text)))); assert.ok(b, `nothing to press: ${text}`); await b.onclick({ stopPropagation() {}, preventDefault() {} }); await new Promise((r) => setTimeout(r, 5)); };

test('only notes with a card are read, and nothing is asked or written until you add', async () => {
  const v = vault(); let read = 0; const was = v.p.app.vault.cachedRead; v.p.app.vault.cachedRead = async (f: unknown) => { read++; return was(f); };
  await v.fc.scanAll(); await v.fc.follow();
  assert.equal(read, 2);
  assert.equal(v.fc.found().length, 3);
  assert.equal(v.fc.todayWork().queue.length, 0);
  assert.deepEqual(v.types(), []);
});

test('a question you reword keeps its answers; so does one moved to another note, and one whose note is renamed', async () => {
  const v = vault(); await v.fc.scanAll();
  await v.fc.takeNow(v.fc.found(), []);
  const id = v.fc.state().keys[v.of('What holds the lens in place?').id];
  await v.fc.review(id, 3, 1000, null);
  await v.edit(NOTE, LENS.replace('What holds the lens in place?', 'What holds the lens of the eye in place?'));
  const now = v.of('What holds the lens of the eye in place?');
  assert.equal(v.fc.state().keys[now.id], id);
  assert.equal(v.fc.standingOf(now).schedule.reviews, 1);
  // moved
  await v.edit(NOTE, '# Lens\nempty now #other\n');
  assert.equal(v.fc.lost().length, 1);
  await v.edit('library/eye.md', LENS);
  assert.equal(v.fc.lost().length, 0);
  assert.equal(v.fc.state().reviews[id].length, 1);
  v.disk.set('library/the eye.md', LENS); v.disk.delete('library/eye.md'); v.fc.renamed('library/eye.md', 'library/the eye.md'); await v.fc.follow();
  assert.equal(v.fc.cardOf(id).path, 'library/the eye.md');
});

test('a note that cannot be read is no reason to lose its cards', async () => {
  const v = vault(); await v.fc.scanAll(); await v.fc.takeNow(v.fc.found(), []);
  const id = v.fc.state().keys[v.of('Which node sets the rhythm of the heart?').id]; await v.fc.review(id, 3, 1, null);
  const n = v.events.length, was = v.p.app.vault.cachedRead;
  v.p.app.vault.cachedRead = async (f: { path: string }) => { if (f.path.includes('heart')) throw new Error('still in iCloud'); return was(f); };
  await v.fc.scanAll(); await v.fc.follow();
  assert.ok(v.fc.cardOf(id)); assert.equal(v.events.length, n);
});

test('Found: what the proposal leaves out is unticked and goes to Left out with its reason; one press undoes it all', async () => {
  const v = vault(); await v.fc.scanAll();
  v.disk.set('.srs/facts-suggested.json', JSON.stringify({ aside: [{ id: v.of('Which node sets the rhythm of the heart?').id, reason: 'basic' }, { id: v.of('What happens to the lens in near vision?').id, reason: 'check', note: 'Look at this again' }] }));
  await v.fc.readSuggested();
  const s = await v.panel(); s.show('facts'); s.push('found');
  assert.ok(texts(s.contentEl).includes('Add 1 fact'), texts(s.contentEl).join(' | '));
  assert.ok(texts(s.contentEl).includes('Too basic for you now') && texts(s.contentEl).includes('The answer may be wrong'));
  await click(s.contentEl, 'Add 1 fact'); await v.p.last;
  assert.deepEqual(v.types(), ['fact.added', 'fact.aside', 'fact.aside']);
  assert.equal(v.fc.todayWork().queue.length, 1);
  assert.deepEqual(plain(v.fc.aside().map((x: any) => [x.fact.aside.reason, x.fact.aside.note ?? null])).sort(), [['basic', null], ['check', 'Look at this again']]);
  s.show('facts'); s.push('left-out');
  assert.ok(texts(s.contentEl).includes('Look at this again'));
  await v.fc.undo(v.fc.lastAdd.events);
  assert.equal(v.fc.found().length, 3);
});

test('every Facts page draws, empty and full', async () => {
  for (const v of [vault({}), vault()]) {
    await v.fc.scanAll(); if (v.fc.found().length) { await v.fc.takeNow(v.fc.found().slice(1), []); await v.fc.setAside([v.fc.found()[0]]); }
    const s = await v.panel(); s.show('facts');
    for (const [pg, key] of [['found'], ['found-in', 'deck:'], ['deck', ''], ['left-out'], ['lost']]) { s.show('facts'); s.push(pg, key); assert.ok(texts(s.contentEl).length > 1, pg); }
    s.show('facts', 'facts'); assert.ok(texts(s.contentEl).includes('Decks come from'));
    }
});

test('a session: show, rate, again within the learn-ahead, undo, set aside; then it goes on to the canvases', async () => {
  const v = vault(); await v.fc.scanAll(); await v.fc.takeNow(v.fc.found(), []);
  let after = 0;
  const f = new FactView({ app: v.p.app, detach() { after += 10; } }, v.p), key = async (k: string) => { f.onKey({ key: k, code: k === ' ' ? 'Space' : '', target: null, preventDefault() {}, stopPropagation() {} }); await new Promise((r) => setTimeout(r, 5)); };
  await f.onOpen(); f.begin(null, { label: 'Continue with the canvases', detail: 'then 2 canvases', run: () => { after++; } });
  assert.equal(f.progress().detail, '1 of 3, then 2 canvases');
  const first = f.queue[0].card;
  assert.ok(!texts(f.contentEl).includes(first.back)); assert.ok(!texts(f.contentEl).includes('lens'), 'the name of the note is not given away');
  await key('3'); assert.equal(f.i, 0, 'no rating before the answer');
  await key(' '); assert.ok(texts(f.contentEl).includes(first.back));
  await key('1'); assert.equal(f.i, 1); assert.equal(f.queue.length, 4, 'Again comes back');
  await key('z'); assert.equal(f.i, 0); assert.equal(f.queue.length, 3); assert.equal(Object.values(v.fc.state().reviews).flat().length, 0);
  await key('x'); assert.equal(v.fc.aside().length, 1); await key('z'); assert.equal(v.fc.aside().length, 0);
  for (let i = 0; i < 12 && f.queue[f.i]; i++) { await key(' '); await key('4'); }
  assert.ok(texts(f.contentEl).includes('Facts done'), texts(f.contentEl).join(' | '));
  await key('Enter'); assert.equal(after, 11);
});

test('a fact answered Again comes back once its minute is over, before those not seen yet; Undo still finds its way', async () => {
  const v = vault(); await v.fc.scanAll(); await v.fc.takeNow(v.fc.found(), []);
  const f = new FactView({ app: v.p.app, detach() {} }, v.p); await f.onOpen(); f.begin(null, null);
  const review = v.fc.review.bind(v.fc); v.fc.review = async (...x: unknown[]) => { const evs = await review(...x); for (const e of evs) e.ts = new Date().toISOString(); return evs; }; // the clock of these tests stands still
  const [a, b, c] = f.queue.map((q: any) => q.fact), order = () => [...f.queue].map((q: any) => q.fact);
  f.reveal(); await f.rate(1); assert.deepEqual(order(), [a, b, c, a]);
  f.queue[3].schedule = { ...f.queue[3].schedule, dueAt: new Date(Date.now() - 1000).toISOString() }; // its minute has gone by
  f.reveal(); await f.rate(4); assert.deepEqual(order(), [a, b, a, c]); assert.equal(f.queue[f.i].fact, a);
  await f.undo(); assert.equal(f.queue[f.i].fact, b); await f.undo(); assert.equal(f.queue[f.i].fact, a);
  assert.deepEqual(order(), [a, b, c]); assert.equal(Object.values(v.fc.state().reviews).flat().length, 0);
});

test('a card edited while it is on screen shows its new wording, and its answer counts for the same fact', async () => {
  const v = vault({ [NOTE]: LENS }); await v.fc.scanAll(); await v.fc.takeNow(v.fc.found(), []);
  const f = new FactView({ app: v.p.app, detach() {} }, v.p); await f.onOpen(); f.begin(null, null);
  const q = f.queue[0], id = q.fact, next = LENS.replace(q.card.front, `${q.card.front.slice(0, -1)} of the eye?`);
  await v.edit(NOTE, next); f.factsChanged();
  assert.ok(texts(f.contentEl).some((t) => t.endsWith('of the eye?')));
  f.reveal(); await f.rate(3);
  assert.equal(v.fc.state().reviews[id].length, 1);
});

test('cards add themselves only once you have said so, and never those proposed to leave out', async () => {
  const v = vault(); await v.fc.scanAll(); v.fc.suggested = [{ id: v.of('Which node sets the rhythm of the heart?').id, reason: 'basic' }];
  await v.fc.follow(); assert.deepEqual(v.types(), []);
  v.p.data.facts = { auto: true }; await v.fc.follow();
  assert.deepEqual(plain(v.events.flatMap((e: any) => e.data.cards.map((c: any) => c.front))).sort(), ['What happens to the lens in near vision?', 'What holds the lens in place?']);
  await v.fc.follow(); assert.equal(v.events.length, 1);
});

test('Learn on Today: words, then facts, then canvases; whatever is empty is skipped', () => {
  const Plugin = adapter<{ default: AnyClass }>('src/obsidian/main.ts').default as AnyClass & { prototype: any };
  const run = (words: number, facts: number, canvases: number) => {
    const did: string[] = [], n = (k: number) => ({ queue: Array.from({ length: k }) });
    const p = Object.assign(Object.create(Plugin.prototype), { wordsNow: () => ({ ...n(words), next: {}, meet: {}, perLanguage: { de: { counts: { new: words, learning: 0, due: 0 } } } }), factsNow: () => n(facts), canvasQueue: () => n(canvases), startCanvases: () => { did.push('canvases'); },
      openVocab: (_m: string, _l: unknown, s: any) => { did.push(`words${s.then ? ` (${s.then.detail})` : ''}`); s.then?.run(); }, openFacts: (_d: unknown, then: any) => { did.push(`facts${then ? ` (${then.detail})` : ''}`); then?.run(); } });
    p.startLearn(); return did;
  };
  assert.deepEqual(run(3, 2, 1), ['words (then 2 facts, 1 canvas)', 'facts (then 1 canvas)', 'canvases']);
  assert.deepEqual(run(0, 1, 0), ['facts']);
  assert.deepEqual(run(3, 0, 2), ['words (then 2 canvases)', 'canvases']);
  assert.deepEqual(run(0, 0, 2), ['canvases']);
});

test('the browser lists each card once with its state, and adds, sets aside and brings back what is ticked', async () => {
  const { BrowserView } = adapter<{ BrowserView: AnyClass }>('src/obsidian/browser.ts');
  const v = vault({ [NOTE]: LENS, 'library/copy.md': LENS }); await v.fc.scanAll();
  Object.assign(v.p, { languages: null, vocabSettings: () => ({ languages: [], base: { code: 'en', name: 'English' } }), flagMenu() {}, act: null });
  v.p.engine.browseCanvases = () => []; v.p.engine.knownCurricula = () => [];
  const b = new BrowserView({ app: { ...v.p.app, workspace: { requestSaveLayout() {} } } }, v.p);
  const rows = b.factRows();
  assert.equal(rows.length, 2);
  assert.deepEqual(plain(rows[0].s.fields.is), ['found']);
  const bar = page(); b.factActs(bar, rows.map((x: any) => x.r));
  await click(bar, 'Add 2'); await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(plain(b.factRows().map((x: any) => x.s.fields.is)), [['new'], ['new']]);
  const one = page(); b.factDetail(one, b.factRows()[0].r);
  assert.ok(texts(one).some((t) => /lens\.md, line 2; library\/copy\.md, line 2|copy\.md, line 2; library\/lens\.md, line 2/.test(t)), texts(one).join(' | '));
  await click(one, 'Set aside'); assert.equal(v.fc.aside().length, 1);
});
