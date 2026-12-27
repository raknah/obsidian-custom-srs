// Language cards, steps 15 to 19: identity, exposure, scheduling, the queue, sentences, translator,
// note writing, media lookup and importers. No network: servers are stubs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SrsEvent } from '../src/core/log.ts';
import {
  cardIdOf, checkSentence, exposedForms, extendLanguage, identify, languageForecast, languageToday, parseCardId, pickPictures, previewRatings, replayLanguage,
  scheduleCard, sentenceCardId, type KnownConcept,
} from '../src/core/language.ts';
import { DEFAULT_VOCAB, parseConcept, type VocabSettings } from '../src/core/vocab.ts';
import { chat, deeplCode, parseSentences, sentencePrompt, stripThinking, translate, type Http, type HttpRequest } from '../src/core/sentences.ts';
import { addPictures, addSentence, conceptFileName, conceptNote, parseSentenceNote, sentenceLine, setMemory, setPronunciation } from '../src/core/note-text.ts';
import { creditLine, findAudio, ipaFromHtml, lookupWord, mediaFileName } from '../src/core/media.ts';
import { fromAnkiHtml, guessColumns, planImport, readJson, readTable } from '../src/core/importers.ts';
import { replay } from '../src/core/replay.ts';
import { addDays } from '../src/core/schedule.ts';

/** Frontmatter of a test note: flat `key: value` lines only. */
const fmOf = (t: string): Record<string, unknown> => Object.fromEntries((/^---\n([\s\S]*?)\n---/.exec(t)?.[1] ?? '').split('\n').map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()]));

const S: VocabSettings = { ...DEFAULT_VOCAB, languages: [{ code: 'el', name: 'Greek', dir: 'ltr', now: true }, { code: 'de', name: 'German', dir: 'ltr', now: false }] };
let n = 0;
const ev = (type: string, ts: string, unit: string | null, data: Record<string, unknown>): SrsEvent =>
  ({ v: 1, id: `01J${String(++n).padStart(23, '0')}`, ts: `${ts}T09:00:00+02:00`, dev: 'test', type, unit: unit ? { kind: 'concept', id: unit } : null, data });

function concept(path: string, el: string, sentences: string[] = [], pictures = ['a.png']): KnownConcept & { text: string } {
  const text = ['---', 'cards: vocab', `el: ${el}`, '---', ...pictures.map((p) => `![[${p}]]`), '', '## el', '/x/ ![[a.mp3]]', ...sentences.map((s) => `- ${s}`), '', '## en', path.replace(/.*\//, '').replace('.md', '')].join('\n');
  const r = parseConcept(path, text, fmOf(text), S);
  return { id: '', concept: r.concept!, cards: r.cards, text };
}

test('identity: seen, renamed, moved outside Obsidian (matched by headwords), duplicate ids from two devices', () => {
  const evs = [ev('concept.seen', '2026-12-21', 'C1', { path: 'L/apple.md', headwords: { el: ['το μήλο'] } }), ev('concept.seen', '2026-12-21', 'C2', { path: 'L/water.md', headwords: { el: ['το νερό'] } })];
  let st = replayLanguage(evs);
  assert.equal(st.paths['L/apple.md'], 'C1');
  // Renamed in Obsidian: the plugin logs concept.moved.
  evs.push(ev('concept.moved', '2026-12-22', 'C1', { from: 'L/apple.md', to: 'L/Apple.md', how: 'rename' }));
  st = replayLanguage(evs);
  assert.equal(st.concepts.C1.path, 'L/Apple.md');
  assert.equal(st.paths['L/apple.md'], undefined);
  // Moved while Obsidian was closed: same headwords, old path gone, exactly one candidate.
  const acts = identify(st, [{ path: 'L/fruit/Apple.md', headwords: { el: ['το μήλο'] } }, { path: 'L/water.md', headwords: { el: ['το νερό'] } }, { path: 'L/bread.md', headwords: { el: ['το ψωμί'] } }]);
  assert.deepEqual(acts, [{ kind: 'moved', id: 'C1', from: 'L/Apple.md', to: 'L/fruit/Apple.md' }, { kind: 'seen', path: 'L/bread.md', headwords: { el: ['το ψωμί'] } }]);
  // Two new notes with the same headwords: not guessed, both new.
  assert.equal(identify(st, [{ path: 'L/a1.md', headwords: { el: ['το μήλο'] } }, { path: 'L/a2.md', headwords: { el: ['το μήλο'] } }]).filter((a) => a.kind === 'moved').length, 0);
  // A second device saw the same note before syncing: its id becomes an alias, its reviews count for the first.
  evs.push(ev('concept.seen', '2026-12-22', 'C9', { path: 'L/water.md', headwords: { el: ['το νερό'] } }));
  evs.push(ev('vocab.exposed', '2026-12-22', 'C9', { lang: 'el' }));
  evs.push(ev('vocab.review', '2026-12-23', null, { card: 'C9:el:say', rating: 3 }));
  st = replayLanguage(evs);
  assert.equal(st.aliases.C9, 'C2');
  assert.equal(st.exposed.C2.el, '2026-12-22');
  assert.equal(st.reviews['C2:el:say'].length, 1);
});

test('language events do not disturb the canvas replay (not counted as unknown)', () => {
  const st = replay([ev('concept.seen', '2026-12-21', 'C1', { path: 'x.md', headwords: {} }), ev('vocab.review', '2026-12-21', null, { card: 'C1:el:say', rating: 3 })]);
  assert.equal(st.events.ignored, 0);
  assert.equal(st.events.total, 2);
});

test('card ids round-trip; sentence ids ignore spacing', () => {
  assert.deepEqual(parseCardId(cardIdOf('01ABC', 'el', 'hear')), { concept: '01ABC', lang: 'el', direction: 'hear' });
  assert.deepEqual(parseCardId('01ABC:pt-br:say'), { concept: '01ABC', lang: 'pt-br', direction: 'say' });
  assert.equal(sentenceCardId('el', 'Πίνω  νερό.'), sentenceCardId('el', ' Πίνω νερό. '));
});

test('FSRS per card with Anki steps: New until rated; Again and Good step through minutes; Good graduates; replay is exact', () => {
  const start = '2026-12-22';
  const at = (m: string) => `${start}T09:${m}:00+02:00`;
  assert.equal(scheduleCard(start, []).state, 'new');
  const good = scheduleCard(start, [{ event: 'a', day: start, rating: 3, at: at('00') }]);
  assert.deepEqual([good.state, good.dueAt], ['learning', at('10')]); // the second of 1m 10m
  const again = scheduleCard(start, [{ event: 'a', day: start, rating: 1, at: at('00') }]);
  assert.deepEqual([again.state, again.dueAt, again.lapses], ['learning', at('01'), 0]);
  const grad = scheduleCard(start, [{ event: 'a', day: start, rating: 3, at: at('00') }, { event: 'b', day: start, rating: 3, at: at('10') }]);
  assert.equal(grad.state, 'review');
  assert.ok(grad.due > start);
  const two = scheduleCard(start, [{ event: 'a', day: start, rating: 4, at: at('00') }, { event: 'b', day: addDays(start, 8), rating: 3 }]);
  assert.ok(two.due > addDays(start, 10));
  const lapse = scheduleCard(start, [{ event: 'a', day: start, rating: 4, at: at('00') }, { event: 'b', day: addDays(start, 8), rating: 1, at: `${addDays(start, 8)}T09:00:00+02:00` }]);
  assert.deepEqual([lapse.state, lapse.lapses, lapse.dueAt], ['relearning', 1, `${addDays(start, 8)}T09:10:00+02:00`]);
  assert.deepEqual(scheduleCard(start, [{ event: 'a', day: start, rating: 3, at: at('00') }]), good);
  const p = previewRatings(scheduleCard(start, []), at('00'), {}, []);
  assert.ok(p[1] <= p[2] && p[2] <= p[3] && p[3] <= p[4], JSON.stringify(p));
  assert.deepEqual([p[1], p[3]], [1, 10]);
});

test('the queue: meeting a word makes its cards New at once; siblings wait; learning cards come back; time caps due cards', () => {
  const a = { ...concept('L/apple.md', 'το μήλο', ['Δάγκωσα το μήλο.']), id: 'C1' };
  const w = { ...concept('L/water.md', 'το νερό', ['Πίνω νερό.']), id: 'C2' };
  const b = { ...concept('L/bread.md', 'το ψωμί'), id: 'C3' };
  const known = [a, w, b];
  const evs = [ev('vocab.exposed', '2026-12-21', 'C1', { lang: 'el' }), ev('vocab.exposed', '2026-12-21', 'C2', { lang: 'el' })];
  let st = replayLanguage(evs);
  let t = languageToday(st, known, S, '2026-12-21', undefined, '2026-12-21T09:05:00+02:00');
  // Two concepts with Say and Hear each = 4 New cards, but siblings: one per concept today.
  assert.deepEqual(t.counts, { new: 2, learning: 0, due: 0 });
  assert.equal(t.waiting, 2);
  assert.equal(t.perLanguage.el.newLeft, 8);
  assert.deepEqual(t.next.el.map((x) => x.path), ['L/bread.md']);
  // Tomorrow: the word not met yet, and one held-back card of each of the two met today.
  assert.equal(t.perLanguage.el.newTomorrow, 3);
  assert.equal(languageToday(st, known, { ...S, newPerDay: 0 }, '2026-12-21').perLanguage.el.newTomorrow, 2);
  assert.equal(languageToday(st, known, { ...S, siblings: false }, '2026-12-21').counts.new, 4);
  // Good on a New card: its 10-minute step. Within the learn-ahead (20 min) it is a Learning card; its sibling stays away today.
  const first = t.queue.find((c) => c.concept === 'C1')!;
  evs.push(ev('vocab.review', '2026-12-21', null, { card: first.card, rating: 3 }));
  st = replayLanguage(evs);
  t = languageToday(st, known, S, '2026-12-21', undefined, '2026-12-21T09:05:00+02:00');
  assert.deepEqual(t.counts, { new: 1, learning: 1, due: 0 });
  assert.equal(t.queue[0].card, first.card);
  t = languageToday(st, known, S, '2026-12-21', undefined, '2026-12-21T09:05:00+02:00', 0);
  assert.deepEqual([t.counts.learning, t.later.length], [0, 1], 'beyond the learn-ahead it waits, listed with its time');
  // Graduate everything with Easy, then thirty days on: 30 s / 10 s = 3 due cards, the fourth waits.
  for (const c of languageToday(replayLanguage(evs), known, { ...S, siblings: false }, '2026-12-21').queue) evs.push(ev('vocab.review', '2026-12-21', null, { card: c.card, rating: 4 }));
  st = replayLanguage(evs);
  t = languageToday(st, known, { ...S, siblings: false, dailyMinutes: 0.5, secondsPerCard: 10 }, '2027-01-25');
  assert.equal(t.counts.due, 3);
  assert.equal(t.waiting, 1);
  // German is not ticked Learning now: nothing.
  assert.equal(t.perLanguage.de, undefined);
});

test('the week ahead: cards over the day\'s limit come on the next days, as many a day as the limit lets through', () => {
  const known = ['A', 'B'].map((id) => ({ ...concept(`L/${id}.md`, 'ο άντρας'), id }));
  const evs = known.map((k) => ev('vocab.exposed', '2026-12-21', k.id, { lang: 'el' }));
  for (const k of known) for (const c of k.cards) evs.push(ev('vocab.review', '2026-12-21', null, { card: cardIdOf(k.id, 'el', c.direction), rating: 4 }));
  const st = replayLanguage(evs), day = '2027-01-25';
  const at = (s: Partial<VocabSettings>) => { const x = { ...S, ...s }; return [languageToday(st, known, x, day).counts.due, ...languageForecast(st, known, x, day, 5).slice(1)]; };
  assert.equal(known[0].cards.length + known[1].cards.length, 4);
  assert.deepEqual(at({ siblings: false }), [4, 0, 0, 0, 0], 'all fit today');
  assert.deepEqual(at({ siblings: false, dailyMinutes: 0.5, secondsPerCard: 10 }), [3, 1, 0, 0, 0]);
  assert.deepEqual(at({ siblings: false, dailyMinutes: 1, secondsPerCard: 60 }), [1, 1, 1, 1, 0]);
  assert.deepEqual(at({ siblings: true }), [2, 2, 0, 0, 0], 'one card of a word a day: the other comes tomorrow');
});

test('the week ahead: what waits joins what falls due on a day, and pushes the rest on', () => {
  const known = ['A', 'B', 'C'].map((id) => ({ ...concept(`L/${id}.md`, 'ο άντρας'), id, cards: [{ lang: 'el', direction: 'say' as const, front: 'picture' as const }] }));
  const evs = known.map((k) => ev('vocab.exposed', '2026-12-01', k.id, { lang: 'el' }));
  for (const [id, d] of [['A', '2026-12-01'], ['B', '2026-12-01'], ['C', '2026-12-02']]) evs.push(ev('vocab.review', d, null, { card: `${id}:el:say`, rating: 4 }));
  const st = replayLanguage(evs), s = { ...S, dailyMinutes: 1, secondsPerCard: 60 };
  const due = scheduleCard('2026-12-01', st.reviews['A:el:say'], undefined).due;
  assert.equal(languageToday(st, known, s, due).counts.due, 1);
  assert.deepEqual(languageForecast(st, known, s, due, 5), [0, 1, 1, 0, 0], 'B tomorrow, C (due tomorrow) the day after');
});

test('the daily minutes are a real limit: due cards already answered today use them up, new and learning ones do not', () => {
  const known = ['A', 'B', 'N'].map((id) => ({ ...concept(`L/${id}.md`, 'ο άντρας'), id }));
  const evs = ['A', 'B'].map((id) => ev('vocab.exposed', '2026-12-21', id, { lang: 'el' }));
  for (const k of known.slice(0, 2)) for (const c of k.cards) evs.push(ev('vocab.review', '2026-12-21', null, { card: cardIdOf(k.id, 'el', c.direction), rating: 4 }));
  const s = { ...S, siblings: false, dailyMinutes: 0.5, secondsPerCard: 10 }, day = '2027-01-25';
  const now = (since = {}) => languageToday(replayLanguage(evs), known, s, day, undefined, `${day}T20:00:00+02:00`, 20, null, since);
  const rate = (card: string, at = '09:00') => { const e = ev('vocab.review', day, null, { card, rating: 3 }); e.ts = `${day}T${at}:00+02:00`; evs.push(e); return e; };
  assert.deepEqual([now().counts.due, now().over.el], [3, 1]);
  // A word met today and rated: New, not due, so it takes nothing from the three.
  evs.push(ev('vocab.exposed', day, 'N', { lang: 'el' }));
  rate('N:el:say');
  assert.equal(now().counts.due, 3);
  const first = now().queue.filter((c) => c.bucket === 'due').map((c) => c.card);
  rate(first[0]);
  assert.deepEqual(now().queue.filter((c) => c.bucket === 'due').map((c) => c.card), first.slice(1), 'the same cards are left, no new one takes the place');
  const again = rate(first[1]);
  rate(first[1]); // answered twice today: one card
  assert.equal(now().counts.due, 1);
  rate(first[2]);
  assert.deepEqual([now().counts.due, now().over, now().waiting], [0, { el: 1 }, 1]);
  assert.equal(languageForecast(replayLanguage(evs), known, s, day, 3)[1], 1, 'the one left comes tomorrow');
  // Keep going: what was answered before the press no longer counts.
  assert.deepEqual([now({ others: `${day}T10:00:00+02:00` }).counts.due, now({ others: `${day}T10:00:00+02:00` }).over], [1, {}]);
  assert.equal(now({ own: `${day}T10:00:00+02:00` }).counts.due, 0, 'only for the languages he pressed it for');
  assert.equal(now({ others: '2027-01-24T10:00:00+02:00' }).counts.due, 0, 'yesterday\'s press is over');
  assert.equal(languageForecast(replayLanguage(evs), known, s, day, 3, undefined, { others: `${day}T10:00:00+02:00` })[1], 0, 'it is in today\'s queue now');
  // An undone answer gives its place back.
  evs.push(ev('vocab.undone', day, null, { events: [again.id, evs[evs.indexOf(again) + 1].id] }));
  assert.equal(now().counts.due, 1);
});

test('undo removes a review from the fold', () => {
  const evs = [ev('vocab.exposed', '2026-12-21', 'C1', { lang: 'el' }), ev('vocab.review', '2026-12-22', null, { card: 'C1:el:say', rating: 1 })];
  evs.push(ev('vocab.undone', '2026-12-22', null, { events: [evs[1].id] }));
  assert.equal(replayLanguage(evs).reviews['C1:el:say'], undefined);
});

test('exposure: met headwords, listed forms and saved sentences are known; unknown words are named', () => {
  const a = { ...concept('L/apple.md', 'το μήλο'), id: 'C1' };
  a.concept.forms.el = ['μήλα'];
  const w = { ...concept('L/water.md', 'το νερό'), id: 'C2' };
  const evs = [ev('vocab.exposed', '2026-12-21', 'C1', { lang: 'el' }), ev('sentence.saved', '2026-12-21', null, { card: 's:el:1', lang: 'el', text: 'Πίνω κρύο νερό.', source: 'mine' })];
  const known = exposedForms(replayLanguage(evs), [a, w], 'el');
  for (const x of ['το', 'μήλο', 'μήλα', 'πίνω', 'κρύο', 'νερό']) assert.ok(known.has(x), x);
  const r = checkSentence('Το παιδί τρώει 3 Μήλα.', 'el', known);
  assert.deepEqual(r.unknown, ['παιδί', 'τρώει']);
});

test('pictures: shuffled each showing, four at most in a collage, one otherwise', () => {
  const pics = ['a', 'b', 'c', 'd', 'e', 'f'];
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const seen = new Set<string>();
  for (let i = 0; i < 30; i++) {
    const p = pickPictures(pics, 'collage', rnd);
    assert.equal(p.length, 4);
    assert.equal(new Set(p).size, 4);
    seen.add(p.join(''));
  }
  assert.ok(seen.size > 20, 'layouts vary');
  assert.equal(pickPictures(pics, 'one', rnd).length, 1);
  assert.deepEqual(pickPictures(['x'], 'collage', rnd), ['x']);
});

// ---- sentences and translation, stubbed servers ----

function stub(routes: [RegExp, (r: HttpRequest) => { status?: number; json?: unknown }][]): Http & { calls: HttpRequest[] } {
  const calls: HttpRequest[] = [];
  const f = (async (r: HttpRequest) => {
    calls.push(r);
    for (const [re, h] of routes) if (re.test(r.url)) { const x = h(r); return { status: x.status ?? 200, json: x.json ?? null, text: JSON.stringify(x.json ?? '') }; }
    throw new Error(`no route for ${r.url}`);
  }) as Http & { calls: HttpRequest[] };
  f.calls = calls;
  return f;
}
const llm = { endpoint: 'http://127.0.0.1:1234/', model: 'qwen' };

test('the local model: thinking removed; sentences parsed from JSON or lines; the prompt has no English sentence', async () => {
  assert.equal(stripThinking('<think>hmm</think>\n["Α."]'), '["Α."]');
  assert.deepEqual(parseSentences('Here:\n["Πίνω νερό.", "Τρώω μήλο.", "Πίνω νερό."]'), ['Πίνω νερό.', 'Τρώω μήλο.']);
  assert.deepEqual(parseSentences('1. Πίνω νερό.\n2) "Τρώω μήλο."'), ['Πίνω νερό.', 'Τρώω μήλο.']);
  const http = stub([[/chat\/completions$/, (r) => { const b = JSON.parse(r.body!); assert.equal(b.model, 'qwen'); return { json: { choices: [{ message: { content: '<think>x</think>["Πίνω νερό."]' } }] } }; }]]);
  const out = parseSentences(await chat(http, llm, sentencePrompt('Greek', ['πίνω', 'νερό'], 5)));
  assert.deepEqual(out, ['Πίνω νερό.']);
  assert.equal(http.calls[0].url, 'http://127.0.0.1:1234/v1/chat/completions');
  assert.match(sentencePrompt('Greek', ['πίνω'], 3)[1].content, /πίνω/);
});

test('translator: DeepL first; stops at 95 % of the month; falls back to the local model; no key = local', async () => {
  const el = { code: 'el', name: 'Greek' }, en = { code: 'en', name: 'English' };
  const cfg = { deeplKey: 'abc:fx', stopAt: 0.95, llm };
  let used = 1000;
  const http = stub([
    [/api-free\.deepl\.com\/v2\/usage/, () => ({ json: { character_count: used, character_limit: 500000 } })],
    [/api-free\.deepl\.com\/v2\/translate/, (r) => { const b = JSON.parse(r.body!); assert.equal(b.target_lang, 'EN-GB'); assert.equal(b.source_lang, 'EL'); return { json: { translations: [{ text: 'I drink water.' }] } }; }],
    [/chat\/completions/, () => ({ json: { choices: [{ message: { content: 'I drink water.\nextra' } }] } })],
  ]);
  assert.deepEqual(await translate(http, cfg, 'Πίνω νερό.', el, en), { text: 'I drink water.', service: 'deepl' });
  assert.equal(http.calls[1].headers!.Authorization, 'DeepL-Auth-Key abc:fx');
  used = 475_000;
  const t = await translate(http, cfg, 'Πίνω νερό.', el, en);
  assert.equal(t.service, 'local');
  assert.match(t.note!, /95 %/);
  assert.equal(t.text, 'I drink water.');
  const none = await translate(http, { ...cfg, deeplKey: '' }, 'x', el, en);
  assert.equal(none.service, 'local');
  const down = stub([[/deepl/, () => ({ status: 503 })], [/chat\/completions/, () => ({ json: { choices: [{ message: { content: 'y' } }] } })]]);
  assert.equal((await translate(down, cfg, 'x', el, en)).service, 'local');
  assert.equal(deeplCode('pt', 'PT-BR', true), 'PT-BR');
});

// ---- writing notes ----

test('a new concept note is named by its English word and parses back to the same concept', () => {
  assert.equal(conceptFileName('apple'), 'vocabulary-apple.md');
  assert.equal(conceptFileName('to eat / dine?'), 'vocabulary-to-eat-dine.md');
  assert.equal(conceptFileName('Ice cream', 'vocab '), 'vocab ice-cream.md');
  assert.equal(conceptFileName('café'), 'vocabulary-café.md');
  const text = conceptNote({ english: 'apple', pos: 'noun', headwords: { el: 'το μήλο', de: 'der Apfel' }, ipa: { el: 'to ˈmi.lo' }, audio: { el: ['apple LL.wav'] }, sentences: { el: ['Τρώω ένα μήλο.'] }, pictures: ['apple 1.jpg'], sounds: ['crunch.m4a'] }, S.languages);
  // The template, line by line: what you see when you open the note.
  assert.equal(text, ['---', 'cards: vocab', 'pos: noun', 'el: το μήλο', 'de: der Apfel', '---', '![[apple 1.jpg]]', '![[crunch.m4a]]', '',
    '## el', '/to ˈmi.lo/ ![[apple LL.wav]]', '- Τρώω ένα μήλο.', '', '## de', '', '## Memory', '', '## en', 'apple', ''].join('\n'));
  const c = parseConcept('L/apple.md', text, fmOf(text), S).concept!;
  assert.deepEqual(c.headwords, { el: ['το μήλο'], de: ['der Apfel'] });
  assert.equal(c.sections.el.ipa, 'to ˈmi.lo');
  assert.deepEqual(c.sections.el.audio, ['apple LL.wav']);
  assert.deepEqual(c.sections.el.sentences, ['Τρώω ένα μήλο.']);
  assert.deepEqual(c.pictures, ['apple 1.jpg']);
  assert.deepEqual(c.sounds, ['crunch.m4a']);
  assert.equal(c.memory, '');
  assert.equal(c.base, 'apple');
  // A language added later lands after the others, before Memory; a memory written later fills the slot.
  let t = setPronunciation(text, { code: 'fr', name: 'French' }, 'pɔm', []);
  t = setMemory(t, 'Cold, from the fridge.');
  assert.match(t, /## de\n\n## fr\n\/pɔm\/\n\n## Memory\nCold, from the fridge\.\n\n## en\napple\n$/);
});

test('memory, pictures, pronunciation and sentences are written into the note without touching the rest', () => {
  const base = ['---', 'cards: vocab', 'el: το μήλο', '---', '![[a.png]]', '', '## el', '- Τρώω μήλο.', '', '## en', 'apple', 'my own note'].join('\n');
  let t = setMemory(base, 'Grandmother\'s garden.');
  assert.match(t, /- Τρώω μήλο\.\n\n## Memory\nGrandmother's garden\.\n\n## en/);
  t = setMemory(t, 'Second memory.');
  assert.equal(t.match(/## Memory/g)!.length, 1);
  assert.match(t, /## Memory\nSecond memory\.\n\n## en/);
  t = addPictures(t, ['b.jpg', 'a.png']);
  assert.match(t, /!\[\[a\.png\]\]\n!\[\[b\.jpg\]\]\n/);
  t = setPronunciation(t, { code: 'el', name: 'Greek' }, 'ˈmi.lo', ['m.wav']);
  assert.match(t, /## el\n\/ˈmi\.lo\/ !\[\[m\.wav\]\]\n- Τρώω μήλο\./);
  t = setPronunciation(t, { code: 'el', name: 'Greek' }, null, ['m.wav', 'n.wav']);
  assert.match(t, /\/ˈmi\.lo\/ !\[\[m\.wav\]\] !\[\[n\.wav\]\]/);
  t = addSentence(t, { code: 'el', name: 'Greek' }, 'Το μήλο είναι κόκκινο.');
  assert.match(t, /- Τρώω μήλο\.\n- Το μήλο είναι κόκκινο\.\n\n## Memory/);
  t = setPronunciation(t, { code: 'de', name: 'German' }, 'ˈapfl̩', []);
  assert.match(t, /## de\n\/ˈapfl̩\/\n\n## Memory\nSecond memory\.\n\n## en\napple\nmy own note$/);
  // An older note with Memory first: a new language still goes after the languages, before the base.
  const old = ['---', 'cards: vocab', '---', '## Memory', 'x', '', '## el', '- a', '', '## en', 'apple'].join('\n');
  assert.match(setPronunciation(old, { code: 'de', name: 'German' }, 'a', []), /## el\n- a\n\n## de\n\/a\/\n\n## en/);
  const c = parseConcept('x.md', t, fmOf(t), S).concept!;
  assert.equal(c.memory, 'Second memory.');
  assert.deepEqual(c.sections.el.audio, ['m.wav', 'n.wav']);
});

test('sentence notes: saved lines parse back, English hidden in a comment', () => {
  const t = ['# Greek sentences', sentenceLine('Πίνω νερό.', 'generated', 'I drink water.'), sentenceLine('Τρώω μήλο.', 'mine'), '- not a sentence card'].join('\n');
  assert.deepEqual(parseSentenceNote(t), [
    { text: 'Πίνω νερό.', source: 'generated', english: 'I drink water.', line: 2 },
    { text: 'Τρώω μήλο.', source: 'mine', english: null, line: 3 },
  ]);
});

// ---- media ----

test('media: Lingua Libre search matches the whole word; Wiktionary IPA is read from the right section', async () => {
  assert.equal(lookupWord('το μήλο'), 'μήλο');
  assert.equal(lookupWord('der Apfel'), 'Apfel');
  const page = (title: string) => ({ title, imageinfo: [{ url: `https://up/${title}`, descriptionurl: `https://c/${title}`, extmetadata: { Artist: { value: '<a href="x">Spiros71</a>' }, LicenseShortName: { value: 'CC BY-SA 4.0' } } }] });
  const http = stub([
    [/generator=search/, (r) => { assert.match(decodeURIComponent(r.url.replace(/\+/g, ' ')), /intitle:"LL-Q9129 \(ell\)" intitle:"μήλο"/); return { json: { query: { pages: [page('File:LL-Q9129 (ell)-Spiros71-μήλο.wav'), page('File:LL-Q9129 (ell)-Spiros71-μήλον.wav')] } } }; }],
    [/titles=/, () => ({ json: { query: { pages: [{ title: 'File:El-μήλο.ogg', missing: true }] } } })],
  ]);
  const a = await findAudio(http, 'το μήλο', 'el');
  assert.equal(a.length, 1);
  assert.equal(a[0].source, 'lingualibre');
  assert.equal(a[0].author, 'Spiros71');
  assert.equal(a[0].licence, 'CC BY-SA 4.0');
  assert.equal(a[0].ext, 'wav');
  const html = '<h2 id="Ancient_Greek">x</h2><span class="IPA">/mɛ̂ː.lon/</span><div class="mw-heading"><h2 id="Greek">Greek</h2></div><p><span class="IPA">/ˈmi.lo/</span></p><h2 id="Latin">';
  assert.equal(ipaFromHtml(html, 'Greek'), 'ˈmi.lo');
  assert.equal(ipaFromHtml(html, 'German'), null);
  assert.equal(mediaFileName('apple', { source: 'openverse', url: 'u', ext: 'jpg' }, () => 'abcdef99'), 'apple openverse abcdef.jpg');
  assert.equal(creditLine('f.jpg', { author: 'A', licence: 'CC BY 2.0', page: 'https://p' }), 'f.jpg: A, CC BY 2.0, https://p');
});

// ---- importers ----

test('import a CSV: columns guessed from names, homonyms numbered, existing notes never overwritten', () => {
  const csv = 'English,el,el-ipa,el-sentences,picture,Notes\napple,το μήλο,ˈmi.lo,"Τρώω μήλο. | Το μήλο, κόκκινο.",apple.jpg,fruit\nbat,η νυχτερίδα,,,,animal\nbat,το ρόπαλο,,,,sport\n,το νερό,,,,\nwater,,,,,';
  const t = readTable(csv);
  const map = guessColumns(t.headers, S.languages);
  assert.deepEqual(map.map((m) => m.field), ['english', 'headword', 'ipa', 'sentences', 'pictures', 'extra']);
  const p = planImport(t, map, new Set(['vocabulary-apple.md']));
  assert.deepEqual(p.notes.map((x) => x.file), ['vocabulary-apple-2.md', 'vocabulary-bat.md', 'vocabulary-bat-2.md']);
  assert.deepEqual(p.notes[0].draft.sentences, { el: ['Τρώω μήλο.', 'Το μήλο, κόκκινο.'] });
  assert.equal(p.notes[0].draft.extra, 'Notes: fruit');
  assert.deepEqual(p.skipped, [{ row: 4, reason: 'no English' }, { row: 5, reason: 'no word in a language being learnt' }]);
  assert.deepEqual(p.media, ['apple.jpg']);
});

test('import Anki plain text: header lines, HTML, pictures and sounds become embeds', () => {
  const txt = '#separator:tab\n#html:true\n#columns:Front\tBack\tSound\n<img src="milo.jpg">το μήλο\tapple<br>(fruit)\t[sound:milo.mp3]\n';
  const t = readTable(txt);
  assert.deepEqual(t.headers, ['Front', 'Back', 'Sound']);
  const map = guessColumns(t.headers, [{ code: 'el', name: 'Greek' }]);
  assert.deepEqual(map, [{ field: 'headword', lang: 'el' }, { field: 'english' }, { field: 'audio', lang: 'el' }]);
  const p = planImport(t, map, new Set());
  assert.equal(p.notes[0].file, 'vocabulary-apple.md');
  assert.deepEqual(p.notes[0].draft.headwords, { el: 'το μήλο' });
  assert.equal(p.notes[0].draft.english, 'apple\n(fruit)');
  assert.deepEqual(p.notes[0].draft.pictures, ['milo.jpg']);
  assert.deepEqual(p.notes[0].draft.audio, { el: ['milo.mp3'] });
  assert.deepEqual(fromAnkiHtml('a&nbsp;b<div>c</div>', true).text, 'a b\nc');
  // No #columns: Anki exports have no header row.
  assert.deepEqual(readTable('#separator:tab\nτο νερό\twater\n').headers, ['Field 1', 'Field 2']);
});

test('import JSON', () => {
  const t = readJson(JSON.stringify([{ english: 'water', el: 'το νερό', 'el-sentences': ['Πίνω νερό.'] }]));
  const p = planImport(t, guessColumns(t.headers, S.languages), new Set());
  assert.deepEqual(p.notes[0].draft.sentences, { el: ['Πίνω νερό.'] });
  assert.throws(() => readJson('{"a":1}'));
});

test('fast path: extending the fold equals a full replay; an undo asks for the full fold; memoised schedules equal fresh ones', () => {
  const a = { ...concept('L/apple.md', 'το μήλο'), id: 'C1' };
  const evs = [ev('concept.seen', '2026-12-21', 'C1', { path: 'L/apple.md', headwords: { el: ['το μήλο'] } }), ev('vocab.exposed', '2026-12-21', 'C1', { lang: 'el' })];
  const st = replayLanguage(evs);
  const more = [ev('vocab.review', '2026-12-22', null, { card: 'C1:el:say', rating: 3 }), ev('vocab.review', '2026-12-25', null, { card: 'C1:el:hear', rating: 1 })];
  assert.equal(extendLanguage(st, more), true);
  assert.deepEqual(st, replayLanguage([...evs, ...more]));
  const undo = [ev('vocab.undone', '2026-12-25', null, { events: [more[1].id] })];
  assert.equal(extendLanguage(st, undo), false);
  assert.deepEqual(st, replayLanguage([...evs, ...more]), 'untouched when it refuses');
  const memo = new Map();
  const full = replayLanguage([...evs, ...more, ...undo]);
  const t1 = languageToday(full, [a], { ...S, siblings: false }, '2026-12-30', memo);
  const t2 = languageToday(full, [a], { ...S, siblings: false }, '2026-12-30', memo);
  assert.deepEqual(t1, languageToday(full, [a], { ...S, siblings: false }, '2026-12-30'));
  assert.deepEqual(t2, t1);
});

test('a rename seen as a new note is repaired: the new identity folds into the old one with its history', () => {
  const evs = [
    ev('concept.seen', '2026-12-21', 'C1', { path: 'L/apple.md', headwords: { el: ['το μήλο'] } }),
    ev('vocab.exposed', '2026-12-21', 'C1', { lang: 'el' }),
    // The race: the new name logged as new while the old file still looked present.
    ev('concept.seen', '2026-12-22', 'C9', { path: 'L/vocabulary-apple.md', headwords: { el: ['το μήλο'] } }),
  ];
  let st = replayLanguage(evs);
  const acts = identify(st, [{ path: 'L/vocabulary-apple.md', headwords: { el: ['το μήλο'] } }]);
  assert.deepEqual(acts, [{ kind: 'merged', id: 'C9', into: 'C1' }]);
  evs.push(ev('concept.merged', '2026-12-22', 'C9', { into: 'C1' }));
  st = replayLanguage(evs);
  assert.equal(st.paths['L/vocabulary-apple.md'], 'C1');
  assert.equal(st.concepts.C9, undefined);
  assert.ok(st.exposed.C1?.el, 'history kept');
  // Events still addressed to the duplicate count for the original.
  evs.push(ev('vocab.exposed', '2026-12-22', 'C9', { lang: 'de' }));
  assert.ok(replayLanguage(evs).exposed.C1?.de);
  // Nothing more to do afterwards; and a new note with history of its own is never merged.
  assert.deepEqual(identify(replayLanguage(evs), [{ path: 'L/vocabulary-apple.md', headwords: { el: ['το μήλο'] } }]), []);
});

test('an older reader of the log takes the event for an ordinary meeting', () => {
  const seen = ev('concept.seen', '2026-12-26', 'C1', { path: 'L/w.md', headwords: { en: ['wistful'] } }), kept = ev('vocab.exposed', '2026-12-26', 'C1', { lang: 'en', how: 'read' });
  const plainOne = { ...kept, data: { lang: 'en' } }, st = replayLanguage([seen, kept]);
  assert.deepEqual(st.read, { C1: true });
  // `read` is all that `how` changes: without it the state is that of a meeting as it was always logged.
  assert.deepEqual({ ...st, read: {} }, replayLanguage([seen, plainOne]));
  assert.deepEqual(replayLanguage([seen, { ...kept, data: { lang: 'en', how: 'some later way' } }]), replayLanguage([seen, plainOne]));
  const fast = replayLanguage([seen]);
  assert.equal(extendLanguage(fast, [kept]), true);
  assert.deepEqual(fast, st);
});

test('words of other languages, and notes that were two: who was read is read, who was not is not', () => {
  const w = { ...concept('L/apple.md', 'το μήλο'), id: 'C1' };
  const greek = ev('vocab.exposed', '2026-12-21', 'C1', { lang: 'el' }), kept = ev('vocab.exposed', '2026-12-21', 'C1', { lang: 'en', how: 'read' });
  const s = { ...S, study: { ...S.study, on: true } };
  const el = (evs: SrsEvent[]) => languageToday(replayLanguage(evs), [w], s, '2026-12-21').queue.map((q) => q.card);
  assert.equal(el([greek]).length, 1);
  assert.deepEqual(el([greek, kept]), el([greek]), 'its Greek cards are asked as before');
  // Two identities of one word.
  const both = [ev('concept.seen', '2026-12-20', 'A', { path: 'a.md', headwords: { en: ['x'] } }), ev('concept.seen', '2026-12-20', 'B', { path: 'b.md', headwords: { en: ['x'] } })];
  const met = (id: string, how?: string) => ev('vocab.exposed', '2026-12-21', id, { lang: 'en', ...(how ? { how } : {}) }), join = () => ev('concept.merged', '2026-12-22', 'B', { into: 'A' });
  assert.deepEqual(replayLanguage([...both, met('B', 'read'), join()]).read, { A: true });
  assert.deepEqual(replayLanguage([...both, met('A', 'read'), met('B', 'read'), join()]).read, { A: true });
  assert.deepEqual(replayLanguage([...both, met('A'), met('B', 'read'), join()]).read, {}, 'met by writing: it goes on as it was');
  assert.deepEqual(replayLanguage([...both, met('A', 'read'), met('B'), join()]).read, {});
});
