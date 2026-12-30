// A canvas on review: the keys the reminder shows are the keys that work, in every state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, doc, notices, obsidian, page, type El } from './adapter.ts';
import { agree, at, eventOf, names, seen, type Stage } from './key-check.ts';

const { ReviewSession } = adapter<{ ReviewSession: new (...a: unknown[]) => any }>('src/obsidian/session.ts');

/** A canvas on review. What a rating does to the log is the engine's (tests/engine.test.ts); here only that the key arrives. */
async function canvas(mode: 'review' | 'learn', o: { at?: 'answer' | 'done'; rated?: boolean; changes?: boolean; hotkeys?: Record<string, any> } = {}): Promise<Stage & { s: any; host: El }> {
  doc.activeElement = null; notices.length = 0;
  const calls: unknown[] = [], host = page(), file = new obsidian.TFile('a.canvas'), view: any = new obsidian.FileView({}, null); view.containerEl = host; view.file = file;
  const leaf = { view, openFile: async () => {}, detach() { calls.push('tab closed'); } };
  const engine = new Proxy({ pathOf: (c: string) => `${c}.canvas`, whatChanged: () => null, canvasOf: () => ({ cid: 'a', path: 'a.canvas', flag: null }), settings: { scheduler: { learnAhead: 20, ratings: 4 } }, schedule: { items: new Map() }, forecast: () => [{ count: 0 }, { count: 0 }], learnQueue: () => ({ later: [] }), lastMissed: () => [], lastReview: () => ({ event: 'e' }) } as any, { get: (t, k) => t[k] ?? (() => ({})) });
  const plugin: any = { manifest: { id: 'canvas-srs' }, data: {}, engine, flagName: (f: string) => f, refreshPanel() {}, bottomBar: { update() {} }, notice: (t: string) => { calls.push(t); }, run: (f: () => Promise<unknown>) => { void f(); }, paintSubject() {}, sessionEnded: () => { calls.push('ended'); }, setFlag: (...x: unknown[]) => { calls.push(x); },
    app: { scope: {}, hotkeyManager: { getHotkeys: (id: string) => o.hotkeys?.[id] }, vault: { getAbstractFileByPath: () => file }, workspace: { activeLeaf: null, rightSplit: { collapsed: true }, getLeaf: () => leaf, iterateAllLeaves: (f: (l: unknown) => void) => f(leaf), setActiveLeaf() {} } } };
  const s = new ReviewSession(plugin, ['a', 'b'], 'x', mode);
  s.toggleFlag = (c: string) => { calls.push(['flag', c]); };
  for (const k of ['rate', 'markReviewed', 'skip']) { const real = s[k].bind(s); s[k] = (x: unknown) => { calls.push([k, x]); void real; }; }
  await s.start();
  if (o.rated) { s.rated.push({ event: 'e', cid: 'a', at: 0, rating: 'good', missed: [], pushed: false }); s.signed.push('a'); s.undo = () => { calls.push('undo'); }; }
  if (o.at === 'answer') s.reveal(); if (o.at === 'done') s.i = 2;
  if (o.changes) s.showChanges = true;
  s.render();
  return { s, host, keys: () => s.keys(), press: (k) => { s.onKey(eventOf(k, at(host))); }, sees: () => JSON.stringify([seen(host), calls, s.i, s.revealed, s.showChanges]) };
}
test('a canvas: before and after Show, and at its end', async () => {
  // Z with nothing rated says so; Enter shows as well as Space, though the bar names Space.
  await agree('before', () => canvas('review'), ['z', 'Enter', 'Shift+Enter']);
  await agree('after', () => canvas('review', { at: 'answer' }), ['z']);
  assert.ok(names(await agree('one was rated', () => canvas('review', { at: 'answer', rated: true }))).includes('Undo'));
  await agree('the end', () => canvas('review', { at: 'done' }));
});
test('a canvas that is read: signing off, going on, and its changes', async () => {
  await agree('reading', () => canvas('learn'));
  assert.ok(names(await agree('its changes', () => canvas('learn', { rated: true }))).includes('Undo'));
});
test('a canvas: the hotkeys you gave the commands stand beside the keys', async () => {
  const s = await canvas('review', { hotkeys: { 'canvas-srs:reveal': [{ modifiers: ['Mod'], key: 'J' }] } });
  assert.deepEqual(JSON.parse(JSON.stringify(s.keys()[0][0])), ['Show', ' ', 'Mod+J']);
});
