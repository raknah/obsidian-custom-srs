/**
 * Language cards in Obsidian: finds concept notes, gives them identities in the log,
 * logs meetings, reviews and reveals, and writes to a note only when you press a button that says so.
 * All state is folded from the log (language.ts); this class only caches what it read from the vault.
 */
import { Notice, Platform, TFile, TFolder, getFrontMatterInfo, normalizePath, parseYaml, requestUrl, type App } from 'obsidian';
import type CanvasSrsPlugin from './main.ts';
import { paramsOf,
  bareWord, bareWords, browseLanguage, extraFor, formsOf, freshEach, freshWords, showingsFor, type CourseSources, type Extra,
  extendLanguage, followSentences, identify, languageToday, plainSentence, questionsAbout, replayLanguage, scheduleCard, sentenceCardFor, type ScheduleMemo, type SeenConcept, type SentenceMemory, type WordQuestion, type Grade, type KnownConcept, type LanguageState, type LanguageToday, type LimitSince, type QueueCard,
} from '../core/language.ts';
import { planSwaps } from '../core/sentence-swaps.ts';
import { courseCard, parseCourse, passedOver, type Course, type CourseItem, type CourseWord } from '../core/course.ts';
import { toMake, type ToMake } from '../core/make-sentence.ts';
import { arrange, stepsLeft, type Step } from '../core/sentence-steps.ts';
import { asideOf, asksFirst, gapOwn, glossWithout, parseConcept, studied, words, type Concept, type Language, type Missing, type VocabSettings } from '../core/vocab.ts';
import { chat, listModels, quick, type Http } from '../core/sentences.ts';
import { BASIC_MODE, basicFormsOf, forBrowser, parseBasicWords, withoutBasic, type BasicWords } from '../core/basic-words.ts';
import { sha1Hex } from '../core/sha1.ts';
import { addMeant, addOwnSentence, mergeOwn, ownNote, ownProgress, parseWordList, replaceOwnSentence, wordKey, wordsUsed, type FindWord, type ListEntry, type OwnDraft, type OwnSource } from '../core/own-words.ts';
import { plainEnglish } from '../core/new-word.ts';
import { addEnglish, conceptFileName, conceptNote, headwordValue, mergeIntoNote, type ConceptDraft, parseSentenceNote, sentenceLine, sentenceNotePath } from '../core/note-text.ts';
import type { SrsEvent } from '../core/log.ts';

const DEEPL_KEY = 'csrs-deepl-key';

/** Obsidian's requestUrl as the core's Http (no CORS limits; failures come back as a status, not a throw). */
export const obsidianHttp: Http = async (r) => {
  const res = await requestUrl({ url: r.url, method: r.method, headers: r.headers, body: r.body, throw: false });
  let json: unknown = null;
  try { json = res.json; } catch { /* not JSON */ }
  return { status: res.status, json, text: (() => { try { return res.text; } catch { return ''; } })() };
};

/** Requests have no timeout of their own: a model that hangs must not leave you waiting for ever. */
export const within = <T>(p: Promise<T>, s: number): Promise<T> => {
  let timer = 0;
  const late = new Promise<T>((_, no) => { timer = window.setTimeout(() => no(new Error(`no answer in ${s} s`)), s * 1000); });
  return Promise.race([p, late]).finally(() => window.clearTimeout(timer));
};

/** Can a model answer on this device at all? On a phone an address like 127.0.0.1 is the phone itself, which has none. */
export const modelHere = (endpoint: string): boolean => !Platform.isMobile || !/^\s*(https?:\/\/)?(localhost|127\.|0\.0\.0\.0|\[?::1)/iu.test(endpoint);

/** The model for words: your choice, else the first the server lists that is not made for translating. '' when none answers. */
export async function wordModel(llm: { endpoint: string; model: string; wordModel: string }): Promise<string> {
  if (llm.wordModel || llm.model) return llm.wordModel || llm.model;
  const all = await within(listModels(obsidianHttp, llm.endpoint), 3).catch(() => []);
  return all.find((m) => !/translat/i.test(m)) ?? all[0] ?? '';
}

/** This device's local storage: never synced, so it says what this device has seen. */
const SENTENCES_SEEN = 'canvas-srs-sentences-seen';

/** The Obsidian side of language cards: reads the notes, follows their changes, and answers the views. The rules are in core/language.ts. */
export class LanguageCards {
  private readonly plugin: CanvasSrsPlugin;
  private readonly app: App;
  /** Concept notes found, by path. */
  private concepts = new Map<string, { concept: Concept; cards: KnownConcept['cards']; missing?: Missing[] }>();
  /** The fold of the log's language events, extended as events are appended (full replay after an undo or a merge). */
  private cache: { n: number; lastId: string; st: LanguageState } | null = null;
  readonly memo: ScheduleMemo = new Map();
  private syncing: Promise<void> | null = null;

  constructor(plugin: CanvasSrsPlugin) { this.plugin = plugin; this.app = plugin.app; }

  get settings(): VocabSettings { return this.plugin.vocabSettings(); }

  /** Basic words notes, by path: the words of your reference list, which make no cards. */
  private basic = new Map<string, BasicWords>();

  /** Every vocabulary note read so far. */
  allConcepts(): Concept[] { return [...this.concepts.values()].map((x) => x.concept); }
  /** Every language in Learn, the base language last if you study it. */
  get learning(): Language[] { return studied(this.settings).filter((l) => l.now && l.code); }
  /** Those with a translation to hide: sentence practice, pictures and new words with sound are for these. */
  get foreign(): Language[] { return this.learning.filter((l) => l.code !== this.settings.base.code); }
  isOwn(code: string): boolean { const s = this.settings; return s.study.on && code === s.base.code; }

  /** The DeepL key: kept in this device's local storage, never in data.json (which syncs with the vault). */
  get deeplKey(): string { return (this.app.loadLocalStorage(DEEPL_KEY) as string | null) ?? ''; }
  set deeplKey(k: string) { this.app.saveLocalStorage(DEEPL_KEY, k.trim() || null); }

  /** What the log says, with the saved sentences whose line you deleted left out: they come back with their line. */
  state(): LanguageState {
    const st = this.folded(), n = this.cache!.n;
    if (!this.lineless.size) return st;
    if (this.shown?.of !== st || this.shown.n !== n) this.shown = { of: st, n, st: { ...st, sentences: Object.fromEntries(Object.entries(st.sentences).filter(([card]) => !this.lineless.has(card))) } };
    return this.shown.st;
  }
  private shown: { of: LanguageState; n: number; st: LanguageState } | null = null;

  private folded(): LanguageState {
    const evs = this.plugin.engine?.events ?? [];
    const c = this.cache;
    const last = evs.length ? evs[evs.length - 1].id : '';
    if (c && c.n === evs.length && c.lastId === last) return c.st;
    // Appended in order after what was folded: extend. Otherwise (a merge from another device, an undo): fold again.
    if (c && c.n <= evs.length && (c.n === 0 || evs[c.n - 1]?.id === c.lastId) && extendLanguage(c.st, evs.slice(c.n))) {
      c.n = evs.length; c.lastId = last;
      return c.st;
    }
    this.cache = { n: evs.length, lastId: last, st: replayLanguage(evs) };
    return this.cache.st;
  }

  today(): string { return this.plugin.engine?.today() ?? new Date().toISOString().slice(0, 10); }
  nowIso(): string { return this.plugin.engine?.nowIso() ?? new Date().toISOString().slice(0, 19); }

  /** Concept notes with their identities. A note not yet given one is left out until `sync` has logged it. */
  known(): KnownConcept[] {
    const st = this.state();
    const out: KnownConcept[] = [];
    const basic = this.basicWords();
    const held = new Set(this.asked.questions.filter((q) => q.kind === 'replaced').map((q) => q.id)); // another word, perhaps: not under this history until you say
    for (const [path, c] of this.concepts) { const id = st.paths[path]; if (id && !held.has(id)) out.push(withoutBasic({ id, concept: c.concept, cards: c.cards }, basic)); }
    return out;
  }

  conceptAt(path: string): (KnownConcept & { path: string }) | null {
    const c = this.concepts.get(path);
    const id = this.state().paths[path];
    return c && id ? { id, path, concept: c.concept, cards: c.cards } : null;
  }

  conceptById(id: string): KnownConcept | null {
    const p = this.state().concepts[id]?.path;
    return p ? this.conceptAt(p) : null;
  }

  /** Every vocabulary note and saved sentence, for the browser. */
  browse(): ReturnType<typeof browseLanguage> {
    const st = this.state();
    const basic = this.basicWords();
    const known = [...this.concepts].map(([path, c]) => forBrowser({ id: st.paths[path] ?? '', concept: c.concept, cards: c.cards, missing: c.missing }, basic));
    const all = browseLanguage(st, known, this.settings, this.memo);
    return { ...all, sentences: all.sentences.map((x) => (x.source === 'course' ? { ...x, text: this.courseText(x.card)?.text ?? x.text } : x)) };
  }

  todayWork(): LanguageToday {
    return languageToday(this.state(), this.known(), this.settings, this.today(), this.memo, this.nowIso(), this.plugin.engine?.settings.scheduler.learnAhead ?? 20, this.ownSource(), this.since, this.courseSources(), this.extra);
  }
  private courseSources(): CourseSources {
    const basic = this.basicWords();
    return new Map([...this.courses].map(([code, c]) => [code, { course: c.course, basic: basic[code] ?? new Set<string>() }]));
  }

  // ---- basic words -------------------------------------------------------------------

  /** Every list note together. */
  basicWords(): BasicWords {
    const out: BasicWords = {};
    for (const b of this.basic.values()) for (const [code, set] of Object.entries(b)) for (const w of set) (out[code] ??= new Set()).add(w);
    return out;
  }
  basicPaths(): string[] { return [...this.basic.keys()].sort(); }
  /** Listed words and their forms: known, for practice sentences. */
  basicForms(code: string): Set<string> { return basicFormsOf([...this.concepts.values()].map((c) => ({ id: '', concept: c.concept, cards: c.cards })), this.basicWords(), code); }

  private isBasic(f: TFile): boolean {
    return String(this.app.metadataCache.getFileCache(f)?.frontmatter?.[this.plugin.noteCardSettings().property] ?? '').trim().toLowerCase() === BASIC_MODE;
  }
  private basicFiles(): TFile[] { return this.app.vault.getMarkdownFiles().filter((f) => this.isBasic(f)); }
  private async readBasic(f: TFile): Promise<void> {
    if (this.isBasic(f)) this.basic.set(f.path, parseBasicWords(await this.app.vault.cachedRead(f), this.settings.languages)); else this.basic.delete(f.path);
  }

  /** When you last pressed *Keep going*, for each of the two word limits. */
  get since(): LimitSince { const k = this.plugin.data.keepGoing; return { ...(typeof k?.own === 'string' ? { own: k.own } : {}), ...(typeof k?.others === 'string' ? { others: k.others } : {}) }; }

  /** What you asked for beyond today's recommended number; nothing once the day is over. */
  private get extra(): Extra { const m = this.plugin.data.more; return m?.day === this.today() ? m.by ?? {} : {}; }
  /** How many could still come beyond today's. */
  ahead(code: string, work = this.todayWork()): { sentences: number; words: number } { return work.ahead[code] ?? { sentences: 0, words: 0 }; }
  /** *10 more*: new sentences, new words or both, in one language, for today. No setting of your changes. */
  async more(code: string, what: 'sentences' | 'words' | 'both' = 'both'): Promise<void> {
    const now = this.todayWork().ahead[code], s = this.settings, was = this.extra;
    if (!now) return;
    const its = { ...was[code] };
    if (what !== 'words' && now.sentences) its.sentences = extraFor(now.sentencesToday, asideOf(s, code) ? 0 : s.newSentences);
    if (what !== 'sentences' && now.words) its.words = extraFor(now.wordsToday, s.newPerDay);
    this.plugin.data.more = { day: this.today(), by: { ...was, [code]: its } };
    await this.plugin.saveSettings();
    this.plugin.refresh();
  }

  /** Word and sentence ratings made today and still in force. */
  answeredToday(): number {
    const day = this.today();
    return Object.values(this.state().reviews).reduce((n, rs) => n + rs.filter((r) => r.day === day).length, 0);
  }

  /** Paths re-read by `noteChanged` during a full read; null when none is running. */
  private touched: Set<string> | null = null;

  private vocabFiles(): TFile[] {
    const prop = this.plugin.noteCardSettings().property;
    return this.app.vault.getMarkdownFiles().filter((f) => String(this.app.metadataCache.getFileCache(f)?.frontmatter?.[prop] ?? '').trim().toLowerCase() === 'vocab');
  }

  /**
   * Obsidian has finished indexing: if it knows vocabulary notes this has not read, read them all again. Notes
   * already refused once (no word in a language being learnt) do not count, or it would never end.
   */
  private checked = -1;
  checkComplete(): void {
    if (this.touched || this.settling !== null) return;
    if (this.basicFiles().length !== this.basic.size) { this.readAgainSoon(); return; }
    const n = this.vocabFiles().length;
    if (n === this.concepts.size || n === this.checked) return;
    this.checked = n;
    this.readAgainSoon();
  }

  /** The plugin was turned off or is reloading: nothing waiting here may write to the log any more, since the next copy of the plugin does. */
  private closed = false;
  unload(): void {
    this.closed = true;
    for (const t of [this.rereading, this.settling, this.merging]) if (t !== null) window.clearTimeout(t);
    this.rereading = this.settling = this.merging = null;
  }

  /** The language settings changed: read every note again, once you have stopped changing them. */
  private rereading: number | null = null;
  readAgainSoon(): void {
    if (this.closed) return;
    if (this.rereading !== null) window.clearTimeout(this.rereading);
    this.rereading = window.setTimeout(() => {
      this.rereading = null;
      void this.scanAll().then(() => this.plugin.refresh(), (e: Error) => { console.error('Custom SRS: vocabulary', e); new Notice(`Custom SRS: language cards not read: ${e.message}`, 8000); });
    }, 700);
  }

  /** Read every concept note (frontmatter first, so other notes are not read), then log identities. */
  async scanAll(): Promise<void> {
    const unread: string[] = [];
    /** One note that cannot be read (iCloud, a disk error) is left out and named: it must not stop all the others. */
    const attempt = async <T>(path: string, read: () => Promise<T>): Promise<T | null> => {
      try { return await read(); } catch (e) { console.error(`Custom SRS: ${path} not read`, e); unread.push(path); return null; }
    };
    const prop = this.plugin.noteCardSettings().property;
    const settings = this.settings;
    this.touched = new Set(); this.stirred = Date.now();
    const next = new Map<string, { concept: Concept; cards: KnownConcept['cards']; missing?: Missing[] }>();
    const files = this.vocabFiles();
    // Fifty at a time: thousands of notes read one by one is slow, all at once is hard on iCloud.
    for (let i = 0; i < files.length; i += 50) {
      const texts = await Promise.all(files.slice(i, i + 50).map(async (f) => ({ f, text: await attempt(f.path, () => this.app.vault.cachedRead(f)) })));
      for (const { f, text } of texts) {
        if (text === null) { const old = this.concepts.get(f.path); if (old) next.set(f.path, old); continue; }
        const r = parseConcept(f.path, text, this.app.metadataCache.getFileCache(f)?.frontmatter, settings, prop);
        if (r.concept) next.set(f.path, { concept: r.concept, cards: r.cards, missing: r.missing });
      }
    }
    // A note that changed while the others were read was read again by noteChanged: that reading is the newer.
    for (const p of this.touched ?? []) { const c = this.concepts.get(p); if (c) next.set(p, c); else next.delete(p); }
    this.touched = null;
    this.concepts = next;
    await this.readLists(attempt);
    this.sentenceLines.clear();
    for (const p of this.sentencePaths()) await attempt(p, () => this.readSentences(p));
    for (const l of settings.languages) await this.readCourse(l.code);
    this.basic.clear();
    for (const f of this.basicFiles()) await attempt(f.path, () => this.readBasic(f));
    this.tellUnread(unread);
    await this.sync();
  }

  /** Notes you were told could not be read: each is named once. */
  private toldUnread = new Set<string>();
  private tellUnread(paths: string[]): void {
    const fresh = paths.filter((p) => !this.toldUnread.has(p));
    this.toldUnread = new Set(paths);
    if (fresh.length) new Notice(`Custom SRS: ${fresh.length === 1 ? 'one language note' : `${fresh.length} language notes`} could not be read and will be tried again when it changes or Obsidian restarts: ${fresh.slice(0, 3).join(', ')}${fresh.length > 3 ? ', …' : ''}`, 15000);
  }

  /** One note changed (metadata cache): re-read it if it is, or was, a concept note. */
  async noteChanged(f: TFile): Promise<void> {
    this.touched?.add(f.path);
    const prop = this.plugin.noteCardSettings().property;
    const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
    if (this.sentencePaths().includes(f.path)) { await this.readSentences(f.path); this.settleSoon(); return; }
    if (this.isList(f) || this.lists.has(f.path)) { await this.readList(f); this.settleSoon(); return; }
    if (this.isBasic(f) || this.basic.has(f.path)) { await this.readBasic(f); this.settleSoon(); return; }
    const is = String(fm?.[prop] ?? '').trim().toLowerCase() === 'vocab';
    if (!is) { if (this.concepts.delete(f.path)) this.settleSoon(); return; }
    const r = parseConcept(f.path, await this.app.vault.cachedRead(f), fm, this.settings, prop);
    if (r.concept) this.concepts.set(f.path, { concept: r.concept, cards: r.cards, missing: r.missing });
    else this.concepts.delete(f.path);
    this.settleSoon();
  }

  /** Read a note again at once after the plugin wrote to its body, so the card on screen can show it without waiting. */
  async reread(path: string): Promise<void> {
    const f = this.app.vault.getAbstractFileByPath(path);
    if (!(f instanceof TFile)) return;
    // Obsidian drops a note's frontmatter from its cache for a moment after a write: wait for it.
    for (let i = 0; i < 40; i++) {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
      const r = fm ? parseConcept(path, await this.app.vault.read(f), fm, this.settings, this.plugin.noteCardSettings().property) : null;
      if (r?.concept) { this.concepts.set(path, { concept: r.concept, cards: r.cards, missing: r.missing }); return; }
      await new Promise((done) => window.setTimeout(done, 50));
    }
  }

  /** Log identities and redraw once after a burst of changes: an import or a sync brings thousands of notes at once. */
  private settling: number | null = null;
  /**
   * When a note last came, went or changed. A known note takes over the history of a word that is gone only after the
   * vault has been still this long (DEFAULT): a folder moved outside Obsidian arrives in waves, and the word's own note
   * may be in the next one.
   */
  private stirred = 0;
  mergeAfter = 10_000;
  private merging: number | null = null;
  settleSoon(): void {
    if (this.closed) return;
    this.stirred = Date.now();
    if (this.settling !== null) window.clearTimeout(this.settling);
    this.settling = window.setTimeout(() => {
      this.settling = null;
      void this.sync().then(() => this.plugin.refresh(), (e: Error) => { console.error('Custom SRS: vocabulary', e); this.plugin.refresh(); });
    }, 300);
  }

  /** A note was renamed in Obsidian: its concept keeps its id and history. */
  async renamed(oldPath: string, newPath: string): Promise<void> {
    await this.sentenceNoteRenamed(oldPath, newPath);
    const c = this.concepts.get(oldPath);
    // Already read under its new name: that reading is the newer.
    if (c) { this.concepts.delete(oldPath); if (!this.concepts.has(newPath)) this.concepts.set(newPath, { ...c, concept: { ...c.concept, path: newPath } }); }
    const l = this.lists.get(oldPath);
    if (l) { this.lists.delete(oldPath); this.lists.set(newPath, l); }
    const b = this.basic.get(oldPath);
    if (b) { this.basic.delete(oldPath); this.basic.set(newPath, b); }
    const id = this.state().paths[oldPath];
    if (id && this.plugin.engine && !this.plugin.engine.readOnly) await this.plugin.engine.logOther([{ type: 'concept.moved', unit: { kind: 'concept', id }, data: { from: oldPath, to: newPath, how: 'rename' } }]);
    if (c) this.settleSoon();
  }

  deleted(path: string): void { this.sentenceLines.delete(path); if (this.basic.delete(path)) this.settleSoon(); if (this.concepts.delete(path)) this.settleSoon(); if (this.lists.delete(path)) this.source = undefined; }

  /**
   * Log `concept.seen` for new notes, `concept.moved` for notes moved outside Obsidian, `concept.merged` to repair a
   * rename seen as a new note. One at a time; a request during a run runs again after it (none is dropped).
   * Waits a moment first, and checks each note on disk, so a file moved outside Obsidian is not seen in both places
   *.
   */
  private again = false;
  /** Milliseconds a move is given to arrive whole (tests set it to 0). */
  settleFor = 1200;
  async sync(): Promise<void> {
    if (this.syncing) { this.again = true; return this.syncing; }
    this.syncing = (async () => {
      do {
        this.again = false;
        await new Promise((r) => window.setTimeout(r, this.settleFor));
        const eng = this.plugin.engine;
        if (this.closed || !eng || eng.readOnly) return;
        await this.writeWaiting();
        await this.followSentenceNotes();
        this.leaveCopies();
        // Every note known by its words and none gone: nothing can need logging, so no file is touched (the usual case).
        const st = this.folded();
        const asRead = ([p, c]: [string, { concept: Concept }]) => { const r = st.concepts[st.paths[p]]; return !!r && Object.entries(c.concept.headwords).every(([k, l]) => JSON.stringify(r.headwords[k]) === JSON.stringify(l)); };
        if ([...this.concepts].every(asRead) && Object.values(st.concepts).every((c) => c.path && this.concepts.has(c.path))) { this.asked = { questions: [], unreadable: [] }; continue; }
        const found: SeenConcept[] = [];
        const all = [...this.concepts.values()];
        for (let i = 0; i < all.length; i += 100) {
          const part = all.slice(i, i + 100);
          const there = await Promise.all(part.map((c) => this.app.vault.adapter.exists(c.concept.path)));
          part.forEach((c, k) => { if (there[k]) found.push({ path: c.concept.path, headwords: c.concept.headwords }); else this.concepts.delete(c.concept.path); });
        }
        // A note that is there but cannot be read as a word note (a slip in its properties) is not gone.
        const unread = Object.values(st.concepts).flatMap((c) => (c.path && !this.concepts.has(c.path) ? [c.path] : [])), there = new Set<string>();
        for (let i = 0; i < unread.length; i += 100) {
          const part = unread.slice(i, i + 100);
          (await Promise.all(part.map((x) => this.app.vault.adapter.exists(x)))).forEach((y, k) => { if (y) there.add(part[k]); });
        }
        this.looked = { found, there };
        // Worked out inside the write queue: a word you have just written with may have been given its identity meanwhile.
        await this.plugin.serial(async () => {
          if (this.closed) return;
          const all = identify(this.folded(), found, (p) => there.has(p), this.codes()), still = Date.now() - this.stirred >= this.mergeAfter;
          let acts = still ? all : all.filter((a) => a.kind !== 'merged');
          if (acts.length < all.length && this.merging === null) this.merging = window.setTimeout(() => { this.merging = null; void this.sync().then(() => this.plugin.refresh(), (e: Error) => console.error('Custom SRS: vocabulary', e)); }, this.mergeAfter + 50);
          // A phone leaves this to the computer, whose log may still be on its way, except for a word added on the phone itself.
          if (!eng.keeps) acts = acts.filter((a) => a.kind === 'seen' && this.mine.has(a.path));
          if (acts.length) await eng.logOther(acts.map((a) => a.kind === 'seen'
            ? { type: 'concept.seen', unit: { kind: 'concept', id: eng.newId() }, data: { path: a.path, headwords: a.headwords } }
            : a.kind === 'moved'
              ? { type: 'concept.moved', unit: { kind: 'concept', id: a.id }, data: { from: a.from, to: a.to, how: 'matched' } }
              : a.kind === 'changed' ? { type: 'concept.changed', unit: { kind: 'concept', id: a.id }, data: { headwords: a.headwords } } : { type: 'concept.merged', unit: { kind: 'concept', id: a.id }, data: { into: a.into, why: 'a renamed note seen as new' } }));
          this.askAgain();
        });
      } while (this.again);
    })().finally(() => { this.syncing = null; });
    return this.syncing;
  }

  // ---- what only you can say -------------------------------------------------

  /** Word notes made on this device since it started. */
  readonly mine = new Set<string>();
  private codes(): string[] { const s = this.settings; return [...s.languages.map((l) => l.code), s.base.code]; }
  /** The notes as last looked at on disk, for the questions. */
  private looked: { found: SeenConcept[]; there: Set<string> } = { found: [], there: new Set() };
  private asked: { questions: WordQuestion[]; unreadable: string[] } = { questions: [], unreadable: [] };
  /** Questions you were told of since start-up: each is announced once. */
  private told = new Set<string>();

  /** iCloud's second copy of a word note (`Hund 2.md` beside `Hund.md`, the same words): no other word. Its text may be the newer. */
  private copies: string[] = [];
  private leaveCopies(): void {
    const st = this.folded();
    this.copies = this.copies.filter((p) => this.app.vault.getAbstractFileByPath(p));
    for (const [p, c] of [...this.concepts]) {
      const first = this.concepts.get(p.replace(/ \d{1,2}\.md$/, '.md'));
      if (!first || first === c || st.paths[p] || JSON.stringify(first.concept.headwords) !== JSON.stringify(c.concept.headwords)) continue;
      this.concepts.delete(p);
      if (!this.copies.includes(p)) this.copies.push(p);
    }
  }

  /** For Vault check: words whose note cannot be matched without you, and studied notes that no longer read as word notes. */
  check(): { questions: WordQuestion[]; unreadable: string[]; copies: string[] } { return { ...this.asked, copies: this.copies }; }

  private askAgain(): void {
    if (!this.plugin.engine?.keeps) return;
    const st = this.folded(), { found, there } = this.looked;
    const questions = questionsAbout(st, found, (p) => there.has(p), this.codes());
    const vocab = new Set(this.vocabFiles().map((f) => f.path));
    const studiedIds = new Set([...Object.keys(st.exposed), ...Object.keys(st.reviews).map((c) => c.split(':')[0])]);
    const unreadable = Object.values(st.concepts).flatMap((c) => (c.path && there.has(c.path) && !vocab.has(c.path) && studiedIds.has(c.id) ? [c.path] : [])).sort();
    this.asked = { questions, unreadable };
    if (questions.length) window.setTimeout(() => this.tell(), this.tellAfter);
  }
  /** You may be half way through typing the word: only a question that is still there after this long is announced (DEFAULT). */
  tellAfter = 30_000;
  private tell(): void {
    if (this.closed) return;
    const fresh = this.asked.questions.filter((q) => !this.told.has(`${q.id} ${q.paths.join()}`));
    for (const q of fresh) this.told.add(`${q.id} ${q.paths.join()}`);
    if (fresh.length) new Notice(`Custom SRS: ${fresh.length === 1 ? 'a word note changed' : `${fresh.length} word notes changed`} and only you can say which word it is. See Canvases, Vault check.`, 10000);
  }

  /**
   * Your answer. `path` is the note that is the word, null for none of them. Nothing is deleted: the other history stays
   * in the log, and comes back if its word does.
   */
  async answer(q: WordQuestion, path: string | null): Promise<void> {
    const eng = this.plugin.engine!, unit = (id: string) => ({ kind: 'concept', id }), paths = this.folded().paths;
    const words = (p: string) => this.looked.found.find((f) => f.path === p)?.headwords ?? {};
    // The page may show a question the vault has answered since.
    const open = questionsAbout(this.folded(), this.looked.found, (p) => this.looked.there.has(p), this.codes()).find((x) => x.kind === q.kind && x.id === q.id);
    if (!open || (path && !open.paths.includes(path))) { this.askAgain(); throw new Error('the notes have changed since; look again'); }
    if (q.kind === 'replaced') {
      const at = q.paths[0];
      await eng.logOther(path ? [{ type: 'concept.changed', unit: unit(q.id), data: { headwords: words(at) } }]
        : [{ type: 'concept.released', unit: unit(q.id), data: { path: at } }, { type: 'concept.seen', unit: unit(eng.newId()), data: { path: at, headwords: words(at) } }]);
    } else if (path) await eng.logOther([{ type: 'concept.merged', unit: unit(paths[path]), data: { into: q.id, why: 'his answer' } }]);
    else await eng.logOther([{ type: 'concept.distinct', unit: unit(q.id), data: { from: q.paths.map((p) => paths[p]).filter(Boolean) } }]);
    this.askAgain();
  }

  // ---- saved sentences follow their note ------------------------------------------------------------

  /** The lines of each sentence note read; a note missing or empty (not synced yet) has none here and takes no card away. */
  private sentenceLines = new Map<string, { text: string }[]>();
  /** Cards whose line is no longer in the note. */
  private lineless = new Set<string>();
  /** Where the saved sentences of a language are: where you moved that note to, else as Settings say. */
  sentencePath(l: Pick<Language, 'name' | 'code'>): string { return normalizePath(this.settings.sentenceNotes?.[l.code] ?? sentenceNotePath(this.settings.sentenceNote, l)); }
  /** You renamed or moved a sentence note: its languages go on in it, or new sentences would start another and the old cards would leave Learn. */
  private async sentenceNoteRenamed(from: string, to: string): Promise<void> {
    const its = [...this.settings.languages, this.settings.base].filter((l) => this.sentencePath(l) === from);
    if (its.length) {
      const notes = { ...this.settings.sentenceNotes };
      for (const l of its) if (normalizePath(sentenceNotePath(this.settings.sentenceNote, l)) === to) delete notes[l.code]; else notes[l.code] = to;
      this.plugin.data.vocab = { ...this.plugin.data.vocab, sentenceNotes: notes };
      await this.plugin.saveSettings();
    }
    const lines = this.sentenceLines.get(from), mem = this.sentenceMemory(), m = mem[from];
    if (lines) { this.sentenceLines.delete(from); this.sentenceLines.set(to, lines); }
    if (m) { delete mem[from]; mem[to] = m; this.app.saveLocalStorage(SENTENCES_SEEN, mem); }
  }
  /** The lines of each sentence note as this device last saw them, kept over a restart: they tell an edit from a new sentence. */
  private sentenceMemory(): Record<string, SentenceMemory> {
    const x = this.app.loadLocalStorage(SENTENCES_SEEN) as Record<string, SentenceMemory> | null, out: Record<string, SentenceMemory> = {};
    const list = (v: unknown) => Array.isArray(v) && v.every((t) => typeof t === 'string');
    for (const [p, m] of Object.entries(x && typeof x === 'object' ? x : {})) if (list(m?.seen) && list(m?.was)) out[p] = m;
    return out;
  }
  private sentencePaths(): string[] { return [...new Set([...this.settings.languages, this.settings.base].map((l) => this.sentencePath(l)))]; }
  private async readSentences(path: string): Promise<void> {
    const f = this.app.vault.getAbstractFileByPath(path);
    const text = f instanceof TFile ? await this.app.vault.cachedRead(f) : '';
    if (text.trim()) this.sentenceLines.set(path, parseSentenceNote(text)); else this.sentenceLines.delete(path);
  }

  private async followSentenceNotes(): Promise<void> {
    if (!Object.keys(this.folded().sentences).length) return;
    await this.plugin.serial(async () => {
      const seen = this.sentenceMemory(), before = JSON.stringify(seen);
      const gone = new Set<string>(), langs = [...this.settings.languages, this.settings.base];
      for (const [path, lines] of this.sentenceLines) {
        const codes = new Set(langs.filter((l) => this.sentencePath(l) === path).map((l) => l.code));
        const r = followSentences(Object.values(this.folded().sentences).filter((s) => codes.has(s.lang) && s.source !== 'course'), lines, seen[path] ?? null);
        for (const c of r.gone) if (!this.folded().waits[c]) gone.add(c); // saved on a phone: its line is still to come
        if (!this.plugin.engine!.keeps) continue;
        if (r.changed.length) await this.plugin.engine!.logOther(r.changed.map((x) => ({ type: 'sentence.changed', unit: null, data: { ...x } })));
        seen[path] = r.memory;
      }
      if (JSON.stringify(seen) !== before) this.app.saveLocalStorage(SENTENCES_SEEN, seen);
      this.lineless = gone; this.shown = null;
    });
  }

  // ---- the course: sentences in order ------------------------------------------------------

  /** The course of each language that has one, as last read. */
  private courses = new Map<string, { course: Course; byCard: Map<string, CourseItem> }>();
  /** Where a language's course is, whether or not there is one. */
  coursePath(l: Pick<Language, 'name' | 'code'>): string { return normalizePath(sentenceNotePath(this.settings.courseFile, l)); }

  /** Read a language's course again. Through the vault's files, not Obsidian's index, which does not follow JSON. */
  async readCourse(code: string): Promise<void> {
    const l = this.settings.languages.find((x) => x.code === code);
    if (!l) return;
    const path = this.coursePath(l), files = this.app.vault.adapter;
    let course: Course | null = null;
    try { if (await files.exists(path)) course = parseCourse(await files.read(path), code); }
    catch (e) { console.error(`Custom SRS: ${path} not read`, e); course = { ...parseCourse('', code), problems: [`not readable: ${(e as Error).message}`] }; }
    if (course) this.courses.set(code, { course, byCard: new Map(course.items.map((x) => [courseCard(code, x.id), x])) });
    else this.courses.delete(code);
  }

  courseOf(code: string): Course | null { return this.courses.get(code)?.course ?? null; }
  /** Sentences to meet today. */
  courseItems(code: string, work = this.todayWork()): CourseItem[] { return work.meet[code] ?? []; }
  /** Course sentences to ask or to show again now; they come before every word (`sentencesFirst`). */
  courseAsks(code: string, work = this.todayWork()): QueueCard[] { return work.queue.filter((q) => q.lang === code && q.sentence?.source === 'course'); }
  /** Held back by the daily minutes. */
  courseHeld(code: string, work = this.todayWork()): number { return work.overSentences[code] ?? 0; }
  /** The languages with sentences now, in your order. */
  courseLanguages(work = this.todayWork()): Language[] { return this.foreign.filter((l) => this.courseAsks(l.code, work).length + this.courseItems(l.code, work).length); }
  /** How many times a sentence is shown or asked in what waits now, if you know every one. */
  courseSteps(code: string, work = this.todayWork()): number { return stepsLeft(this.courseQueue(code, work), 0, paramsOf(this.settings, 'sentence', code)); }
  /** A session, in order. */
  courseQueue(code: string, work = this.todayWork()): Step[] {
    const st = this.state(), first = this.settings.seenFirst, items = this.courseItems(code, work), need = new Map<string, number>();
    freshEach(st, code, items.map((x) => x.text), this.passedForms(code)).forEach((n, i) => need.set(items[i].id, showingsFor(n, first))); // those before it will be met by then
    const l = this.languageOf(code), ask = !!l && asksFirst(l), course = this.courseOf(code);
    const queue = arrange(this.courseAsks(code, work), items, first, (x) => need.get(x.id)!).map((x): Step => (ask && x.kind === 'meet' ? { ...x, first: true } : x));
    if (!course || !this.settings.swaps) return queue;
    const heads = new Set([...this.concepts.keys()].flatMap((p) => { const k = this.conceptAt(p); return k && st.exposed[k.id]?.[code] ? bareWords(k.concept.headwords[code] ?? [], code) : []; }));
    return planSwaps(queue, course, st, heads, this.today(), this.passed(code));
  }
  /** How often a sentence you have not met is shown before it is asked: fewer times the more of its words you know. */
  showingsOf(code: string, text: string): number { return showingsFor(freshWords(this.state(), code, text, [], this.passedForms(code)), this.settings.seenFirst); }
  private languageOf(code: string): Language | undefined { return this.settings.languages.find((l) => l.code === code); }
  /** So many sentences of the course stand before the one you begin with. */
  passed(code: string): number { const c = this.courseOf(code); return c ? passedOver(c, this.languageOf(code)?.begin) : 0; }
  /** The word forms in them, which you know: kept until the course or the place changes, since they are thousands. */
  private passedForms(code: string): ReadonlySet<string> {
    const course = this.courseOf(code), n = this.passed(code);
    if (!course || !n) return new Set();
    const was = this.passedKept;
    if (was?.course === course && was.n === n) return was.forms;
    const forms = formsOf(course.items.slice(0, n).map((x) => x.text), code);
    this.passedKept = { course, n, forms };
    return forms;
  }
  private passedKept: { course: Course; n: number; forms: ReadonlySet<string> } | null = null;
  /** Has you met sentences of a course in this language, whether or not its file is there? */
  courseMet(code: string): boolean { return Object.values(this.state().sentences).some((s) => s.lang === code && s.source === 'course'); }

  /** A file came, changed or went, by your hand or by a sync: read the course again if it is one. */
  fileChanged(path: string): void {
    for (const l of this.settings.languages) if (this.coursePath(l) === path) this.plugin.run(async () => { await this.readCourse(l.code); this.plugin.refresh(); });
  }

  /** A met sentence as the file has it now, else as it was when you met it. `swap`: with that word in it. */
  courseText(card: string, swap?: string): Pick<CourseItem, 'text' | 'english' | 'audio' | 'gloss' | 'ipa' | 'words'> | null {
    const rec = this.state().sentences[card];
    if (rec?.source !== 'course') return null;
    const x = this.courses.get(rec.lang)?.byCard.get(card);
    return (swap && x?.swaps?.find((s) => s.word === swap)) || x || { text: rec.text, english: rec.english ?? '' };
  }

  /** What stands under each word of a course sentence, as you want it. */
  underWords(x: Pick<CourseItem, 'gloss' | 'ipa'>): Pick<CourseItem, 'gloss' | 'ipa'> {
    return { gloss: this.settings.wordByWord ? x.gloss : undefined, ipa: this.settings.wordSounds ? x.ipa : undefined };
  }

  private meeting(code: string, x: CourseItem) { return { fresh: freshWords(this.state(), code, x.text, [], this.passedForms(code)), card: courseCard(code, x.id), lang: code, text: x.text, english: x.english }; }
  /** `enough`: you know it, so it is asked without being shown again. */
  meetSentence(code: string, x: CourseItem, enough = false): Promise<SrsEvent[]> {
    return this.log([{ type: 'sentence.met', unit: null, data: { ...this.meeting(code, x), ...(enough ? { enough } : {}) } }]);
  }
  /** You said it before you had ever seen it: met and answered in one. */
  knewSentence(code: string, x: CourseItem, rating: Grade, ms: number): Promise<SrsEvent[]> {
    return this.log([{ type: 'sentence.met', unit: null, data: { ...this.meeting(code, x), known: true } },
      { type: 'vocab.review', unit: null, data: { card: courseCard(code, x.id), rating, ms: Math.round(ms), predicted: null, seen: 0 } }]);
  }

  /** Shown whole once more, before it is asked. */
  seeSentence(code: string, card: string, enough = false): Promise<SrsEvent[]> { return this.log([{ type: 'sentence.seen', unit: null, data: { card, lang: code, ...(enough ? { enough } : {}) } }]); }

  /** A sentence you know, shown whole with a new word in it. */
  bringWord(code: string, card: string, swap: string): Promise<SrsEvent[]> { return this.log([{ type: 'sentence.seen', unit: null, data: { card, lang: code, swap, text: this.courseText(card, swap)?.text ?? '', brings: true } }]); }

  // ---- words and their sentences -------------------------------------------------------

  /** The sentences you have met that hold this word, the newest first, and where in each it stands (as words between spaces). */
  sentencesWith(code: string, heads: readonly string[]): { card: string; x: Pick<CourseItem, 'text' | 'english' | 'audio' | 'words'>; at: number }[] {
    const c = this.courseOf(code), want = new Set(bareWords(heads, code));
    if (!c) return [];
    const is = (key: string | null) => key !== null && want.has(bareWord(c.lexicon[key].head, code));
    return Object.values(this.state().sentences).filter((s) => s.source === 'course' && s.lang === code).sort((a, b) => (a.at > b.at ? -1 : 1)).flatMap((s) => {
      return [undefined, ...new Set([...Object.keys(s.brought ?? {}), ...Object.keys(s.swaps ?? {})])].flatMap((swap) => {
        const x = swap === '' ? null : this.courseText(s.card, swap), at = x?.words?.findIndex(is) ?? -1;
        return x && at >= 0 && !(swap && x === this.courseText(s.card)) ? [{ card: s.card, x, at }] : []; // a version the file no longer has
      });
    });
  }

  /** A word of the course: what it is, and its note if there is one. */
  courseWord(code: string, key: string): (CourseWord & { note: KnownConcept | null }) | null {
    const w = this.courseOf(code)?.lexicon[key];
    if (!w) return null;
    const bare = bareWord(w.head, code), met = this.state().exposed;
    const notes = [...this.concepts].filter(([, c]) => bareWords(c.concept.headwords[code] ?? [], code).includes(bare)).flatMap(([p]) => this.conceptAt(p) ?? []);
    return { ...w, note: notes.find((k) => met[k.id]?.[code]) ?? notes[0] ?? null };
  }

  /** What the course says a word means, by its dictionary form; null when it does not have it. */
  courseMeaning(code: string, heads: readonly string[]): string | null {
    const want = new Set(bareWords(heads, code));
    return Object.values(this.courseOf(code)?.lexicon ?? {}).find((w) => want.has(bareWord(w.head, code)))?.english ?? null;
  }

  /** What a word means: the course's word for it where the note is of several languages, else the note's own. */
  meaningOf(c: Concept, code: string): string {
    const shown = Object.values(c.sections).flatMap((sec) => (sec.english ?? []).flatMap((e) => (e ? [e.text] : [])));
    return this.courseMeaning(code, c.headwords[code] ?? []) ?? glossWithout(c.base, shown).split('\n')[0].trim();
  }
  /** The word said on its own: the course's voice, else what the note has. */
  soundOf(c: Concept, code: string): string[] {
    const own = c.sections[code]?.audio ?? [], want = new Set(bareWords(c.headwords[code] ?? [], code));
    const said = Object.values(this.courseOf(code)?.lexicon ?? {}).find((w) => w.audio && want.has(bareWord(w.head, code)))?.audio;
    return said && this.resolve(said, c.path) ? [said] : own;
  }

  /** The note a word of the course would have: up to three sentences you have met it in, with their English. */
  private courseDraft(code: string, key: string): { text: string; draft: ConceptDraft; english: Record<string, string> } | null {
    const w = this.courseOf(code)?.lexicon[key], l = this.settings.languages.find((x) => x.code === code), s = this.settings;
    if (!w || !l) return null;
    const met = this.sentencesWith(code, [w.head]).reverse().slice(0, 3), english = Object.fromEntries(met.map((m) => [m.x.text, m.x.english]));
    const draft: ConceptDraft = { english: w.english, headwords: { [code]: w.head }, pos: w.pos, ipa: w.ipa ? { [code]: w.ipa } : {}, ...(w.audio ? { audio: { [code]: [w.audio] } } : {}), sentences: { [code]: met.map((m) => m.x.text) }, forms: { [code]: this.formsIn(code, key) } };
    return { draft, english, text: this.inEnglish(conceptNote(draft, s.languages, this.plugin.noteCardSettings().property, s.base.code, s.memoryHeading), l, english) };
  }
  private inEnglish(text: string, l: Language, english: Record<string, string>): string { return addEnglish(text, l, (x) => (english[x] ? { text: english[x], machine: false } : null)).text; }
  /** The forms of a word in the whole course: the note finds it in its sentences by them. */
  private formsIn(code: string, key: string): string[] {
    const c = this.courseOf(code)!, bare = bareWord(c.lexicon[key].head, code), out = new Set<string>();
    for (const x of c.items.flatMap((i) => [i, ...(i.swaps ?? [])])) x.words?.forEach((w, i) => { if (w === key) for (const f of words(x.text.split(/\s+/)[i], code)) if (f.word.toLocaleLowerCase(code) !== bare) out.add(f.word.toLocaleLowerCase(code)); });
    return [...out];
  }

  /** The word as Learn shows it before it has a note. Nothing is written. */
  courseConcept(code: string, key: string): Concept | null {
    const d = this.courseDraft(code, key);
    if (!d) return null;
    const prop = this.plugin.noteCardSettings().property;
    return parseConcept('', d.text, { [prop]: 'vocab', [code]: d.draft.headwords[code] }, this.settings, prop).concept;
  }

  /**
   * You have met a word of your sentences: it gets its note now, like every other word, and its cards from there. A note that
   * says the same English for other languages takes the word in; any other is left alone.
   */
  async meetCourseWord(code: string, key: string): Promise<{ id: string; events: SrsEvent[] }> {
    const d = this.courseDraft(code, key), s = this.settings, prop = this.plugin.noteCardSettings().property, l = s.languages.find((x) => x.code === code)!;
    if (!d) throw new Error(`${key} is no longer in the course`);
    if (!this.plugin.engine) throw new Error('Custom SRS has not started');
    // Undone and met again: the note is there.
    const there = this.courseWord(code, key)?.note?.concept.path;
    let path = there ?? '';
    await this.ensureFolder(s.conceptFolder);
    for (let k = 1; !path; k++) {
      const name = plainEnglish(d.draft.english), to = normalizePath(`${s.conceptFolder}/${conceptFileName(k > 1 ? `${name} (${k})` : name, s.filePrefix)}`), f = this.app.vault.getAbstractFileByPath(to);
      if (!f && !(await this.app.vault.adapter.exists(to))) { this.mine.add(to); await this.take(await this.app.vault.create(to, d.text)); path = to; break; }
      const fm = f instanceof TFile ? this.app.metadataCache.getFileCache(f)?.frontmatter : null;
      if (!(f instanceof TFile) || String(fm?.[prop] ?? '').trim().toLowerCase() !== 'vocab' || fm?.[code]) continue;
      await this.app.vault.process(f, (t) => this.inEnglish(mergeIntoNote(t, { ...d.draft, english: '' }, s.languages, s.base.code, s.memoryHeading), l, d.english));
      await this.app.fileManager.processFrontMatter(f, (m: Record<string, unknown>) => { m[code] = headwordValue(d.draft.headwords[code]); if (d.draft.forms?.[code]?.length) m[`${code}-forms`] = d.draft.forms[code]; });
      await this.take(f);
      path = to;
    }
    return this.logOwn(path, () => [{ type: 'vocab.exposed', data: { lang: code } }]);
  }

  // ---- the base language ----------------------------------------------------------------

  /** Word list notes, by path. */
  private lists = new Map<string, { entries: ListEntry[]; problems: { line: number; reason: string }[] }>();
  private source: OwnSource | undefined;

  private isList(f: TFile): boolean {
    const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
    return String(fm?.[this.plugin.noteCardSettings().property] ?? '').trim().toLowerCase() === 'word-list'
      && String(fm?.lang ?? this.settings.base.code).trim().toLowerCase() === this.settings.base.code;
  }

  private async readLists(attempt: (path: string, read: () => Promise<void>) => Promise<unknown>): Promise<void> {
    this.lists.clear(); this.source = undefined;
    if (!this.settings.study.on) return;
    for (const f of this.app.vault.getMarkdownFiles()) if (this.isList(f)) await attempt(f.path, () => this.readList(f, false));
    this.checkUsed();
  }
  private async readList(f: TFile, check = true): Promise<void> {
    if (this.isList(f)) this.lists.set(f.path, parseWordList(await this.app.vault.cachedRead(f))); else this.lists.delete(f.path);
    this.source = undefined;
    if (check) this.checkUsed();
  }
  /** What could not be read in your word lists, for the page. */
  listProblems(): { path: string; line: number; reason: string }[] { return [...this.lists].flatMap(([path, l]) => l.problems.map((p) => ({ path, ...p }))); }
  listPaths(): string[] { return [...this.lists.keys()]; }

  private entries(): ListEntry[] {
    const seen = new Set<string>();
    return [...this.lists.values()].flatMap((l) => l.entries).filter((e) => { const k = wordKey(e.word); return !seen.has(k) && !!seen.add(k); });
  }

  /** Where new words of the base language come from; null when you do not study it. */
  ownSource(): OwnSource | null {
    if (!this.settings.study.on) return null;
    const off = this.plugin.data.putOff, day = this.today();
    this.source ??= { entries: this.entries(), used: new Set(this.plugin.data.listUsed?.words ?? []), putOff: new Set() };
    return { ...this.source, putOff: new Set(off?.day === day ? off.words : []) };
  }
  entryOf(word: string): ListEntry | null { const k = wordKey(word); return this.ownSource()?.entries.find((e) => wordKey(e.word) === k) ?? null; }
  /** The note of a word of the base language, if you have one. */
  ownOf(word: string): KnownConcept | null {
    const k = wordKey(word), code = this.settings.base.code;
    return this.known().find((x) => x.concept.own && (x.concept.headwords[code] ?? []).some((h) => wordKey(h) === k)) ?? null;
  }
  ownProgress(): ReturnType<typeof ownProgress> { return ownProgress(this.state(), this.known(), this.settings, this.ownSource()); }

  /**
   * Which words of the lists your notes already use: read once each time the lists change, a few notes at a time, and
   * kept in data.json. Vocabulary notes, word lists and the languages folder do not count, or the list would find itself.
   */
  private scanning = '';
  private checkUsed(): void {
    const keys = [...new Set(this.entries().map((e) => wordKey(e.word)))].sort();
    const hash = sha1Hex(keys.join('\n'));
    if (!keys.length || this.plugin.data.listUsed?.hash === hash || this.scanning === hash) return;
    this.scanning = hash;
    void (async () => {
      const code = this.settings.base.code, prop = this.plugin.noteCardSettings().property, want = new Set(keys), used = new Set<string>();
      const own = `${this.settings.conceptFolder.split('/')[0]}/`;
      const files = this.app.vault.getMarkdownFiles().filter((f) => !f.path.startsWith(own) && !['vocab', 'word-list'].includes(String(this.app.metadataCache.getFileCache(f)?.frontmatter?.[prop] ?? '').trim().toLowerCase()));
      for (let i = 0; i < files.length; i += 50) {
        if (this.scanning !== hash) return; // the lists changed again: the newer scan replaces this one
        for (const text of await Promise.all(files.slice(i, i + 50).map((f) => this.app.vault.cachedRead(f)))) for (const w of wordsUsed(text, want, code)) used.add(w);
        await new Promise((r) => window.setTimeout(r, 0));
      }
      this.plugin.data.listUsed = { hash, words: [...used].sort() };
      this.source = undefined;
      await this.plugin.saveSettings();
      this.plugin.refresh();
    })().catch((e: Error) => console.error('Custom SRS: words in notes', e)).finally(() => { if (this.scanning === hash) this.scanning = ''; });
  }

  /** Every word a description can lead to: the lists, and your own notes. */
  findable(): FindWord[] {
    const code = this.settings.base.code;
    const list = (this.ownSource()?.entries ?? []).map((e) => ({ word: e.word, meaning: e.meaning, clinical: e.clinical }));
    const seen = new Set(list.map((x) => wordKey(x.word)));
    for (const k of this.known()) {
      const w = k.concept.own ? k.concept.headwords[code]?.[0] ?? '' : '';
      if (w && k.concept.own!.meaning && !seen.has(wordKey(w))) list.push({ word: w, meaning: k.concept.own!.meaning.split('\n')[0], clinical: false });
    }
    return list;
  }

  /** The model for this: your choice, else a Gemma if the server lists one, else the word model. */
  private picked: { endpoint: string; model: string } | null = null;
  async ask(messages: { role: 'system' | 'user'; content: string }[], seconds: number, maxTokens = 220): Promise<string> {
    const s = this.settings, endpoint = s.llm.endpoint;
    let model = s.study.model;
    if (!model) {
      if (this.picked?.endpoint !== endpoint) {
        const all = await within(listModels(obsidianHttp, endpoint), 8);
        this.picked = { endpoint, model: all.find((m) => /gemma/i.test(m) && !/translat/i.test(m)) ?? '' };
      }
      model = this.picked.model || s.llm.wordModel || s.llm.model;
    }
    return within(quick((more) => chat(obsidianHttp, { endpoint, model }, messages, 0.2, { max_tokens: maxTokens, ...more })), seconds);
  }

  /** Read a note that was just written, without waiting for Obsidian to index it. */
  async take(note: TFile | string): Promise<void> {
    const f = typeof note === 'string' ? this.app.vault.getAbstractFileByPath(note) : note;
    if (!(f instanceof TFile)) throw new Error(`${String(note)} is no longer in the vault`);
    const text = await this.app.vault.read(f);
    const info = getFrontMatterInfo(text);
    const fm = info.exists ? parseYaml(info.frontmatter) as Record<string, unknown> | null : null;
    const r = parseConcept(f.path, text, fm ?? undefined, this.settings, this.plugin.noteCardSettings().property);
    if (!r.concept) throw new Error(`${f.path} could not be read as a word: ${r.problems[0]?.reason ?? 'no reason given'}`);
    this.concepts.set(f.path, { concept: r.concept, cards: r.cards, missing: r.missing });
  }

  /**
   * A note for a word of the base language: a new one, or its parts added to the vocabulary note another language has
   * under that name. A note that is something else is left alone and the new one gets a number. `was` is told the text
   * of the note that was there, null for a new one.
   */
  async makeOwnNote(d: OwnDraft, was: (text: string | null) => void = () => {}): Promise<string> {
    const s = this.settings, code = s.base.code, prop = this.plugin.noteCardSettings().property;
    await this.ensureFolder(s.conceptFolder);
    for (let k = 1; ; k++) {
      const path = normalizePath(`${s.conceptFolder}/${conceptFileName(k > 1 ? `${d.word} (${k})` : d.word, s.filePrefix)}`);
      const f = this.app.vault.getAbstractFileByPath(path);
      if (!f && !(await this.app.vault.adapter.exists(path))) { this.mine.add(path); const made = await this.app.vault.create(path, ownNote(d, code, prop)); was(null); await this.take(made); return path; }
      const fm = f instanceof TFile ? this.app.metadataCache.getFileCache(f)?.frontmatter : null;
      if (!(f instanceof TFile) || String(fm?.[prop] ?? '').trim().toLowerCase() !== 'vocab' || fm?.[code]) continue;
      await this.app.vault.process(f, (t) => { was(t); return mergeOwn(t, d, code, s.base.name); });
      await this.app.fileManager.processFrontMatter(f, (m: Record<string, unknown>) => { m[code] = d.word; if (d.set) m[`${code}-set`] = d.set; if (d.pos && !m.pos) m.pos = d.pos; });
      await this.take(f);
      return path;
    }
  }

  /**
   * You wrote a sentence: into the note, then the log. The note comes first, so a stop in between leaves a word that
   * Learn offers again, never a met word without its sentence. The same sentence twice is written once.
   * `example`: one you had written for you on that screen, kept with the word and marked as not your.
   */
  async wroteSentence(path: string, sentence: string, meet: boolean, example = ''): Promise<{ id: string; events: SrsEvent[] }> {
    const s = this.settings, code = s.base.code, eng = this.plugin.engine;
    if (!eng) throw new Error('Custom SRS has not started');
    const own = this.concepts.get(path)?.concept.own;
    if (!own) throw new Error(`${path} is not a word of ${s.base.name}`);
    const flat = sentence.replace(/\s+/g, ' ').trim();
    if (!own.sentences.some((x) => x.mine && x.text === flat)) {
      const f = this.app.vault.getAbstractFileByPath(path);
      if (!(f instanceof TFile)) throw new Error(`${path} is no longer in the vault`);
      // Not met yet but already with your sentence: you undid it and wrote it better.
      const was = meet ? own.sentences.filter((x) => x.mine).at(-1)?.text : undefined;
      const extra = example && !own.sentences.some((x) => x.text === example);
      await this.app.vault.process(f, (t) => {
        const u = extra ? addOwnSentence(t, example, false, code, s.base.name) : t;
        return was === undefined ? addOwnSentence(u, flat, true, code, s.base.name) : replaceOwnSentence(u, was, flat);
      });
      await this.take(f);
    }
    return this.logOwn(path, () => [...(meet ? [{ type: 'vocab.exposed', data: { lang: code } }] : []), { type: 'vocab.wrote', data: { lang: code, chars: flat.length } }]);
  }

  /** Log about the word at `path`, with its identity first if it has none yet. The events returned are without that one: undo takes back the meeting, not the note's identity. */
  private async logOwn(path: string, items: (id: string) => { type: string; data: Record<string, unknown> }[]): Promise<{ id: string; events: SrsEvent[] }> {
    const eng = this.plugin.engine!;
    const out = await this.plugin.serial(async () => {
      const there = this.state().paths[path], id = there ?? eng.newId(), unit = { kind: 'concept', id };
      const events = await eng.logOther([
        ...(there ? [] : [{ type: 'concept.seen', unit, data: { path, headwords: this.concepts.get(path)!.concept.headwords } }]),
        ...items(id).map((x) => ({ ...x, unit })),
      ]);
      return { id, events: events.filter((e) => e.type !== 'concept.seen') };
    });
    this.plugin.refresh();
    return out;
  }

  /**
   * You kept a word while reading: it is met today, and asked for by `readRule`. Its note is there already (`makeOwnNote`).
   * A word you have met before goes on as it was: then no event, and nothing to undo.
   */
  async readWord(path: string): Promise<{ id: string; events: SrsEvent[] }> {
    const code = this.settings.base.code;
    if (!this.plugin.engine) throw new Error('Custom SRS has not started');
    if (!this.concepts.get(path)?.concept.own) throw new Error(`${path} is not a word of ${this.settings.base.name}`);
    return this.logOwn(path, (id) => (this.state().exposed[id]?.[code] ? [] : [{ type: 'vocab.exposed', data: { lang: code, how: 'read' } }]));
  }
  /** Whether you met this word by keeping it while reading. */
  wasRead(concept: string): boolean { return !!this.state().read[concept]; }

  /** From Find a word: the word becomes the first of the next new ones, with your description kept. */
  async learnFound(word: string, meant: string): Promise<'new' | 'added'> {
    const s = this.settings, code = s.base.code, has = this.ownOf(word), e = this.entryOf(word);
    if (wordKey(word) in (this.state().known[code] ?? {})) await this.setKnown(word, false);
    if (has) { await this.editNote(has.concept.path, (t) => addMeant(t, meant, code, s.base.name)); await this.reread(has.concept.path); this.plugin.refresh(); return 'added'; }
    if (!e) throw new Error(`${word} is not in a word list`);
    await this.makeOwnNote({ word: e.word, set: e.group, pos: e.pos, ipa: e.ipa, meaning: e.meaning, near: e.near, sentences: e.sentence ? [{ text: e.sentence, mine: false }] : [], meant });
    this.settleSoon();
    return 'new';
  }

  setKnown(word: string, known: boolean): Promise<SrsEvent[]> { return this.log([{ type: 'vocab.known', unit: null, data: { lang: this.settings.base.code, word, known } }]); }
  setLooking(text: string, open: boolean): Promise<SrsEvent[]> { return this.log([{ type: 'vocab.looking', unit: null, data: { lang: this.settings.base.code, text: text.trim(), open, ...(open ? { words: this.findable().length } : {}) } }]); }
  /** Not today: until tomorrow, on this device. Not in the log, since it says nothing about what you know. */
  async putOff(word: string, on = true): Promise<void> {
    const day = this.today(), now = this.plugin.data.putOff?.day === day ? this.plugin.data.putOff.words : [];
    const k = wordKey(word);
    this.plugin.data.putOff = { day, words: on ? [...new Set([...now, k])] : now.filter((w) => w !== k) };
    await this.plugin.saveSettings();
    this.plugin.refresh();
  }
  /** Whether a sentence uses the word in some form, so that it can be gapped. */
  uses(sentence: string, words: string[]): boolean { return !!gapOwn(sentence, words, [], this.settings.base.code); }

  // ---- logging ------------------------------------------------------------------------------------

  private async log(items: { type: string; unit: { kind: string; id: string } | null; data: Record<string, unknown> }[]): Promise<SrsEvent[]> {
    const eng = this.plugin.engine;
    if (!eng) throw new Error('Custom SRS has not started');
    const evs = await this.plugin.serial(() => eng.logOther(items));
    this.plugin.refresh();
    return evs;
  }

  exposed(concept: string, lang: string): Promise<SrsEvent[]> { return this.log([{ type: 'vocab.exposed', unit: { kind: 'concept', id: concept }, data: { lang } }]); }

  /** On a sentence of the course the event says how often it had been shown: without that it counts as given too early. */
  review(card: string, rating: Grade, ms: number, predicted: number | null, swap?: string): Promise<SrsEvent[]> {
    const s = this.state().sentences[card];
    return this.log([{ type: 'vocab.review', unit: null, data: { card, rating, ms: Math.round(ms), predicted, ...(s?.source === 'course' ? { seen: s.seen ?? 1, ...(swap ? { swap } : {}) } : {}) } }]);
  }

  english(card: string | null, lang: string, where: string): Promise<SrsEvent[]> { return this.log([{ type: 'vocab.english', unit: null, data: { card, lang, where } }]); }

  /** Flag a word or sentence card: logged, never written to the note. */
  setFlag(card: string, color: string | null): Promise<SrsEvent[]> { return this.log([{ type: 'flag', unit: { kind: 'card', id: card }, data: { color } }]); }
  flagOf(card: string): string | null { return this.state().flags[card] ?? null; }

  undo(eventIds: string[]): Promise<SrsEvent[]> { return this.log([{ type: 'vocab.undone', unit: null, data: { events: eventIds } }]); }

  // ---- writing to notes --------------------------------------------------

  /** Apply a text change to a note atomically; refuses canvases outright. */
  async editNote(path: string, change: (text: string) => string): Promise<void> {
    const f = this.app.vault.getAbstractFileByPath(path);
    if (!(f instanceof TFile) || f.extension !== 'md') throw new Error(`${path} is not a markdown note`);
    await this.app.vault.process(f, change);
  }

  async ensureFolder(folder: string): Promise<void> {
    const p = normalizePath(folder);
    if (!p || p === '/' || this.app.vault.getAbstractFileByPath(p) instanceof TFolder) return;
    const parts = p.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const sub = parts.slice(0, i).join('/');
      if (this.app.vault.getAbstractFileByPath(sub)) continue;
      // macOS and Windows ignore case: `Languages` already is `languages`, though Obsidian does not list it so.
      try { await this.app.vault.createFolder(sub); } catch (e) { if (!(await this.app.vault.adapter.exists(sub))) throw e; }
    }
  }

  /**
   * The note of saved sentences is one file for all devices, and two of them adding a line at once would lose one. So a
   * phone beside a computer only logs the sentence; its line is written here, on the computer, when that log has come.
   */
  private writingWaiting = false;
  async writeWaiting(): Promise<void> {
    const eng = this.plugin.engine;
    if (!eng?.keeps || eng.readOnly || this.closed || this.writingWaiting) return;
    this.writingWaiting = true;
    try {
      for (const w of Object.values(this.folded().waits)) {
        const lang = this.settings.languages.find((l) => l.code === w.lang);
        if (!lang) continue; // no longer in your settings: it waits until it is
        await this.readSentences(this.sentencePath(lang));
        const there = (this.sentenceLines.get(this.sentencePath(lang)) ?? []).some((l) => plainSentence(l.text) === w.text);
        // One that cannot be written now stays in waiting and is tried again.
        try { if (!there) await this.writeSentence(lang, sentenceLine(w.text, w.source === 'generated' ? 'generated' : 'mine', w.english || undefined)); }
        catch (e) { console.error(`Custom SRS: sentence not written to ${this.sentencePath(lang)} yet`, e); continue; }
        await this.log([{ type: 'sentence.written', unit: null, data: { card: w.card } }]);
      }
    } finally { this.writingWaiting = false; }
  }

  /** Save a sentence: a line in the language's sentence note, and a card in the log. Same sentence twice = one card. */
  async saveSentence(lang: Language, typed: string, source: 'generated' | 'mine', english?: string): Promise<boolean> {
    const text = plainSentence(typed);
    const { card, known } = sentenceCardFor(this.folded(), lang.code, text);
    if (known && !this.lineless.has(card)) { new Notice('That sentence is already a card.'); return false; }
    const here = this.plugin.engine!.keeps;
    if (here) await this.writeSentence(lang, sentenceLine(text, source, english));
    else await this.log([{ type: 'sentence.waits', unit: null, data: { card, lang: lang.code, text, source, ...(english ? { english } : {}) } }]);
    if (!known) await this.log([{ type: 'sentence.saved', unit: null, data: { card, lang: lang.code, text, source } }]);
    await this.followSentenceNotes(); // the line is seen from now on; if it had been deleted, the card is back with its history
    if (known) this.plugin.refresh();
    return true;
  }

  /** Another word to make a sentence with, instead of those in `not`. */
  makeInstead(code: string, not: ReadonlySet<string>): ToMake | null {
    const from = this.courseSources().get(code);
    if (!from) return null;
    const known = this.known().filter((k) => !not.has(k.id));
    return toMake(this.state(), known, from, 99, this.today(), (_card, start, rs, kind) => scheduleCard(start, rs, paramsOf(this.settings, kind, code))).items[0] ?? null;
  }
  /**
   * A sentence you made with a word of your: its line in the sentence note, its card, which asks it from the
   * English, and that you used the word. `back` takes the line out again; the events are undone apart.
   */
  async makeSentence(lang: Language, x: ToMake, typed: string, english: string): Promise<{ events: string[]; back: () => Promise<void> }> {
    const text = plainSentence(typed), { card, known } = sentenceCardFor(this.folded(), lang.code, text), path = this.sentencePath(lang);
    const written = !known || this.lineless.has(card), line = sentenceLine(text, 'mine', english || undefined);
    const here = this.plugin.engine!.keeps;
    if (written && here) await this.writeSentence(lang, line);
    const evs = await this.log([
      ...(written && !here ? [{ type: 'sentence.waits', unit: null, data: { card, lang: lang.code, text, source: 'mine', ...(english ? { english } : {}) } }] : []),
      ...(known ? [] : [{ type: 'sentence.saved', unit: null, data: { card, lang: lang.code, text, source: 'mine', english } }]),
      { type: 'vocab.wrote', unit: { kind: 'concept', id: x.concept }, data: { lang: lang.code, chars: text.length, card, ...(x.beside ? { beside: x.beside } : {}) } },
    ]);
    await this.followSentenceNotes();
    return { events: evs.map((e) => e.id), back: async () => {
      if (!written || !here) return;
      await this.editNote(path, (t) => { const ls = t.split('\n'), at = ls.lastIndexOf(line); return at < 0 ? t : [...ls.slice(0, at), ...ls.slice(at + 1)].join('\n'); });
      await this.readSentences(path);
      await this.followSentenceNotes();
    } };
  }
  private async writeSentence(lang: Language, line: string): Promise<void> {
    const path = this.sentencePath(lang), f = this.app.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) await this.app.vault.process(f, (t) => `${t.replace(/\n*$/, '')}\n${line}\n`);
    else {
      await this.ensureFolder(path.slice(0, path.lastIndexOf('/')));
      await this.app.vault.create(path, `# ${lang.name} sentences\n\nSaved from practice. The English after each sentence is hidden in reading view.\n\n${line}\n`);
    }
    await this.readSentences(path);
  }

  /** The English of saved sentences, read from the sentence note (for the back of a sentence card). */
  async sentenceEnglish(lang: Language, text: string): Promise<string | null> {
    const f = this.app.vault.getAbstractFileByPath(this.sentencePath(lang)), want = plainSentence(text);
    const waits = Object.values(this.folded().waits).find((w) => w.lang === lang.code && w.text === want);
    if (waits?.english) return waits.english;
    if (!(f instanceof TFile)) return null;
    return parseSentenceNote(await this.app.vault.cachedRead(f)).find((s) => plainSentence(s.text) === want)?.english ?? null;
  }

  /** Follow a link of a note, in a tab of its own: the session stays where it is. */
  openLink(link: string, from: string): void { void this.app.workspace.openLinkText(link, from, 'tab'); }

  /** A vault file for an embed name, as seen from a note (`![[apple.jpg]]`). */
  resolve(link: string, from: string): TFile | null {
    return this.app.metadataCache.getFirstLinkpathDest(link, from);
  }

  resourceUrl(link: string, from: string): string | null {
    const f = this.resolve(link, from);
    return f ? this.app.vault.getResourcePath(f) : null;
  }
}
