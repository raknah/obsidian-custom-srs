// Vocabulary concept notes: reading and counting only. Synthetic notes in four scripts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_VOCAB, gapSentence, parseConcept, summariseVocab, words, type VocabSettings } from '../src/core/vocab.ts';
import { parseNote } from '../src/core/notecards.ts';

const S: VocabSettings = {
  ...DEFAULT_VOCAB,
  languages: [
    { code: 'el', name: 'Greek', dir: 'ltr', now: true },
    { code: 'de', name: 'German', dir: 'ltr', now: false },
    { code: 'ar', name: 'Arabic', dir: 'rtl', now: true },
    { code: 'ja', name: 'Japanese', dir: 'ltr', now: true },
  ],
};

const APPLE = [
  '---', 'cards: vocab', 'el: το μήλο', 'de: der Apfel', '---',
  '![[apple.webp]]', '![[apple-2.jpg|200]]', '',
  '## Memory', 'Biting into the first apple from the tree, cold and loud.', '',
  '## el', '/to ˈmi.lo/ ![[el-milo.mp3]]', '- Δάγκωσα το κρύο μήλο.', '- Το μήλο είναι κόκκινο.', '',
  '## German', "[ˈapfl̩] ![[de-apfel.mp3]] ![[de-apfel-2.m4a]]", '- Ich beiße in den kalten Apfel.', 'Plural: die Äpfel', '',
  '## en', 'apple',
].join('\n');
const FM = { cards: 'vocab', el: 'το μήλο', de: 'der Apfel' };

test('a concept note: headwords, pictures, memory, sections by code or name, English kept apart', () => {
  const r = parseConcept('Languages/Concepts/apple.md', APPLE, FM, S);
  const c = r.concept!;
  assert.deepEqual(c.headwords, { el: ['το μήλο'], de: ['der Apfel'] });
  assert.deepEqual(c.pictures, ['apple.webp', 'apple-2.jpg']);
  assert.equal(c.memory, 'Biting into the first apple from the tree, cold and loud.');
  assert.equal(c.base, 'apple');
  assert.deepEqual(c.sections.el, { ipa: 'to ˈmi.lo', audio: ['el-milo.mp3'], sentences: ['Δάγκωσα το κρύο μήλο.', 'Το μήλο είναι κόκκινο.'], notes: '', line: 12 });
  assert.deepEqual(c.sections.de.ipa, 'ˈapfl̩'); // square brackets, and the section found by its name
  assert.deepEqual(c.sections.de.audio, ['de-apfel.mp3', 'de-apfel-2.m4a']);
  assert.equal(c.sections.de.notes, 'Plural: die Äpfel');
  assert.deepEqual(r.problems, []);
});

test('cards: Say it from the picture, Hear it from the audio; Read it only when switched on; no English anywhere on a front', () => {
  const r = parseConcept('apple.md', APPLE, FM, S);
  assert.deepEqual(r.cards.map((c) => `${c.lang}:${c.direction}:${c.front}`), ['el:say:picture', 'el:hear:audio', 'de:say:picture', 'de:hear:audio']);
  const withRead = parseConcept('apple.md', APPLE, FM, { ...S, directions: { say: true, hear: true, read: true } });
  assert.deepEqual(withRead.cards.filter((c) => c.direction === 'read').map((c) => c.front), ['word', 'word']);
  assert.ok(!JSON.stringify(r.cards).includes('apple'));
});

test('no picture: Say it blanks the word in a sentence; no audio: no Hear it card, and the reason is given', () => {
  const t = ['---', 'cards: vocab', 'el: το νερό', '---', '## el', '- Πίνω κρύο νερό.'].join('\n');
  const r = parseConcept('water.md', t, { cards: 'vocab', el: 'το νερό' }, S);
  assert.deepEqual(r.cards, [{ lang: 'el', direction: 'say', front: 'gap', gap: 'Πίνω κρύο […].' }]);
  assert.deepEqual(r.missing, [{ lang: 'el', direction: 'hear', reason: 'no audio' }]);
});

test('a function word always uses the gap, even with a picture; no sentence means no card, with the reason', () => {
  const t = ['---', 'cards: vocab', 'el: και', 'pos: function', '---', '![[and.png]]', '## el', '- Ψωμί και νερό.'].join('\n');
  const r = parseConcept('kai.md', t, { cards: 'vocab', el: 'και', pos: 'function' }, S);
  assert.deepEqual(r.cards.map((c) => [c.front, c.gap]), [['gap', 'Ψωμί […] νερό.']]);
  const bare = parseConcept('kai.md', '---\ncards: vocab\n---\n', { cards: 'vocab', el: 'και', pos: 'Function' }, S);
  assert.equal(bare.missing[0].reason, 'a function word needs a sentence containing it');
});

test('gap: the noun, not its article; capitals at the start of a sentence; a listed form finds an inflected word', () => {
  assert.equal(gapSentence('Το μήλο είναι κόκκινο.', ['το μήλο'], [], 'el'), '[…] είναι κόκκινο.');
  assert.equal(gapSentence('Δάγκωσα το κρύο μήλο.', ['το μήλο'], [], 'el'), 'Δάγκωσα το κρύο […].');
  assert.equal(gapSentence('Ich beiße in den kalten Apfel.', ['der Apfel'], [], 'de'), 'Ich beiße in den kalten […].');
  assert.equal(gapSentence('Τα μήλα είναι κόκκινα.', ['το μήλο'], [], 'el'), null); // an inflected form not listed is not found (15.5, OPEN)
  assert.equal(gapSentence('Τα μήλα είναι κόκκινα.', ['το μήλο'], ['μήλα'], 'el'), 'Τα […] είναι κόκκινα.');
});

test('right to left: Arabic with the article attached to the word', () => {
  const t = ['---', 'cards: vocab', 'ar: تفاحة', '---', '## Arabic', '- أكلت التفاحة الحمراء.'].join('\n');
  const r = parseConcept('apple-ar.md', t, { cards: 'vocab', ar: 'تفاحة' }, S);
  assert.deepEqual(r.cards.map((c) => c.gap), ['أكلت ال[…] الحمراء.']);
});

test('no spaces: Japanese words are found with Intl.Segmenter', () => {
  assert.deepEqual(words('私はりんごを食べます。', 'ja').map((w) => w.word).slice(0, 4), ['私', 'は', 'りんご', 'を']);
  assert.equal(gapSentence('私はりんごを食べます。', ['りんご'], [], 'ja'), '私は[…]を食べます。');
});

test('problems: no languages set up; a section with no headword; no headword at all; not a vocab note', () => {
  assert.match(parseConcept('a.md', APPLE, FM, DEFAULT_VOCAB).problems[0].reason, /no languages are set up/);
  const onlySection = parseConcept('b.md', '---\ncards: vocab\nel: x\n---\n## ar\n- y', { cards: 'vocab', el: 'x' }, S);
  assert.deepEqual(onlySection.problems.map((p) => [p.line, p.reason]), [[5, 'a Arabic section but no ar: headword in the frontmatter']]);
  assert.match(parseConcept('c.md', 'text', { cards: 'vocab' }, S).problems[0].reason, /no headword for any language/);
  assert.equal(parseConcept('d.md', APPLE, { cards: 'headings' }, S).concept, null);
});

test('several accepted headwords: all count for the gap, the first is shown', () => {
  const r = parseConcept('car.md', '---\n---\n## de\n- Das Auto ist schnell.', { cards: 'vocab', de: ['der Wagen', 'das Auto'] }, S);
  assert.deepEqual(r.concept!.headwords.de, ['der Wagen', 'das Auto']);
  assert.equal(r.cards[0].gap, '[…] ist schnell.');
});

test('summary: concepts, cards per language and direction, gaps, incomplete concepts', () => {
  const water = ['---', '---', '## el', '- Πίνω νερό.'].join('\n');
  const sum = summariseVocab([
    parseConcept('apple.md', APPLE, FM, S),
    parseConcept('water.md', water, { cards: 'vocab', el: 'το νερό' }, S),
    parseConcept('note.md', 'plain', null, S),
  ]);
  assert.equal(sum.concepts, 2);
  assert.deepEqual(sum.perLanguage.el, { concepts: 2, say: 2, hear: 1, read: 0, gaps: 1, missing: 1 });
  assert.deepEqual(sum.perLanguage.de, { concepts: 1, say: 1, hear: 1, read: 0, gaps: 0, missing: 0 });
  assert.deepEqual(sum.incomplete.map((i) => i.path), ['water.md']);
});

test('a vocab note is not a problem for the other templates', () => {
  assert.deepEqual(parseNote('apple.md', APPLE, FM).problems, []);
});
