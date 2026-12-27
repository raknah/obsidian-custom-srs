// The new-word window on the words API (design of the reading workflow, 14.2 to 14.6), run against stubs: what is offered,
// what `keep` receives, and that nothing you typed is replaced or lost. With it, the second button of Add a word and two settings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, El, notices, obsidian } from './adapter.ts';
import { DEFAULT_VOCAB } from '../src/core/vocab.ts';
import { sourcesOf } from '../src/core/look-up.ts';
import type { Keeping, Meaning } from '../src/core/words.ts';

obsidian.Scope = class { keys: Record<string, () => unknown> = {}; register(m: string[], k: string, f: () => unknown) { this.keys[[...m, k].join('+')] = f; } };
const { OwnWordModal } = adapter<any>('src/obsidian/own-word-modal.ts');
const { NewWordModal } = adapter<any>('src/obsidian/new-word-modal.ts');
const { SrsSettingTab } = adapter<any>('src/obsidian/settings.ts');
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
obsidian.requestUrl = async () => ({ status: 404, json: null, text: '', headers: {} });

const meaning = (o: Partial<Meaning> = {}): Meaning => ({ word: 'exegetical', pos: 'adjective', ipa: 'ˌɛksɪˈdʒɛtɪkl', senses: ['critical explanation of a text'], source: 'mac', ...o });

interface World { look?: (w: string) => Promise<Meaning | null>; fail?: number; isNew?: boolean; listed?: any; wiki?: string }
function world(o: World = {}) {
  const kept: Keeping[] = [], asked: string[] = [], store = new Map<string, unknown>(), opened: string[] = [];
  let fail = o.fail ?? 0;
  obsidian.requestUrl = async () => (o.wiki ? { status: 200, json: { type: 'standard', extract: o.wiki }, text: '', headers: {} } : { status: 404, json: null, text: '', headers: {} });
  const words = {
    look: async (w: string) => { asked.push(w); return o.look ? o.look(w) : meaning(); },
    keep: async (k: Keeping) => { if (fail-- > 0) throw new Error('disk full'); kept.push(k); return { path: 'x.md', isNew: o.isNew ?? true, undo: async () => {} }; },
  };
  const app = { scope: {}, vault: { getMarkdownFiles: () => [] }, metadataCache: { getFileCache: () => null }, loadLocalStorage: (k: string) => store.get(k) ?? null, saveLocalStorage: (k: string, v: unknown) => store.set(k, v) };
  const plugin = { app, words, refresh() {}, openNoteAt: async () => {}, ownWord: (w: string) => opened.push(w), wordSearch: async () => ({ search: () => [] }),
    vocabSettings: () => ({ ...DEFAULT_VOCAB, languages: [{ code: 'el', name: 'Greek', dir: 'ltr', now: true }] }),
    languages: { ownOf: () => null, entryOf: () => o.listed ?? null, known: () => [], state: () => ({ known: {} }) } };
  const open = async (word = '') => {
    const m = new OwnWordModal(app, plugin, word); m.onOpen(); await tick(20);
    const el = m.contentEl as El;
    const inputs = () => el.querySelectorAll('input'), areas = () => el.querySelectorAll('textarea');
    return { m, el, word: () => inputs()[0], field: () => inputs()[1], meaning: () => areas()[0], reading: () => areas()[1],
      lookUp: async () => { void el.button(/^Look/).press(); await tick(20); }, add: async () => { await el.button('Add').press(); await tick(); },
      text: () => el.all().map((e) => e.text).join(' | ') };
  };
  return { open, kept, asked, store, opened, app, plugin };
}

test('the dictionary senses are offered, numbered, and the one you pick is kept with your reading', async () => {
  const w = world({ look: async () => meaning({ senses: ['first sense', 'second sense', 'third sense'] }) }), a = await w.open('exegetical');
  assert.equal(a.meaning().value, 'first sense');
  await a.el.button('Dictionary 2').press();
  assert.equal(a.meaning().value, 'second sense');
  a.reading().type('What a commentator makes of a text.'); a.field().type('theology');
  await a.add();
  assert.deepEqual(JSON.parse(JSON.stringify(w.kept)), [{ meaning: { word: 'exegetical', pos: 'adjective', ipa: 'ˌɛksɪˈdʒɛtɪkl', senses: ['second sense'], source: 'mac' }, sense: 0, reading: 'What a commentator makes of a text.', set: 'theology' }]);
  assert.equal(w.store.get('csrs-own-field'), 'theology');
  assert.equal(a.m.shut, true);
  assert.equal(notices.at(-1), 'exegetical: Learn asks for it from today.');
});

test('one Wiktionary sense has no number; no reading is no reading; a word with a note gets its parts added', async () => {
  const w = world({ look: async () => meaning({ source: 'wiktionary' }), isNew: false }), a = await w.open('exegetical');
  assert.ok(a.el.button('Add'));
  await a.add();
  assert.equal(w.kept[0].reading, undefined); assert.equal(w.kept[0].meaning.source, 'wiktionary'); assert.equal(w.kept[0].set, undefined);
  assert.equal(notices.at(-1), 'exegetical: added to its note.');
  const b = await world({ look: async () => meaning({ source: 'wiktionary' }), wiki: 'Exegesis is a thing.' }).open('exegetical');
  assert.ok(b.el.button('Wiktionary'));
});

test('the word list comes before the dictionary, with its kind, sound and set', async () => {
  const w = world({ listed: { meaning: 'listed meaning', pos: 'noun', ipa: 'LIST', group: 'letters' }, wiki: 'About it.' }), a = await w.open('exegetical');
  assert.deepEqual(a.el.querySelectorAll('button').map((b) => b.text).filter((t) => ['Word list', 'Dictionary', 'Wikipedia'].includes(t)), ['Word list', 'Dictionary', 'Wikipedia']);
  assert.equal(a.meaning().value, 'listed meaning');
  await a.add();
  assert.deepEqual([w.kept[0].meaning.pos, w.kept[0].meaning.ipa, w.kept[0].set], ['noun', 'LIST', 'letters']);
});

test('under its root: said before the meaning; a plural goes under its plain form and says so', async () => {
  const w = world({ look: async () => meaning({ word: 'exegesis', from: 'exegesis' }) }), a = await w.open('exegeses');
  assert.equal(a.word().value, 'exegesis');
  assert.match(a.text(), /Kept under exegesis\./);
  assert.equal(a.meaning().value, '(from exegesis) critical explanation of a text');
  await a.add();
  assert.equal(w.kept[0].meaning.word, 'exegesis');
  assert.equal(w.kept[0].meaning.senses.join(), '(from exegesis) critical explanation of a text');
  assert.equal(w.kept[0].meaning.from, undefined, 'said once, in the text he saw');
});

test('a meaning and a reading typed while the answer is on its way stay', async () => {
  let free!: (m: Meaning) => void;
  const a = await world({ look: () => new Promise((r) => { free = r; }) }).open('exegetical');
  a.meaning().type('mine'); a.reading().type('my reading');
  free(meaning()); await tick(20);
  assert.equal(a.meaning().value, 'mine'); assert.equal(a.reading().value, 'my reading');
});

test('an answer for a word you have changed, or for a closed window, changes nothing', async () => {
  let free!: (m: Meaning) => void;
  const w = world({ look: () => new Promise((r) => { free = r; }) }), a = await w.open('exegetical');
  a.word().type('emic'); free(meaning({ word: 'other' })); await tick(20);
  assert.equal(a.word().value, 'emic'); assert.equal(a.meaning().value, ''); assert.doesNotMatch(a.text(), /Kept under/);
  await a.lookUp(); a.m.close(); free(meaning()); await tick(20);
  assert.equal(a.el.all().length, 0);
});

test('a word changed after its look-up does not take the other word’s kind and sound', async () => {
  const w = world(), a = await w.open('exegetical');
  a.word().type('emic'); a.meaning().type('from inside'); await a.add();
  assert.deepEqual([w.kept[0].meaning.word, w.kept[0].meaning.pos, w.kept[0].meaning.ipa], ['emic', '', '']);
});

test('a look-up that fails leaves you to write it', async () => {
  const w = world({ look: async () => { throw new Error('offline'); } }), a = await w.open('emic');
  assert.match(a.text(), /Nothing found/);
  a.meaning().type('from inside'); await a.add();
  assert.equal(w.kept[0].meaning.senses[0], 'from inside');
});

test('saving that fails keeps what you typed and can be tried again', async () => {
  const w = world({ fail: 1 }), a = await w.open('exegetical');
  a.meaning().type('mine'); a.reading().type('reading'); await a.add();
  assert.equal(notices.at(-1), 'Not saved: disk full'); assert.equal(a.m.shut, false);
  assert.deepEqual([a.meaning().value, a.reading().value], ['mine', 'reading']);
  await a.add();
  assert.equal(w.kept.length, 1); assert.equal(a.m.shut, true);
});

test('the window says when it is asked, and nothing about switching the language on', async () => {
  const a = await world().open('exegetical');
  assert.match(a.text(), /Learn asks for it from today\./);
  assert.doesNotMatch(a.text(), /not switched on|sentence with it/);
});

test('Add a word: a word of your own language gets a second button; Enter is as before', async () => {
  const w = world();
  const m = new NewWordModal(w.app, w.plugin, ''); m.onOpen(); await tick();
  const el = m.contentEl as El, box = el.querySelector('input.csrs-add-box')!, lang = el.querySelector('select')!;
  const button = () => el.querySelectorAll('button').filter((b) => /^Learn this/.test(b.text));
  const pick = (code: string) => { lang.value = code; lang.onchange(); };
  assert.equal(button().length, 0, 'empty box');
  box.type('exegetical');
  assert.equal(button().length, 0, 'Greek');
  pick('en');
  assert.equal(button()[0].text, 'Learn this English word');
  box.type('');
  assert.equal(button().length, 0);
  box.type(' exegetical ');
  pick('el'); assert.equal(button().length, 0);
  pick('en');
  let looked = 0; (m as any).look = async () => { looked++; };
  box.fire('keydown', { key: 'Enter' });
  assert.deepEqual([looked, w.opened.length, m.shut], [1, 0, false]);
  button()[0].onclick();
  assert.deepEqual([w.opened, m.shut], [['exegetical'], true]);
});

test('Add a word: Escape takes the button away with the word', async () => {
  const w = world(), m = new NewWordModal(w.app, w.plugin, ''); m.onOpen(); await tick();
  const el = m.contentEl as El, lang = el.querySelector('select')!;
  lang.value = 'en'; lang.onchange(); el.querySelector('input.csrs-add-box')!.type('emic');
  m.scope.keys.Escape();
  assert.equal(el.querySelectorAll('button').filter((b) => /^Learn this/.test(b.text)).length, 0);
});

test('settings: new words from the list, and how many you kept are begun a day', async () => {
  const p: any = { data: { vocab: { study: { ...DEFAULT_VOCAB.study, on: true } } }, saveSettings: async () => {}, refresh() {}, languages: null, vocabSettings: () => ({ ...DEFAULT_VOCAB, ...p.data.vocab }) };
  const tab = new SrsSettingTab({}, p); tab.languages(tab.containerEl);
  const row = (name: string): El => tab.containerEl.all().find((e: El) => e.dataset.setting === name);
  const toggle = row('New words from the word list').querySelector('.toggle')!;
  assert.equal(toggle.checked, true, 'undefined means on');
  toggle.set(false); await tick();
  assert.equal(p.data.vocab.study.list, false);
  toggle.set(true); await tick();
  assert.equal(p.data.vocab.study.list, true);
  const n = row('New words from reading a day').querySelector('input')!;
  assert.equal(n.value, '10');
  n.value = '500'; n.fire('change'); await tick();
  assert.equal(p.data.vocab.study.firstPerDay, 100);
  assert.match(row('Learn English words').all().map((e) => e.text).join(' '), /counts from the start/);
});

test('settings: the dictionaries with a switch each, an arrow that asks one earlier, and what it means when all are off', async () => {
  const p: any = { data: {}, saveSettings: async () => {}, refresh() {}, languages: null, vocabSettings: () => ({ ...DEFAULT_VOCAB, ...p.data.vocab, sources: sourcesOf(p.data.vocab?.sources) }) };
  const tab = new SrsSettingTab({}, p); tab.display = () => { tab.containerEl.empty(); tab.languages(tab.containerEl); }; tab.display();
  const row = (name: string): El => tab.containerEl.all().find((e: El) => e.dataset.setting === name), ids = () => p.data.vocab.sources.map((s: any) => `${s.id} ${s.on}`);
  const at = (name: string): number => tab.containerEl.all().findIndex((e: El) => e.dataset.setting === name);
  assert.ok(at('The Mac’s dictionary') < at('Wiktionary') && at('Wiktionary') < at('Wikipedia'));
  row('Wiktionary').querySelector('.toggle')!.set(false); await tick(); assert.deepEqual(ids(), ['mac true', 'wiktionary false', 'wikipedia true']);
  for (const n of ['The Mac’s dictionary', 'Wikipedia']) { row(n).querySelector('.toggle')!.set(false); await tick(); }
  row('Wikipedia').all().find((e: any) => e.attrs?.['aria-label'] === 'Ask Wikipedia earlier')!.press(); await tick(); assert.deepEqual(ids(), ['mac false', 'wikipedia false', 'wiktionary false']); assert.ok(at('Wikipedia') < at('Wiktionary'));
  assert.match(row('Meanings').all().map((e) => e.text).join(' '), /All are off/);
});
