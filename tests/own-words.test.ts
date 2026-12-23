// Words of the base language itself: the list, what comes next, the cards, the notes, the model's answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_STUDY, DEFAULT_VOCAB, gapOwn, ownSets, parseConcept, type VocabSettings } from '../src/core/vocab.ts';
import { emptyLanguage, extendLanguage, languageToday, replayLanguage, type KnownConcept } from '../src/core/language.ts';
import { addMeant, addOwnSentence, addToList, asksForSentence, captured, checkExample, firstParagraph, ownProgress, definitionIn, replaceOwnSentence, findPrompt, mergeOwn, ownNote, parseFound, parseJudge, parseWordList, searchWords, wordsUsed, type OwnDraft, type OwnSource } from '../src/core/own-words.ts';
import type { SrsEvent } from '../src/core/log.ts';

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

test('adding to the list keeps every line there and reads back', () => {
  const add = { word: 'plangent', clinical: false, meaning: 'loud with sorrow', pos: 'adjective', ipa: '', goesWith: [], near: [{ word: 'mournful', note: '' }], sentence: 'A plangent bell.' };
  for (const g of ['feelings', 'Altered states', 'New group']) {
    const t = addToList(LIST, g, [add]);
    let at = 0;
    for (const l of LIST.split('\n')) { const i = t.split('\n').indexOf(l, l ? at : 0); assert.ok(i >= 0, l); if (l) at = i; }
    const e = parseWordList(t).entries.find((x) => x.word === 'plangent')!;
    assert.equal(e.group.toLowerCase(), g.toLowerCase());
    assert.equal(e.sentence, 'A plangent bell.');
    assert.equal(parseWordList(t).entries.length, E.length + 1);
  }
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
  assert.equal(asksForSentence(q('2026-01-01', '2026-01-31'), 30), false);
  assert.equal(asksForSentence(q('2026-01-01', '2026-02-01'), 30), true);
  assert.equal(asksForSentence(q('2026-01-01', '2026-03-01', 'context'), 30), false);
  assert.equal(asksForSentence(q('2026-01-01', '2026-03-01', 'cue', 'relearning'), 30), false);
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
