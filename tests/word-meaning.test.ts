// The Mac's dictionary, read (reading workflow 14.2). The entries here are invented, in the form it gives them: its own
// text is copyrighted and stays out. No network, no helper.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readEntry } from '../src/core/word-meaning.ts';

test('a word under its root: its own kind and sound, the meaning of the root, and from which', () => {
  const e = 'glimmery | ˈɡlɪməri | noun (plural glimmeries | ˈɡlɪməriz |) [mass noun] the study of faint lights, especially at dusk: the glimmery of marshes. DERIVATIVES glimmeric | ɡlɪˈmɛrɪk | adjective glimmerical | ɡlɪˈmɛrɪkl, ɡlɪˈmɛrɪkəl | adjective glimmerist noun ORIGIN invented, from glimmer adjective.';
  assert.deepEqual(readEntry(e, 'glimmerical'), { word: 'glimmerical', from: 'glimmery', pos: 'adjective', ipa: 'ɡlɪˈmɛrɪkl', senses: ['the study of faint lights, especially at dusk'], source: 'mac' });
  assert.deepEqual(readEntry(e, 'Glimmerist'), { word: 'glimmerist', from: 'glimmery', pos: 'noun', ipa: '', senses: ['the study of faint lights, especially at dusk'], source: 'mac' }, 'no sound given: none borrowed');
  assert.deepEqual(readEntry(e, 'glimmery'), { word: 'glimmery', pos: 'noun', ipa: 'ˈɡlɪməri', senses: ['the study of faint lights, especially at dusk'], source: 'mac' });
});

test('numbered senses: three at most, without examples and labels of grammar', () => {
  const e = 'brindle 1 | ˈbrɪndl | verb [with object] 1 formal mix (two colours) in streaks: she brindled the cloth | the sky was brindled at 2 o’clock. 2 [no object] (of an animal) turn streaked. • grow patchy. 3 Philosophy confuse two ideas, e.g. cause and sign. Compare with dapple. 4 rare stripe a wall. PHRASES brindle up 1 tidy. ORIGIN invented.';
  assert.deepEqual(readEntry(e, 'brindle')?.senses, ['mix (two colours) in streaks', '(of an animal) turn streaked', 'confuse two ideas, e.g. cause and sign']);
  const one = 'vellic | ˈvɛlɪk | adjective Anthropology relating to an inside view of a custom. Often set against outer: a vellic account. noun a person who holds such a view. ORIGIN invented.';
  assert.deepEqual(readEntry(one, 'vellic')?.senses, ['relating to an inside view of a custom'], 'the first kind of word only, no remarks after it');
  const also = 'thole | θəʊl | (also tholepin | ˈθəʊlpɪn |) noun Christian theology another word for a peg.';
  assert.deepEqual(readEntry(also, 'thole')?.senses, ['another word for a peg']);
});

test('a plural and a verb form are kept under the plain form', () => {
  const n = 'quillon | ˈkwɪlən | noun a bar across the hilt of a sword.';
  assert.equal(readEntry(n, 'quillons')?.word, 'quillon'); assert.equal(readEntry(n, 'quillons')?.from, undefined);
  const latin = 'lorula | ˈlɒrʊlə | (usually lorulae) noun (plural lorulae | ˈlɒrʊliː |) Medicine a very small strap of tissue.';
  assert.deepEqual(readEntry(latin, 'lorulae'), { word: 'lorula', pos: 'noun', ipa: 'ˈlɒrʊlə', senses: ['a very small strap of tissue'], source: 'mac' });
  const v = 'tenify | ˈtɛnɪfʌɪ | verb (tenifies, tenifying, tenified) [with object] formal make thin.';
  for (const f of ['tenifies', 'tenified', 'tenifying']) assert.deepEqual([readEntry(v, f)?.word, readEntry(v, f)?.senses[0]], ['tenify', 'make thin'], f);
  const uk = 'thinnize | ˈθɪnʌɪz | (British English also thinnise) verb make thin.';
  assert.deepEqual([readEntry(uk, 'thinnise')?.word, readEntry(uk, 'thinnize')?.word], ['thinnise', 'thinnize'], 'a spelling the entry names is kept as he met it');
  assert.equal(readEntry('mave | meɪv | verb [no object] wander.', 'maving')?.word, 'mave');
  assert.equal(readEntry('tup | tʌp | verb [no object] knock twice.', 'tupped')?.word, 'tup');
});

test('a bilingual entry is refused, and one for another word (exegetes gives the French exégète); one that cannot be read is refused, not guessed at', () => {
  const no = (e: string, w: string, why: string) => assert.equal(readEntry(e, w), null, why);
  no('glimmer | BrE ˈɡlɪmə, AmE ˈɡlɪmər | noun lueur f.', 'glimmer', 'English and French');
  no('glimmers | BrE x, AmE y | noun (light) lueur f ', 'glimmers', 'English and French');
  no('glimmète | ɡlimɛt | masculine and feminine noun (général) glimmerer; History glimmer. ', 'glimmetes', 'French, another word');
  no('pavane | paˈvan | adjective peacock.', 'pavanes', 'another word’s plural, and no noun');
  no('brume | bʀym | adjective misty.', 'brume', 'a French sound');
  no('lorata | ləˈrɑːtə | plural noun lorata mpl ', 'lorata', 'a translation: no sentence ends');
  no('Gnome | ˈɡnoːmə | die Religion Substantiv, feminin die Gnome. ', 'gnome', 'German');
  no('mice | mʌɪs | plural noun ▶ mouse.', 'mice', 'only a pointer elsewhere');
  no('quillon | ˈkwɪlən | noun a bar.', 'quill', 'another word');
  no('tenify | ˈtɛnɪfʌɪ | verb make thin.', 'tenification', 'not listed under it');
  no('quillon a bar across a sword.', 'quillon', 'no sound, no kind: not the form known');
  no('quillon | ˈkwɪlən | noun [mass noun] ', 'quillon', 'no meaning');
  no('', 'quillon', 'nothing');
});

// Expected values taken from the lookbehind expressions this replaced: where a sentence, a number and the next kind of word begin.
test('where a meaning ends: full stops, abbreviations, numbers, the next kind of word', () => {
  const table: [string, string[] | null][] = [
  ["w | wə | noun a thing. ", ["a thing"]],
  ["w | wə | noun a thing: an example.", ["a thing"]],
  ["w | wə | noun a thing, e.g. this one. More.", ["a thing, e.g. this one"]],
  ["w | wə | noun a thing, i.e. that. ", ["a thing, i.e. that"]],
  ["w | wə | noun letters, figures, etc. of a kind. Rest", ["letters, figures, etc. of a kind"]],
  ["w | wə | noun the church of St. Paul. ", ["the church of St. Paul"]],
  ["w | wə | noun a date c. 1600 or so. ", ["a date c. 1600 or so"]],
  ["w | wə | noun see cf. the other. ", ["see cf. the other"]],
  ["w | wə | noun one side vs. another. ", ["one side vs. another"]],
  ["w | wə | noun a letter c. ", null],
  ["w | wə | noun a disc. It turns.", ["a disc"]],
  ["w | wə | noun of ABc. Next.", ["of ABc"]],
  ["w | wə | noun a version 2.5 of it. ", ["a version 2.5 of it"]],
  ["w | wə | noun a thing.and more. ", ["a thing.and more"]],
  ["w | wə | noun a thing. verb to do a thing.", ["a thing"]],
  ["w | wə | noun a thing! adjective like a thing.", null],
  ["w | wə | noun a thing? adverb quickly.", null],
  ["w | wə | noun ‘a thing.’ verb to do.", null],
  ["w | wə | noun “a thing.” verb to do.", null],
  ["w | wə | noun a thing verb to do. ", ["a thing verb to do"]],
  ["w | wə | noun a thing.  verb to do.", ["a thing"]],
  ["w | wə | noun a thing.verb to do.", ["a thing.verb to do"]],
  ["w | wə | noun a thing. verbal matter. ", ["a thing"]],
  ["w | wə | noun a thing. plural noun things.", ["a thing"]],
  ["w | wə | noun 1 first. 2 second. 3 third. 4 fourth.", ["first","second","third"]],
  ["w | wə | noun 1 first! 2 second? 3 third’ ", null],
  ["w | wə | noun 1 first. 2 second.” 3 third.", null],
  ["w | wə | noun 1 aged 2 years. 2 second.", ["aged 2 years","second"]],
  ["w | wə | noun 1 first.2 not. 3 no.", ["first.2 not"]],
  ["w | wə | noun 1 first: ex 2 . 2 second. ", ["first","second"]],
  ["w | wə | noun 1 first.  2 spaced. ", ["first"]],
  ["w | wə | noun 1 only one.", ["only one"]],
  ["w | wə | noun 1 first. 3 skipped. ", ["first"]],
  ["w | wə | noun a thing", null],
  ["w | wə | noun .", null],
  ];
  for (const [entry, senses] of table) assert.deepEqual(readEntry(entry, 'w')?.senses ?? null, senses, entry);
});
