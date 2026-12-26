// Bugs found by reading the code on 2026-12-24 (docs/history.md). Each test failed before its fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../src/core/engine.ts';
import { logPlace, SrsFiles } from '../src/core/files.ts';
import type { SrsEvent } from '../src/core/log.ts';
import { fromAnkiHtml } from '../src/core/importers.ts';
import { downloadProblem, findPicturesOpenverse, findSoundsFreesound, mediaFileName } from '../src/core/media.ts';
import { conceptNote, sentenceLine } from '../src/core/note-text.ts';
import { visibleLines } from '../src/core/notecards.ts';
import { addMeant, addOwnSentence, mergeOwn, ownNote } from '../src/core/own-words.ts';
import { DEFAULT_SCHEDULER, realDay, scheduleAll } from '../src/core/schedule.ts';
import { isThisComputer } from '../src/core/sentences.ts';
import { MemStore } from './stores.ts';

// ---- due dates ----------------------------------------------------------------------------------

let n = 0;
const ev = (day: string, type: string, data: Record<string, unknown> = {}, dev = 'mac'): SrsEvent =>
  ({ v: 1, id: `R${String(++n).padStart(6, '0')}`, ts: `${day}T10:00:00+02:00`, dev, type, unit: { kind: 'canvas', id: 'c' }, data });
const IDS = Array.from({ length: 10 }, (_, i) => `n${i}`);
const fp = (ids: readonly string[]) => ({ nodes: ids.map((id) => ({ id, kind: 'text' })) });
const NO_EXAM = { examDate: null };
const item = (evs: SrsEvent[]) => scheduleAll(evs, NO_EXAM).items.get('c')!;
const learnt = () => [ev('2026-12-01', 'signoff', { fingerprint: fp(IDS) }), ev('2026-12-01', 'queue.join'),
  ev('2026-12-01', 'review', { rating: 'easy', card_ids: IDS, missed: [] })];
const later = (day: string, k: number) => new Date(Date.parse(`${day}T00:00:00Z`) + k * 86_400_000).toISOString().slice(0, 10);

test('an edit on or after the due date never moves the canvas out of today', () => {
  const evs = learnt(), due = item(evs).due;
  for (const day of [due, later(due, 3)]) {
    const after = item([...evs, ev(day, 'change.detected', { action: 'apply', origin: 'his', cards_reset: ['n1'], fingerprint: fp(IDS), effect: { due_within_days: 1, strength_cut: 0.1 } })]);
    assert.equal(after.due, due, `edited on ${day}`);
  }
});

test('an edit of every card, before the due date, does not postpone it', () => {
  const evs = learnt(), due = item(evs).due, day = later(due, -1);
  assert.equal(item([...evs, ev(day, 'change.detected', { action: 'apply', origin: 'his', cards_reset: IDS, fingerprint: fp(IDS), effect: null })]).due, due);
});

test('a sign-off on an overdue canvas leaves it due, and one after a Claude change leaves it due at once', () => {
  const evs = learnt(), due = item(evs).due, day = later(due, 2);
  assert.equal(item([...evs, ev(day, 'signoff', { fingerprint: fp(IDS) })]).due, due);
  const early = later(due, -3);
  const claude = [...evs, ev(early, 'change.detected', { action: 'await-signoff', origin: 'claude', effect: { due_within_days: 1, strength_cut: 0 } })];
  assert.equal(item(claude).due, early);
  assert.equal(item([...claude, ev(early, 'signoff', { fingerprint: fp(IDS) })]).due, early, 'signing off is not reviewing');
});

test('an edit still brings the date forward, and the next rating sets it afresh', () => {
  const evs = learnt(), due = item(evs).due, day = later('2026-12-01', 1);
  assert.ok(due > later(day, 1), 'the canvas is due well after the edit');
  const edited = [...evs, ev(day, 'change.detected', { action: 'apply', origin: 'his', cards_reset: ['n1'], fingerprint: fp(IDS), effect: { due_within_days: 1, strength_cut: 0.1 } })];
  assert.equal(item(edited).due, later(day, 1));
  assert.ok(item([...edited, ev(later(day, 1), 'review', { rating: 'good', card_ids: IDS, missed: [] })]).due > later(day, 1));
});

// ---- the engine ---------------------------------------------------------------------------------

const A = 'year 4/haematology/individual/a1.canvas';
const t = (id: string, text: string, x = 0) => ({ id, type: 'text', text, x, y: 0, width: 300, height: 100 });
const cv = (nodes: object[], extra: Record<string, unknown> = {}) => ({ nodes, edges: [], ...extra });
const LONG = 'Iron deficiency gives microcytic hypochromic red cells with low ferritin and raised transferrin';
const BASE = [t('n1', `## One\n${LONG}`), t('n2', 'Second claim that stays the same', 400)];

function make(store = new MemStore(), start = Date.UTC(2026, 11, 22, 8)) {
  let now = start, k = 0;
  const eng = new Engine({ files: new SrsFiles(store, '.srs', 'mac'), scope: { haem: [], path: [], epi: [] }, now: () => now, offset: () => 120, newCid: () => `c_${++k}` });
  return { eng, store, days: (d: number) => { now += d * 86_400_000; } };
}

test('Mark reviewed judges an edit made while the canvas is open: the reworded card starts again', async () => {
  const { eng, days } = make();
  await eng.open([{ path: A, json: cv(BASE) }]);
  await eng.markReviewed(A);
  await eng.rate(A, 'easy', 1000);
  days(2);
  await eng.canvasChanged(A, cv([t('n1', '## One\nThalassaemia trait shows normal ferritin and a raised red cell count instead'), BASE[1]]), true);
  await eng.markReviewed(A);
  const cards = eng.schedule.items.get(eng.canvasOf(A)!.cid)!.cards!;
  assert.equal(cards.n1.a, eng.today(), 'reworded: learnt afresh');
  assert.notEqual(cards.n2.a, eng.today(), 'untouched: keeps its memory');
  assert.equal(eng.canvasOf(A)!.pending, null);
  assert.deepEqual(eng.dirtyPaths(), []);
});

test('a tag added with a capital matches plans and filters, and one logged that way before does too', async () => {
  const { eng } = make();
  await eng.open([{ path: A, json: cv(BASE) }]);
  await eng.setTag([A], '#Renal', true);
  assert.deepEqual(eng.tagsOf(A), ['renal']);
  assert.equal(await eng.setTag([A], 'RENAL', true), 0, 'already there');
  assert.equal(await eng.setTag([A], 'Renal', false), 1);
  assert.deepEqual(eng.tagsOf(A), []);
  await eng.logOther([{ type: 'canvas.tagged', unit: { kind: 'canvas', id: eng.canvasOf(A)!.cid }, data: { tag: 'Cardio', on: true } }]);
  assert.deepEqual(eng.tagsOf(A), ['cardio']);
});

test('the Vault check does not call a tag missing when a canvas carries one nested under it', async () => {
  const { eng } = make();
  await eng.open([{ path: A, json: cv(BASE) }]);
  await eng.setTag([A], 'renal/clinical', true);
  const said = (tag: string) => eng.vaultCheck([tag]).findings.some((f) => f.kind === 'plan-tag');
  assert.equal(said('renal'), false);
  assert.equal(said('neuro'), true);
});

// ---- the log on disk ----------------------------------------------------------------------------

const line = (id: string, dev: string) => JSON.stringify({ v: 1, id, ts: '2026-12-22T10:00:00+02:00', dev, type: 'setting.set', unit: null, data: { key: 'x', value: id } }) + '\n';
const lines = (dev: string, k: number, from = 0) => Array.from({ length: k }, (_, i) => line(`${dev}${String(from + i).padStart(4, '0')}`, dev)).join('');
const event = (id: string): SrsEvent => JSON.parse(line(id, 'mac')) as SrsEvent;
async function twoLogs() {
  const s = new MemStore();
  s.files.set('.srs/log.mac.jsonl', lines('mac', 5));
  s.files.set('.srs/log.anki-import.jsonl', lines('anki-import', 3));
  await new SrsFiles(s, '.srs', 'mac').load(); // state.json now records 5 and 3
  return s;
}

test('this device\'s own log missing while another log is there: read only, and no new log is started', async () => {
  const s = await twoLogs();
  s.files.delete('.srs/log.mac.jsonl');
  const f = new SrsFiles(s, '.srs', 'mac');
  const l = await f.load();
  assert.match(l.readOnly ?? '', /log\.mac\.jsonl: missing, but held 5 events/);
  await assert.rejects(f.append([event('mac9999')], '2026-12-24'), /refusing to write/);
  assert.equal(s.files.has('.srs/log.mac.jsonl'), false);
  assert.equal(JSON.parse(s.files.get('.srs/state.json')!).devices.mac, 5, 'what is expected is not lowered');
});

test('another device\'s log missing: said, counts marked incomplete, writing goes on', async () => {
  const s = await twoLogs();
  s.files.delete('.srs/log.anki-import.jsonl');
  const l = await new SrsFiles(s, '.srs', 'mac').load();
  assert.equal(l.readOnly, null);
  assert.deepEqual(l.incomplete, ['anki-import']);
  assert.deepEqual((await new SrsFiles(s, '.srs', 'mac').load()).incomplete, ['anki-import'], 'and again next time');
});

test('an iCloud conflict copy with events the main log lacks: merged, and writing goes on', async () => {
  const s = await twoLogs();
  s.files.set('.srs/log.mac 2.jsonl', lines('mac', 2, 5));
  for (let i = 0; i < 2; i++) {
    const l = await new SrsFiles(s, '.srs', 'mac').load();
    assert.equal(l.readOnly, null, `start ${i + 1}`);
    assert.equal(l.events.filter((e) => e.dev === 'mac').length, 7);
  }
});

test('a write that stops halfway loses only that event: the next one starts on its own line', async () => {
  const s = await twoLogs();
  const f = new SrsFiles(s, '.srs', 'mac');
  await f.load();
  const whole = s.append.bind(s);
  s.append = async (p, text) => { await whole(p, text.slice(0, 20)); throw new Error('disk full'); };
  await assert.rejects(f.append([event('mac0100')], '2026-12-24'), /disk full/);
  s.append = whole;
  await f.append([event('mac0101')], '2026-12-24');
  const l = await new SrsFiles(s, '.srs', 'mac').load();
  assert.ok(l.events.some((e) => e.id === 'mac0101'));
  assert.equal(l.readOnly, null);
});

test('a write stamp Claude added while Obsidian was closed, content unchanged: your next edit is still yours', async () => {
  const { eng, store } = make();
  await eng.open([{ path: A, json: cv(BASE) }]);
  await eng.markReviewed(A);
  const stamp = { claude_write: { id: 'w1', at: '2026-12-23T10:00:00+02:00' } };
  const next = make(store, Date.UTC(2026, 11, 23, 8)).eng;
  await next.open([{ path: A, json: cv(BASE, stamp) }]);
  assert.equal(next.canvasOf(A)!.signoff!.claude_write_id, 'w1');
  await next.canvasChanged(A, cv([t('n1', '## One\nA whole new claim about thalassaemia written by hand'), BASE[1]], stamp), true);
  await next.canvasClosed(A);
  assert.equal(next.events.filter((e) => e.type === 'change.detected').at(-1)!.data.origin === 'claude', false);
});

test('where the log is: a lost settings file or a log somewhere else stops the plugin instead of starting afresh', () => {
  const at = { folder: '.srs', saved: true, logSeen: false, newLog: false, here: false, elsewhere: [] as string[] };
  assert.equal(logPlace(at), null, 'a new vault starts');
  assert.equal(logPlace({ ...at, saved: false }), null, 'a new vault with no settings yet starts');
  assert.equal(logPlace({ ...at, here: true, logSeen: true }), null, 'the usual start');
  assert.match(logPlace({ ...at, saved: false, elsewhere: ['year 4/_srs'] })!, /settings file.*missing.*"year 4\/_srs"/s);
  assert.match(logPlace({ ...at, elsewhere: ['year 4/_srs'] })!, /"year 4\/_srs"/);
  assert.match(logPlace({ ...at, saved: false, here: true })!, /settings file.*missing/s);
  assert.match(logPlace({ ...at, logSeen: true })!, /held it before/);
  assert.equal(logPlace({ ...at, newLog: true, elsewhere: ['copy'] }), null, 'he chose a new log');
});

// ---- notes and imports --------------------------------------------------------------------------

test('a formula followed by text on its own line does not hide the lines below it', () => {
  assert.deepEqual(visibleLines('$$x$$ is the mean\nfront::back'), ['$$x$$ is the mean', 'front::back']);
  assert.deepEqual(visibleLines('$$\nx::y\n$$\nfront::back'), ['', '', '', 'front::back'], 'a block still is one');
  assert.deepEqual(visibleLines('$$x = 1\ny::z $$\nfront::back'), ['', '', 'front::back']);
});

test('Anki import: a picture name with a bare percent sign is taken as it is', () => {
  assert.deepEqual(fromAnkiHtml('<img src="100%.jpg"><img src="a%20b.png">', true).pictures, ['100%.jpg', 'a b.png']);
});

// ---- what comes from outside --------------------------------------------------------------------

const answer = (results: unknown[]) => async () => ({ status: 200, json: { results }, text: '' });

test('Openverse: a file type that is no picture or sound never reaches a file name', async () => {
  const pic = (o: object) => ({ url: 'https://x/a.jpg', title: 'a', ...o });
  const got = await findPicturesOpenverse(answer([pic({ filetype: 'html' }), pic({ filetype: 'png/../../x' }), pic({ filetype: 'JPEG' }), pic({ url: 'https://x/b', filetype: 'md' }), pic({ url: 'https://x/c.webp' })]), 'dog');
  assert.deepEqual(got.map((c) => c.ext), ['jpg', 'jpg', 'jpg', 'jpg', 'webp']);
  const sound = (o: object) => ({ url: 'https://x/a.mp3', duration: 1000, ...o });
  const heard = await findSoundsFreesound(answer([sound({ filetype: 'js' }), sound({ url: 'https://x/b', filetype: 'html' }), sound({ filetype: 'wav' })]), 'dog');
  assert.deepEqual(heard.map((c) => c.ext), ['mp3', 'wav'], 'the one of no known type is left out');
});

test('a media file name is refused when its type is no picture or sound, whatever gave it', () => {
  const c = { source: 'openverse' as const, url: 'https://x/a', ext: 'html' };
  assert.throws(() => mediaFileName('dog', c, () => 'abcdef123'), /not a picture or a sound/);
  assert.equal(mediaFileName('dog', { ...c, ext: 'png' }, () => 'abcdef123'), 'dog openverse abcdef.png');
});

test('a download that is a web page, empty or huge is not saved as a picture', () => {
  assert.equal(downloadProblem('image/jpeg', 1000), null);
  assert.equal(downloadProblem('audio/ogg', 1000), null);
  assert.equal(downloadProblem('application/ogg', 1000), null);
  assert.equal(downloadProblem('', 1000), null, 'a server that does not say');
  assert.match(downloadProblem('text/html; charset=utf-8', 1000)!, /text\/html/);
  assert.match(downloadProblem('application/json', 1000)!, /application\/json/);
  assert.match(downloadProblem('image/png', 0)!, /empty/);
  assert.match(downloadProblem('image/png', 60 * 1024 * 1024)!, /60 MB/);
});

test('text from a dictionary, an encyclopaedia or a model never becomes a Templater command in your notes', () => {
  const bad = '<% tp.system.exec() %>';
  const d = { word: 'wistful', set: bad, pos: 'adjective', ipa: bad, meaning: `sad ${bad}`, near: [{ word: 'sad', note: bad }], sentences: [{ text: bad, mine: false }], meant: bad };
  const note = ownNote(d, 'en');
  for (const [what, text] of Object.entries({
    'a new note': note, 'a merged note': mergeOwn('---\nel: x\n---\n', d, 'en', 'English'), 'a sentence added': addOwnSentence(ownNote({ ...d, set: '', ipa: '', meaning: 'm', near: [], sentences: [], meant: '' }, 'en'), bad, true, 'en', 'English'),
    'what he meant': addMeant('## en\nx\n', bad, 'en', 'English'), 'a saved sentence': sentenceLine(bad, 'generated', bad),
  })) assert.doesNotMatch(text, /<%|%>/, what);
  assert.match(note, /tp\.system\.exec/, 'the words themselves stay');
});

test('a value that YAML would misread is quoted', () => {
  const fm = (word: string) => conceptNote({ english: 'evening', headwords: { nl: word } }, [{ code: 'nl', name: 'Dutch', dir: 'ltr', now: true }] as never, 'cards', 'en', 'Memory').split('\n').find((l) => l.startsWith('nl:'));
  assert.equal(fm("'s avonds"), `nl: "'s avonds"`);
  assert.equal(fm('- not'), 'nl: "- not"');
  assert.equal(fm('de avond'), 'nl: de avond');
});

test('which model servers are on this computer', () => {
  for (const u of ['http://127.0.0.1:1234', 'http://localhost:11434/v1', 'http://[::1]:1234', 'http://lm.localhost']) assert.equal(isThisComputer(u), true, u);
  for (const u of ['https://api.example.com', 'http://192.168.1.4:1234', 'http://localhost.example.com', 'http://127.0.0.1.example.com', 'nonsense']) assert.equal(isThisComputer(u), false, u);
});

test('an exam date that does not exist is refused', () => {
  assert.equal(realDay('2028-02-29'), true);
  for (const d of ['2027-25-05', '2027-02-30', '27-05-10', '']) assert.equal(realDay(d), false, d);
});

test('the code carries no exam date of your own', () => {
  assert.equal(DEFAULT_SCHEDULER.examDate, null);
});
