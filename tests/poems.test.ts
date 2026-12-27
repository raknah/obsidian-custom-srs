// Poems: reading a note, writing one, wandering, and what Wikisource sends. The pages below are cut from real ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commonsSound } from '../src/core/media.ts';
import { glossOf, meaningLines, parsePoem, poemNote, setMeaning, setSeen, translatePoem, Wander, wordsOf } from '../src/core/poems.ts';
import { editionsIn, mixedWords, pageUrl, poemPage, readFound, searchUrl, wikiLink } from '../src/core/wikisource.ts';
import { POEM_IDEAS } from '../src/core/poem-ideas.ts';
import { DEFAULT_NOTECARDS, parseNote } from '../src/core/notecards.ts';

const NOTE = `---
cards: poem
language: de
title: Mondnacht
author: Joseph von Eichendorff
year: 1837
source: "[Wikisource](https://de.wikisource.org/wiki/Mondnacht)"
---
![[moon.jpg]]
![[mondnacht.mp3]]

Es war, als hätt’ der Himmel
Die Erde still geküßt,

Und meine Seele spannte  
Weit ihre Flügel aus,

## Meaning
It was as if the sky had
quietly kissed the earth,

And my soul spread
its wings out wide,

## Words
- geküßt: kissed
- die Lande: the land *old*

## Today
- Komm gut nach Hause: Get home safely

## What I see
A field under a pale sky
`;
const FM = { cards: 'poem', language: 'de', title: 'Mondnacht', author: 'Joseph von Eichendorff', year: 1837, source: '[Wikisource](https://de.wikisource.org/wiki/Mondnacht)' };
const poem = () => parsePoem('p/poem-mondnacht.md', FM, NOTE)!;

test('a note is read: stanzas, meaning, words, what is said today, your line, picture and recording', () => {
  const p = poem();
  assert.deepEqual(p.stanzas, [['Es war, als hätt’ der Himmel', 'Die Erde still geküßt,'], ['Und meine Seele spannte', 'Weit ihre Flügel aus,']]);
  assert.deepEqual([p.title, p.author, p.year, p.lang, p.picture, p.sound, p.seen], ['Mondnacht', 'Joseph von Eichendorff', '1837', 'de', 'moon.jpg', 'mondnacht.mp3', 'A field under a pale sky']);
  assert.deepEqual(p.words, [{ word: 'geküßt', means: 'kissed', old: false }, { word: 'die Lande', means: 'the land', old: true }]);
  assert.deepEqual(p.today, [{ text: 'Komm gut nach Hause', means: 'Get home safely' }]);
});

test('a note with little in it still shows: the file name is the title, and a heading of the poem is not a verse', () => {
  const p = parsePoem('p/poem-kerze.md', { language: 'de' }, '# Kerze\n> Eine Zeile\n> noch eine\n')!;
  assert.deepEqual([p.title, p.author, p.year, p.picture, p.sound, p.seen], ['kerze', '', '', null, null, '']);
  assert.deepEqual(p.stanzas, [['Eine Zeile', 'noch eine']]);
  assert.equal(parsePoem('p/x.md', {}, '## Meaning\nonly this\n'), null, 'no verse, no poem');
});

test('meanings go under their lines only when they are laid out as the poem is', () => {
  assert.deepEqual(meaningLines(poem()), [['It was as if the sky had', 'quietly kissed the earth,'], ['And my soul spread', 'its wings out wide,']]);
  const p = parsePoem('a.md', FM, 'eins\nzwei\n\n## Meaning\none and two together\n')!;
  assert.equal(meaningLines(p), null);
  assert.deepEqual(p.meaning, [['one and two together']]);
});

test('a machine translation is known as one, and the mark is not a line', () => {
  const p = parsePoem('a.md', FM, 'eins\n\n## Meaning\n*machine*\none\n')!;
  assert.deepEqual([p.machine, p.meaning], [true, [['one']]]);
  assert.equal(poem().machine, false);
});

test('a word of the poem finds its meaning: whatever its case, and by the word without its article', () => {
  const p = poem();
  assert.equal(glossOf(p, 'Geküßt')?.means, 'kissed');
  assert.equal(glossOf(p, 'Lande')?.old, true);
  assert.equal(glossOf(p, 'die'), null, 'an article is not the word');
  assert.equal(glossOf(p, 'Himmel'), null);
});

test('a line is cut into words and what stands between them, in any alphabet, and nothing is lost', () => {
  for (const l of ['Es war, als hätt’ der Himmel', 'κι ύστερις τέλεια', 'μέσα σ’ κ̌ειν την ανακατωχ̌ιάν', 'Le ciel est, par-dessus le toit,']) assert.equal(wordsOf(l).map((x) => x.text).join(''), l);
  assert.deepEqual(wordsOf('μέσα σ’ κ̌ειν').filter((x) => x.word).map((x) => x.text), ['μέσα', 'σ’', 'κ̌ειν']);
});

test('your line is written into its section and nowhere else; an empty one takes the section’s text away', () => {
  const t = setSeen(NOTE, 'One window,\nlit');
  assert.equal(t, NOTE.replace('A field under a pale sky', 'One window, lit'));
  const none = NOTE.slice(0, NOTE.indexOf('## What I see'));
  assert.equal(parsePoem('a.md', FM, setSeen(none, 'A tree'))!.seen, 'A tree');
  assert.ok(setSeen(none, 'A tree').startsWith(none.trimEnd()));
  assert.equal(parsePoem('a.md', FM, setSeen(NOTE, ''))!.seen, '');
});

test('a written meaning is never replaced by a machine; without one, it goes before the other sections', () => {
  assert.throws(() => setMeaning(NOTE, [['x']]), /already/);
  const bare = 'eins\nzwei\n\n## Words\n- eins: one\n';
  const t = setMeaning(bare, [['one', 'two']]);
  const p = parsePoem('a.md', FM, t)!;
  assert.deepEqual([p.machine, p.meaning, p.words.length, p.stanzas], [true, [['one', 'two']], 1, [['eins', 'zwei']]]);
});

test('a new note reads back as what went in, whatever is in the title', () => {
  const d = { lang: 'el', title: 'Όσο μπορείς: "α"', author: 'Κ. Π. Καβάφης', year: '1913', source: '[Wikisource](https://el.wikisource.org/wiki/x)', text: 'ένα\nδύο\n\n\n\n## τρία\n- - -\nτέσσερα  ', sound: 'a.mp3', credits: ['a.mp3: someone'] };
  const t = poemNote(d, 'cards');
  const fm = Object.fromEntries(/^---\n([\s\S]*?)\n---/.exec(t)![1].split('\n').filter((l) => /^\w/.test(l)).map((l) => { const i = l.indexOf(': '), v = l.slice(i + 2); return [l.slice(0, i), v.startsWith('"') ? JSON.parse(v) : v]; }));
  assert.equal(fm.cards, 'poem');
  const p = parsePoem('a.md', fm, t)!;
  assert.deepEqual([p.title, p.author, p.year, p.lang, p.sound], [d.title, d.author, d.year, 'el', 'a.mp3']);
  assert.deepEqual(p.stanzas, [['ένα', 'δύο'], ['## τρία', '- - -', 'τέσσερα']], 'a verse that looks like a heading stays a verse');
});

test('a poem note is no fault in the flashcards', () => {
  assert.deepEqual(parseNote('p/a.md', NOTE, FM, DEFAULT_NOTECARDS), { cards: [], problems: [] });
});

test('wandering meets every poem before one returns, never the same twice in a row, and can go back', () => {
  for (let seed = 1; seed < 40; seed++) {
    let x = seed; const w = new Wander(() => (x = (x * 16807) % 2147483647) / 2147483647), all = ['a', 'b', 'c', 'd'];
    let now = w.next(all, null)!; const seen = [now];
    for (let i = 0; i < 11; i++) { const n = w.next(all, now)!; assert.notEqual(n, now); now = n; seen.push(n); }
    for (let r = 0; r < 12; r += 4) assert.equal(new Set(seen.slice(r, r + 4)).size, 4, seen.join(''));
    assert.equal(w.back(all), seen[10]); assert.equal(w.back(all), seen[9]);
  }
  const w = new Wander(() => 0);
  assert.equal(w.next([], null), null); assert.equal(w.next(['a'], 'a'), 'a'); assert.equal(w.back(['a']), null);
});

test('one that was deleted is neither met nor gone back to', () => {
  const w = new Wander(() => 0); w.next(['a', 'b'], 'a');
  assert.equal(w.back(['b']), null);
  for (let i = 0; i < 6; i++) assert.equal(w.next(['b'], 'b'), 'b');
});

// ---- translating ----
const cfg = { deeplKey: '', stopAt: 0, llm: { endpoint: 'http://127.0.0.1:1', model: 'm' } } as never;
const says = (content: string) => async () => ({ status: 200, text: '', json: { choices: [{ message: { content } }] } }) as never;
const DE = { code: 'de', name: 'German' }, EN = { code: 'en', name: 'English' };
test('a translation keeps the poem’s lines, also when the model forgets the blank line', async () => {
  const p = poem();
  assert.deepEqual(await translatePoem(says('a\nb\n\nc\nd'), cfg, p.stanzas, DE, EN), [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(await translatePoem(says('a\nb\nc\nd'), cfg, p.stanzas, DE, EN), [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(await translatePoem(says('all of it\nin two'), cfg, p.stanzas, DE, EN), [['all of it', 'in two']]);
  await assert.rejects(translatePoem(says('  '), cfg, p.stanzas, DE, EN), /nothing/);
});

// ---- Wikisource ----
const HERBST = `<div class="mw-content-ltr mw-parser-output" lang="de" dir="ltr"><div id="textdaten"><table><tbody><tr><td>Autor:</td><td><b><span id="ws-author"><a href="/wiki/Rainer_Maria_Rilke">Rainer Maria Rilke</a></span> </b></td></tr><tr><td><b><span id="ws-title">Herbst</span></b></td></tr><tr><td><span id="ws-year">1906</span></td></tr></tbody></table></div>
<div class="poem">
<div style="position:relative;"><span class="pr1pn" id="Seite&#95;51">[<b><span class="plainlinks"><a href="x">51</a></span></b>]</span></div><b>Herbst </b><br />
<p><br />
sie fallen mit verneinender Gebärde.<br />
<br />
Und in den Nächten fällt die schwere Erde<br />
</p>
<div style="position:relative;" class="ws-noexport"><span class="zeilennummer">5</span></div>aus allen Sternen in die Einsamkeit.<br />
<p><br />
Und doch ist Einer welcher dieses Fallen<br />
unendlich sanft in seinen Händen hält.
</p>
</div>
<audio id="p" data-durationhint="51" data-mwtitle="DE-Herbst_(Rilke)-wikisource.ogg" data-mwprovider="wikimediacommons"><source src="//upload.wikimedia.org/a/DE-Herbst.ogg.ogg" type="audio/ogg; codecs=&quot;vorbis&quot;" /><source src="//upload.wikimedia.org/a/DE-Herbst.ogg.mp3" type="audio/mpeg" /></audio></div>`;
const PHONES = `<div lang="el"><b><span id="ws-title" itemprop="name">Φωνὲς</span></b><span id="ws-author">Κωνσταντίνος Καβάφης</span><div><span><b>ΦΩΝΕΣ</b></span>
<div class="poem">
<p>Ἰδανικὲς φωνὲς κι’ ἀγαπημένες<br />
<a href="/wiki/x">ἐκείνων</a> ποῦ&#160;πέθαναν &amp; ζοῦν<sup class="reference">[1]</sup>
</p>
</div></div><!-- NewPP <div class="poem">no</div> --></div>`;
const reply = (text: string, title = 'Herbst (Rilke)') => ({ parse: { title, text } });

test('a page gives the poem and nothing around it: no page numbers, line numbers, notes, or its own title', () => {
  const p = poemPage(reply(HERBST))!;
  assert.equal(p.text, 'sie fallen mit verneinender Gebärde.\n\nUnd in den Nächten fällt die schwere Erde\naus allen Sternen in die Einsamkeit.\n\nUnd doch ist Einer welcher dieses Fallen\nunendlich sanft in seinen Händen hält.');
  assert.deepEqual([p.title, p.author, p.year], ['Herbst', 'Rainer Maria Rilke', '1906']);
  assert.deepEqual(p.sound, { url: 'https://upload.wikimedia.org/a/DE-Herbst.ogg.mp3', file: 'DE-Herbst_(Rilke)-wikisource.ogg', seconds: 51 });
  const g = poemPage(reply(PHONES, 'Φωνές'))!;
  assert.equal(g.text, 'Ἰδανικὲς φωνὲς κι’ ἀγαπημένες\nἐκείνων ποῦ πέθαναν & ζοῦν');
  assert.equal(g.sound, null);
});

test('a page without a poem says so, and offers the pages it lists', () => {
  const t = '<div><ul><li><i><a href="/wiki/A" title="Chanson d’automne (Verlaine)">x</a></i></li><li><a href="/wiki/B" title="Auteur:Raoul Ponchon">y</a></li><li><a href="/w/index.php?redlink=1" class="new" title="Sagesse (1913) (page inexistante)">z</a></li></ul></div>';
  const p = poemPage(reply(t, 'Chanson d’automne'))!;
  assert.equal(p.text, '');
  assert.deepEqual(editionsIn(t), ['Chanson d’automne (Verlaine)']);
  assert.equal(poemPage({ error: { info: 'The page you specified doesn’t exist.' } }), null);
});

test('a poem set in a layout table is still the poem; two blocks are two stanzas', () => {
  const t = '<table><tbody><tr><td><div style="text-align:center"><b>Septembermorgen.</b></div><br /><div class="poem"><p>Im Nebel ruhet noch die Welt,<br />\nNoch träumen Wald und Wiesen:</p></div></td></tr></tbody></table><div class="poem verse"><p><br />Tout suffocant<br />\n<span class="mw-poem-indented" style="display: inline-block;">Sonne l’heure&#160;;</span></p></div>';
  assert.equal(poemPage(reply(t, 'Septembermorgen'))!.text, 'Im Nebel ruhet noch die Welt,\nNoch träumen Wald und Wiesen:\n\nTout suffocant\nSonne l’heure ;');
});

test('where the page puts the year in the poet’s place, the poet is the name above it', () => {
  const t = '<div><div id="ws-title">Ἕνας γέρος</div><div><a href="/wiki/x" class="mw-redirect" title="Κωνσταντίνος Καβάφης">Κωνσταντίνος Καβάφης</a></div><div style="x" id="ws-author">1897</div></div><div class="poem"><p>α</p></div>';
  const p = poemPage(reply(t, 'Ένας γέρος'))!;
  assert.deepEqual([p.author, p.year], ['Κωνσταντίνος Καβάφης', '1897']);
});

test('a first verse that is also the title stays; the title set above the poem goes', () => {
  const verse = '<div class="poem"><p>Il pleure dans mon cœur<br />\nComme il pleut sur la ville,</p></div>', above = '<div class="poem"><p>Il pleure<br />\n<br />\nIl pleure dans mon cœur</p></div>';
  assert.equal(poemPage(reply(verse, 'Romances/Il pleure dans mon cœur'))!.text, 'Il pleure dans mon cœur\nComme il pleut sur la ville,');
  assert.equal(poemPage(reply(above, 'Il pleure'))!.text, 'Il pleure dans mon cœur');
});

test('the French pages name the poet in a place of their own', () => {
  const t = '<div class="headertemplate-author"><span itemprop="author" itemid="x"><a href="/wiki/Auteur:Paul_Verlaine" title="Auteur:Paul Verlaine"><span itemprop="name">Paul Verlaine</span></a></span></div><div class="poem"><p>a</p></div>';
  assert.equal(poemPage(reply(t, 'Sagesse (1893)/Le ciel est'))!.author, 'Paul Verlaine');
});

test('in a list of editions the poem’s own page is offered, not the scanned book or its poet', () => {
  const t = '<ul><li><a href="/wiki/L" title="Livre:Verlaine - Sagesse, 1893.djvu">i</a> <a href="/wiki/S" title="Sagesse (1893)/Le ciel est par-dessus le toit">t</a>, dans <a href="/wiki/T" title="Sagesse (1893)">b</a></li><li><a href="/wiki/A" title="Auteur:X">x</a></li></ul>';
  assert.deepEqual(editionsIn(t), ['Sagesse (1893)/Le ciel est par-dessus le toit']);
});

test('a word made of two alphabets is named; a Cypriot letter with its mark is not one', () => {
  assert.deepEqual(mixedWords('ως που vα γίνει σα μιά'), ['vα']);
  assert.deepEqual(mixedWords('κ̌ι εμέναν, σ’ κ̌ειν την ανακατωχ̌ιάν, Le cœur'), []);
});

test('only a language code goes into the address, and the words are encoded', () => {
  assert.match(searchUrl('de', 'Goethe & Schiller'), /^https:\/\/de\.wikisource\.org\/w\/api\.php\?.*srsearch=Goethe(\+|%20)%26(\+|%20)Schiller/);
  assert.match(pageUrl('el', 'Φωνές'), /^https:\/\/el\.wikisource\.org\//);
  for (const bad of ['evil.com/', 'de.x', '', 'DE#']) assert.throws(() => searchUrl(bad, 'x'));
  assert.equal(wikiLink('de', 'Herbst (Rilke)'), '[Wikisource](https://de.wikisource.org/wiki/Herbst_%28Rilke%29)');
  assert.deepEqual(readFound({ query: { search: [{ title: 'Mondnacht', snippet: 'Es <span class="searchmatch">war</span> &quot;x&quot;' }] } }), [{ title: 'Mondnacht', snippet: 'Es war "x"' }]);
  assert.deepEqual(readFound({}), []);
});

test('suggestions are titles and a reason, no verse, and none twice', () => {
  assert.ok(POEM_IDEAS.length >= 20);
  assert.equal(new Set(POEM_IDEAS.map((x) => `${x.lang} ${x.page}`)).size, POEM_IDEAS.length);
  for (const x of POEM_IDEAS) { assert.ok(x.by && x.about.length < 90, x.page); assert.doesNotMatch(x.about, /\n/); }
});

test('a recording is credited to its reader, without the phrase Commons puts around an old uploader', async () => {
  const http = async () => ({ status: 200, text: '', json: { query: { pages: [{ title: 'File:H.ogg', imageinfo: [{ url: 'https://upload.wikimedia.org/H.ogg', descriptionurl: 'p', extmetadata: { Artist: { value: 'No machine-readable author provided. <a href="x">Pitichinaccio</a> assumed (based on copyright claims).' }, LicenseShortName: { value: 'CC BY-SA 3.0' } } }] }] } } });
  assert.equal((await commonsSound(http, 'H.ogg'))!.author, 'Pitichinaccio');
});
