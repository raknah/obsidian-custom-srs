// Words of the base language itself: the list, what comes next, the cards, the notes, the model's answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_STUDY, DEFAULT_VOCAB, gapOwn, ownSets, parseConcept, type VocabSettings } from '../src/core/vocab.ts';
import { emptyLanguage, extendLanguage, languageForecast, languageToday, replayLanguage, type KnownConcept } from '../src/core/language.ts';
import { addMeant, addOwnSentence, asksForSentence, captured, checkExample, firstParagraph, ownProgress, definitionIn, replaceOwnSentence, findPrompt, mergeOwn, ownNote, parseFound, parseJudge, parseWordList, searchWords, setMeaning, setReading, wordsUsed, type OwnDraft, type OwnSource } from '../src/core/own-words.ts';
import { sentences } from '../src/core/note-text.ts';
import type { SrsEvent } from '../src/core/log.ts';
import { adapter, page } from './adapter.ts';
import { noteVault, plain } from './note-vault.ts';

const GREEK = { code: 'el', name: 'Greek', dir: 'ltr' as const, now: true };
const S: VocabSettings = { ...DEFAULT_VOCAB, languages: [GREEK], study: { ...DEFAULT_STUDY, on: true } };
const OFF: VocabSettings = { ...S, study: { ...DEFAULT_STUDY } };

const LIST = ['---', 'cards: word-list', 'lang: en', '---', '# English words', '', '## Feelings', '',
  '- wistful: gently sad and longing, for something past', '\t- adjective /ˈwɪst.fʊl/', '\t- with: a wistful smile; wistful about', '\t- near: elegiac (heavier: gone for good); nostalgic (for a definite past)', '\t- The old monk gave the valley a wistful look.',
  '- elegiac: mourning something lost', '- rueful: sorry and slightly amused', '- broken line without its meaning', '- Wistful: twice', '- avolition (clinical): lack of drive', '- forlorn: sad because abandoned', '- placid: calm by nature',
  '', '## Altered states', '- reverie: being pleasantly lost in thought', '- numinous: awe at something sacred'].join('\n');
const E = parseWordList(LIST).entries;
const src = (x: Partial<OwnSource> = {}): OwnSource => ({ entries: E, used: new Set(), putOff: new Set(), ...x });
const draft = (x: Partial<OwnDraft> = {}): OwnDraft => ({ word: 'wistful', set: 'Feelings', pos: 'adjective', ipa: 'ˈwɪst.fʊl', meaning: 'gently sad and longing', near: [{ word: 'nostalgic', note: 'for a definite past' }], sentences: [{ text: 'The monk gave the valley a wistful look.', mine: false }, { text: 'I felt wistful on the last day.', mine: true }], meant: '', ...x });
const fmOf = (t: string) => Object.fromEntries((/^---\n([\s\S]*?)\n---/.exec(t)?.[1] ?? '').split('\n').map((l) => { const i = l.indexOf(':'); return [l.slice(0, i), l.slice(i + 1).trim().replace(/^"|"$/g, '')]; }));
const read = (path: string, t: string, s = S) => parseConcept(path, t, fmOf(t), s);
let n = 0;
const ev = (type: string, unit: SrsEvent['unit'], data: Record<string, unknown>, ts = '2026-12-23T10:00:00') => ({ v: 1, id: `e${++n}`, ts, type, unit, data, dev: 't' }) as unknown as SrsEvent;
const known = (id: string, t: string, s = S): KnownConcept => { const r = read(`v/${id}.md`, t, s); return { id, concept: r.concept!, cards: r.cards }; };

test('the list: groups, details, and lines that cannot be read are reported and skipped', () => {
  const r = parseWordList(LIST);
  assert.deepEqual(r.entries.map((e) => e.word), ['wistful', 'elegiac', 'rueful', 'avolition', 'forlorn', 'placid', 'reverie', 'numinous']);
  assert.deepEqual(r.problems.map((p) => p.line), [16, 17]);
  const w = r.entries[0];
  assert.deepEqual([w.group, w.pos, w.ipa, w.goesWith, w.sentence], ['Feelings', 'adjective', 'ˈwɪst.fʊl', ['a wistful smile', 'wistful about'], 'The old monk gave the valley a wistful look.']);
  assert.deepEqual(w.near, [{ word: 'elegiac', note: 'heavier: gone for good' }, { word: 'nostalgic', note: 'for a definite past' }]);
  assert.ok(r.entries[3].clinical && !w.clinical);
});

test('a note: meaning, your sentences, Near lines are never sentences, two cards', () => {
  const r = read('v/vocabulary-wistful.md', ownNote(draft(), 'en'));
  const o = r.concept!.own!;
  assert.deepEqual([o.meaning, o.set, o.meant], ['gently sad and longing', 'Feelings', '']);
  assert.deepEqual(o.near, [{ word: 'nostalgic', note: 'for a definite past' }]);
  assert.deepEqual(o.sentences.map((x) => x.mine), [false, true]);
  assert.equal(r.concept!.sections.en.ipa, 'ˈwɪst.fʊl');
  assert.deepEqual(r.cards, [
    { lang: 'en', direction: 'say', front: 'cue', cue: 'gently sad and longing', gap: 'I felt […] on the last day.' },
    { lang: 'en', direction: 'read', front: 'context' }]);
  assert.deepEqual(r.problems, []);
  const m = read('v/x.md', ownNote(draft({ meant: 'Happy and sad\n- at once' }), 'en'));
  assert.equal(m.cards[0].cue, 'Happy and sad\nat once'); // your description leads
});

test('hostile text in a draft cannot break the note', () => {
  const r = read('v/x.md', ownNote(draft({ meaning: '# not a heading\n- not a sentence', meant: '### Near\nx', set: 'a: b', sentences: [{ text: 'so\nwistful\n## el', mine: true }] }), 'en'));
  assert.equal(r.concept!.own!.meaning, 'not a heading\nnot a sentence');
  assert.equal(r.concept!.own!.set, 'a: b');
  assert.equal(r.concept!.own!.sentences.length, 1);
  assert.equal(r.concept!.own!.near.length, 1);
});

const SEA = ['---', 'cards: vocab', 'el: ο ρεμβασμός', '---', '![[a.webp]]', '', '## el', '/x/', '- Ένας ρεμβασμός.', '', '## en', 'reverie', '', '## Notes of mine', 'kept'].join('\n');
test('a note of another language gains the parts and loses nothing; its English is the word and meaning only', () => {
  const t = mergeOwn(SEA, draft({ word: 'reverie', meaning: 'pleasantly lost in thought', sentences: [{ text: 'My reveries end at the door.', mine: true }] }), 'en', 'English').replace('el: ο ρεμβασμός', 'el: ο ρεμβασμός\nen: reverie');
  for (const l of SEA.split('\n')) assert.ok(t.split('\n').includes(l), l);
  const r = read('v/vocabulary-reverie.md', t);
  assert.equal(r.concept!.base, 'reverie\npleasantly lost in thought');
  assert.deepEqual(r.concept!.headwords, { el: ['ο ρεμβασμός'], en: ['reverie'] });
  assert.deepEqual(r.cards.filter((c) => c.lang === 'el'), read('v/vocabulary-reverie.md', SEA).cards);
  assert.equal(r.cards.find((c) => c.direction === 'say' && c.lang === 'en')!.gap, 'My […]s end at the door.');
});

test('a note without en: reads exactly the same with the study on, off, or never set', () => {
  const never = { ...S } as Partial<VocabSettings>; delete never.study;
  for (const s of [OFF, never as VocabSettings]) assert.deepEqual(read('v/a.md', SEA, S), read('v/a.md', SEA, s));
  assert.equal(read('v/a.md', SEA).concept!.own, undefined);
});

test('one more sentence goes before Meant and Near, whatever follows', () => {
  let t = ownNote(draft({ meant: 'm' }), 'en');
  t = addOwnSentence(t, 'Wistful, I left.', true, 'en', 'English');
  const r = read('v/x.md', t);
  assert.deepEqual(r.concept!.own!.sentences.map((x) => x.text).at(-1), 'Wistful, I left.');
  assert.equal(r.cards[0].gap, '[…], I left.'); // your newest leads
  assert.equal(r.concept!.own!.near.length, 1);
  assert.throws(() => addOwnSentence('no section', 'x', true, 'en', 'English'));
});

test('your sentence: inflected and capitalised forms count, a missing word does not', () => {
  const g = (s: string, w: string) => gapOwn(s, [w], [], 'en');
  assert.equal(g('Wistfully, she left.', 'wistful'), '[…]ly, she left.');
  assert.equal(g('She wearily sat.', 'weary'), 'She […] sat.');
  assert.equal(g('A strange serenity.', 'serene'), 'A strange […].');
  assert.equal(g('I was sad.', 'wistful'), null);
  assert.equal(g('The pie was good.', 'pique'), null);
});

test('new words: groups in step, near words apart, used and known left out, put off is not replaced', () => {
  const next = (x: { st?: ReturnType<typeof emptyLanguage>; k?: KnownConcept[]; src?: OwnSource; per?: number; day?: string } = {}) => {
    const s = { ...S, study: { ...S.study, newPerDay: x.per ?? 3 } };
    const t = languageToday(x.st ?? emptyLanguage(), x.k ?? [], s, x.day ?? '2026-12-23', undefined, undefined, 20, x.src ?? src());
    return { words: t.next.en.map((i) => i.word ?? i.path), t };
  };
  // wistful 1/12, reverie 1/4, elegiac 1/4 but near wistful, rueful 5/12
  assert.deepEqual(next().words, ['wistful', 'reverie', 'rueful']);
  assert.deepEqual(next({ src: src({ used: new Set(['wistful']) }) }).words, ['elegiac', 'reverie', 'rueful']);
  assert.deepEqual(next({ src: src({ putOff: new Set(['wistful']) }) }).words, ['elegiac', 'reverie']);
  const st = replayLanguage([ev('vocab.known', null, { lang: 'en', word: 'Wistful', known: true })]);
  assert.deepEqual(next({ st }).words, ['elegiac', 'reverie', 'rueful']);
  extendLanguage(st, [ev('vocab.known', null, { lang: 'en', word: 'wistful', known: false })]);
  assert.deepEqual(next({ st }).words, ['wistful', 'reverie', 'rueful']);
  // met four days ago: its near word still waits; after seven it comes
  const k = [known('w', ownNote(draft(), 'en'))];
  const met = replayLanguage([ev('concept.seen', { kind: 'concept', id: 'w' }, { path: 'v/w.md', headwords: { en: ['wistful'] } }), ev('vocab.exposed', { kind: 'concept', id: 'w' }, { lang: 'en' })]);
  assert.deepEqual(next({ st: met, k, day: '2026-12-27' }).words, ['reverie', 'rueful', 'avolition']);
  assert.deepEqual(next({ st: met, k, day: '2026-12-30' }).words, ['elegiac', 'reverie', 'rueful']);
  assert.equal(next({ st: met, k }).t.perLanguage.en.newLeft, 2); // one met today
  // a note you made is first, even with its set unticked, when it holds what you meant
  const made = known('p', ownNote(draft({ word: 'placid', set: 'Off', meant: 'still water' }), 'en'));
  assert.deepEqual(next({ k: [made] }).words[0], 'v/p.md');
  assert.equal(next({ per: 0 }).words.length, 0);
});

test('its own minutes: a pile of English takes none of Greek\'s time', () => {
  const s = { ...S, dailyMinutes: 1, secondsPerCard: 30, siblings: false, study: { ...S.study, minutes: 1.5 } };
  const k: KnownConcept[] = [], evs: SrsEvent[] = [];
  for (let i = 0; i < 8; i++) for (const [id, t, lang] of [[`g${i}`, SEA, 'el'], [`o${i}`, ownNote(draft(), 'en'), 'en']] as const) {
    k.push(known(id, t, s));
    evs.push(ev('concept.seen', { kind: 'concept', id }, { path: `v/${id}.md`, headwords: {} }, '2026-12-01T10:00:00'), ev('vocab.exposed', { kind: 'concept', id }, { lang }, '2026-12-01T10:00:00'),
      ev('vocab.review', null, { card: `${id}:${lang}:say`, rating: 4 }, '2026-12-01T10:00:00'));
  }
  const t = languageToday(replayLanguage(evs), k, s, '2026-12-23', undefined, undefined, 20, src());
  assert.equal(t.perLanguage.el.due, 2);
  assert.equal(t.perLanguage.en.due, 3);
  const off = languageToday(replayLanguage(evs), k, { ...s, study: { ...s.study, on: false } }, '2026-12-23');
  assert.equal(off.perLanguage.el.due, 2);
  assert.equal(off.perLanguage.en, undefined);
});

test('descriptions without a word are kept until closed, and undo brings back', () => {
  const a = ev('vocab.looking', null, { lang: 'en', text: 'like being behind glass', open: true });
  const b = ev('vocab.looking', null, { lang: 'en', text: 'like being behind glass', open: false });
  assert.deepEqual(replayLanguage([a, a]).looking.en.map((x) => x.text), ['like being behind glass']);
  assert.deepEqual(replayLanguage([a, b]).looking.en, []);
  assert.equal(replayLanguage([a, b, ev('vocab.undone', null, { events: [b.id] })]).looking.en.length, 1);
});

test('sets: each group and field, all ticked until you untick one', () => {
  const x = ownSets({ base: S.base, sets: { en: [{ id: 'list feelings', name: 'Feelings', kind: 'list', on: false }] } }, ['Feelings', 'Altered states'], ['neuroscience', 'feelings']);
  assert.deepEqual(x.map((y) => [y.name, y.on]), [['My own words', true], ['Feelings', false], ['Altered states', true], ['neuroscience', true]]);
});

test('the model can only pick from the list, and only OK is approval', () => {
  const reply = '1. **wistful** | fits | does not say it was happy\nnostalgic | x | y\nWistful | again | z\navolition (clinical) | a | b\nblah';
  assert.deepEqual(parseFound(reply, E).map((x) => [x.word, x.differs]), [['wistful', 'does not say it was happy'], ['avolition', 'b']]);
  assert.equal(parseFound(reply, E)[0].meaning, E[0].meaning);
  assert.deepEqual(parseFound('NONE', E), []);
  assert.ok(findPrompt('English', E, 'x').at(-1)!.content.includes('"x"'));
  assert.deepEqual(parseJudge('OK'), { fits: true, why: '' });
  assert.deepEqual(parseJudge('OFF: laconic means brief.'), { fits: false, why: 'laconic means brief.' });
  for (const t of ['', 'I think it is great', 'Okay then', 'not OK']) assert.equal(parseJudge(t).fits, null, t);
  assert.equal(checkExample('A soft rustling filled the room.', 'susurrus', 'en'), null);
  assert.equal(checkExample('"A susurrus of leaves."\nmore', 'susurrus', 'en'), 'A susurrus of leaves.');
});

test('without the model: a search over the meanings; words used in a text', () => {
  assert.equal(searchWords(E, 'I feel sad because everyone abandoned me', 'en')[0].word, 'forlorn');
  assert.deepEqual(searchWords(E, 'zzz', 'en'), []);
  assert.deepEqual([...wordsUsed('A Numinous, placidly lit cave', new Set(['numinous', 'placid']), 'en')], ['numinous']);
});

test('progress: words in your notes or known are not counted, notes and jargon are', () => {
  const l = [{ word: 'wistful', group: 'A' }, { word: 'forlorn', group: 'A' }, { word: 'lucid', group: 'B' }, { word: 'rapt', group: 'B' }]
    .map((x, i) => ({ ...x, clinical: false, meaning: 'm', pos: '', ipa: '', goesWith: [], near: [], sentence: '', line: i + 1 }));
  const st = replayLanguage([ev('vocab.known', null, { lang: 'en', word: 'Rapt', known: true })]);
  const p = ownProgress(st, [], S, { entries: l, used: new Set(['lucid']), putOff: new Set() });
  assert.deepEqual(p.sets.map((x) => [x.name, x.met, x.all]), [['My own words', 0, 0], ['A', 0, 2], ['B', 0, 0]]);
  assert.equal(p.skipped, 1);
});

test('a description is added to a note once, before Near, and becomes the cue', () => {
  const n = ownNote({ word: 'wistful', set: 'A', pos: 'adjective', ipa: '', meaning: 'gently sad', near: [{ word: 'nostalgic', note: 'definite past' }], sentences: [{ text: 'I felt wistful.', mine: true }], meant: '' }, 'en');
  const a = addMeant(n, 'happy and sad\nat once', 'en', 'English');
  assert.equal(addMeant(a, 'happy and sad\nat once', 'en', 'English').split('at once').length, 2);
  const b = addMeant(a, '# missing home', 'en', 'English');
  const c = parseConcept('w.md', b, { cards: 'vocab', en: 'wistful' }, S).concept!.own!;
  assert.deepEqual([c.meant, c.near.length, c.sentences.length], ['happy and sad at once\nmissing home', 1, 1]);
});

test('jargon: a definition proposed from a note, and what counts as a word when copied', () => {
  assert.equal(firstParagraph('---\na: 1\n---\n# Spike sorting\n\n![[x.png]]\n- item\n\nThe **assignment** of [[spike|spikes]] to\n[neurons](http://x).\n\nMore.'), 'The assignment of spikes to neurons.');
  assert.equal(firstParagraph('# only\n- a list'), '');
  assert.ok(firstParagraph('word '.repeat(300)).length <= 401);
  assert.equal(captured('  “spike sorting”, '), 'spike sorting');
  for (const t of ['', 'two\nlines', 'x'.repeat(70), 'a b c d e f g', '123']) assert.equal(captured(t), '', t);
});

test('a new sentence is asked for only once the interval has passed the limit', () => {
  const q = (last: string, due: string, front: 'cue' | 'context' = 'cue', state = 'review') => ({ plan: { lang: 'en', direction: 'say', front }, schedule: { last, due, state } }) as never;
  assert.equal(asksForSentence(q('2026-01-01', '2026-01-31'), 30, true), false);
  assert.equal(asksForSentence(q('2026-01-01', '2026-02-01'), 30, true), true);
  assert.equal(asksForSentence(q('2026-01-01', '2026-03-01', 'context'), 30, true), false);
  assert.equal(asksForSentence(q('2026-01-01', '2026-03-01', 'cue', 'relearning'), 30, true), false);
});

test('a sentence put right after undo is replaced, not doubled', () => {
  const n = ownNote(draft(), 'en'), a = replaceOwnSentence(n, 'I felt wistful on the last day.', 'I felt wistful, $& and all.');
  assert.deepEqual(read('w.md', a).concept!.own!.sentences.filter((x) => x.mine).map((x) => x.text), ['I felt wistful, $& and all.']);
});

test('a definition is taken from a note only where the note defines the word', () => {
  const n = '---\ntags: x\n---\n# Spike sorting\nIn the 1950s signals were mixtures.\n\n- **Spike sorting** (clustering) is the separation of spikes by neuron. It is hard.\n';
  assert.equal(definitionIn(n, ['spike-sorting']), 'Spike sorting (clustering) is the separation of spikes by neuron.');
  assert.equal(definitionIn('In the 1950s spike sorting was new.', ['spike sorting']), '');
  assert.equal(definitionIn('A c++ is odd.', ['c++']), 'A c++ is odd.');
});

test('the Use card never shows its word in the meaning', () => {
  const c = read('s.md', ownNote(draft({ word: 'spike sorting', meaning: 'Spike sorting is a class of techniques. Spike sorting algorithms use shapes.', sentences: [] }), 'en'));
  const say = c.cards.find((x) => x.direction === 'say')!;
  assert.equal(say.cue, '… is a class of techniques. … algorithms use shapes.');
});

test('plain search: a word sharing one everyday word is left out beside a real match', () => {
  const l = [{ word: 'depersonalised', meaning: 'feeling detached from oneself, as if watching from outside', clinical: true }, { word: 'zest', meaning: 'keen enjoyment of life', clinical: false }] as Parameters<typeof searchWords>[0];
  assert.deepEqual(searchWords(l, 'watching my own life from outside myself', 'en').map((x) => x.word), ['depersonalised']);
});

// ---- words you read (Literature Reader, words you meet) ---------------------------------------------

const PAGE = '[[vasudeva2004yoga.pdf#page=203&selection=1,0,2,3|p 147]]', BOOK = '… is exegetical fiction …';
const readDraft = (x: Partial<OwnDraft> = {}): OwnDraft => ({ word: 'exegetical', set: '', pos: 'adjective', ipa: 'ˌɛksɪˈdʒɛtɪkl', meaning: 'critical explanation of a text', near: [], sentences: [], meant: '', read: { text: BOOK, reference: PAGE }, ...x });
const ownOf = (t: string) => read('v/x.md', t).concept!.own!;

test('a sentence marked *read* gives its text without the reference, and My reading is no sentence', () => {
  const t = ownNote(readDraft({ reading: 'What a commentator makes of a text, not what it says.' }), 'en');
  assert.equal(t, ['---', 'cards: vocab', 'pos: adjective', 'en: exegetical', '---', '', '## en', '/ˌɛksɪˈdʒɛtɪkl/', 'critical explanation of a text',
    `- ${BOOK} ${PAGE} *read*`, '', '### My reading', 'What a commentator makes of a text, not what it says.', ''].join('\n'));
  const r = read('v/x.md', t), o = r.concept!.own!;
  assert.deepEqual(o.sentences, [{ text: BOOK, mine: false, at: PAGE }]);
  assert.equal(o.reading, 'What a commentator makes of a text, not what it says.');
  assert.deepEqual([o.meaning, o.meant, o.near], ['critical explanation of a text', '', []]);
  assert.deepEqual(r.concept!.sections.en.sentences, [BOOK]);
  assert.deepEqual(r.cards.map((c) => [c.direction, c.front]), [['say', 'cue'], ['read', 'context']]);
  // Without a link, and a link that leads to no page: the marker still says where it is from, and nothing of the text is lost.
  assert.deepEqual(ownOf(t.replace(` ${PAGE}`, '')).sentences, [{ text: BOOK, mine: false, at: '' }]);
  assert.deepEqual(ownOf(t.replace(PAGE, '[[exegesis]]')).sentences, [{ text: `${BOOK} [[exegesis]]`, mine: false, at: '' }]);
  // A list under My reading, typed by hand, is your reading.
  assert.equal(ownOf(t.replace('What a', '- What a')).sentences.length, 1);
  // One more place you met it, and your own after it.
  const two = addOwnSentence(addOwnSentence(t, 'An exegetical note.', false, 'en', 'English', PAGE), 'My exegetical try.', true, 'en', 'English');
  assert.deepEqual(ownOf(two).sentences.map((x) => [x.text, x.mine, x.at]), [[BOOK, false, PAGE], ['An exegetical note.', false, PAGE], ['My exegetical try.', true, undefined]]);
  assert.equal(ownOf(two).reading, o.reading);
});

test('My reading: written, changed and taken out, and nothing else of the note moves', () => {
  const t = ownNote(readDraft({ meant: 'm', near: [{ word: 'emic', note: 'from within' }] }), 'en'), set = (x: string, r: string) => setReading(x, r, 'en', 'English');
  const a = set(t, 'how a text is read');
  assert.equal(a, t.replace('\n### Meant', '\n### My reading\nhow a text is read\n\n### Meant'));
  assert.equal(set(a, 'how a text is read'), a);
  const b = set(a, 'two\n## lines <% x %>');
  assert.equal(ownOf(b).reading, 'two\nlines <\u200b% x %\u200b>');
  assert.deepEqual({ ...ownOf(b), reading: '' }, ownOf(t));
  assert.equal(set(b, ' '), t);
  assert.equal(set(t, ''), t);
  const last = ownNote(readDraft(), 'en');
  assert.equal(set(last, 'x'), `${last}\n### My reading\nx\n`);
  assert.equal(set(set(last, 'x'), ''), last);
  const more = `${last}\n## el\n/x/\n- Μία.\n`;
  assert.equal(set(more, 'x'), more.replace('*read*\n', '*read*\n\n### My reading\nx\n'));
  assert.throws(() => set('no section', 'x'));
});

test('notes written before read exactly the same', () => {
  const t = ['---', 'cards: vocab', 'pos: adjective', 'el: μελαγχολικός', 'en: wistful', 'en-set: Feelings', '---', '', '## en', '/ˈwɪst.fʊl/', '(from wist) gently sad', '- A wistful look. *generated*', '- Wistful, I left. *mine*', '- No mark, see [[a.pdf#page=2|p 2]]', '', '### Meant', 'Happy and sad', '', '### Other', '- not a sentence', '', '### Near', '- nostalgic: for a definite past', '', '## el', '- Ένας μελαγχολικός.'].join('\n');
  // What the reader before this change made of it (commit 4c1e4f9).
  const was = JSON.parse('{"concept":{"path":"v/w.md","headwords":{"el":["μελαγχολικός"],"en":["wistful"]},"forms":{},"rank":{},"pictures":[],"sounds":[],"memory":"","sections":{"el":{"ipa":null,"audio":[],"sentences":["Ένας μελαγχολικός."],"notes":"","line":25},"en":{"ipa":"ˈwɪst.fʊl","audio":[],"sentences":["A wistful look.","Wistful, I left.","No mark, see [[a.pdf#page=2|p 2]]"],"notes":"(from wist) gently sad","line":9}},"base":"wistful\\n(from wist) gently sad","pos":"adjective","isFunction":false,"own":{"code":"en","meaning":"(from wist) gently sad","meant":"Happy and sad","near":[{"word":"nostalgic","note":"for a definite past"}],"set":"Feelings","sentences":[{"text":"A wistful look.","mine":false},{"text":"Wistful, I left.","mine":true},{"text":"No mark, see [[a.pdf#page=2|p 2]]","mine":false}]}},"cards":[{"lang":"el","direction":"say","front":"gap","gap":"Ένας […]."},{"lang":"en","direction":"say","front":"cue","cue":"Happy and sad","gap":"[…], I left."},{"lang":"en","direction":"read","front":"context"}],"missing":[{"lang":"el","direction":"hear","reason":"no audio"}],"problems":[]}');
  was.concept.own.reading = '';
  assert.deepEqual(read('v/w.md', t), was);
  // And what is written for a word that was not read is what was written before.
  assert.equal(ownNote(draft({ meant: 'm' }), 'en'), ['---', 'cards: vocab', 'pos: adjective', 'en: wistful', 'en-set: Feelings', '---', '', '## en', '/ˈwɪst.fʊl/', 'gently sad and longing',
    '- The monk gave the valley a wistful look. *generated*', '- I felt wistful on the last day. *mine*', '', '### Meant', 'm', '', '### Near', '- nostalgic: for a definite past', ''].join('\n'));
});

const ON = S, KEPT = '2026-12-26', NEXT = '2026-12-27', AFTER = '2026-12-28';
const keep = (id: string, ts = `${KEPT}T21:00:00`) => ev('vocab.exposed', { kind: 'concept', id }, { lang: 'en', how: 'read' }, ts);
const rate = (card: string, day: string, rating = 3, at = '09:00:00') => ev('vocab.review', null, { card, rating }, `${day}T${at}`);
const readWord = (id: string, x: Partial<OwnDraft> = {}) => known(id, ownNote(readDraft(x), 'en'));
const todayOf = (evs: SrsEvent[], k: KnownConcept[], day: string, s: VocabSettings = S) => languageToday(replayLanguage(evs), k, s, day, undefined, `${day}T23:00:00`, 20, src({ entries: [] }));
const cards = (t: ReturnType<typeof languageToday>) => t.queue.map((q) => q.card);

test('kept in the morning: Understand the same evening, Use on a later day', () => {
  const k = [readWord('w')], log = [keep('w', `${KEPT}T08:00:00`)];
  assert.deepEqual([cards(todayOf(log, k, KEPT)), todayOf(log, k, KEPT).counts.new], [['w:en:read'], 1]);
  log.push(rate('w:en:read', KEPT, 4, '21:00:00'));
  assert.deepEqual([cards(todayOf(log, k, KEPT)), cards(todayOf(log, k, NEXT))], [[], ['w:en:say']]);
  // Ten a day hold on that day too, the oldest first.
  const ids = Array.from({ length: 12 }, (_, i) => `v${String(i).padStart(2, '0')}`), t = todayOf(ids.map((id, i) => keep(id, `${KEPT}T08:${10 + i}:00`)), ids.map((id) => readWord(id)), KEPT);
  assert.deepEqual([cards(t).sort(), t.waiting], [ids.slice(0, 10).map((id) => `${id}:en:read`), 2]);
});

test('same day switched off: nothing today, Understand tomorrow, Use not before Understand has been answered', () => {
  const S = { ...ON, study: { ...ON.study, sameDay: false } };
  const k = [readWord('w')], evs = [keep('w')];
  for (const siblings of [true, false]) {
    const s = { ...S, siblings }, log = [...evs], at = (day: string) => todayOf(log, k, day, s);
    assert.deepEqual([cards(at(KEPT)), at(KEPT).waiting, at(KEPT).perLanguage.en.met, at(KEPT).perLanguage.en.newTomorrow], [[], 0, 1, 1]);
    assert.deepEqual([cards(at(NEXT)), at(NEXT).counts.new], [['w:en:read'], 1]);
    assert.deepEqual(cards(at('2027-01-20')), ['w:en:read'], 'not answered: it is still the only one');
    // Easy: Understand is away for days. Use comes the next day, not the same.
    log.push(rate('w:en:read', NEXT, 4));
    assert.deepEqual([cards(at(NEXT)), at(NEXT).perLanguage.en.newTomorrow], [[], 1]);
    assert.deepEqual(cards(at(AFTER)), ['w:en:say']);
    // Again counts as an answer too; undone it does not.
    const again = rate('w:en:read', NEXT, 1);
    assert.ok(cards(todayOf([...evs, again], k, AFTER, { ...s, siblings: false })).includes('w:en:say'));
    assert.deepEqual(cards(todayOf([...evs, again, ev('vocab.undone', null, { events: [again.id] })], k, AFTER, s)), ['w:en:read']);
  }
  // No meaning written, so there is no Understand: Use is the first card, or the word would never come.
  const bare = [readWord('w', { meaning: '' })];
  assert.deepEqual(bare[0].cards.map((c) => c.direction), ['say']);
  assert.deepEqual([cards(todayOf(evs, bare, KEPT, S)), cards(todayOf(evs, bare, NEXT, S))], [[], ['w:en:say']]);
  // The meaning comes later: Understand joins on another day, and what you answered goes on.
  const log = [...evs, rate('w:en:say', NEXT, 4)];
  assert.deepEqual([cards(todayOf(log, k, NEXT, { ...S, siblings: false })), cards(todayOf(log, k, AFTER, S))], [[], ['w:en:read']]);
});

test('forty kept in one evening: ten the next day, the oldest first, the rest after', () => {
  // The ids run against the order in which you kept them.
  const ids = Array.from({ length: 40 }, (_, i) => `w${String(40 - i).padStart(2, '0')}`);
  const k = [...ids].sort().map((id) => readWord(id)), log = ids.map((id, i) => keep(id, `${KEPT}T21:${String(i).padStart(2, '0')}:00`));
  const first = (t: ReturnType<typeof languageToday>) => t.queue.filter((q) => q.plan!.direction === 'read' && q.bucket === 'new').map((q) => q.concept!).sort();
  let t = todayOf(log, k, NEXT);
  assert.deepEqual(first(t), ids.slice(0, 10).sort());
  assert.deepEqual([t.counts.new, t.waiting, t.over, t.perLanguage.en.newTomorrow], [10, 30, {}, 20]); // tomorrow: ten more, and Use for today's ten
  // Three answered: seven are left, no other takes a place.
  for (const id of ids.slice(0, 3)) log.push(rate(`${id}:en:read`, NEXT, 4));
  assert.deepEqual(first(todayOf(log, k, NEXT)), ids.slice(3, 10).sort());
  assert.deepEqual(first(todayOf(log, k, NEXT, { ...S, study: { ...S.study, firstPerDay: 2 } })), []);
  for (const id of ids.slice(3, 10)) log.push(rate(`${id}:en:read`, NEXT, 4));
  assert.deepEqual(first(todayOf(log, k, NEXT)), []);
  assert.equal(todayOf(log, k, NEXT).perLanguage.en.newTomorrow, 20);
  t = todayOf(log, k, AFTER);
  assert.deepEqual(first(t), ids.slice(10, 20).sort());
  assert.equal(t.queue.filter((q) => q.plan!.direction === 'say').length, 10, 'Use for the first ten is no word asked for the first time');
  // The week ahead does not guess at new cards, and shows none that is held back.
  assert.deepEqual(languageForecast(replayLanguage(log.slice(0, 40)), k, S, NEXT, 5), [0, 0, 0, 0, 0]);
});

test('another meaning takes the place of the old one, over several lines; sentences, sound and headings stay', () => {
  const t = ownNote(readDraft({ meaning: 'one' }), 'en'), set = (x: string, m: string) => setMeaning(x, m, 'en', 'English'), own = (x: string) => read('v/w.md', x).concept!.own!;
  const long = set(t, 'first\nsecond'); assert.equal(own(long).meaning, 'first\nsecond'); assert.equal(set(long, 'one'), t);
  assert.deepEqual({ ...own(long), meaning: '' }, { ...own(t), meaning: '' });
  assert.equal(own(set(t, '# not a heading\n- not a sentence')).meaning, 'not a heading\nnot a sentence');
  const none = ownNote(readDraft({ meaning: '' }), 'en'); assert.equal(own(set(none, 'late')).meaning, 'late'); assert.deepEqual(own(set(none, 'late')).sentences, own(none).sentences);
  assert.equal(set(`${t}\n## el\n/x/\nκάτι\n`, 'new').endsWith('## el\n/x/\nκάτι\n'), true); assert.throws(() => set(t, ' '));
});

test('Use asks for a sentence while there is none of your, and can be rated without one', async () => {
  const q = (front: 'cue' | 'context', state: string) => ({ plan: { lang: 'en', direction: 'say', front }, schedule: { last: null, due: NEXT, state } }) as never;
  for (const state of ['new', 'learning', 'review']) assert.deepEqual([asksForSentence(q('cue', state), 30, false), asksForSentence(q('cue', state), 30, true)], [true, false], state);
  assert.equal(asksForSentence(q('context', 'new'), 30, false), false);
  const c = useCards(ownNote(readDraft({ reading: 'an exegetical reading' }), 'en'), true);
  assert.ok(c.front.querySelector('textarea'));
  await c.own.rated(c.q, c.concept);
  assert.deepEqual(c.wrote, [], 'nothing written, nothing kept, no complaint');
  c.front.querySelector('textarea')!.type('My exegetical try.');
  await c.own.rated(c.q, c.concept);
  assert.deepEqual(c.wrote, ['My exegetical try.']);
  // Once there is one: the gap, as for every word.
  assert.equal(useCards(ownNote(readDraft({ sentences: [{ text: 'My exegetical try.', mine: true }] }), 'en'), true).front.querySelector('textarea'), null);
});

/** The two sides of a card, drawn on the stub page. */
function useCards(note: string, wasRead: boolean, direction: 'say' | 'read' = 'say') {
  const { OwnCards } = adapter<{ OwnCards: new (h: unknown) => any }>('src/obsidian/own-cards.ts');
  const r = read('v/w.md', note), wrote: string[] = [], opened: string[] = [], front = page(), back = page();
  const lc = { settings: S, entryOf: () => null, wasRead: () => wasRead, uses: (t: string, w: string[]) => !!gapOwn(t, w, [], 'en'), wroteSentence: async (_: string, t: string) => { wrote.push(t); }, openLink: (l: string, from: string) => { opened.push(`${l} from ${from}`); }, ask: () => new Promise(() => {}) };
  const own = new OwnCards({ lc, redraw() {} }), concept = r.concept!;
  const q = { card: `w:en:${direction}`, concept: 'w', lang: 'en', plan: r.cards.find((c) => c.direction === direction && c.lang === 'en'), schedule: { state: 'new', last: null, due: NEXT } };
  own.drawFront(front, q, concept, () => {}); own.drawBack(back, q, concept);
  return { own, q, concept, front, back, wrote, opened };
}
const textOf = (e: ReturnType<typeof page>): string => [e.text, ...e.all().map((x) => x.text)].join(' ');

test('the word stands neither in the meaning nor in your reading on the front of Use', () => {
  const note = ownNote(readDraft({ meaning: 'Exegetical is what explains a text', reading: 'I call a gloss exegetical.\nExegetical, not devotional' }), 'en');
  const use = read('v/x.md', note).cards.find((c) => c.direction === 'say')!;
  assert.deepEqual([use.cue, use.reading], ['… is what explains a text', 'I call a gloss ….\n…, not devotional']);
  assert.equal('reading' in read('v/x.md', ownNote(readDraft(), 'en')).cards[0], false);
  const front = textOf(useCards(note, true).front);
  assert.match(front, /I call a gloss …/);
  assert.doesNotMatch(front, /exegetical/i);
});

test('the back of both cards: My reading, and the way back to the page', () => {
  const note = ownNote(readDraft({ reading: 'not what it says' }), 'en');
  for (const d of ['say', 'read'] as const) {
    const c = useCards(note, true, d), a = c.back.querySelector('a')!;
    assert.match(textOf(c.back), /not what it says/);
    assert.equal(a.text, 'p 147');
    assert.equal(c.front.querySelector('a'), null);
    a.fire('click');
    assert.deepEqual(c.opened, ['vasudeva2004yoga.pdf#page=203&selection=1,0,2,3 from v/w.md']);
  }
  // Understand shows the sentence of the book, whatever others there are; the back keeps its link beside four of your own.
  const his = ['a', 'b', 'c', 'd'].map((x) => ({ text: `Exegetical ${x}.`, mine: true }));
  for (let i = 0; i < 10; i++) assert.match(textOf(useCards(ownNote(readDraft({ sentences: his }), 'en'), true, 'read').front), /fiction/);
  assert.ok(useCards(ownNote(readDraft({ sentences: his }), 'en'), true).back.querySelector('a'));
});

test('undo of keeping: the word is not met, and what was reviewed of other words is unchanged', () => {
  const k = [readWord('w'), known('o', ownNote(draft(), 'en'))];
  const other = [ev('vocab.exposed', { kind: 'concept', id: 'o' }, { lang: 'en' }, '2026-12-20T10:00:00'), rate('o:en:say', '2026-12-20', 4), rate('o:en:read', '2026-12-21', 3)];
  const kept = keep('w'), undone = ev('vocab.undone', null, { events: [kept.id] }, `${KEPT}T21:01:00`);
  const st = replayLanguage([...other, kept, undone]);
  assert.deepEqual(st, replayLanguage(other));
  assert.deepEqual([st.exposed.w, st.read], [undefined, {}]);
  assert.deepEqual(todayOf([...other, kept, undone], k, NEXT), todayOf(other, k, NEXT));
  assert.deepEqual(replayLanguage([...other, kept]).reviews, replayLanguage(other).reviews);
});

test('a word met by writing a sentence is asked as before', () => {
  const k = [known('o', ownNote(draft(), 'en'))], met = ev('vocab.exposed', { kind: 'concept', id: 'o' }, { lang: 'en' }, `${KEPT}T10:00:00`);
  const t = todayOf([met], k, KEPT);
  assert.deepEqual([cards(t), t.waiting, t.perLanguage.en.newTomorrow, t.perLanguage.en.newLeft], [['o:en:read'], 1, 1, 2]);
  assert.deepEqual(cards(todayOf([met], k, KEPT, { ...S, siblings: false, study: { ...S.study, firstPerDay: 0 } })), ['o:en:read', 'o:en:say']);
  // Kept again while reading: it was met already, so nothing starts anew.
  assert.deepEqual(todayOf([met, keep('o')], k, KEPT), t);
  // Your sentence taken out of the note: no word of your is asked for one that was not before.
  const c = useCards(ownNote(draft({ sentences: [{ text: 'A wistful look.', mine: false }] }), 'en'), false);
  assert.equal(c.front.querySelector('textarea'), null);
  assert.ok(c.front.querySelector('.csrs-own-blank'));
  // Words you read take none of the day's places for words you write with.
  assert.equal(todayOf([met, keep('w')], [...k, readWord('w')], KEPT).perLanguage.en.newLeft, 2);
});

test('list: false draws nothing from the list, and Find a word still finds in it; list missing draws as before', () => {
  const made = known('p', ownNote(draft({ word: 'placid', meant: 'still water' }), 'en'));
  const at = (list: boolean | undefined, k: KnownConcept[] = []) => languageToday(emptyLanguage(), k, { ...S, study: { ...S.study, ...(list === undefined ? {} : { list }) } }, KEPT, undefined, undefined, 20, src());
  assert.equal('list' in DEFAULT_STUDY, false);
  for (const list of [undefined, true]) assert.deepEqual(at(list).next.en.map((x) => x.word), ['wistful', 'reverie', 'rueful']);
  const off = at(false);
  assert.deepEqual([off.next.en, off.perLanguage.en.newTomorrow, off.perLanguage.en.unmet], [[], 0, 0]);
  assert.deepEqual(at(false, [made]).next.en.map((x) => x.path), ['v/p.md'], 'a word he chose himself still comes');
  const w = noteVault({ 'l/list.md': LIST });
  w.p.data.vocab = { study: { ...S.study, list: false } };
  return w.look().then(() => assert.ok(w.lc.findable().some((x: { word: string }) => x.word === 'numinous')));
});

test('keeping a word you read is logged once, says how, and can be undone', async () => {
  const w = noteVault({});
  w.p.data.vocab = { study: { ...S.study } };
  const path = 'v/x.md';
  w.disk.set(path, ownNote(readDraft(), 'en'));
  await w.look();
  const before = w.events.length, r = await w.lc.readWord(path), id = w.lc.state().paths[path];
  assert.equal(r.id, id);
  assert.deepEqual(plain(w.events.slice(before)).map((e: SrsEvent) => [e.type, e.unit, e.data]), [['vocab.exposed', { kind: 'concept', id }, { lang: 'en', how: 'read' }]]);
  assert.deepEqual([w.lc.wasRead(id), Object.keys(plain(w.lc.state().exposed))], [true, [id]]);
  assert.deepEqual(plain((await w.lc.readWord(path)).events), [], 'met already: nothing more to say, and nothing to undo');
  await w.lc.undo(r.events.map((e: SrsEvent) => e.id));
  assert.equal(w.lc.wasRead(id), false);
  await assert.rejects(w.lc.readWord('v/none.md'));
});

// Expected values taken from the lookbehind expressions these replaced.
test('sentences: split at a full stop, ! or ? before a capital', () => {
  const table: [string, string[]][] = [
  ["", [""]],
  ["One.", ["One."]],
  ["One. Two.", ["One.","Two."]],
  ["One.Two.", ["One.Two."]],
  ["One.  Two!\nThree? Four", ["One.","Two!","Three?","Four"]],
  ["One. two. Three.", ["One. two.","Three."]],
  ["A. B. C. D.", ["A.","B.","C.","D."]],
  ["Is it?! Yes... Then.", ["Is it?!","Yes...","Then."]],
  [". A", [".","A"]],
  [" A. B ", [" A.","B "]],
  ["e.g. The dog. It ran.", ["e.g.","The dog.","It ran."]],
  ["One , Two. 3 more. “Quoted.” Next.", ["One , Two. 3 more. “Quoted.” Next."]],
  ["Ένα. Δύο! Τρία; Τέσσερα.", ["Ένα.","Δύο!","Τρία; Τέσσερα."]],
  ["Ende.\tÜber alles. Ça va.", ["Ende.","Über alles.","Ça va."]],
  ["x . . Y", ["x . .","Y"]],
  ["Wait.\n\n\nThen. ", ["Wait.","Then. "]],
  ["a.) B", ["a.) B"]],
  ["End. 𝐀 bold.", ["End.","𝐀 bold."]],
  ];
  for (const [text, parts] of table) assert.deepEqual(sentences(text), parts, JSON.stringify(text));
});

test('captured: brackets and marks around a word go', () => {
  const table: [string, string][] = [
  ["  “spike sorting”, ", "spike sorting"],
  ["[word]", "word"],
  ["([word]).", "word"],
  ["‘[[note]]’", "note"],
  ["\\word\\", "\\word\\"],
  ["a[b]c", "a[b]c"],
  ["[", ""],
  ["\"(“'‘[ deep ]).,;:!?”’\"", "deep"],
  ];
  for (const [text, word] of table) assert.equal(captured(text), word, JSON.stringify(text));
});
