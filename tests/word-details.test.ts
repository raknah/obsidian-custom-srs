// The window with everything a word's note says, run against stubs: what is offered, what is written, and what is never written by itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, El, notices, obsidian } from './adapter.ts';
import { DEFAULT_VOCAB } from '../src/core/vocab.ts';

const { WordDetailsModal } = adapter<any>('src/obsidian/word-details.ts');
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const NOTE = 'v/exegetical.md';

async function open(o: { headwords?: any; others?: any[]; key?: string; deepl?: (body: any) => any; meaning?: string } = {}) {
  notices.length = 0; const changes: any[] = [], sent: string[] = [];
  obsidian.requestUrl = async (r: any) => { sent.push(decodeURIComponent(r.url)); if (r.url.includes('deepl.com')) { if (r.url.endsWith('/usage')) return { status: 200, json: { character_count: 1, character_limit: 500000 }, text: '', headers: {} }; const b = JSON.parse(r.body); return { text: '', headers: {}, ...o.deepl!(b) }; } return { status: 404, json: null, text: '', headers: {} }; };
  const all = [{ path: NOTE, base: 'exegetical', pos: 'adjective', headwords: { en: ['exegetical'], ...o.headwords }, own: { meaning: o.meaning ?? 'explaining a text', reading: '', set: '', sentences: [] } }, ...(o.others ?? [])];
  const plugin: any = { words: { look: async (w: string) => ({ word: w, pos: '', ipa: '', senses: ['explaining a text', 'another'], source: 'wiktionary' }), change: async (path: string, c: any) => { changes.push([path, JSON.parse(JSON.stringify(c))]); } }, openNoteAt: async () => {},
    vocabSettings: () => ({ ...DEFAULT_VOCAB, study: { ...DEFAULT_VOCAB.study, on: true }, llm: { ...DEFAULT_VOCAB.llm, model: 'm' }, languages: [{ code: 'el', name: 'Greek', dir: 'ltr', now: true }, { code: 'de', name: 'German', dir: 'ltr', now: false }] }),
    languages: { allConcepts: () => all, deeplKey: o.key ?? '', wasRead: () => true, state: () => ({ paths: { [NOTE]: 'ID' } }) } };
  const m = new WordDetailsModal({}, plugin, NOTE); m.onOpen(); await tick();
  const el = m.contentEl as El, field = (l: string) => el.all().find((e: any) => e.attrs?.['aria-label'] === l) as any;
  return { m, el, field, changes, sent, save: async () => { await el.button('Save').press(); await tick(); }, text: () => el.all().map((e) => e.text).join(' | ') };
}

test('your other languages are there, German too though you are not learning it now; nothing changed, nothing written of them', async () => {
  const s = await open(); assert.equal(s.field('Meaning').value, 'explaining a text'); assert.ok(s.field('Greek') && s.field('German')); assert.match(s.text(), /Learn asks for it from the day you kept it/);
  await s.save(); assert.deepEqual(s.changes, [[NOTE, { words: {} }]]); assert.equal(s.m.shut, true);
});
test('only what you changed is written; an example with the word', async () => {
  const s = await open(); s.field('Meaning').type('mine'); s.field('Greek').type('εξηγητικός'); s.m.draw(); s.field('Greek example').type('Είναι εξηγητικός.'); await s.save();
  assert.deepEqual(s.changes[0][1], { meaning: 'mine', words: { el: { value: 'εξηγητικός', ipa: '', example: { text: 'Είναι εξηγητικός.', english: '', credit: '' } } } });
});
test('what is found is offered and only goes in when you take it', async () => {
  const s = await open(), r = s.m.rows.get('de'); r.state = 'done'; r.found = { code: 'de', word: 'exegetisch', source: 'wiktionary', confirmed: true, options: ['auslegend'], ipa: 'x', gender: '', examples: [{ text: 'Es ist exegetisch.', credit: 'T', english: 'It is.' }] }; s.m.draw();
  assert.match(s.text(), /From Wiktionary\. Press a word to take it\./); assert.equal(s.field('German').value, '');
  (s.el.all() as any[]).find((e) => e.text === 'exegetisch')!.onclick(); assert.equal(s.field('German').value, 'exegetisch'); (s.el.all() as any[]).find((e) => e.text === 'Es ist exegetisch.')!.onclick(); await s.save();
  assert.deepEqual(s.changes[0][1].words, { de: { value: 'exegetisch', ipa: 'x', example: { text: 'Es ist exegetisch.', english: 'It is.', credit: 'T' } } });
});
test('a word another note has is not put into a second one; the window stays', async () => {
  const s = await open({ others: [{ path: 'v/x.md', base: 'interpretive', headwords: { de: ['exegetisch'] } }] }); s.field('German').type('exegetisch'); await s.save();
  assert.deepEqual(s.changes, []); assert.equal(s.m.shut, false); assert.match(notices.at(-1)!, /You have exegetisch already, in the note for interpretive/);
});
test('a word the note has can be corrected or taken out; without a meaning nothing is saved', async () => {
  const s = await open({ headwords: { el: ['ερμηνευτικός'] } }); assert.equal(s.field('Greek').value, 'ερμηνευτικός'); s.field('Greek').type(''); s.field('Meaning').type(' '); await s.save(); assert.deepEqual(s.changes, []);
  s.field('Meaning').type('x'); await s.save(); assert.deepEqual(s.changes[0][1], { meaning: 'x', words: { el: { value: null, ipa: '' } } });
});
test('only the word is sent, never its sentence or your reading', async () => { const s = await open(); await tick(60); assert.ok(s.sent.length); for (const u of s.sent) assert.doesNotMatch(u, /explaining/); });
test('with a DeepL key: what no dictionary lists comes from DeepL, chosen by the dictionary meaning; still only offered', async () => {
  const bodies: any[] = [], deepl = (b: any) => { bodies.push(b); return { status: 200, json: { translations: [{ text: b.target_lang === 'EL' ? 'εξηγητικός' : 'exegetisch' }] } }; };
  const s = await open({ key: 'k:fx', deepl }); await tick(80); assert.match(s.text(), /From DeepL\. Press a word to take it\./); assert.doesNotMatch(s.text(), /No DeepL key/); assert.equal(s.field('Greek').value, '');
  assert.deepEqual(bodies.map((b) => [b.text, b.target_lang, b.context]).sort((a, b) => (a[1] < b[1] ? -1 : 1)), [[['exegetical'], 'DE', 'exegetical: explaining a text'], [['exegetical'], 'EL', 'exegetical: explaining a text']]);
  (s.el.all() as any[]).find((e) => e.text === 'εξηγητικός').onclick(); await s.save(); assert.equal(s.changes[0][1].words.el.value, 'εξηγητικός');
  // What you wrote yourself is not sent.
  bodies.length = 0; await open({ key: 'k:fx', deepl, meaning: 'my private words' }); await tick(80); assert.ok(bodies.length); for (const b of bodies) assert.equal(b.context, 'exegetical: explaining a text; another');
});
test('no key: you are told where it goes; a key DeepL refuses: you are told that', async () => {
  const none = await open(); await tick(60); assert.match(none.text(), /No DeepL key is saved in this vault/); assert.ok(none.sent.every((u) => !u.includes('deepl')));
  const bad = await open({ key: 'k:fx', deepl: () => ({ status: 403, json: null }) }); await tick(80); assert.match(bad.text(), /Nothing found\. Write it if you know it\. DeepL does not accept the key\./);
});
test('DeepL gives a word it does not know back as it was: that is said', async () => {
  const s = await open({ key: 'k:fx', deepl: () => ({ status: 200, json: { translations: [{ text: 'exegetical' }] } }) }); s.m.titleEl.textContent = 'exegetical'; await tick(80); s.m.draw(); assert.match(s.text(), /DeepL gives it back unchanged, so it may not know it\./);
});
