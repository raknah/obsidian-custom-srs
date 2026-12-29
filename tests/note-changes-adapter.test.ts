// Notes change, history does not: the Obsidian side (stubbed: tests/adapter.ts). Core rules: note-changes.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adapter, notices, page } from './adapter.ts';
import { noteVault as vault, plain, word } from './note-vault.ts';

const press = (el: any, label: string) => el.all().find((e: any) => e.tag === 'button' && e.attrs['data-k'] === label).onclick();

test('language added, then the note moved behind Obsidian: history follows', async () => {
  const w = vault({ 'v/apple.md': word('der Apfel') }); await w.look(); await w.study('v/apple.md', 2);
  w.disk.set('v/apple.md', word('der Apfel', 'el: το μήλο\n')); await w.lc.noteChanged(w.file('v/apple.md')); await w.lc.sync();
  assert.equal(w.events.at(-1).type, 'concept.changed');
  w.disk.set('w/apple.md', w.disk.get('v/apple.md')!); w.disk.delete('v/apple.md'); await w.look();
  assert.equal(w.reviews('w/apple.md'), 2);
  const n = w.events.length; await w.look(); assert.equal(w.events.length, n, 'nothing more is logged');
});

test('a slip in the properties of a note: its copy gets no history, and Vault check names the note', async () => {
  const w = vault({ 'v/apple.md': word('der Apfel') }); await w.look(); await w.study('v/apple.md', 2);
  w.disk.set('v/apple 1.md', word('der Apfel')); w.disk.set('v/apple.md', word('der Apfel').replace('cards: vocab', 'card: vocab')); await w.look();
  assert.equal(w.reviews('v/apple 1.md'), 0);
  assert.deepEqual(plain(w.lc.check()), { questions: [], unreadable: ['v/apple.md'], copies: [] });
  w.disk.set('v/apple.md', word('der Apfel')); await w.look();
  assert.equal(w.reviews('v/apple.md'), 2); assert.deepEqual(plain(w.lc.check().unreadable), []);
});

test('another word under an old name: kept out of Learn until you say, on the Vault check page; both answers', async () => {
  const { vaultPage } = adapter<{ vaultPage: (v: unknown, el: unknown) => void }>('src/obsidian/page-canvases.ts');
  for (const same of [true, false]) {
    const w = vault({ 'v/bank.md': word('der Apfel') }); await w.look(); await w.study('v/bank.md', 2);
    assert.equal(w.lc.known().length, 1);
    notices.length = 0; w.disk.set('v/bank.md', word('die Bank')); await w.look(); await new Promise((r) => setTimeout(r, 5));
    assert.equal(w.lc.known().length, 0, 'not shown under the wrong history'); assert.match(notices.join(), /Vault check/);
    const draw = () => { const el = page(); vaultPage({ plugin: w.p, head() {}, openPath() {}, openGroups: new Set(), render() {} }, el); return el; };
    press(draw(), same ? 'Same word' : 'Different word'); await w.p.last;
    assert.equal(w.reviews('v/bank.md'), same ? 2 : 0); assert.equal(w.lc.known().length, 1);
    assert.ok(draw().all().some((e) => e.text === 'Nothing to look at.'));
    await w.look(); assert.equal(w.lc.check().questions.length, 0);
  }
});

test('moved and corrected at once: the link on the Vault check page brings the history; None of these is remembered', async () => {
  const { vaultPage } = adapter<{ vaultPage: (v: unknown, el: unknown) => void }>('src/obsidian/page-canvases.ts');
  for (const yes of [true, false]) {
    const w = vault({ 'v/apple.md': word('das Apfel') }); await w.look(); await w.study('v/apple.md', 2);
    w.disk.delete('v/apple.md'); w.disk.set('w/fruit.md', word('der Apfel')); await w.look();
    const el = page(); vaultPage({ plugin: w.p, head() {}, openPath() {}, openGroups: new Set(), render() {} }, el);
    if (yes) el.all().find((e) => /^Same word: /.test(e.attrs['aria-label'] ?? ''))!.onclick(); else press(el, 'None of these');
    await w.p.last;
    assert.equal(w.reviews('w/fruit.md'), yes ? 2 : 0); await w.look(); assert.equal(w.lc.check().questions.length, 0);
  }
});

test('read only: nothing is logged and nothing is asked', async () => {
  const w = vault({ 'v/apple.md': word('der Apfel') }, 'syncing'); await w.look();
  assert.equal(w.events.length, 0); assert.deepEqual(plain(w.lc.check().questions), []);
});

test('a saved sentence follows its line: edited, deleted, put back, saved again', async () => {
  const w = vault({}); const de = { code: 'de', name: 'German', dir: 'ltr', now: true }; await w.look();
  await w.lc.saveSentence(de, 'Der Hund schläft in dem Garten.', 'mine'); await w.lc.saveSentence(de, 'Ich trinke Wasser.', 'mine');
  const texts = () => Object.values(w.lc.state().sentences).map((s: any) => s.text);
  const edit = async (g: (t: string) => string) => { w.disk.set('l/german.md', g(w.disk.get('l/german.md')!)); await w.lc.noteChanged(w.file('l/german.md')); await w.lc.sync(); };
  await edit((t) => t.replace('in dem Garten', 'im Garten'));
  assert.deepEqual(texts(), ['Der Hund schläft im Garten.', 'Ich trinke Wasser.']);
  const whole = w.disk.get('l/german.md')!;
  await edit((t) => t.split('\n').filter((l) => !l.includes('Wasser')).join('\n'));
  assert.deepEqual(texts(), ['Der Hund schläft im Garten.']);
  assert.equal(w.lc.todayWork().queue.filter((q: any) => q.kind === 'sentence').length, 1);
  await edit(() => whole); assert.equal(texts().length, 2);
  await edit((t) => t.split('\n').filter((l) => !l.includes('Wasser')).join('\n'));
  assert.equal(await w.lc.saveSentence(de, 'Ich trinke Wasser.', 'mine'), true, 'saved again: the same card is back');
  await w.lc.noteChanged(w.file('l/german.md')); await w.lc.sync();
  assert.equal(texts().length, 2); assert.equal(w.events.filter((e) => e.type === 'sentence.saved').length, 2);
  assert.equal(await w.lc.saveSentence(de, 'Der Hund schläft im Garten.', 'mine'), false);
});

test('a sentence note that is missing or reads empty takes no card away', async () => {
  const w = vault({}); const de = { code: 'de', name: 'German', dir: 'ltr', now: true }; await w.look(); await w.lc.saveSentence(de, 'Eins zwei drei.', 'mine');
  w.disk.set('l/german.md', ''); await w.look(); assert.equal(Object.keys(w.lc.state().sentences).length, 1);
  w.disk.delete('l/german.md'); w.lc.deleted('l/german.md'); await w.look(); assert.equal(Object.keys(w.lc.state().sentences).length, 1);
});

test('a folder moved outside arrives in waves: a copy does not take the history before the moved note is noticed', async () => {
  const w = vault({ 'v/history.md': word('die Geschichte') }); w.lc.mergeAfter = 60; await w.look(); await w.study('v/history.md', 3);
  w.disk.set('w/copy.md', word('die Geschichte')); await w.look();
  w.disk.delete('v/history.md'); w.lc.deleted('v/history.md'); await w.lc.sync();
  assert.equal(w.reviews('w/copy.md'), 0, 'not yet');
  w.disk.set('w/history.md', word('die Geschichte')); await w.lc.noteChanged(w.file('w/history.md')); await w.lc.sync();
  assert.deepEqual([w.reviews('w/history.md'), w.reviews('w/copy.md')], [3, 0]);
});

test('the original of a copy is deleted: once the vault has been still for a while, the copy is the word', async () => {
  const w = vault({ 'v/history.md': word('die Geschichte') }); w.lc.mergeAfter = 60; await w.look(); await w.study('v/history.md', 3);
  w.disk.set('w/copy.md', word('die Geschichte')); await w.look();
  w.disk.delete('v/history.md'); w.lc.deleted('v/history.md'); await w.lc.sync(); assert.equal(w.reviews('w/copy.md'), 0);
  await new Promise((r) => setTimeout(r, 200)); assert.equal(w.reviews('w/copy.md'), 3);
});
