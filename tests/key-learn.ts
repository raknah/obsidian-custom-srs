// Learn on a small vault, in the state that some keys lead to; for tests/keys-*.test.ts.
import { adapter, doc, page, type El } from './adapter.ts';
import { noteVault } from './note-vault.ts';
import { at, eventOf, seen, wait, type Stage } from './key-check.ts';

const { VocabView } = adapter<{ VocabView: new (...a: unknown[]) => any }>('src/obsidian/vocab-view.ts');
const EL = { code: 'el', name: 'Greek', dir: 'ltr', now: true };
const COURSE = { lang: 'el', marks: false, doubled: true, sounds: [], numbers: [], latin: [], items: [
  { id: '1', text: 'Πίνω νερό.', english: 'I drink water.', adds: { word: 'νερό' }, words: ['πίνω', 'νερό'], audio: '1.m4a' },
  { id: '2', text: 'Δεν πίνω κρασί.', english: "I don't drink wine.", adds: { word: 'κρασί' }, words: [null, 'πίνω', 'κρασί'], audio: '2.m4a' }],
lexicon: { 'πίνω': { head: 'πίνω', english: 'to drink', pos: 'verb' }, 'νερό': { head: 'το νερό', english: 'water', pos: 'noun' }, 'κρασί': { head: 'το κρασί', english: 'wine', pos: 'noun' } } };
const hears = (calls: unknown[]) => (url: string) => { calls.push(url); return { playbackRate: 1, onended: null, play: async () => {}, pause() {} }; };

/** Learn on a vault, `before` pressed. The voice is your, in the middle of what it can be. */
export async function learn(o: { files?: Record<string, string>; vocab?: any; mode?: string; events?: (w: any) => Promise<void>; before?: (string | ((v: any, el: El) => unknown))[]; then?: any }): Promise<Stage & { v: any; el: El }> {
  doc.activeElement = null;
  const w = noteVault({ 'l/greek-course.json': JSON.stringify(COURSE), ...o.files }), calls: unknown[] = [];
  w.p.data.vocab = { languages: [EL], courseFile: 'l/{language}-course.json', conceptFolder: 'v', newSentences: 1, seenFirst: 1, voiceTimes: 3, voiceSpeed: 1, ...o.vocab };
  await w.look(); await o.events?.(w); (w.lc as any).cache = null;
  Object.assign(w.lc, { resourceUrl: (f: string) => f });
  const el = page();
  Object.assign(w.p, { flagName: () => '', refreshPanel() {}, bottomBar: { update() {} }, heldBack: () => ({ words: 0, canvases: 0, facts: 0 }), openNoteAt: (p: string) => { calls.push(p); }, saveSettings: async () => {} });
  w.p.saveVocab = async (x: any) => { Object.assign(w.p.data.vocab, x); };
  const v = new VocabView({ detach() { calls.push('closed'); } }, w.p);
  Object.assign(v, { contentEl: el, retitle() {}, addMedia: () => { calls.push('pictures'); } });
  v.voice.h.make = hears(calls);
  v.begin(o.mode ?? 'review', undefined, o.then ? { then: o.then } : {}); await wait();
  const press = async (k: string) => { v.onKey(eventOf(k, at(el))); };
  for (const b of o.before ?? []) { if (typeof b === 'string') await press(b); else await b(v, el); for (let i = 0; i < 6; i++) await wait(1); }
  return { v, el, press, keys: () => v.keys(), sees: () => JSON.stringify([seen(el), calls, w.events.length, w.p.data, v.i, v.mode, v.revealed, v.queue?.length]) };
}

