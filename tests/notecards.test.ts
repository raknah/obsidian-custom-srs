// Markdown flashcards: the parser and its templates (src/core/notecards.ts). Synthetic notes only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_NOTECARDS, cardId, noteInScope, parseNote, summarise, tableCells, visibleLines, type NoteCardSettings } from '../src/core/notecards.ts';

const S: NoteCardSettings = { ...DEFAULT_NOTECARDS };
const fronts = (t: string, fm: Record<string, unknown> | null = null, s = S) => parseNote('n.md', t, fm, s).cards.map((c) => [c.template, c.front, c.back]);

test('inline: Question :: Answer with the tag, other tags kept, markup kept', () => {
  const r = parseNote('a/b.md', 'Intro line\n\nVAP :: New pneumonia **> 48** hours after intubation #flashcard #infection\n', null);
  assert.equal(r.cards.length, 1);
  const c = r.cards[0];
  assert.deepEqual([c.template, c.front, c.back, c.line, c.tags], ['inline', 'VAP', 'New pneumonia **> 48** hours after intubation', 3, ['infection']]);
});

test('inline: no tag, no card; a tag quoted in backticks counts for nothing', () => {
  assert.deepEqual(fronts('A :: B\nC :: D `#flashcard`\n'), []);
});

test('inline: list bullets and quote marks are not part of the card', () => {
  assert.deepEqual(fronts('- A :: B #flashcard\n> C :: D #flashcard\n1. E :: F #flashcard'), [['inline', 'A', 'B'], ['inline', 'C', 'D'], ['inline', 'E', 'F']]);
});

test('a quotation kept from a book is no card because its note is tagged; a line you tagged yourself is one', () => {
  const note = '> [!hl|idea] `p 3` [[a.pdf#page=3|↗]]\n> The method :: is a word of the author.\n\nMine :: yes\n\n> Plain quote :: his too\n', on = { ...DEFAULT_NOTECARDS }, all = { ...DEFAULT_NOTECARDS, tag: '' };
  for (const [fm, s] of [[{ tags: ['flashcard'] }, on], [null, all]] as const) assert.deepEqual(parseNote('a.md', note, fm, s).cards.map((c) => c.front), ['Mine', 'Plain quote']);
  assert.deepEqual(parseNote('a.md', note.replace('author.', 'author. #flashcard'), null, on).cards.map((c) => c.front), ['The method']);
});
test('reversed: ::: makes both directions with distinct ids', () => {
  const r = parseNote('n.md', 'der Apfel ::: the apple #flashcard', null);
  assert.deepEqual(r.cards.map((c) => [c.front, c.back]), [['der Apfel', 'the apple'], ['the apple', 'der Apfel']]);
  assert.notEqual(r.cards[0].id, r.cards[1].id);
});

test('multiline: tagged question line, answer is the block below up to a rule, heading or next card', () => {
  const t = [
    "What is Stein's lemma? #flashcard #statistics", '', 'For whitened data the identity holds', '', '$x = y$', '---', 'Not part of it',
    'Second #flashcard', 'answer two', '## Heading', 'Third #flashcard', 'ans three', 'Fourth :: inline #flashcard',
  ].join('\n');
  assert.deepEqual(fronts(t), [
    ['multiline', "What is Stein's lemma?", 'For whitened data the identity holds\n\n$x = y$'],
    ['multiline', 'Second', 'answer two'],
    ['multiline', 'Third', 'ans three'],
    ['inline', 'Fourth', 'inline'],
  ]);
});

test('multiline with nothing below is reported, not made', () => {
  const r = parseNote('n.md', 'Lonely question #flashcard\n---\n', null);
  assert.deepEqual(r.cards, []);
  assert.deepEqual(r.problems, [{ path: 'n.md', line: 1, reason: 'empty answer' }]);
});

test('frontmatter, fenced code, math blocks and comments are never read as cards', () => {
  const t = ['---', 'title: A :: B #flashcard', '---', '```', 'C :: D #flashcard', '```', '$$', 'E :: F #flashcard', '$$', '%%', 'G :: H #flashcard', '%%', 'I :: J #flashcard'].join('\n');
  assert.deepEqual(fronts(t), [['inline', 'I', 'J']]);
  assert.equal(visibleLines(t).length, 13); // line numbers stay true
});

test('note tagged in frontmatter: every separator line is a card, no tag on the line needed', () => {
  assert.deepEqual(fronts('A :: B\nplain text', { tags: ['flashcard', 'spanish'] }), [['inline', 'A', 'B']]);
  assert.deepEqual(parseNote('n.md', 'A :: B', { tags: 'flashcard, spanish' }).cards[0].tags, ['spanish']);
});

test('empty tag setting: no tag needed, but Dataview fields (key:: value) are not cards', () => {
  const s = { ...S, tag: '' };
  assert.deepEqual(fronts('status:: done\nCapital of France :: Paris', null, s), [['inline', 'Capital of France', 'Paris']]);
});

test('separators are settings: any string works', () => {
  const s = { ...S, separator: '=>', reverseSeparator: '<=>' };
  assert.deepEqual(fronts('gato <=> cat #flashcard\nperro => dog #flashcard', null, s), [['reversed', 'gato', 'cat'], ['reversed', 'cat', 'gato'], ['inline', 'perro', 'dog']]);
});

test('cloze: off by default (a tagged highlighted line is a multiline card); on, one card per hole', () => {
  const t = 'The ==ileum== absorbs ==B12== #flashcard\nbelow';
  assert.deepEqual(fronts(t), [['multiline', 'The ==ileum== absorbs ==B12==', 'below']]);
  const on = fronts(t, null, { ...S, cloze: 'highlight' });
  assert.deepEqual(on, [['cloze', 'The […] absorbs B12', 'The ileum absorbs B12'], ['cloze', 'The ileum absorbs […]', 'The ileum absorbs B12']]);
  assert.deepEqual(fronts('Die {{Katze}} schläft #flashcard', null, { ...S, cloze: 'braces' }), [['cloze', 'Die […] schläft', 'Die Katze schläft']]);
});

test('headings template: each heading asks for its own text, with the headings above as context', () => {
  const t = ['# Cell death', 'intro text', '## Apoptosis', 'programmed, no inflammation', '### Caspases', 'executioner enzymes', '## Necrosis', '', '### Coagulative', 'architecture kept'].join('\n');
  assert.deepEqual(fronts(t, { cards: 'headings' }), [
    ['heading', 'Cell death', 'intro text'],
    ['heading', 'Cell death › Apoptosis', 'programmed, no inflammation'],
    ['heading', 'Cell death › Apoptosis › Caspases', 'executioner enzymes'],
    ['heading', 'Cell death › Necrosis › Coagulative', 'architecture kept'],
  ]);
});

test('table template: any columns, one card per answer column per row; languages are just columns', () => {
  const t = [
    'Some words.', '',
    '| Image | English | German | Greek | Notes |',
    '| --- | --- | --- | :-: | --- |',
    '| ![[apple.png\\|120]] | apple | der Apfel | το μήλο | |',
    '| ![[run.gif]] | to run | laufen | | irregular |',
    '', 'After the table.',
  ].join('\n');
  const r = parseNote('vocab/food.md', t, { cards: 'table', ask: ['image', 'english'], answer: ['german', 'greek'] });
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.cards.map((c) => [c.column, c.front, c.back, c.line]), [
    ['german', '![[apple.png|120]]\napple', 'der Apfel', 5],
    ['greek', '![[apple.png|120]]\napple', 'το μήλο', 5],
    ['german', '![[run.gif]]\nto run', 'laufen', 6],
  ]);
  assert.deepEqual(r.cards[0].media, ['apple.png']);
  assert.equal(new Set(r.cards.map((c) => c.id)).size, 3);
});

test('table template: reverse, and what is reported when columns are missing', () => {
  const t = '| drug | class |\n|---|---|\n| furosemide | loop diuretic |';
  assert.deepEqual(fronts(t, { cards: 'table', ask: 'drug', answer: 'class', reverse: true }), [['table', 'furosemide', 'loop diuretic'], ['table', 'loop diuretic', 'furosemide']]);
  assert.deepEqual(parseNote('n.md', t, { cards: 'table', ask: 'drug' }).problems[0].reason, 'cards: table needs ask: and answer: (the column names)');
  assert.match(parseNote('n.md', t, { cards: 'table', ask: 'drug', answer: 'dose' }).problems[0].reason, /no table has the columns/);
  assert.match(parseNote('n.md', 'x', { cards: 'tabel' }).problems[0].reason, /not a template/);
});

test('table cells: escaped pipes stay in their cell', () => {
  assert.deepEqual(tableCells('| ![[a.png\\|100]] | b |'), ['![[a.png|100]]', 'b']);
});

test('identity: the same prompt in another note is the same card (moving a note keeps it); editing the answer keeps it; editing the prompt does not', () => {
  const a = parseNote('x/one.md', 'Q one :: A #flashcard', null).cards[0];
  const moved = parseNote('y/two.md', 'Q one :: A changed #flashcard', null).cards[0];
  assert.equal(a.id, moved.id);
  assert.equal(cardId('inline', '**Q**  One'), a.id); // markup, case and spacing ignored
  assert.notEqual(parseNote('x/one.md', 'Q one, edited :: A #flashcard', null).cards[0].id, a.id);
});

test('summary: counts by template, notes with cards, and duplicates listed with every place', () => {
  const s = summarise([
    parseNote('a.md', 'Q :: A #flashcard\nR :: B #flashcard', null),
    parseNote('b.md', 'Q :: other #flashcard\nX #flashcard\nans', null),
    parseNote('c.md', 'nothing here', null),
  ]);
  assert.equal(s.cards, 4);
  assert.equal(s.notes, 2);
  assert.deepEqual(s.byTemplate, { inline: 3, multiline: 1 });
  assert.deepEqual(s.duplicates.map((d) => d.at), [[{ path: 'a.md', line: 1 }, { path: 'b.md', line: 1 }]]);
});

test('scope: folders, exclusions, and folders starting with _ or . never read', () => {
  const s = { ...S, folders: ['notes', 'library/'], exclude: ['notes/private'] };
  assert.equal(noteInScope('notes/a.md', s), true);
  assert.equal(noteInScope('library/b.md', s), true);
  assert.equal(noteInScope('notes/private/c.md', s), false);
  assert.equal(noteInScope('other/d.md', s), false);
  assert.equal(noteInScope('notes/_srs/e.md', S), false);
  assert.equal(noteInScope('anything/f.md', S), true);
});

// Expected values taken from the split by lookbehind this replaced: a card is recognised by its text, so not a character may move.
test('tableCells: bars escaped, doubled, leading, trailing, empty', () => {
  const table: [string, string[]][] = [
  ["", [""]],
  ["|", [""]],
  ["||", [""]],
  ["|||", ["",""]],
  ["a", ["a"]],
  ["a|b", ["a","b"]],
  ["| a | b |", ["a","b"]],
  ["  | a | b |  ", ["a","b"]],
  ["||a||", ["","a",""]],
  ["| a || b |", ["a","","b"]],
  ["a \\| b", ["a | b"]],
  ["| a \\| b | c |", ["a | b","c"]],
  ["| a \\\\| b |", ["a \\| b"]],
  ["| a \\\\\\| b |", ["a \\\\| b"]],
  ["|\\|", ["\\"]],
  ["\\|", ["\\"]],
  ["\\||", ["|"]],
  ["| \\| |", ["|"]],
  ["\\|a|b\\|", ["|a","b\\"]],
  ["| a \\|", ["a \\"]],
  ["a\\|b\\|c", ["a|b|c"]],
  ["|a|\\||b|", ["a","|","b"]],
  ["| \\ | x\\ |", ["\\","x\\"]],
  ["| a |\\\\|", ["a","\\\\"]],
  ["![[a.png\\|100]] | [[n\\|alias]]", ["![[a.png|100]]","[[n|alias]]"]],
  ["| α \\| 😀 | é |", ["α | 😀","é"]],
  ["| a\t|\tb |", ["a","b"]],
  ];
  for (const [row, cells] of table) assert.deepEqual(tableCells(row), cells, JSON.stringify(row));
});
