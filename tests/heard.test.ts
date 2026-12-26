// What you said against the sentence, by sound. The rules of a language are data, as in its course file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareHeard } from '../src/core/heard.ts';
import type { SoundRules } from '../src/core/course.ts';

const EL: SoundRules = { marks: false, doubled: true, numbers: ['δύο', 'οκτώ'], sounds: [['ς', 'σ'], ['γγν', 'γν'], ['ου', 'U'], ['αι', 'ε'], ['ει', 'ι'], ['οι', 'ι'], ['υι', 'ι'], ['η', 'ι'], ['αυ', 'aV'], ['ευ', 'eV'], ['υ', 'ι'], ['ω', 'ο'], ['γγ', 'γκ']] };
const DE: SoundRules = { marks: true, doubled: false, numbers: ['acht'], sounds: [['ß', 'ss']] };
const marked = (a: string, b: string, code = 'el', r = EL, unfinished = false) => compareHeard(a, b, code, r, unfinished).filter((x) => x.marked).map((x) => x.word);

test('heard: another word is marked, in the sentence that is right', () => {
  assert.deepEqual(marked('Θέλω να το κάνει αύριο.', 'θέλω να το κάνεις αύριο'), ['κάνει']);
  assert.deepEqual(marked('Δεν με τρομάζεις.', 'με τρομάζεις'), ['Δεν']);
});

test('heard: the same sound, case, accents and punctuation are not', () => {
  assert.deepEqual(marked('Συγγνώμη, είσαι καλά;', 'σιγνομι ισε καλα'), []);
  assert.deepEqual(marked('Πίνω νερό.'.normalize('NFD'), 'πινω νερο'), []);
});

test('heard: figures for number words are not', () => {
  assert.deepEqual(marked('Θέλω δύο.', 'θέλω 2'), []);
  assert.deepEqual(marked('Θέλω δύο.', 'θέλω'), ['δύο']);
});

test('heard: a language where marks and doubled letters matter keeps them', () => {
  assert.deepEqual(marked('Das ist schön.', 'das ist schon', 'de', DE), ['schön']);
  assert.deepEqual(marked('Das Bett ist groß.', 'das bet ist gross', 'de', DE), ['Bett']);
});

test('heard: while you are still typing, what comes after your last right word is not marked', () => {
  assert.deepEqual(marked('Θέλω να το κάνει αύριο.', 'θέλω το', 'el', EL, true), ['να']);
  assert.deepEqual(marked('Θέλω να το κάνει αύριο.', 'θ', 'el', EL, true), []);
});

test('heard: nothing said, nothing marked', () => {
  assert.deepEqual(marked('Θέλω να το κάνει αύριο.', ''), []);
  assert.deepEqual(marked('Θέλω να το κάνει αύριο.', ' … '), []);
});

test('heard: each word comes with its place, so that the sentence can be drawn whole', () => {
  const s = 'Πίνω, νερό.';
  assert.deepEqual(compareHeard(s, 'πίνω', 'el', EL).map((x) => s.slice(x.index, x.index + x.word.length)), ['Πίνω', 'νερό']);
});
