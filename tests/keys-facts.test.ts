// Facts: the keys the reminder shows are the keys that work, in every state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, doc, obsidian, type El } from './adapter.ts';
import { agree, at, eventOf, names, seen, wait, type Stage } from './key-check.ts';
import { noteVault } from './note-vault.ts';
import { DEFAULT_NOTECARDS } from '../src/core/notecards.ts';
import { factSettingsOf } from '../src/core/facts.ts';

type AnyClass = new (...a: unknown[]) => any;
const { FactNotes } = adapter<{ FactNotes: AnyClass }>('src/obsidian/facts.ts');
const { FactView } = adapter<{ FactView: AnyClass }>('src/obsidian/fact-view.ts');

async function facts(before: string[] = [], then = true): Promise<Stage & { f: any }> {
  doc.activeElement = null;
  const v = noteVault({ 'a.md': '# L\nWhat holds the lens? :: The fibres #flashcard\nWhat of near vision? :: Rounder #flashcard\n' }), p = v.p, calls: unknown[] = [];
  obsidian.MarkdownRenderer.render = async (_a: unknown, t: string, el: El) => { el.setText(t); };
  p.app.metadataCache.getFileCache = (f: { path: string }) => ({ tags: [...(v.disk.get(f.path) ?? '').matchAll(/#[\w/-]+/g)].map((m) => ({ tag: m[0] })) });
  Object.assign(p, { noteCardSettings: () => DEFAULT_NOTECARDS, factSettings: () => factSettingsOf(p.data.facts), factsNow: () => p.facts.todayWork(), factMinutes: (n: number) => n, refreshPanel() {}, bottomBar: { update() {} }, running: () => null, notice: (t: string) => { calls.push(t); }, flagName: (f: string) => f, openNoteAt: (path: string) => { calls.push(path); }, openFacts() {}, openSettings() {} });
  p.data.folder = '.srs';
  const fc = new FactNotes(p); fc.stillFor = 1e7; p.facts = fc; await fc.scanAll(); await fc.takeNow(fc.found(), []);
  const f = new FactView({ app: p.app, detach() { calls.push('closed'); } }, p);
  await f.onOpen(); f.begin(null, then ? { label: 'Continue with the canvases', detail: '', run: () => { calls.push('on'); } } : null);
  const press = async (k: string) => { f.onKey(eventOf(k, at(f.contentEl))); };
  for (const b of before) { await press(b); for (let i = 0; i < 6; i++) await wait(1); }
  fc.unload();
  return { f, press, keys: () => f.keys(), sees: () => JSON.stringify([seen(f.contentEl), calls, v.events.length, f.i, f.revealed, f.queue.length]) };
}
test('facts: the question, the answer, after one was answered, and the end', async () => {
  assert.ok(!names(await agree('question', () => facts())).includes('Undo'));
  await agree('answer', () => facts([' ']));
  assert.ok(names(await agree('the next one', () => facts([' ', '4']))).includes('Undo'));
  assert.ok(names(await agree('the end', () => facts([' ', '4', ' ', '4']))).includes('Continue with the canvases'));
});

