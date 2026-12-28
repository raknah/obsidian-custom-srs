// Basic words: words in the reference note make no cards; sentences carry their English.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SrsEvent } from '../src/core/log.ts';
import { browseLanguage, exposedForms, languageForecast, languageToday, replayLanguage, type KnownConcept } from '../src/core/language.ts';
import { DEFAULT_VOCAB, glossWithout, parseConcept, type VocabSettings } from '../src/core/vocab.ts';
import { addEnglish } from '../src/core/note-text.ts';
import { basicFormsOf, basicNote, forBrowser, parseBasicWords, withoutBasic } from '../src/core/basic-words.ts';

const S: VocabSettings = { ...DEFAULT_VOCAB, languages: [{ code: 'el', name: 'Greek', dir: 'ltr', now: true }, { code: 'de', name: 'German', dir: 'ltr', now: true }] };
const fmOf = (t: string): Record<string, unknown> => Object.fromEntries((/^---\n([\s\S]*?)\n---/.exec(t)?.[1] ?? '').split('\n').map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()]));
const note = (fm: string[], body: string[]) => ['---', 'cards: vocab', ...fm, '---', ...body].join('\n');
const scan = (text: string) => parseConcept('v/x.md', text, fmOf(text), S);

test('an indented line under a sentence is its English, not another sentence', () => {
  const r = scan(note(['el: νερό'], ['![[a.png]]', '', '## el', '/x/', '- Θέλω νερό.', '    - I want water.', '- Πίνω.', '- Το νερό.', '  - The water. *machine*', '', '## en', 'water']));
  const sec = r.concept!.sections.el;
  assert.deepEqual(sec.sentences, ['Θέλω νερό.', 'Πίνω.', 'Το νερό.']);
  assert.deepEqual(sec.english, [{ text: 'I want water.', machine: false }, null, { text: 'The water.', machine: true }]);
});

test('a gap card carries the English of the very sentence it blanks', () => {
  const r = scan(note(['pos: function', 'el: και'], ['## el', '- Μόνο αυτό.', '    - Only this.', '- Εγώ και εσύ.', '    - You and me.', '', '## en', 'and']));
  const say = r.cards.find((c) => c.direction === 'say')!;
  assert.equal(say.gap, 'Εγώ […] εσύ.');
  assert.equal(say.english, 'You and me.');
});

test('English is added under each sentence that lacks it, and nothing else changes', () => {
  const before = note(['el: νερό'], ['## el', '/x/', '- Θέλω νερό.', '- Πίνω.', '    - I drink.', '', 'a note', '', '## en', 'water', '']);
  const map = new Map([['Θέλω νερό.', { text: 'I want water.', machine: false }], ['Πίνω.', { text: 'Other.', machine: false }]]);
  const after = addEnglish(before, { code: 'el', name: 'Greek' }, (s) => map.get(s) ?? null);
  assert.equal(after.text, before.replace('- Θέλω νερό.', '- Θέλω νερό.\n    - I want water.'));
  assert.equal(after.added, 1);
  assert.equal(addEnglish(after.text, { code: 'el', name: 'Greek' }, (s) => map.get(s) ?? null).added, 0); // twice is once
});

test('the gloss does not repeat a sentence translation shown under its sentence', () => {
  const base = 'dog\n\nGerman: der Hund\n\n*My dog is playing.*\n\nRelated to hound.';
  assert.equal(glossWithout(base, ['My dog is playing.']), 'dog\n\nGerman: der Hund\n\nRelated to hound.');
  assert.equal(glossWithout(base, []), base);
  // The word that opens its own explanation is said once.
  assert.equal(glossWithout('well\n\nwell', []), 'well'); assert.equal(glossWithout('to go\n\nto go; to take\n\nGerman: gehen', []), 'to go; to take\n\nGerman: gehen'); assert.equal(glossWithout('arm\n\narmy', []), 'arm\n\narmy');
});

test('the basic words note is read per language, by name or code, and written back the same', () => {
  const text = ['---', 'cards: basic-words', '---', 'Intro line, not a word.', '', '## Greek', '- και — and', '- δεν, δε — not', '- Εγώ - I', '', '## de', '- sein — to be', ''].join('\n');
  const b = parseBasicWords(text, S.languages);
  assert.deepEqual([...b.el].sort(), ['δε', 'δεν', 'εγώ', 'και']);
  assert.deepEqual([...b.de], ['sein']);
  const made = basicNote([{ name: 'Greek', words: [{ words: ['δεν', 'δε'], meaning: 'not' }] }]);
  assert.deepEqual([...parseBasicWords(made, S.languages).el].sort(), ['δε', 'δεν']);
});

const known = (id: string, fm: string[], body: string[]): KnownConcept => { const r = scan(note(fm, body)); return { id, concept: r.concept!, cards: r.cards }; };
const have = () => known('C1', ['el: έχω', 'el-forms: [έχει]', 'de: haben'], ['![[a.png]]', '', '## el', '- Έχω.', '', '## de', '- Ich habe.', '', '## en', 'to have']);
const ev = (type: string, data: Record<string, unknown>): SrsEvent => ({ v: 1, id: `01J${type}${JSON.stringify(data)}`, ts: '2026-12-20T09:00:00+02:00', dev: 't', type, unit: { kind: 'concept', id: 'C1' }, data });

test('a basic word leaves Learn, the counts and the forecast in that language only', () => {
  const basic = parseBasicWords('## Greek\n- έχω — to have\n', S.languages);
  const st = replayLanguage([ev('vocab.exposed', { lang: 'el' })]);
  const all = [withoutBasic(have(), basic)];
  assert.deepEqual(all[0].cards.map((c) => c.lang), ['de']);
  const t = languageToday(st, all, S, '2026-12-24');
  assert.equal(t.queue.length, 0);
  assert.equal(t.perLanguage.el.met + t.perLanguage.el.unmet, 0);
  assert.deepEqual(t.next.el, []);
  assert.deepEqual(t.next.de.map((x) => x.concept), ['C1']);
  assert.ok(languageForecast(st, all, S, '2026-12-24').every((n) => n === 0));
  // Taken off the list, it is back with the history it had: the log was never touched.
  assert.equal(languageToday(st, [withoutBasic(have(), {})], S, '2026-12-24').queue[0].card, 'C1:el:say');
});

test('basic words and their forms still count as known in practice sentences', () => {
  const basic = parseBasicWords('## Greek\n- έχω — to have\n', S.languages);
  const forms = basicFormsOf([have()], basic, 'el');
  assert.deepEqual([...exposedForms(replayLanguage([]), [], 'el', forms)].sort(), ['έχει', 'έχω']);
});

test('the browser keeps the word, marked basic, with no cards and nothing called missing', () => {
  const basic = parseBasicWords('## Greek\n- έχω — to have\n', S.languages);
  const st = replayLanguage([ev('vocab.exposed', { lang: 'el' })]);
  const el = browseLanguage(st, [{ ...forBrowser(have(), basic), id: 'C1' }], S).words[0].langs.find((l) => l.code === 'el')!;
  assert.deepEqual([el.basic, el.cards, el.missing], [true, [], []]);
});

test('a headword written with its forms, commas and all, is matched by the list line that shows it', () => {
  const r = scan(note(['el: ένας'], ['## el', '- Ένας.', '', '## en', 'one']));
  const one: KnownConcept = { id: 'C2', concept: { ...r.concept!, headwords: { el: ['ένας, μία, ένα'] } }, cards: r.cards }; // as `el: ["ένας, μία, ένα"]` reads
  const basic = parseBasicWords(basicNote([{ name: 'Greek', words: [{ words: ['ένας, μία, ένα'], meaning: 'one' }] }]), S.languages);
  assert.deepEqual(withoutBasic(one, basic).basic, ['el']);
});
