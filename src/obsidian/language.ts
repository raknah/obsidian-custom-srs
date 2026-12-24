/**
 * Language cards in Obsidian: finds concept notes, gives them identities in the log,
 * logs meetings, reviews and reveals, and writes to a note only when you press a button that says so.
 * All state is folded from the log (language.ts); this class only caches what it read from the vault.
 */
import { Notice, TFile, TFolder, getFrontMatterInfo, normalizePath, parseYaml, requestUrl, type App } from 'obsidian';
import type CanvasSrsPlugin from './main.ts';
import {
  browseLanguage,
  extendLanguage, identify, languageToday, replayLanguage, sentenceCardId, type ScheduleMemo, type Grade, type KnownConcept, type LanguageState, type LanguageToday, type LimitSince,
} from '../core/language.ts';
import { gapOwn, parseConcept, studied, type Concept, type Language, type Missing, type VocabSettings } from '../core/vocab.ts';
import { chat, listModels, quick, type Http } from '../core/sentences.ts';
import { BASIC_MODE, basicFormsOf, forBrowser, parseBasicWords, withoutBasic, type BasicWords } from '../core/basic-words.ts';
import { sha1Hex } from '../core/sha1.ts';
import { addMeant, addOwnSentence, mergeOwn, ownNote, ownProgress, parseWordList, replaceOwnSentence, wordKey, wordsUsed, type FindWord, type ListEntry, type OwnDraft, type OwnSource } from '../core/own-words.ts';
import { conceptFileName, parseSentenceNote, sentenceLine, sentenceNotePath } from '../core/note-text.ts';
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
export const within = <T>(p: Promise<T>, s: number): Promise<T> => Promise.race([p, new Promise<T>((_, no) => window.setTimeout(() => no(new Error(`no answer in ${s} s`)), s * 1000))]);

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

  state(): LanguageState {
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
    for (const [path, c] of this.concepts) { const id = st.paths[path]; if (id) out.push(withoutBasic({ id, concept: c.concept, cards: c.cards }, basic)); }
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
    return browseLanguage(st, known, this.settings, this.memo);
  }

  todayWork(): LanguageToday {
    return languageToday(this.state(), this.known(), this.settings, this.today(), this.memo, this.nowIso(), this.plugin.engine?.settings.scheduler.learnAhead ?? 20, this.ownSource(), this.since);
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

  /** The language settings changed: read every note again, once you have stopped changing them. */
  private rereading: number | null = null;
  readAgainSoon(): void {
    if (this.rereading !== null) window.clearTimeout(this.rereading);
    this.rereading = window.setTimeout(() => {
      this.rereading = null;
      void this.scanAll().then(() => this.plugin.refresh(), (e: Error) => { console.error('Custom SRS: vocabulary', e); new Notice(`Custom SRS: language cards not read: ${e.message}`, 8000); });
    }, 700);
  }

  /** Read every concept note (frontmatter first, so other notes are not read), then log identities. */
  async scanAll(): Promise<void> {
    const prop = this.plugin.noteCardSettings().property;
    const settings = this.settings;
    this.touched = new Set();
    const next = new Map<string, { concept: Concept; cards: KnownConcept['cards']; missing?: Missing[] }>();
    const files = this.vocabFiles();
    // Fifty at a time: thousands of notes read one by one is slow, all at once is hard on iCloud.
    for (let i = 0; i < files.length; i += 50) {
      const texts = await Promise.all(files.slice(i, i + 50).map(async (f) => ({ f, text: await this.app.vault.cachedRead(f) })));
      for (const { f, text } of texts) {
        const r = parseConcept(f.path, text, this.app.metadataCache.getFileCache(f)?.frontmatter, settings, prop);
        if (r.concept) next.set(f.path, { concept: r.concept, cards: r.cards, missing: r.missing });
      }
    }
    // A note that changed while the others were read was read again by noteChanged: that reading is the newer.
    for (const p of this.touched ?? []) { const c = this.concepts.get(p); if (c) next.set(p, c); else next.delete(p); }
    this.touched = null;
    this.concepts = next;
    await this.readLists();
    this.basic.clear();
    for (const f of this.basicFiles()) await this.readBasic(f);
    await this.sync();
  }

  /** One note changed (metadata cache): re-read it if it is, or was, a concept note. */
  async noteChanged(f: TFile): Promise<void> {
    this.touched?.add(f.path);
    const prop = this.plugin.noteCardSettings().property;
    const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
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
  private settleSoon(): void {
    if (this.settling !== null) window.clearTimeout(this.settling);
    this.settling = window.setTimeout(() => {
      this.settling = null;
      void this.sync().then(() => this.plugin.refresh(), (e: Error) => { console.error('Custom SRS: vocabulary', e); this.plugin.refresh(); });
    }, 300);
  }

  /** A note was renamed in Obsidian: its concept keeps its id and history. */
  async renamed(oldPath: string, newPath: string): Promise<void> {
    const c = this.concepts.get(oldPath);
    if (c) { this.concepts.delete(oldPath); this.concepts.set(newPath, { ...c, concept: { ...c.concept, path: newPath } }); }
    const l = this.lists.get(oldPath);
    if (l) { this.lists.delete(oldPath); this.lists.set(newPath, l); }
    const b = this.basic.get(oldPath);
    if (b) { this.basic.delete(oldPath); this.basic.set(newPath, b); }
    const id = this.state().paths[oldPath];
    if (id && this.plugin.engine && !this.plugin.engine.readOnly) await this.plugin.engine.logOther([{ type: 'concept.moved', unit: { kind: 'concept', id }, data: { from: oldPath, to: newPath, how: 'rename' } }]);
  }

  deleted(path: string): void { if (this.basic.delete(path)) this.settleSoon(); this.concepts.delete(path); if (this.lists.delete(path)) this.source = undefined; }

  /**
   * Log `concept.seen` for new notes, `concept.moved` for notes moved outside Obsidian, `concept.merged` to repair a
   * rename seen as a new note. One at a time; a request during a run runs again after it (none is dropped).
   * Waits a moment first, and checks each note on disk, so a file moved outside Obsidian is not seen in both places
   *.
   */
  private again = false;
  async sync(): Promise<void> {
    if (this.syncing) { this.again = true; return this.syncing; }
    this.syncing = (async () => {
      do {
        this.again = false;
        await new Promise((r) => window.setTimeout(r, 1200));
        const eng = this.plugin.engine;
        if (!eng || eng.readOnly) return;
        // Every note known and none gone: nothing can need logging, so no file is touched (the usual case).
        const st = this.state();
        if ([...this.concepts.keys()].every((p) => p in st.paths) && Object.keys(st.paths).every((p) => this.concepts.has(p))) continue;
        const found: { path: string; headwords: Record<string, string[]> }[] = [];
        const all = [...this.concepts.values()];
        for (let i = 0; i < all.length; i += 100) {
          const part = all.slice(i, i + 100);
          const there = await Promise.all(part.map((c) => this.app.vault.adapter.exists(c.concept.path)));
          part.forEach((c, k) => { if (there[k]) found.push({ path: c.concept.path, headwords: c.concept.headwords }); else this.concepts.delete(c.concept.path); });
        }
        // Worked out inside the write queue: a word you have just written with may have been given its identity meanwhile.
        await this.plugin.serial(async () => {
          const acts = identify(this.state(), found);
          if (!acts.length) return;
          await eng.logOther(acts.map((a) => a.kind === 'seen'
            ? { type: 'concept.seen', unit: { kind: 'concept', id: eng.newId() }, data: { path: a.path, headwords: a.headwords } }
            : a.kind === 'moved'
              ? { type: 'concept.moved', unit: { kind: 'concept', id: a.id }, data: { from: a.from, to: a.to, how: 'matched' } }
              : { type: 'concept.merged', unit: { kind: 'concept', id: a.id }, data: { into: a.into, why: 'a renamed note seen as new' } }));
        });
      } while (this.again);
    })().finally(() => { this.syncing = null; });
    return this.syncing;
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

  private async readLists(): Promise<void> {
    this.lists.clear(); this.source = undefined;
    if (!this.settings.study.on) return;
    for (const f of this.app.vault.getMarkdownFiles()) if (this.isList(f)) await this.readList(f, false);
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
      model = this.picked!.model || s.llm.wordModel || s.llm.model;
    }
    return within(quick((more) => chat(obsidianHttp, { endpoint, model }, messages, 0.2, { max_tokens: maxTokens, ...more })), seconds);
  }

  /** Read a note that was just written, without waiting for Obsidian to index it. */
  private async take(f: TFile): Promise<void> {
    const text = await this.app.vault.read(f);
    const info = getFrontMatterInfo(text);
    const fm = info.exists ? parseYaml(info.frontmatter) as Record<string, unknown> | null : null;
    const r = parseConcept(f.path, text, fm ?? undefined, this.settings, this.plugin.noteCardSettings().property);
    if (!r.concept) throw new Error(`${f.path} could not be read as a word: ${r.problems[0]?.reason ?? 'no reason given'}`);
    this.concepts.set(f.path, { concept: r.concept, cards: r.cards, missing: r.missing });
  }

  /**
   * A note for a word of the base language: a new one, or its parts added to the vocabulary note another language has
   * under that name. A note that is something else is left alone and the new one gets a number.
   */
  async makeOwnNote(d: OwnDraft): Promise<string> {
    const s = this.settings, code = s.base.code, prop = this.plugin.noteCardSettings().property;
    await this.ensureFolder(s.conceptFolder);
    for (let k = 1; ; k++) {
      const path = normalizePath(`${s.conceptFolder}/${conceptFileName(k > 1 ? `${d.word} (${k})` : d.word, s.filePrefix)}`);
      const f = this.app.vault.getAbstractFileByPath(path);
      if (!f && !(await this.app.vault.adapter.exists(path))) { await this.take(await this.app.vault.create(path, ownNote(d, code, prop))); return path; }
      const fm = f instanceof TFile ? this.app.metadataCache.getFileCache(f)?.frontmatter : null;
      if (!(f instanceof TFile) || String(fm?.[prop] ?? '').trim().toLowerCase() !== 'vocab' || fm?.[code]) continue;
      await this.app.vault.process(f, (t) => mergeOwn(t, d, code, s.base.name));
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
    const out = await this.plugin.serial(async () => {
      const there = this.state().paths[path], id = there ?? eng.newId(), unit = { kind: 'concept', id };
      const events = await eng.logOther([
        ...(there ? [] : [{ type: 'concept.seen', unit, data: { path, headwords: this.concepts.get(path)!.concept.headwords } }]),
        ...(meet ? [{ type: 'vocab.exposed', unit, data: { lang: code } }] : []),
        { type: 'vocab.wrote', unit, data: { lang: code, chars: flat.length } },
      ]);
      return { id, events: events.filter((e) => e.type !== 'concept.seen') }; // undo takes back the meeting, not the note's identity
    });
    this.plugin.refresh();
    return out;
  }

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

  review(card: string, rating: Grade, ms: number, predicted: number | null): Promise<SrsEvent[]> {
    return this.log([{ type: 'vocab.review', unit: null, data: { card, rating, ms: Math.round(ms), predicted } }]);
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

  /** Save a sentence: a line in the language's sentence note, and a card in the log. Same sentence twice = one card. */
  async saveSentence(lang: Language, text: string, source: 'generated' | 'mine', english?: string): Promise<boolean> {
    const card = sentenceCardId(lang.code, text);
    if (this.state().sentences[card]) { new Notice('That sentence is already a card.'); return false; }
    const path = normalizePath(sentenceNotePath(this.settings.sentenceNote, lang));
    const line = sentenceLine(text, source, english);
    const f = this.app.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) await this.app.vault.process(f, (t) => `${t.replace(/\n*$/, '')}\n${line}\n`);
    else {
      await this.ensureFolder(path.slice(0, path.lastIndexOf('/')));
      await this.app.vault.create(path, `# ${lang.name} sentences\n\nSaved from practice. The English after each sentence is hidden in reading view.\n\n${line}\n`);
    }
    await this.log([{ type: 'sentence.saved', unit: null, data: { card, lang: lang.code, text: text.trim(), source } }]);
    return true;
  }

  /** The English of saved sentences, read from the sentence note (for the back of a sentence card). */
  async sentenceEnglish(lang: Language, text: string): Promise<string | null> {
    const f = this.app.vault.getAbstractFileByPath(normalizePath(sentenceNotePath(this.settings.sentenceNote, lang)));
    if (!(f instanceof TFile)) return null;
    const want = text.normalize('NFC').trim();
    return parseSentenceNote(await this.app.vault.cachedRead(f)).find((s) => s.text.normalize('NFC').trim() === want)?.english ?? null;
  }

  /** A vault file for an embed name, as seen from a note (`![[apple.jpg]]`). */
  resolve(link: string, from: string): TFile | null {
    return this.app.metadataCache.getFirstLinkpathDest(link, from);
  }

  resourceUrl(link: string, from: string): string | null {
    const f = this.resolve(link, from);
    return f ? this.app.vault.getResourcePath(f) : null;
  }
}
