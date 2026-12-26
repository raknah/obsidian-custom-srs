// Notes change, history does not: every way you may add, edit, move, copy or remove a
// word note or a saved sentence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extendLanguage, followSentences, identify, questionsAbout, replayLanguage, sentenceCardFor, type IdentityAction, type SeenConcept } from '../src/core/language.ts';
import { parseSentenceNote, sentenceLine } from '../src/core/note-text.ts';
import type { SrsEvent } from '../src/core/log.ts';

type Heads = Record<string, string[]>;
/** A vault of word notes and its log: `start` is what the plugin does when it looks at the notes. */
class World {
  evs: SrsEvent[] = []; notes = new Map<string, Heads>(); unreadable = new Set<string>(); private n = 0; private minute = 0;
  log(type: string, id: string | null, data: Record<string, unknown>) {
    const at = new Date(Date.UTC(2026, 11, 1, 8, this.minute++)).toISOString().slice(0, 19) + '+00:00';
    const e = { v: 1, id: String(this.n++).padStart(26, '0'), ts: at, dev: 'd', type, unit: id ? { kind: 'concept', id } : null, data } as SrsEvent; this.evs.push(e); return e;
  }
  get st() { return replayLanguage(this.evs); }
  found(): SeenConcept[] { return [...this.notes].filter(([p]) => !this.unreadable.has(p)).map(([path, headwords]) => ({ path, headwords })); }
  exists = (p: string) => this.notes.has(p);
  start(): IdentityAction[] {
    const acts = identify(this.st, this.found(), this.exists);
    for (const a of acts) {
      if (a.kind === 'seen') this.log('concept.seen', `N${this.n}`, { path: a.path, headwords: a.headwords });
      else if (a.kind === 'moved') this.log('concept.moved', a.id, { from: a.from, to: a.to, how: 'matched' });
      else if (a.kind === 'changed') this.log('concept.changed', a.id, { headwords: a.headwords });
      else this.log('concept.merged', a.id, { into: a.into });
    }
    assert.deepEqual(identify(this.st, this.found(), this.exists), [], 'looking again finds nothing more to log');
    return acts;
  }
  ask() { return questionsAbout(this.st, this.found(), this.exists); }
  add(path: string, h: Heads, reviews = 0) { this.notes.set(path, h); this.start(); const id = this.st.paths[path]; for (let i = 0; i < reviews; i++) { if (!i) this.log('vocab.exposed', id, { lang: Object.keys(h)[0] }); this.log('vocab.review', null, { card: `${id}:${Object.keys(h)[0]}:say`, rating: 3 }); } return id; }
  move(from: string, to: string) { const h = this.notes.get(from)!; this.notes.delete(from); this.notes.set(to, h); }
  reviews(path: string) { const st = this.st, id = st.paths[path]; return id ? Object.entries(st.reviews).filter(([c]) => c.startsWith(`${id}:`)).reduce((n, [, r]) => n + r.length, 0) : null; }
}
const APPLE = { de: ['der Apfel'] }, BANK = { de: ['die Bank'] };

test('a language added to the note, and later the file moved outside Obsidian: history follows', () => {
  const w = new World(); w.add('v/apple.md', APPLE, 2);
  w.notes.set('v/apple.md', { ...APPLE, el: ['το μήλο'] });
  assert.deepEqual(w.start().map((a) => a.kind), ['changed']);
  w.move('v/apple.md', 'w/apple.md'); w.start();
  assert.equal(w.reviews('w/apple.md'), 2);
});

test('a language added and the file moved while Obsidian was closed: history follows', () => {
  const w = new World(); w.add('v/apple.md', APPLE, 2);
  w.move('v/apple.md', 'w/fruit.md'); w.notes.set('w/fruit.md', { ...APPLE, el: ['το μήλο'] }); w.start();
  assert.equal(w.reviews('w/fruit.md'), 2);
});

test('a headword corrected, then moved outside Obsidian: history follows; moved back to an older version too', () => {
  const w = new World(); w.add('v/apple.md', { de: ['das Apfel'] }, 2);
  w.notes.set('v/apple.md', APPLE); w.start();
  w.move('v/apple.md', 'w/apple.md'); w.start();
  assert.equal(w.reviews('w/apple.md'), 2);
  w.move('w/apple.md', 'v/apple.md'); w.notes.set('v/apple.md', { de: ['das Apfel'] }); w.start(); // an older copy restored
  assert.equal(w.reviews('v/apple.md'), 2);
});

test('another word under the same file name: asked, not given the old history; either answer is kept', () => {
  for (const answer of ['same', 'different'] as const) {
    const w = new World(); const id = w.add('v/bank.md', APPLE, 2);
    w.notes.set('v/bank.md', BANK);
    assert.deepEqual(w.start(), []);
    const [q] = w.ask();
    assert.deepEqual({ kind: q.kind, id: q.id, paths: q.paths }, { kind: 'replaced', id, paths: ['v/bank.md'] });
    if (answer === 'same') w.log('concept.changed', id, { headwords: BANK });
    else { w.log('concept.released', id, { path: 'v/bank.md' }); w.log('concept.seen', 'NEW', { path: 'v/bank.md', headwords: BANK }); }
    assert.equal(w.reviews('v/bank.md'), answer === 'same' ? 2 : 0);
    assert.deepEqual(w.ask(), []); assert.deepEqual(w.start(), []);
    if (answer === 'different') { w.notes.set('v/apple.md', APPLE); w.start(); assert.equal(w.reviews('v/apple.md'), 2, 'the first word comes back to its history'); }
  }
});

test('another word under the same file name, never studied: nothing to ask', () => {
  const w = new World(); w.add('v/bank.md', APPLE); w.notes.set('v/bank.md', BANK);
  assert.deepEqual(w.start().map((a) => a.kind), ['changed']); assert.deepEqual(w.ask(), []);
});

test('two notes swap names outside Obsidian: each history follows its word', () => {
  const w = new World(); w.add('v/a.md', APPLE, 1); w.add('v/b.md', BANK, 3);
  w.notes.set('v/a.md', BANK); w.notes.set('v/b.md', APPLE); w.start();
  assert.deepEqual([w.reviews('v/a.md'), w.reviews('v/b.md')], [3, 1]);
  assert.deepEqual(w.ask(), []);
});

test('a copy never takes the history: not while the original is unreadable, not while it is there', () => {
  const w = new World(); w.add('v/apple.md', APPLE, 2);
  w.unreadable.add('v/apple.md'); w.notes.set('v/apple 1.md', APPLE); w.start();
  assert.deepEqual([w.reviews('v/apple.md'), w.reviews('v/apple 1.md')], [2, 0]);
  w.unreadable.clear(); w.start();
  assert.deepEqual([w.reviews('v/apple.md'), w.reviews('v/apple 1.md')], [2, 0]);
  w.notes.delete('v/apple.md'); w.start();
  assert.equal(w.reviews('v/apple 1.md'), 2, 'the original deleted: the copy is what is left of it');
});

test('a folder moved outside Obsidian: words with the same headword are told apart by their file name', () => {
  const w = new World(); w.add('v/bank-money.md', BANK, 1); w.add('v/bank-seat.md', BANK, 3);
  w.move('v/bank-money.md', 'w/bank-money.md'); w.move('v/bank-seat.md', 'w/bank-seat.md'); w.start();
  assert.deepEqual([w.reviews('w/bank-money.md'), w.reviews('w/bank-seat.md')], [1, 3]);
});

test('moved and edited at once: a new word, and asked; yes brings the history, no is remembered', () => {
  for (const yes of [true, false]) {
    const w = new World(); const id = w.add('v/apple.md', { de: ['das Apfel'] }, 2);
    w.move('v/apple.md', 'w/fruit.md'); w.notes.set('w/fruit.md', APPLE); w.start();
    assert.equal(w.reviews('w/fruit.md'), 0);
    const [q] = w.ask(), now = w.st.paths['w/fruit.md'];
    assert.deepEqual({ kind: q.kind, id: q.id, paths: q.paths }, { kind: 'moved', id, paths: ['w/fruit.md'] });
    if (yes) w.log('concept.merged', now, { into: id }); else w.log('concept.distinct', id, { from: [now] });
    assert.equal(w.reviews('w/fruit.md'), yes ? 2 : 0);
    assert.deepEqual(w.ask(), []); assert.deepEqual(w.start(), []);
  }
});

test('a deleted word is not offered to a similar one that was there all along', () => {
  const w = new World(); w.notes.set('v/seat.md', { de: ['die Bank', 'die Sitzbank'] }); w.add('v/bank.md', BANK, 2);
  w.notes.delete('v/bank.md'); w.start();
  assert.deepEqual(w.ask(), []);
});

test('deleted and restored, also after another note was renamed onto its name', () => {
  const w = new World(); w.add('v/apple.md', APPLE, 2); const bank = w.add('v/bank.md', BANK, 1);
  const copy = w.notes.get('v/apple.md')!; w.notes.delete('v/apple.md'); w.start();
  w.move('v/bank.md', 'v/apple.md'); w.log('concept.moved', bank, { from: 'v/bank.md', to: 'v/apple.md', how: 'rename' });
  assert.equal(w.reviews('v/apple.md'), 1);
  w.notes.set('v/apple 1.md', copy); w.start();
  assert.deepEqual([w.reviews('v/apple 1.md'), w.reviews('v/apple.md')], [2, 1]);
});

test('a language switched off and on in Settings logs nothing and loses nothing', () => {
  const w = new World(); const both = { ...APPLE, el: ['το μήλο'] }; w.add('v/apple.md', both, 2);
  w.notes.set('v/apple.md', APPLE); assert.deepEqual(w.start(), []);
  w.notes.set('v/apple.md', both); assert.deepEqual(w.start(), []);
});

test('thousands of notes moved at once are matched quickly', () => {
  const w = new World(); const evs = w.evs;
  for (let i = 0; i < 4000; i++) { w.notes.set(`v/w${i}.md`, { de: [`Wort${i}`] }); evs.push({ v: 1, id: String(i).padStart(26, '0'), ts: '2026-12-01T08:00:00+00:00', dev: 'd', type: 'concept.seen', unit: { kind: 'concept', id: `C${i}` }, data: { path: `v/w${i}.md`, headwords: { de: [`Wort${i}`] } } } as SrsEvent); }
  const st = w.st, t = performance.now();
  const acts = identify(st, [...w.notes].map(([p, headwords]) => ({ path: p.replace('v/', 'w/'), headwords: { ...headwords, el: ['x'] } })), () => false);
  assert.equal(acts.filter((a) => a.kind === 'moved').length, 4000);
  assert.ok(performance.now() - t < 1500);
});

test('the fast fold of the new events equals the full one', () => {
  const w = new World(); const id = w.add('v/a.md', APPLE, 1); const n = w.evs.length;
  const st = replayLanguage(w.evs);
  w.log('concept.changed', id, { headwords: { el: ['το μήλο'] } }); w.log('concept.released', id, { path: 'v/a.md' }); w.log('concept.distinct', id, { from: ['x'] });
  w.log('sentence.saved', null, { card: 's:de:1', lang: 'de', text: 'Eins.' }); w.log('sentence.changed', null, { card: 's:de:1', text: 'Zwei.' });
  assert.ok(extendLanguage(st, w.evs.slice(n))); assert.deepEqual(st, w.st); assert.equal(st.sentences['s:de:1'].text, 'Zwei.');
});

// ---- saved sentences ----------------------------------------------------------------------------

const rec = (card: string, text: string) => ({ card, lang: 'de', text, source: 'mine', at: '2026-12-01T08:00:00+00:00' });
/** What becomes of the cards when their note, with `before` in it, reads `now`. */
const follow = (cards: ReturnType<typeof rec>[], before: string[], now: string[]) => { const { changed, gone } = followSentences(cards, lines(...now), followSentences(cards, lines(...before)).memory); return { changed, gone }; };
const lines = (...t: string[]) => parseSentenceNote(t.map((x) => sentenceLine(x, 'mine')).join('\n'));

test('a sentence edited in its note: the card follows; deleted: the card is gone, and back when the line is back', () => {
  const cards = [rec('a', 'Der Hund schläft in dem Garten.'), rec('b', 'Ich trinke Wasser.')];
  const was = ['Ich trinke Wasser.', 'Der Hund schläft in dem Garten.'];
  assert.deepEqual(follow(cards, was, ['Ich trinke Wasser.', 'Der Hund schläft im Garten.']), { changed: [{ card: 'a', text: 'Der Hund schläft im Garten.' }], gone: [] });
  assert.deepEqual(follow(cards, was, ['Ich trinke Wasser.']), { changed: [], gone: ['a'] });
  assert.deepEqual(follow(cards, ['Ich trinke Wasser.'], was), { changed: [], gone: [] });
});

test('a sentence replaced by an unrelated one is not the same card, and two near ones are not guessed', () => {
  assert.deepEqual(follow([rec('a', 'Der Hund schläft.')], ['Der Hund schläft.'], ['Morgen fahre ich nach Berlin.']), { changed: [], gone: ['a'] });
  const near = follow([rec('a', 'Der Hund schläft hier.')], ['Der Hund schläft hier.'], ['Der Hund schläft dort.', 'Der Hund schläft jetzt.']);
  assert.deepEqual(near, { changed: [], gone: ['a'] });
});

test('spacing and disarmed template marks do not count as an edit', () => {
  assert.deepEqual(follow([rec('a', 'Eins  <% zwei %>.')], ['Eins  <% zwei %>.'], ['Eins <% zwei %>.']), { changed: [], gone: [] });
});

test('the same sentence saved twice is one card, also after an edit; the old wording saved anew is another', () => {
  const w = new World();
  const one = sentenceCardFor(w.st, 'de', 'Eins.'); w.log('sentence.saved', null, { card: one.card, lang: 'de', text: 'Eins.' });
  assert.deepEqual(sentenceCardFor(w.st, 'de', ' Eins. '), { card: one.card, known: true });
  w.log('sentence.changed', null, { card: one.card, text: 'Eins und zwei.' });
  assert.deepEqual(sentenceCardFor(w.st, 'de', 'Eins und zwei.'), { card: one.card, known: true });
  const again = sentenceCardFor(w.st, 'de', 'Eins.');
  assert.equal(again.known, false); assert.notEqual(again.card, one.card);
});

test('a deleted word whose reviews came from Anki (older than its note) is not offered notes that stood beside it', () => {
  const w = new World(); const id = w.add('v/arrival.md', { de: ['die Ankunft'] }, 2); w.add('v/information.md', { de: ['die Auskunft'] }, 1);
  // Both notes logged by one scan, which takes seconds; the reviews are from before it.
  for (const e of w.evs) e.ts = e.type === 'concept.seen' ? `2026-12-01T08:00:${e.unit!.id === id ? '09' : '12'}+00:00` : '2024-05-01T08:00:00+00:00';
  w.notes.delete('v/arrival.md');
  assert.deepEqual(w.ask(), []);
  // One that turns up later is still asked about.
  w.notes.set('w/new.md', { de: ['die Ankünfte'] }); w.start(); w.evs[w.evs.length - 1].ts = '2026-12-05T08:00:00+00:00';
  assert.deepEqual(w.ask().map((q) => q.paths), [['w/new.md']]);
});

test('a language added later shows the note was still there: notes older than that are not offered for it', () => {
  const w = new World(); w.add('v/face.md', { el: ['το πρόσωπο'] }, 1); w.add('v/court.md', { de: ['das Gericht'] });
  w.notes.set('v/face.md', { el: ['το πρόσωπο'], de: ['das Gesicht'] }); assert.deepEqual(w.start().map((a) => a.kind), ['changed']);
  w.notes.delete('v/face.md');
  assert.deepEqual(w.ask(), []);
});

test('two words spelled alike, there from the start: when one note is deleted, the other does not take its history, but is asked about', () => {
  const w = new World(); w.add('v/bank-money.md', BANK, 4); w.add('v/bank-seat.md', BANK);
  for (const e of w.evs) if (e.type === 'concept.seen') e.ts = '2026-12-01T08:00:00+00:00';
  w.notes.delete('v/bank-money.md');
  assert.deepEqual(w.start(), []); assert.equal(w.reviews('v/bank-seat.md'), 0);
  assert.deepEqual(w.ask().map((q) => q.paths), [['v/bank-seat.md']]);
  w.log('concept.distinct', w.ask()[0].id, { from: [w.st.paths['v/bank-seat.md']] }); assert.deepEqual(w.ask(), []);
  w.notes.set('w/bank-money.md', BANK); w.start(); assert.equal(w.reviews('w/bank-money.md'), 4);
});

test('another word under an old name, then its folder is moved before you answer: still asked, by the file name', () => {
  const w = new World(); const id = w.add('v/floor.md', { de: ['das Stockwerk'] }, 3);
  w.notes.set('v/floor.md', { de: ['die Eisenbahn'] }); w.start(); assert.deepEqual(w.ask().map((q) => q.kind), ['replaced']);
  w.move('v/floor.md', 'w/floor.md'); w.start();
  assert.deepEqual(w.ask().map((q) => [q.kind, q.id, q.paths]), [['moved', id, ['w/floor.md']]]);
});

test('a German note folded by hand into the Greek note of the same thing: its history follows, nothing is asked', () => {
  const w = new World(); w.add('v/to-advise.md', { el: ['συμβουλεύω'] }); w.add('v/advise.md', { de: ['beraten'] }, 4);
  w.notes.set('v/to-advise.md', { el: ['συμβουλεύω'], de: ['beraten'] }); w.notes.delete('v/advise.md'); w.start();
  assert.equal(w.reviews('v/to-advise.md'), 4); assert.deepEqual(w.ask(), []);
});

test('the same, the German added first and the other note deleted later', () => {
  const w = new World(); w.add('v/to-advise.md', { el: ['συμβουλεύω'] }); w.add('v/advise.md', { de: ['beraten'] }, 4);
  w.notes.set('v/to-advise.md', { el: ['συμβουλεύω'], de: ['beraten'] }); w.start(); assert.deepEqual(w.ask(), []);
  w.notes.delete('v/advise.md'); w.start();
  assert.equal(w.reviews('v/to-advise.md'), 4, 'the German came after the other note was last heard of');
});
