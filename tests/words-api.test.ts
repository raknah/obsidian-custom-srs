// What Custom SRS offers other plugins for the words you meet (reading workflow, 14): look, have, keep, reading.
// The dictionary entries are invented: the real text is copyrighted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adapter, notices, obsidian } from './adapter.ts';
import { noteVault, plain } from './note-vault.ts';
import type { Meaning } from '../src/core/words.ts';

const FM = /^---\n([\s\S]*?)\n---/;
obsidian.getFrontMatterInfo = (t: string) => { const m = FM.exec(t); return { exists: !!m, frontmatter: m?.[1] ?? '' }; };
obsidian.parseYaml = (t: string) => Object.fromEntries(t.split('\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]));
const { wordsOf } = await import('../src/core/words.ts');
const { WordDesk, askProgram, ASK_DICTIONARY } = adapter<any>('src/obsidian/words-api.ts');
const ENTRY = 'exegesis | ˌɛksɪˈdʒiːsɪs | noun (plural exegeses | -siːz |) [mass noun] close explanation of a text: he offered an exegesis. DERIVATIVES exegetical | ˌɛksɪˈdʒɛtɪkl | adjective ORIGIN early 17th century.';
const said = (o: Partial<Meaning> = {}): Meaning => ({ word: 'exegetical', from: 'exegesis', pos: 'adjective', ipa: 'ˌɛksɪˈdʒɛtɪkl', senses: ['close explanation of a text', 'another'], source: 'mac', ...o });
const LINE = { text: 'The titles are exegetical fiction.', reference: '[[a.pdf#page=203&selection=1,0,2,3|p 147]]' };
const NOTE = 'languages/vocabulary/vocabulary-exegetical.md';

function start(files: Record<string, string> = {}, mac: (w: string) => Promise<string | null> = async () => null) {
  const w = noteVault(files), asked: string[] = []; notices.length = 0;
  w.p.words = new WordDesk(w.p, mac);
  /** What Wiktionary has, by word: [kind, definition html]. */
  const wiki: Record<string, [string, string][]> = {}, articles: Record<string, any> = {}; let off = false;
  obsidian.requestUrl = async (o: any) => {
    const u = decodeURIComponent(o.url); asked.push(u); if (off) throw new Error('offline');
    const page = /wikipedia\.org\/api\/rest_v1\/page\/summary\/(.+)$/.exec(u)?.[1];
    if (page && articles[page]) return { status: 200, json: articles[page], text: '', headers: {} };
    const word = /definition\/(.+)$/.exec(u)?.[1], d = word && wiki[word];
    return d ? { status: 200, json: { en: d.map(([partOfSpeech, definition]) => ({ partOfSpeech, definitions: [{ definition }] })) }, text: '', headers: {} } : { status: 404, json: null, text: '', headers: {} };
  };
  const types = () => plain(w.events).map((e: any) => [e.type, ...(e.type === 'vocab.exposed' ? [e.data] : [])]);
  return { w, d: w.p.words, asked, wiki, articles, off: () => { off = true; }, types, note: (p = NOTE) => w.disk.get(p)!, vocab: () => w.p.data.vocab };
}

test('the Mac\'s dictionary first: nothing is sent', async () => {
  const s = start({}, async () => ENTRY); assert.deepEqual(plain(await s.d.look(' exegetical ')), said({ senses: ['close explanation of a text'] })); assert.deepEqual(s.asked, []);
});
test('an entry for another word, or none: Wiktionary, which gets that word alone; a form leads to its word', async () => {
  const s = start({}, async (w) => (w === 'exegete' ? ENTRY.replace('exegesis |', 'exégète |') : null));
  s.wiki.exegete = [['Noun', 'A person who explains texts.']]; assert.deepEqual(plain(await s.d.look('exegete')), { word: 'exegete', pos: 'noun', ipa: '', senses: ['A person who explains texts.'], source: 'wiktionary' });
  s.wiki.exegetes = [['Noun', '<span class="form-of-definition-link"><a title="exegete">exegete</a></span> plural of']]; assert.equal((await s.d.look('exegetes')).word, 'exegete'); assert.ok(s.asked.every((u) => /exegetes?(&|$)/.test(u)));
  assert.equal((await s.d.look('Exegete')).word, 'exegete'); assert.equal(await s.d.look('nirvacana'), null); assert.equal(await s.d.look('  '), null);
});
test('neither can be asked: that is an error, not "no such word"', async () => { const s = start(); s.off(); await assert.rejects(s.d.look('emic')); });
test('neither the Mac nor Wiktionary has it: Wikipedia; a word with no entry anywhere leads to the one it is made from', async () => {
  const s = start(); s.articles.subitism = { type: 'standard', title: 'Sudden awakening', extract: 'Sudden awakening, also known as subitism, is an idea. It comes at once. More.' };
  assert.deepEqual(plain(await s.d.look('subitism')), { word: 'subitism', pos: '', ipa: '', senses: ['Sudden awakening, also known as subitism, is an idea. It comes at once.'], source: 'wikipedia' });
  assert.deepEqual(plain(await s.d.look('subitist')), { word: 'subitist', from: 'subitism', pos: '', ipa: '', senses: ['Sudden awakening, also known as subitism, is an idea. It comes at once.'], source: 'wikipedia' });
});
test('your order and your switches: what is off is never asked; all off, nothing is sent', async () => {
  const s = start({}, async () => ENTRY); s.wiki.exegetical = [['Adjective', 'Explaining.']]; s.articles.exegetical = { type: 'standard', title: 'Exegesis', extract: 'Exegetical work explains.' };
  const by = async (sources: unknown) => { s.asked.length = 0; s.w.p.data.vocab = { ...s.vocab(), sources }; return (await s.d.look('exegetical'))?.source ?? null; };
  assert.equal(await by([{ id: 'wikipedia', on: true }, { id: 'mac', on: true }, { id: 'wiktionary', on: true }]), 'wikipedia'); assert.equal(s.asked.length, 1);
  assert.equal(await by([{ id: 'wikipedia', on: false }, { id: 'mac', on: false }, { id: 'wiktionary', on: true }]), 'wiktionary'); assert.ok(s.asked.every((u) => !u.includes('wikipedia')));
  assert.equal(await by([{ id: 'wikipedia', on: false }, { id: 'mac', on: false }, { id: 'wiktionary', on: false }]), null); assert.deepEqual(s.asked, []);
});
test('the program gets the word on its input, never on its command line; no answer in time is no answer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'words-')), f = (n: string, t: string) => { const p = join(dir, n); writeFileSync(p, `#!/bin/sh\n${t}\n`); chmodSync(p, 0o755); return p; };
  try {
    assert.equal(await askProgram(f('a', `read -r w; echo "$#" > ${dir}/n; printf '{"entry":"%s"}\\n' "$w"`), [], 'emic', 5000), 'emic'); assert.equal(readFileSync(join(dir, 'n'), 'utf8').trim(), '0');
    const t = Date.now(); assert.equal(await askProgram(f('b', 'exec sleep 20'), [], 'emic', 150), null); assert.ok(Date.now() - t < 3000);
    assert.equal(await askProgram(f('c', 'echo nonsense'), [], 'emic', 5000), null); assert.equal(await askProgram(join(dir, 'none'), [], 'emic', 5000), null);
  } finally { rmSync(dir, { recursive: true }); }
});

test('the dictionary of a Mac is asked with what macOS brings; quotation marks and other scripts reach it whole', { skip: process.platform !== 'darwin' && 'only on a Mac' }, async () => {
  const ask = (w: string) => askProgram('/usr/bin/osascript', ['-l', 'JavaScript', '-e', ASK_DICTIONARY], w, 10_000);
  const [water, none, odd, greek] = await Promise.all([ask('water'), ask('qqzxv'), ask(`"'); $.exit(0) //`), ask('νερό')]);
  if (water !== null) assert.match(water, /^water/iu); // which dictionaries are on is the owner's choice
  assert.equal(none, null); assert.ok(odd === null || typeof odd === 'string'); assert.ok(greek === null || typeof greek === 'string');
});
test('keep: one note in languages/vocabulary, concept.seen and vocab.exposed with how: read', async () => {
  const s = start(), k = await s.d.keep({ meaning: said(), sense: 0, sentence: LINE });
  assert.deepEqual([k.path, k.isNew], [NOTE, true]);
  assert.equal(s.note(), `---\ncards: vocab\npos: adjective\nen: exegetical\n---\n\n## en\n/ˌɛksɪˈdʒɛtɪkl/\n(from exegesis) close explanation of a text\n- The titles are exegetical fiction. ${LINE.reference} *read*\n`);
  assert.deepEqual(s.types(), [['concept.seen'], ['vocab.exposed', { lang: 'en', how: 'read' }]]);
  await s.d.reading(NOTE, 'What a commentator makes of it.'); assert.match(s.note(), /\*read\*\n\n### My reading\nWhat a commentator makes of it\.\n/);
  assert.deepEqual(plain(s.d.have('Exegetical')), { path: NOTE, word: 'exegetical', meaning: '(from exegesis) close explanation of a text', reading: 'What a commentator makes of it.' }); assert.equal(s.d.have('exegesis'), null);
});
test('the meaning you chose, and your reading at once', async () => {
  const s = start(); await s.d.keep({ meaning: said({ from: undefined }), sense: 1, reading: 'Mine.' }); assert.match(s.note(), /\/\nanother\n/); assert.equal(s.d.have('exegetical').reading, 'Mine.');
  await assert.rejects(s.d.keep({ meaning: said({ word: 'emic', senses: [' '] }), sense: 0 })); assert.equal(s.w.disk.size, 1);
});
test('the same word twice, with a capital, or both at once: one note, one meeting; the second sentence is added to it', async () => {
  const s = start(), two = { text: 'Another exegetical move.', reference: '[[a.pdf#page=9|p 9]]' };
  await Promise.all([s.d.keep({ meaning: said(), sense: 0, sentence: LINE }), s.d.keep({ meaning: said(), sense: 0, sentence: LINE })]);
  const b = await s.d.keep({ meaning: said({ word: 'Exegetical', senses: ['something else'] }), sense: 0, sentence: two, reading: 'Mine.' });
  assert.equal(b.isNew, false); assert.equal(s.w.disk.size, 1); assert.deepEqual(s.types().map(([t]) => t), ['concept.seen', 'vocab.exposed']); assert.equal(s.note().match(/fiction/g)!.length, 1);
  assert.match(s.note(), /p 147\]\] \*read\*\n- Another exegetical move\. \[\[a\.pdf#page=9\|p 9\]\] \*read\*\n\n### My reading\nMine\.\n/); assert.doesNotMatch(s.note(), /something else/);
  const was = s.note(); await b.undo(); assert.notEqual(s.note(), was); assert.doesNotMatch(s.note(), /Another|Mine/); assert.equal(s.w.lc.wasRead(s.w.lc.state().paths[NOTE]), true, 'the first meeting stands');
});
test('a note for the Greek word with this English gets the English parts and loses nothing', async () => {
  const greek = '---\ncards: vocab\nel: ερμηνευτικός\n---\n\n## el\n- Είναι ερμηνευτικός.\n', s = start({ [NOTE]: greek }); await s.w.look();
  const k = await s.d.keep({ meaning: said(), sense: 0, sentence: LINE }); assert.deepEqual([k.path, k.isNew], [NOTE, false]); assert.match(s.note(), /^el: ερμηνευτικός$/m); assert.match(s.note(), /^en: exegetical$/m); assert.ok(s.note().includes('## el\n- Είναι ερμηνευτικός.\n')); assert.match(s.note(), /## en\n\/ˌɛks/);
  await k.undo(); assert.equal(s.note(), greek); assert.deepEqual(s.w.trashed, []); assert.equal(s.d.have('exegetical'), null);
});
test('the first word kept switches English on with the list off and says so; English on already: no setting changes', async () => {
  const s = start(); assert.equal(s.w.p.vocabSettings().study.on, false); await s.d.keep({ meaning: said(), sense: 0 }); assert.deepEqual([s.vocab().study.on, s.vocab().study.list], [true, false]); assert.equal(notices.length, 1); assert.match(notices[0], /English/);
  await s.d.keep({ meaning: said({ word: 'emic' }), sense: 0 }); assert.equal(notices.length, 1);
  const o = start(), before = { study: { ...o.w.p.vocabSettings().study, on: true } }; o.w.p.data.vocab = before; await o.d.keep({ meaning: said(), sense: 0 }); assert.equal(o.vocab(), before); assert.deepEqual(notices, []);
});
test('undo: a note this made goes to the trash; the meeting is undone in the log by an event, no line is removed; kept again it is met again', async () => {
  const s = start(), k = await s.d.keep({ meaning: said(), sense: 0, sentence: LINE }); await s.d.reading(NOTE, 'Mine.'); const n = s.w.events.length; await k.undo(); await k.undo();
  assert.deepEqual(s.w.trashed, [NOTE]); assert.deepEqual(s.types().slice(n), [['vocab.undone']]); assert.deepEqual(plain(s.w.lc.state().exposed), {}); assert.equal(s.d.have('exegetical'), null);
  await s.d.keep({ meaning: said(), sense: 0 }); assert.equal(Object.keys(plain(s.w.lc.state().exposed)).length, 1);
});
test('undo when you have changed the note since: it stays, and you are told', async () => {
  const s = start(), k = await s.d.keep({ meaning: said(), sense: 0 }); s.w.disk.set(NOTE, `${s.note()}his own line\n`); await k.undo(); assert.deepEqual(s.w.trashed, []); assert.match(s.note(), /his own line/); assert.match(notices.at(-1)!, /exegetical.*stays/); assert.deepEqual(plain(s.w.lc.state().exposed), {});
});
test('the note cannot be written: nothing is logged and nothing is switched on', async () => {
  const s = start(); s.w.p.app.vault.create = async () => { throw new Error('disk full'); }; await assert.rejects(s.d.keep({ meaning: said(), sense: 0 }), /disk full/); assert.deepEqual(plain(s.w.events), []); assert.equal(s.vocab(), undefined);
});
test('Custom SRS not started or read only: nothing is written', async () => {
  const s = start(); s.w.p.engine.readOnly = 'log damaged'; await assert.rejects(s.d.keep({ meaning: said(), sense: 0 }), /read only/); s.w.p.languages = null; await assert.rejects(s.d.keep({ meaning: said(), sense: 0 })); assert.equal(s.d.have('exegetical'), null); assert.equal(s.w.disk.size, 0);
});
test('a word you said you know is asked for once you keep it, and undo puts that back', async () => {
  const s = start(); await s.w.lc.setKnown('exegetical', true); const k = await s.d.keep({ meaning: said(), sense: 0 }); assert.deepEqual(plain(s.w.lc.state().known.en ?? {}), {}); await k.undo(); assert.ok('exegetical' in s.w.lc.state().known.en);
});
test('undo of a word you have answered since: nothing is taken, and the caller is told why', async () => {
  const s = start(), k = await s.d.keep({ meaning: said(), sense: 0, sentence: LINE }), id = s.w.lc.state().paths[NOTE], was = s.note();
  await s.w.p.engine.logOther([{ type: 'vocab.review', unit: null, data: { card: `${id}:en:read`, rating: 3, grade: 'good', result: 'good' } }]); const n = s.w.events.length;
  await assert.rejects(k.undo(), /answered/); assert.deepEqual(s.w.trashed, []); assert.equal(s.note(), was); assert.equal(s.w.events.length, n);
});
test('what Custom SRS offers is what another plugin accepts, by the same number', () => {
  const w = start(), desk = (w as any).p?.words ?? new WordDesk({}); assert.equal(wordsOf({ words: desk }), desk); assert.equal(wordsOf(undefined), null);
});

test('details changed: meaning, reading, kind and field; a word in Greek and German joins the note, with a card once it has an example', async () => {
  const s = start(); await s.w.look(); await s.d.keep({ meaning: said({ from: undefined }), sense: 0, sentence: LINE });
  const id = s.w.lc.state().paths[NOTE], before = s.w.lc.known().find((k: any) => k.id === id).cards.map((c: any) => `${c.lang}:${c.direction}`);
  await s.d.change(NOTE, { meaning: 'my own words', reading: 'mine', pos: 'noun', set: 'hermeneutics', words: { el: { value: 'εξηγητικός', ipa: 'eksiʝitiˈkos' }, de: { value: 'exegetisch', ipa: '', example: { text: 'Das ist exegetisch.', english: 'That is exegetical.', credit: 'Tatoeba #1' } } } });
  const t = s.note(), k = s.w.lc.known().find((x: any) => x.id === id), c = k.concept;
  assert.deepEqual([c.own.meaning, c.own.reading, c.pos, c.own.set], ['my own words', 'mine', 'noun', 'hermeneutics']); assert.equal(c.own.sentences.length, 1);
  assert.deepEqual(plain(c.headwords), { de: ['exegetisch'], el: ['εξηγητικός'], en: ['exegetical'] }); assert.match(t, /## el\n\/eksiʝitiˈkos\//); assert.match(t, /- Das ist exegetisch\.\n\s+- That is exegetical\./);
  assert.deepEqual(plain(k.cards.map((x: any) => `${x.lang}:${x.direction}`)).sort(), ['de:say', ...before].sort(), 'the Greek word is kept with it and asked for nothing');
  assert.equal(s.w.lc.state().paths[NOTE], id, 'the same word, with its history');
  await s.d.change(NOTE, { words: { el: { value: null, ipa: '' } } }); assert.equal(s.w.lc.known().find((x: any) => x.id === id).concept.headwords.el, undefined); assert.match(s.note(), /my own words/);
  await assert.rejects(s.d.change('gone.md', { words: {} }), /no longer there/);
});
test('details changed after keeping: Cmd+Z leaves the note, since you worked on it', async () => {
  const s = start(); await s.w.look(); const k = await s.d.keep({ meaning: said(), sense: 0, sentence: LINE }); await s.d.change(NOTE, { meaning: 'mine', words: {} }); await k.undo(); assert.match(s.note(), /mine/); assert.deepEqual(s.w.trashed, []); assert.match(notices.at(-1)!, /it stays/);
});
