/**
 * Obsidian adapter: feeds vault events to the engine and draws its answers.
 * Reads canvases through the vault API and never writes one. Its own files live in a hidden `.srs/` (DEFAULT).
 */
import { embeddedNotes } from '../core/embed.ts';
import { type Command, FileSystemAdapter, FileView, ItemView, Menu, Notice, Platform, Plugin, TAbstractFile, TFile, TFolder, normalizePath, setIcon, requireApiVersion, type WorkspaceLeaf } from 'obsidian';
import { Engine } from '../core/engine.ts';
import { logPlace, SerialQueue, SrsFiles } from '../core/files.ts';
import { deviceOfLogFile, LOG_FILE_RX, validDevice } from '../core/log.ts';
import { folderRenameOf, movePath, moveVocabFolders, renameInList, renameInSubjects } from '../core/folders.ts';
import type { Scope } from '../core/groups.ts';
import type { VaultCanvas } from '../core/integrity.ts';
import { isObject, SharedFile, type Change, type Json } from '../core/settings-merge.ts';
import { keep, keptFrom, takeChanges, trimmed, withKept, type Kept } from '../core/settings-relay.ts';
import { VaultStore } from './vault-store.ts';
import { keepFallbacks } from './keep-fallbacks.ts';
import { DEFAULT_EXAM, DEFAULT_SCOPE } from './scope.ts';
import { SrsView, VIEW_TYPE } from './view.ts';
import { carriesTags } from '../core/meta.ts';
import { BrowserView, BROWSER_VIEW } from './browser.ts';
import { SrsSettingTab } from './settings.ts';
import { ReviewSession } from './session.ts';
import { name, slotClass } from './ui.ts';
import { GENERAL_SUBJECTS, AUTHOR_SUBJECTS, type SubjectConfig } from '../core/subjects.ts';
import type { SchedulerSettings } from '../core/schedule.ts';
import { DEFAULT_NOTECARDS, noteInScope, parseNote, summarise, type NoteCardSettings, type ScanSummary } from '../core/notecards.ts';
import { fsrsParamsOf, type FsrsParams } from '../core/steps.ts';
import { DEFAULT_VOCAB, parseConcept, summariseVocab, type VocabSettings, type VocabSummary } from '../core/vocab.ts';
import { LanguageCards } from './language.ts';
import { factSettingsOf, type FactSettings, type FactsToday } from '../core/facts.ts';
import { FactNotes } from './facts.ts';
import { FactView, FACT_VIEW, type Then } from './fact-view.ts';
import { Poems, PoemView, POEM_VIEW } from './poem-view.ts';
import { PoemModal } from './poem-modal.ts';
import { PoemLessons } from './poem-lessons.ts';
import { type Bar, BottomBar, iconOf, linkTo, type LinkTo } from './phone.ts';
import { PoemLearnView, POEM_LEARN_VIEW } from './poem-learn-view.ts';
import { WordDesk } from './words-api.ts';
import { VocabView, VOCAB_VIEW, type Mode, type VocabStart } from './vocab-view.ts';
import { DrillModal } from './drill-modal.ts';
import { FLAGS } from '../core/replay.ts';
import { answeredIn, makesNow, type Extra, type LanguageToday } from '../core/language.ts';
import { AddLanguageModal, BasicWordsModal, ImportModal } from './vocab-modals.ts';
import { MediaModal } from './media-sheet.ts';
import { NewWordModal } from './new-word-modal.ts';
import { sourcesOf } from '../core/look-up.ts';
import { plainEnglish } from '../core/new-word.ts';
import { WordSearch, readDictionary, type DictEntry, type OwnEntry } from '../core/word-search.ts';
import { OwnWordModal } from './own-word-modal.ts';
import { emptyFinding } from './page-own.ts';
import { captured, WORD_LIST_START } from '../core/own-words.ts';

export { VIEW_TYPE };

interface PluginData {
  folder: string;
  scope?: Scope;
  /** Starting values for scheduling where the log sets none. Written once for a new vault (FRESH_DATA). */
  scheduler?: Partial<SchedulerSettings>;
  /** Fold the right sidebar while a review runs. DEFAULT true. */
  foldSidebar?: boolean;
  /** Before Show: hide the cards' body text, or show everything. DEFAULT 'hidden-text'. */
  recallView?: 'hidden-text' | 'off';
  /** Subjects and gate rules. DEFAULT for this vault: AUTHOR_SUBJECTS. */
  subjects?: SubjectConfig;
  /** How flashcards are written in notes. Defaults: DEFAULT_NOTECARDS. */
  notecards?: Partial<NoteCardSettings>;
  /** How they are asked. Defaults: DEFAULT_FACTS. */
  facts?: Partial<FactSettings>;
  /** Learning poems by heart. */
  poems?: { newPerDay?: number };
  /** Languages and vocabulary cards. Defaults: DEFAULT_VOCAB. */
  vocab?: Partial<VocabSettings>;
  /**
   * portal and resize: settings of the canvas tools, which lived here until the split and
   * now belong to the Canvas Tools plugin. Kept untouched in data.json (that plugin copies them on its
   * first start); this plugin no longer reads them.
   */
  /** A log was found in `folder` at some start-up: from then on, a folder with no log stops the plugin instead
   *  of starting a new, empty log. */
  logSeen?: boolean;
  /** You chose to start a new log in `folder` although there is one somewhere else. */
  newLog?: boolean;
  /** What counts on the Canvases page with no plan chosen, on this device: decks switched off (`s:` a subject,
   *  `g:` a group) and the tags a canvas must carry. `types` and `l:` ids are from before SPEC 18 (card types are pages
   *  now) and are no longer read. */
  learn?: { off?: string[]; tags?: string[]; types?: Record<string, boolean>; open?: boolean };
  /** When *Keep going* was last pressed, for each limit. A press lasts for its day. */
  keepGoing?: { canvases?: string; own?: string; others?: string; facts?: string };
  /** What you asked for today beyond the recommended new sentences and words. Only for its day. */
  more?: { day: string; by: Extra };
  /** The panel on this device: the language shown, and pages switched off. */
  panel?: { lang?: string; hide?: string[] };
  /** Your own colours for flags and subjects, as hex. The rest of the UI only ever uses the theme's. */
  flagColors?: Partial<Record<string, string>>;
  subjectColors?: Partial<Record<string, string>>;
  /** Flag names, by colour. DEFAULT the colour's own name. */
  flagNames?: Partial<Record<string, string>>;
  /** Words of your word lists that your notes already use, found once per change of the lists. */
  listUsed?: { hash: string; words: string[] };
  /** Words of the base language put off until tomorrow. */
  putOff?: { day: string; words: string[] };
  /** An unfinished drill: what is left of it, until discarded or the day ends. */
  drill?: DrillState | null;
  [kept: string]: unknown;
}
export interface DrillState { label: string; query: string; cids: string[]; day: string }
export interface LearnCounts { new: number; learning: number; due: number }
/** New vaults keep the plugin's files in a hidden folder Obsidian does not show. */
const HEX = /^#[0-9a-f]{6}$/i;
/** Meeting a word of the base language: read it and write a sentence. DEFAULT 60 s, an estimate. */
const WRITE_SECONDS = 60;
export const HIDDEN_FOLDER = '.srs';
const DEFAULT_DATA: PluginData = { folder: HIDDEN_FOLDER };
/** What a vault that never had the plugin starts with: every canvas, subjects from the top folders, no exam date. Saved
 *  with the first log. A vault set up before 2026-12-23 has no such record and keeps the fallbacks it has always had. */
const FRESH_DATA: Readonly<PluginData> = { folder: HIDDEN_FOLDER, subjects: GENERAL_SUBJECTS, scope: { haem: [], path: [], epi: [] }, scheduler: { examDate: null } };
const DEVICE_KEY = 'canvas-srs-device';
/** On a phone: settings of its own, and those told to the computer (settings-relay.ts). */
const KEPT_KEY = 'canvas-srs-settings';

export default class CanvasSrsPlugin extends Plugin {
  data: PluginData = { ...DEFAULT_DATA };
  engine: Engine | null = null;
  loadError: string | null = null;
  device = '';
  /** Start-up stopped because the log is not where the settings say, or the settings are gone: the folders that hold one. */
  logChoice: string[] | null = null;
  /** data.json was there when the plugin loaded. */
  private hadSettings = true;
  private queue = new SerialQueue();
  private file = new SharedFile(() => this.readSettings(), (d) => this.writeSettings(d),
    // Beside a computer a phone never writes the file both read: iCloud would keep only one of two copies.
    () => (Platform.isMobile && this.engine?.keeps === false ? (c) => this.passOn(c) : null));
  private kept(): Kept { return keptFrom(this.app.loadLocalStorage(KEPT_KEY)); }
  private keepHere(k: Kept): void { this.app.saveLocalStorage(KEPT_KEY, k.here.length || k.passed.length ? k : null); }
  private savedDevice(): string { return (this.app.loadLocalStorage(DEVICE_KEY) as string | null) ?? ''; }
  private async readSettings(): Promise<unknown> {
    const d: unknown = await this.loadData();
    return Platform.isMobile && isObject(d) ? withKept(d, this.kept(), this.savedDevice()) : d;
  }
  private async writeSettings(d: unknown): Promise<void> {
    if (!Platform.isMobile) { await this.saveData(d); return; }
    const last = this.kept().passed.at(-1)?.key; // they are in what is written now
    await this.saveData(last && isObject(d) ? { ...d, synced: { ...(isObject(d.synced) ? d.synced : {}), [this.savedDevice()]: last } } : d);
    this.keepHere({ here: [], passed: [] });
  }
  /** On a phone: kept here at once, and told to the computer in this phone's log. */
  private passOn(changes: Change[]): void {
    const eng = this.engine!;
    this.keepHere(keep(this.kept(), changes, () => eng.newId()));
    this.tellSettings();
  }
  /** What is kept and not in the log yet, because a write failed or Obsidian was closed, is logged now. */
  private tellSettings(): void {
    const eng = this.engine;
    if (!eng || eng.readOnly || !this.kept().passed.length) return;
    void this.serial(async () => {
      const said = new Set(eng.events.filter((e) => e.type === 'settings.changed').map((e) => e.data.key));
      const left = this.kept().passed.filter((p) => !said.has(p.key));
      if (left.length) await eng.logOther(left.map((p) => ({ type: 'settings.changed', unit: null, data: { key: p.key, changes: p.changes } })));
    }).catch((e: Error) => console.error('Custom SRS: settings not logged, tried again at the next start', e));
  }
  /** The computer writes what a phone changed into data.json; the phone forgets what has been taken over. */
  private async takeSettings(): Promise<void> {
    const eng = this.engine;
    if (!eng) return;
    if (Platform.isMobile && !eng.keeps) { this.keepHere(trimmed(this.kept(), this.data, this.device)); this.tellSettings(); return; }
    const next = takeChanges(this.data, eng.events, this.device);
    if (!next) return;
    const was = this.replaceSettings(next);
    await this.saveSettings();
    this.settingsChanged(was);
  }
  private openCanvases = new Set<string>();
  /** The title-bar tick on each canvas view, recoloured to show whether that canvas is signed off. */
  private actions = new WeakMap<object, HTMLElement>();
  /** The current-year button beside the tick, per canvas view. */
  private capActions = new WeakMap<object, HTMLElement>();
  private flagActions = new WeakMap<object, HTMLElement>();
  private statusEl: HTMLElement | null = null;
  private settingTab: SrsSettingTab | null = null;
  session: ReviewSession | null = null;
  /** Language cards; null until the engine has started. */
  languages: LanguageCards | null = null;
  /** For the words you meet, here and in other plugins. */
  readonly words: WordDesk = new WordDesk(this);
  /** Flashcards in notes; null until the engine has started. */
  facts: FactNotes | null = null;
  /** SPEC 28: beside the rest, and never part of it: nothing of it is scheduled, counted or logged. */
  readonly poems = new Poems(this);
  /** The poems you learn by heart; null until the log is open. */
  lessons: PoemLessons | null = null;

  /** Every command has an icon: without one a phone draws a question mark in its bars. */
  addCommand(c: Command): Command { return super.addCommand({ icon: iconOf(c.id), ...c }); }

  /** The bar at the bottom of a phone's screen, away while a card is asked. */
  readonly bottomBar = new BottomBar({
    bar: () => (Platform.isPhone ? (this.app as unknown as { mobileNavbar?: Bar | null }).mobileNavbar : null),
    asking: () => this.asking(),
    mark: (away) => document.body.toggleClass('csrs-asking', away),
  });
  /** A card is on the screen and nothing lies over it. */
  private asking(): boolean {
    const { workspace } = this.app, v = workspace.getActiveViewOfType(ItemView);
    if (!v || !workspace.leftSplit?.collapsed || !workspace.rightSplit?.collapsed) return false;
    if (v instanceof VocabView || v instanceof FactView || v instanceof PoemLearnView) return v.progress() !== null;
    const at = this.session?.currentPath;
    return !!at && workspace.getActiveFile()?.path === at;
  }
  /** Start-up is over, well or not. */
  private hasStarted: () => void = () => {};
  private readonly started: Promise<void> = new Promise((done) => { this.hasStarted = done; });
  /** From outside Obsidian: an icon, a control, a shortcut. It opens; it never rates or writes. */
  private async fromLink(to: LinkTo): Promise<void> {
    if (to !== 'word') await this.openView(); // says "starting" while the vault is read
    await this.started;
    if (!this.engine || !this.languages || to === 'today') return;
    if (to === 'learn') this.startLearn(); else if (to === 'word') { if (!activeDocument.querySelector('.csrs-newword-modal')) this.newWord(); } else if (to === 'poems') await this.openPoems(); else await this.openVocab('sentences');
  }

  async onload(): Promise<void> {
    const saved = await this.file.load<Partial<PluginData>>();
    this.hadSettings = !!saved;
    this.data = saved ? { ...DEFAULT_DATA, ...saved } : structuredClone(FRESH_DATA);
    this.paintWindow(document);
    this.registerView(VIEW_TYPE, (leaf: WorkspaceLeaf) => new SrsView(leaf, this));
    this.registerView(VOCAB_VIEW, (leaf: WorkspaceLeaf) => new VocabView(leaf, this));
    this.registerView(FACT_VIEW, (leaf: WorkspaceLeaf) => new FactView(leaf, this));
    this.registerView(POEM_VIEW, (leaf: WorkspaceLeaf) => new PoemView(leaf, this));
    this.registerView(POEM_LEARN_VIEW, (leaf: WorkspaceLeaf) => new PoemLearnView(leaf, this));
    this.registerView(BROWSER_VIEW, (leaf: WorkspaceLeaf) => new BrowserView(leaf, this));
    this.addRibbonIcon('layers', 'Open Custom SRS', () => { void this.openView(); });
    this.addRibbonIcon('languages', 'Add a word', () => this.newWord());
    this.addRibbonIcon('feather', 'Poems', () => { void this.openPoems(); });
    this.addCommand({ id: 'poems-open', name: 'Poems: open', callback: () => { void this.openPoems(); } });
    this.addCommand({ id: 'poems-learn', name: 'Poems: learn by heart', checkCallback: (c) => { const ok = !!this.lessons?.today().learning; if (ok && !c) void this.openPoemLearn(null); return ok; } });
    this.addCommand({ id: 'poems-find', name: 'Poems: find a poem', callback: () => new PoemModal(this.app, this).open() });
    this.addCommand({ id: 'open-view', name: 'Open view', callback: () => { void this.openView(); } });
    this.addCommand({ id: 'start-review', name: 'Learn (everything waiting: words, facts, then canvases)', callback: () => { void this.openView(); this.startLearn(); } });
    this.addCommand({ id: 'facts-learn', name: 'Facts: learn facts only', checkCallback: (c) => { const ok = !!this.facts; if (ok && !c) void this.openFacts(); return ok; } });
    this.addCommand({ id: 'new-drill', name: 'New drill…', callback: () => this.openDrill() });
    this.addCommand({
      id: 'mark-reviewed', name: 'Sign off (this canvas)',
      checkCallback: (checking) => this.onActiveCanvas(checking, (p) => this.markReviewed(p)),
    });
    this.addCommand({
      id: 'unsign', name: 'Undo sign-off (this canvas)',
      checkCallback: (checking) => this.onActiveCanvas(checking, (p) => this.run(() => this.engine!.unsign(p), 'Sign-off undone')),
    });
    // Flags: one command per colour, for the canvas or word card on screen; the same colour again clears it.
    FLAGS.forEach((color, i) => this.addCommand({
      id: `flag-${color}`, name: `Flag ${i + 1}: ${color}`,
      checkCallback: (checking) => {
        if (this.session?.currentPath) { if (!checking) this.session.toggleFlag(color); return true; }
        return this.onActiveCanvas(checking, (p) => this.run(async () => { await this.engine!.setFlag([p], this.engine!.flagOf(p) === color ? null : color); }));
      },
    }));
    // Review keys as commands, so they can be bound to global hotkeys (Settings, Hotkeys).
    const reviewCmd = (id: string, nm: string, when: (s: ReviewSession) => boolean, act: (s: ReviewSession) => void) => this.addCommand({
      id, name: nm, checkCallback: (checking) => { const s = this.session; const ok = !!s && when(s); if (ok && !checking) act(s); return ok; },
    });
    reviewCmd('reveal', 'Learn: show canvas', (s) => !s.done && !s.revealed, (s) => s.reveal());
    // With two buttons, Again and Good stand for Fail and Pass; Hard and Easy are not offered.
    const asKey = (s: ReviewSession, k: string) => (s.ratingKeys().includes(k) ? k : ({ again: 'fail', good: 'pass' } as Record<string, string>)[k]);
    for (const [k, label] of [['again', 'Again'], ['hard', 'Hard'], ['good', 'Good'], ['easy', 'Easy']] as const) {
      reviewCmd(`rate-${k}`, `Learn: rate ${label}`, (s) => s.mode === 'review' && s.revealed && !!asKey(s, k), (s) => s.rate(asKey(s, k)));
    }
    reviewCmd('end-review', 'Learn: end session', () => true, (s) => void s.end());
    this.addCommand({ id: 'undo-rating', name: 'Undo last rating (or, while reading, the last sign-off)', checkCallback: (checking) => {
      const s = this.session;
      const ok = s?.mode === 'learn' ? s.signed.length > 0 : !!this.engine?.lastReview();
      if (ok && !checking) {
        if (s && (s.mode === 'learn' || s.made(this.engine!.lastReview()?.event))) s.undo();
        else this.run(async () => { const u = await this.engine!.undoLastReview(); if (u) this.notice(`Undone: rating of ${u.path ? name(u.path) : 'a canvas'}`); });
      }
      return ok;
    } });
    // Language cards.
    const ready = (checking: boolean, act: () => void) => { const ok = !!this.languages; if (ok && !checking) act(); return ok; };
    this.addCommand({ id: 'vocab-review', name: 'Languages: learn sentences and words only', checkCallback: (c) => ready(c, () => void this.openVocab('review')) });
    this.addCommand({ id: 'vocab-learn', name: 'Languages: learn new words only', checkCallback: (c) => ready(c, () => void this.openVocab('learn')) });
    this.addCommand({ id: 'vocab-sentences', name: 'Languages: sentence session', checkCallback: (c) => ready(c, () => void this.openVocab('sentences')) });
    this.addCommand({ id: 'vocab-practice', name: 'Languages: practise sentences', checkCallback: (c) => ready(c, () => void this.openVocab('practice')) });
    this.addCommand({ id: 'vocab-basic-words', name: 'Languages: basic words list', checkCallback: (c) => ready(c, () => new BasicWordsModal(this.app, this).open()) });
    this.addCommand({ id: 'vocab-new-concept', name: 'Languages: add a word', checkCallback: (c) => ready(c, () => this.newWord()) });
    const study = (checking: boolean, act: () => void) => { const ok = !!this.languages && this.vocabSettings().study.on; if (ok && !checking) act(); return ok; };
    this.addCommand({ id: 'own-find-word', name: 'Languages: find a word for what you mean', checkCallback: (c) => study(c, () => void this.findWord()) });
    this.addCommand({ id: 'own-capture-word', name: 'Languages: add the selected or copied word (jargon)', checkCallback: (c) => study(c, () => void this.captureWord()) });
    this.addCommand({ id: 'open-browser', name: 'Browse canvases and cards', callback: () => void this.openBrowser() });
    this.addCommand({ id: 'vocab-add-language', name: 'Languages: add a language to your vocabulary notes', checkCallback: (c) => ready(c, () => new AddLanguageModal(this.app, this).open()) });
    this.addCommand({ id: 'vocab-import', name: 'Languages: import vocabulary (CSV, JSON, Anki text)', checkCallback: (c) => ready(c, () => new ImportModal(this.app, this).open()) });
    this.addCommand({
      id: 'vocab-media', name: 'Languages: find pictures, sound and IPA (this concept)',
      checkCallback: (checking) => {
        const f = this.app.workspace.getActiveFile();
        const ok = !!f && !!this.languages?.conceptAt(f.path);
        if (ok && !checking) this.openMediaHelper(f.path);
        return ok;
      },
    });
    if (!Platform.isMobile) { // a phone has no status bar
      this.statusEl = this.addStatusBarItem();
      this.statusEl.addClass('csrs-status');
      this.statusEl.onclick = () => { void this.openView(); };
    }
    this.settingTab = new SrsSettingTab(this.app, this);
    this.addSettingTab(this.settingTab);
    this.registerObsidianProtocolHandler('custom-srs', (p) => void this.fromLink(linkTo(p)));
    if (Platform.isPhone) {
      const look = () => this.bottomBar.update();
      this.registerEvent(this.app.workspace.on('layout-change', look));
      this.registerEvent(this.app.workspace.on('active-leaf-change', look));
      // A drawer that closes over a card says nothing; the class on the workspace is all there is to see.
      const drawers = new MutationObserver(look);
      drawers.observe(this.app.workspace.containerEl, { attributes: true, attributeFilter: ['class'] });
      this.register(() => drawers.disconnect());
      this.registerDomEvent(window, 'keyboardDidShow' as keyof WindowEventMap, () => this.bottomBar.keyboard(true));
      this.registerDomEvent(window, 'keyboardDidHide' as keyof WindowEventMap, () => this.bottomBar.keyboard(false));
    }
    this.app.workspace.onLayoutReady(() => { void this.start().finally(() => this.hasStarted()); });
  }

  /** Start a review on the canvas. One session at a time. */
  async startSession(cids: string[], label: string, mode: 'review' | 'learn' = 'review', drill = false): Promise<void> {
    if (!this.engine || !cids.length) return;
    if (this.session) await this.session.end();
    this.session = new ReviewSession(this, cids, label, mode, drill);
    this.refresh();
    await this.session.start();
  }

  sessionEnded(s: ReviewSession): void {
    if (this.session === s) this.session = null;
    if (s.drill && this.data.drill) {
      // What is left of a drill stays on Today until discarded or the day ends.
      const left = [...new Set(s.cids.slice(s.i))];
      this.data.drill = left.length ? { ...this.data.drill, cids: left } : null;
      void this.saveSettings();
    }
    this.refresh();
  }

  // ---- Learn --------------------------------------------------------------------------

  /**
   * What counts for canvases: the active plan alone when there is one, otherwise the subjects and tags ticked
   * on the sheet. Everything that counts or starts canvases asks this, so no two numbers can follow different rules.
   */
  scope(): { off: Set<string>; tags: string[] } {
    if (this.engine?.activePlan()) return { off: new Set(), tags: [] };
    // data.json is this device's and could be damaged or hand-edited: anything not of the expected shape counts as "all on".
    const l = (this.data.learn && typeof this.data.learn === 'object' ? this.data.learn : {});
    const strings = (x: unknown) => (Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string') : []);
    // A group is saved by its parent's name: one renamed since is still the same group.
    const eng = this.engine;
    return { off: new Set(strings(l.off).filter((x) => !x.startsWith('l:')).map((x) => eng?.deckNow(x) ?? x)), tags: strings(l.tags) };
  }

  /** Whether a canvas is in the chosen subjects, groups and tags (the plan and curricula are the engine's to apply). */
  inScope(path: string, sc = this.scope()): boolean {
    const eng = this.engine;
    return !!eng && eng.inDecks(path, sc.off) && (!sc.tags.length || carriesTags(eng.tagsOf(path), sc.tags));
  }

  async setScope(patch: { off?: Iterable<string>; tags?: string[] }): Promise<void> {
    this.data.learn = { ...this.data.learn, ...(patch.off ? { off: [...new Set(patch.off)].sort() } : {}), ...(patch.tags ? { tags: patch.tags } : {}) };
    await this.saveSettings();
    this.refresh();
  }

  /** Choose a plan (null: none). Its curricula are ticked again as they were when it was saved. */
  choosePlan(id: string | null): void {
    const eng = this.engine;
    if (!eng) return;
    this.run(async () => {
      await eng.setActivePlan(id);
      const plan = eng.activePlan();
      if (plan?.curricula) await this.tickCurricula(plan.curricula, plan.noCurriculum !== false);
    });
  }

  private async tickCurricula(current: string[], noCurriculum: boolean): Promise<void> {
    const eng = this.engine!;
    const now = eng.studyingNow();
    if (now.length === current.length && now.every((x) => current.includes(x)) && eng.countsUnlabelled() === noCurriculum) return;
    const cfg: SubjectConfig = { ...AUTHOR_SUBJECTS, ...this.data.subjects, current, noCurriculum };
    this.data.subjects = structuredClone(cfg);
    await this.saveSettings();
    await eng.setSubjects(cfg);
  }

  /** Canvases to learn now, in what counts; `also` narrows further (one subject). */
  canvasQueue(also: (path: string) => boolean = () => true): ReturnType<Engine['learnQueue']> | null {
    const sc = this.scope();
    return this.engine?.learnQueue((p) => this.inScope(p, sc) && also(p)) ?? null;
  }

  /** Words and sentences now: the queue, the words to meet, and when more come. Null when no language is being learnt. */
  wordsNow(): LanguageToday | null {
    const lc = this.languages;
    if (!lc?.learning.length) return null;
    try { return lc.todayWork(); } catch (e) { console.error('Custom SRS: words', e); return null; }
  }

  /** Minutes word and sentence cards are expected to take; `write` of them are new words you write a sentence with. */
  wordMinutes(cards: number, write = 0): number { return ((cards - write) * this.vocabSettings().secondsPerCard + write * WRITE_SECONDS) / 60; }
  /** Minutes for all of it, or for one language: the sentences of a course come round several times, each for about half a card (DEFAULT). */
  languageMinutes(w: LanguageToday, lang?: string): number {
    const lc = this.languages!, is = (l: string) => !lang || l === lang, own = this.vocabSettings().base.code;
    const cards = w.queue.filter((q) => is(q.lang) && q.sentence?.source !== 'course').length + Object.entries(w.next).reduce((n, [l, xs]) => n + (is(l) ? xs.length : 0), 0);
    const steps = lc.foreign.filter((l) => is(l.code)).reduce((n, l) => n + lc.courseSteps(l.code, w), 0);
    const makes = makesNow(w, lang);
    return this.wordMinutes(cards + steps / 2 + makes, (is(own) ? this.toWrite(w) : 0) + makes);
  }
  /** New words of the base language in what waits now. */
  toWrite(w: LanguageToday | null): number { return this.vocabSettings().study.on ? w?.next[this.vocabSettings().base.code]?.length ?? 0 : 0; }

  /** Facts now; null until the notes have been read. */
  factsNow(): FactsToday | null {
    if (!this.facts?.ready) return null;
    try { return this.facts.todayWork(); } catch (e) { console.error('Custom SRS: facts', e); return null; }
  }
  factMinutes(cards: number): number { return (cards * this.factSettings().secondsPerCard) / 60; }

  /**
   * New, Learning and Due: canvases, words, facts, and together, with the minutes each needs. A word not yet met counts as New,
   * since Learn shows it whole and then asks for it.
   */
  learnCounts(w = this.wordsNow(), f = this.factsNow()): { canvas: LearnCounts; words: LearnCounts; facts: LearnCounts; total: LearnCounts; canvasMinutes: number; wordMinutes: number; factMinutes: number } {
    const q = this.canvasQueue();
    const canvas = q ? q.counts : { new: 0, learning: 0, due: 0 };
    const words = w ? { ...w.counts } : { new: 0, learning: 0, due: 0 };
    if (w) for (const xs of [...Object.values(w.next), ...Object.values(w.meet)]) words.new += xs.length;
    words.due += makesNow(w);
    const facts = f?.counts ?? { new: 0, learning: 0, due: 0 };
    return { canvas, words, facts, factMinutes: this.factMinutes(facts.new + facts.learning + facts.due),
      total: { new: canvas.new + words.new + facts.new, learning: canvas.learning + words.learning + facts.learning, due: canvas.due + words.due + facts.due },
      canvasMinutes: q ? this.canvasMinutes(q.queue.map((e) => e.path)) : 0, wordMinutes: w ? this.languageMinutes(w) : 0 };
  }

  canvasMinutes(paths: readonly string[]): number {
    const eng = this.engine;
    if (!eng || !paths.length) return 0;
    const pace = eng.todayPlan().pace.secondsPerNode;
    return paths.reduce((m, p) => m + ((eng.nodesOf(p) ?? 0) * pace) / 60, 0);
  }

  /** Learn: words and sentences first, then facts (short cards), then canvases. */
  startLearn(): void {
    const w = this.wordsNow();
    const words = w ? w.queue.length + [...Object.values(w.next), ...Object.values(w.meet)].reduce((n, x) => n + x.length, makesNow(w)) : 0;
    const facts = this.factsNow()?.queue.length ?? 0, canvases = this.canvasQueue()?.queue.length ?? 0;
    const some = (n: number, one: string, many = `${one}s`) => (n ? `${n} ${n === 1 ? one : many}` : ''), last = some(canvases, 'canvas', 'canvases');
    // The canvases are worked out again when you get there: time has passed and some may have changed.
    const toCanvases: Then = canvases ? { label: 'Continue with the canvases', detail: `then ${last}`, run: () => this.startCanvases() } : null;
    if (words) void this.openVocab('review', undefined, { then: facts ? { label: 'Continue with the facts', detail: `then ${[some(facts, 'fact'), last].filter(Boolean).join(', ')}`, run: () => void this.openFacts(null, toCanvases) } : toCanvases });
    else if (facts) void this.openFacts(null, toCanvases);
    else this.startCanvases();
  }

  /** Cards held back by the daily minutes alone: words (of one language, if given) and canvases. */
  heldBack(w = this.wordsNow(), lang?: string): { words: number; canvases: number; facts: number } {
    const words = Object.entries(w?.over ?? {}).reduce((n, [l, k]) => n + (!lang || l === lang ? k : 0), 0);
    return { words, canvases: lang ? 0 : this.canvasQueue()?.over ?? 0, facts: lang ? 0 : this.factsNow()?.over ?? 0 };
  }

  /** You want more than the daily minutes today: they start again from now, only where something is held back. */
  async keepGoing(what: { words?: boolean; canvases?: boolean; facts?: boolean; lang?: string }): Promise<void> {
    const eng = this.engine;
    if (!eng) return;
    const now = eng.nowIso(), k = { ...this.data.keepGoing };
    if (what.words) for (const l of Object.keys(this.wordsNow()?.over ?? {})) if (!what.lang || l === what.lang) k[this.languages!.isOwn(l) ? 'own' : 'others'] = now;
    if (what.facts && this.factsNow()?.over) k.facts = now;
    if (what.canvases && this.canvasQueue()?.over) { k.canvases = now; eng.keepGoingFrom = now; }
    this.data.keepGoing = k;
    await this.saveSettings();
    this.refresh();
  }

  /** Learn canvases only: all that count, or those of one subject. */
  startCanvases(label = 'Learn', also?: (path: string) => boolean): void {
    const cids = (this.canvasQueue(also)?.queue ?? []).map((e) => e.cid);
    if (cids.length) void this.startSession(cids, label); else this.notice('No canvases to learn now.');
  }

  /** The session running anywhere, for the bar at the foot of the panel. */
  running(): { title: string; detail: string; part: number; focus: () => void; end: () => void } | null {
    const s = this.session;
    if (s) {
      const word = s.mode === 'learn' ? 'Reading' : s.drill ? 'Drill' : 'Learning';
      return { title: s.label === 'Learn' ? word : `${word}: ${s.label}`, detail: s.done ? 'Finished' : `${s.i + 1} of ${s.cids.length}`,
        part: s.cids.length ? Math.min(1, s.i / s.cids.length) : 0, focus: () => s.focus(), end: () => void s.end() };
    }
    for (const leaf of [...this.app.workspace.getLeavesOfType(VOCAB_VIEW), ...this.app.workspace.getLeavesOfType(FACT_VIEW), ...this.app.workspace.getLeavesOfType(POEM_LEARN_VIEW)]) {
      const v = leaf.view;
      const p = v instanceof VocabView || v instanceof FactView || v instanceof PoemLearnView ? v.progress() : null;
      if (p) return { ...p, focus: () => this.app.workspace.setActiveLeaf(leaf, { focus: true }), end: () => leaf.detach() };
    }
    return null;
  }

  /** Start a drill: a temporary deck, kept until finished, discarded, or the day ends. */
  async startDrill(cids: string[], label: string, query: string): Promise<void> {
    const eng = this.engine;
    if (!eng || !cids.length) return;
    // A drill still open ends first: ending it writes down what is left of it, which would otherwise replace this one.
    if (this.session) await this.session.end();
    this.data.drill = { label, query, cids: [...cids], day: eng.today() };
    void this.saveSettings();
    this.run(() => eng.drillStarted(query, cids.length));
    await this.startSession(cids, label, 'review', true);
  }

  /** The unfinished drill, if it is from today. */
  currentDrill(): DrillState | null {
    const d = this.data.drill;
    if (!d || !this.engine) return null;
    const ok = typeof d === 'object' && typeof d.label === 'string' && typeof d.query === 'string' && typeof d.day === 'string'
      && Array.isArray(d.cids) && d.cids.every((c) => typeof c === 'string');
    if (!ok) { this.data.drill = null; void this.saveSettings(); return null; }
    if (d.day !== this.engine.today()) { this.data.drill = null; void this.saveSettings(); return null; }
    return d;
  }

  discardDrill(): void { this.data.drill = null; void this.saveSettings(); this.refresh(); }

  /** A new drill: from the browser's selection in a dialog, otherwise the sheet on the Canvases page. */
  openDrill(paths?: string[]): void {
    if (paths) { new DrillModal(this.app, this, paths).open(); return; }
    void this.openView().then((v) => v?.show('canvases', 'drill'));
  }

  // ---- flags ------------------------------------------------------------------------

  flagName(color: string): string {
    const n = this.data.flagNames && typeof this.data.flagNames === 'object' ? this.data.flagNames[color] : undefined;
    return (typeof n === 'string' && n.trim()) || color[0].toUpperCase() + color.slice(1);
  }

  /** A menu of the seven flags (with their names and Cmd+1 to 7), and No flag. */
  flagMenu(evt: MouseEvent, current: string | null, pick: (color: string | null) => void): void {
    const m = new Menu();
    FLAGS.forEach((c, i) => m.addItem((it) => {
      it.setTitle(Platform.isMobile ? this.flagName(c) : `${this.flagName(c)}  ⌘${i + 1}`).setIcon('flag').setChecked(current === c).onClick(() => pick(c));
      (it as unknown as { dom?: HTMLElement }).dom?.addClass(`csrs-flag-${c}`);
    }));
    if (current) { m.addSeparator(); m.addItem((it) => it.setTitle('No flag').setIcon('flag-off').onClick(() => pick(null))); }
    m.showAtMouseEvent(evt);
  }

  /** Your colours for flags, as CSS variables on the page body; without one a flag keeps the theme's own colour of that name. */
  paintCustomColors(clear = false): void {
    for (const doc of this.docs) for (const f of FLAGS) {
      const c = clear ? undefined : this.data.flagColors?.[f];
      if (c && HEX.test(c)) doc.body.style.setProperty(`--csrs-user-flag-${f}`, c); else doc.body.style.removeProperty(`--csrs-user-flag-${f}`);
    }
  }
  /** The pages your colours are painted on: the main window, pop-out windows, and settings (its own window since Obsidian 1.15). */
  private readonly docs = new Set<Document>();
  paintWindow(doc: Document): void { if (!this.docs.has(doc)) { this.docs.add(doc); this.paintCustomColors(); } }

  /** A subject's colour on a dot or bar: your choice, or its slot among the theme's colours. */
  paintSubject(el: HTMLElement, subject: string | null): void {
    if (subject === null || !this.engine) return;
    const c = this.data.subjectColors?.[subject];
    if (c && HEX.test(c)) el.style.setProperty('--csrs-dot', c);
    const slot = slotClass(this.engine.slotOf(subject));
    if (slot) el.addClass(slot);
  }

  refreshFlags(_path?: string): void { this.paintActions(); }

  onunload(): void { void this.windDown().catch((e: Error) => console.error('Custom SRS: unload', e)); }

  /** Obsidian waits for nothing: what comes before the first await is done when onunload returns. */
  private async windDown(): Promise<void> {
    this.paintCustomColors(true);
    this.bottomBar.leave();
    // The buttons at the top of open canvases: the next copy of the plugin, after an update say, brings its own.
    for (const { view } of this.app.workspace.getLeavesOfType('canvas')) for (const made of [this.actions, this.capActions, this.flagActions]) { made.get(view)?.remove(); made.delete(view); }
    // Before anything else is awaited: a timer left running would write to the log beside the next copy of the plugin.
    this.languages?.unload();
    this.facts?.unload();
    this.lessons?.unload();
    if (this.burstTimer !== null) { window.clearTimeout(this.burstTimer); this.burstTimer = null; }
    if (this.session) await this.session.end();
    // Judge every canvas you edited and still has open: best effort, before the log is closed.
    const eng = this.engine;
    if (eng) for (const p of eng.dirtyPaths()) await this.queue.run(() => eng.canvasClosed(p)).catch(console.error);
  }

  // ---- start-up --------------------------------------------------------------------------------

  /** On a phone, stopped because the settings are still in iCloud: once they are here it starts by itself. */
  async settingsHere(): Promise<void> {
    if (this.engine || this.hadSettings || !this.logChoice) return;
    const saved = await this.file.load<Partial<PluginData>>();
    if (!saved) return;
    this.hadSettings = true; this.logChoice = null; this.loadError = null;
    this.data = { ...DEFAULT_DATA, ...saved };
    await this.start();
  }
  /** On a phone: logs that are still in iCloud are given a moment (DEFAULT 20 s), so that the first screen counts right. */
  private async logsHere(store: VaultStore): Promise<void> {
    for (let i = 0; i < 20; i++) {
      const away = (await store.away(this.data.folder)).filter((n) => LOG_FILE_RX.test(n));
      if (!away.length) return;
      await new Promise((r) => window.setTimeout(r, 1000));
    }
  }

  private async start(): Promise<void> {
    try {
      const adapter = this.app.vault.adapter;
      // A phone has no Node: store.ts is loaded on a computer only.
      const mac = !Platform.isMobile && adapter instanceof FileSystemAdapter ? await import('./store.ts') : null;
      this.device = this.deviceId(mac ? mac.computerName() : Platform.isIosApp ? (Platform.isPhone ? 'iphone' : 'ipad') : Platform.isPhone ? 'phone' : 'tablet');
      const store = mac ? new mac.FsStore((adapter as FileSystemAdapter).getBasePath()) : new VaultStore(adapter);
      if (store instanceof VaultStore) await this.logsHere(store);
      // Never a new, empty log beside your history: when the log is not where it should be, stop and ask (logPlace).
      const holdsLog = async (d: string) => (await store.list(d)).some((n) => deviceOfLogFile(n) !== null);
      const here = (await store.list(this.data.folder)).some((n) => LOG_FILE_RX.test(n)), elsewhere: string[] = [];
      if (!here) {
        // Hidden folders are not in Obsidian's file list: look in the usual ones directly.
        const seen = this.app.vault.getFiles().filter((f) => deviceOfLogFile(f.name) !== null).map((f) => f.parent?.path ?? '');
        for (const d of new Set([...seen, HIDDEN_FOLDER, 'year 4/_srs', '_srs'])) if (d !== this.data.folder && await holdsLog(d)) elsewhere.push(d);
      }
      const stop = logPlace({ folder: this.data.folder, saved: this.hadSettings, logSeen: !!this.data.logSeen, newLog: !!this.data.newLog, here, elsewhere });
      if (stop) {
        this.logChoice = here ? [this.data.folder] : elsewhere;
        throw new Error(stop);
      }
      const files = new SrsFiles(store, this.data.folder, this.device, { helper: !mac });
      const engine = new Engine({
        files, scope: this.data.scope ?? DEFAULT_SCOPE, subjects: { ...AUTHOR_SUBJECTS, ...this.data.subjects }, scheduler: this.data.scheduler ?? { examDate: DEFAULT_EXAM },
        linkResolves: (target, from) => this.linkResolves(target, from),
        noteText: (file) => this.embedded.get(file) ?? null,
      });
      const vault: VaultCanvas[] = [];
      for (const f of this.app.vault.getFiles()) if (f.extension === 'canvas') vault.push(await this.readCanvas(f));
      const from = this.data.keepGoing?.canvases;
      engine.keepGoingFrom = typeof from === 'string' ? from : null;
      await this.queue.run(() => engine.open(vault));
      this.engine = engine;
      if (files.hasLog && !this.data.logSeen && engine.keeps) { this.data.logSeen = true; delete this.data.newLog; await this.saveSettings(); }
      if (files.hasLog && engine.keeps && this.hadSettings && keepFallbacks(this.data, DEFAULT_SCOPE, DEFAULT_EXAM)) await this.saveSettings();
      // Listen from here on, then look once more: a canvas renamed, made or deleted while the vault was being read
      // would otherwise be missed until the next start.
      this.registerVaultEvents();
      this.catchUp(vault);
      await this.moveWordSettingsToLog(engine);
      await this.takeSettings();
      this.languages = new LanguageCards(this);
      this.facts = new FactNotes(this);
      this.lessons = new PoemLessons(this);
      // Listen before reading: Obsidian may still be indexing (a new or large vault), and a note indexed while the
      // others are read would be missed until the next start.
      this.registerEvent(this.app.metadataCache.on('changed', (f) => {
        if (f.extension !== 'md') return;
        if (this.languages) void this.languages.noteChanged(f).catch((e: Error) => console.error(e));
        if (this.facts) void this.facts.noteChanged(f).catch((e: Error) => console.error('Custom SRS: facts', e));
        void this.lessons?.noteChanged(f).catch((e: Error) => console.error('Custom SRS: poems', e));
      }));
      this.registerEvent(this.app.metadataCache.on('resolved', () => { this.languages?.checkComplete(); this.facts?.checkComplete(); this.lessons?.checkComplete(); }));
      await this.languages.scanAll().catch((e: Error) => { console.error(e); new Notice(`Custom SRS: language cards not read: ${e.message}`, 8000); });
      await this.facts.scanAll().catch((e: Error) => { console.error(e); new Notice(`Custom SRS: facts not read: ${e.message}`, 8000); });
      await this.lessons.readAll().catch((e: Error) => { console.error(e); new Notice(`Custom SRS: poems not read: ${e.message}`, 8000); });
      this.trackOpenCanvases();
      this.watchDevices();
      const inbox = engine.vaultCheck();
      if (engine.readOnly) new Notice(`Custom SRS is read only: ${engine.readOnly}`, 0);
      else if (inbox.notices.length) new Notice(`Custom SRS: ${inbox.notices.length} notice${inbox.notices.length > 1 ? 's' : ''} at the top of the panel.`);
    } catch (e) {
      this.loadError = `Custom SRS could not start: ${(e as Error).message}`;
      console.error(e);
      if (Platform.isMobile && this.logChoice && !this.hadSettings) this.registerInterval(window.setInterval(() => void this.settingsHere(), 5000));
      else new Notice(this.loadError, 0);
    }
    this.refresh();
  }

  /** Your answer when start-up stopped over the log's place (Settings > Storage): the log in `folder`, or a new one there. */
  async chooseLog(folder: string, fresh: boolean): Promise<void> {
    this.data.folder = folder;
    this.data.newLog = fresh;
    this.data.logSeen = !fresh;
    await this.saveSettings();
    this.logChoice = null;
  }

  private deviceId(name: string): string {
    const saved = this.app.loadLocalStorage(DEVICE_KEY) as string | null;
    if (saved && validDevice(saved)) return saved;
    const host = name.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'device';
    const rand = Array.from(crypto.getRandomValues(new Uint8Array(2)), (b) => b.toString(16).padStart(2, '0')).join('');
    const id = `${host}-${rand}`;
    this.app.saveLocalStorage(DEVICE_KEY, id);
    return id;
  }

  private async readCanvas(f: TFile): Promise<VaultCanvas> {
    let text = '';
    try {
      text = await this.app.vault.cachedRead(f);
      const json = JSON.parse(text) as Record<string, unknown>;
      for (const n of embeddedNotes(json)) if (!this.embedded.has(n)) await this.readEmbedded(n);
      return { path: f.path, json };
    } catch (e) {
      return { path: f.path, error: (e as Error).message, blank: text === '' && f.stat.size === 0 };
    }
  }

  /** Notes that canvases embed, as last read; null while missing or empty (not synced yet), which is never taken for an edit. */
  private embedded = new Map<string, string | null>();
  private async readEmbedded(path: string): Promise<void> {
    const f = this.app.vault.getAbstractFileByPath(path);
    try { this.embedded.set(path, (f instanceof TFile && await this.app.vault.cachedRead(f)) || null); } catch { this.embedded.set(path, null); }
  }

  /** Canvases that came or went between the first read of the vault and the moment its events were listened to. */
  private catchUp(read: readonly VaultCanvas[]): void {
    const before = new Set(read.map((c) => c.path));
    const files = this.app.vault.getFiles().filter((f) => f.extension === 'canvas');
    const now = new Set(files.map((f) => f.path));
    for (const f of files) if (!before.has(f.path)) this.canvasFileChanged(f);
    for (const p of before) if (!now.has(p)) this.run(() => this.engine!.deleted(p));
  }

  /**
   * Work waits in a queue, and a file may be renamed meanwhile: every event keeps the path the file had then, so that
   * each rename finds what the one before it left.
   */
  private canvasFileChanged(f: TFile): void {
    const at = f.path;
    this.run(async () => {
      const c = await this.readCanvas(f);
      await this.engine!.canvasChanged(at, c.json ?? null, this.isOpenHere(f.path), c.blank);
    });
  }

  private registerVaultEvents(): void {
    const isCanvas = (f: TAbstractFile): f is TFile => f instanceof TFile && f.extension === 'canvas';
    const changed = (f: TAbstractFile) => {
      const at = f.path;
      if (this.embedded.has(at)) this.run(async () => {
        await this.readEmbedded(f.path);
        if (f.path !== at) this.embedded.set(at, this.embedded.get(f.path) ?? null); // renamed since: canvases may still name the old one
        for (const p of new Set([at, f.path])) await this.engine!.noteEdited(p);
      });
      if (isCanvas(f)) this.canvasFileChanged(f);
      this.languages?.fileChanged(at);
    };
    this.registerEvent(this.app.vault.on('modify', changed));
    this.registerEvent(this.app.vault.on('create', changed));
    this.registerEvent(this.app.vault.on('rename', (f, old) => {
      const to = f.path;
      this.languages?.fileChanged(old); this.languages?.fileChanged(to);
      this.renameBurst();
      // A folder rename (reported for the folder, or inferred from the first of its files to arrive) moves the
      // settings that name it before the engine hears of any file in it.
      const fr = f instanceof TFolder ? { from: old, to: f.path }
        : folderRenameOf(old, f.path, (p) => this.app.vault.getAbstractFileByPath(p) instanceof TFolder);
      if (fr) this.followFolder(fr.from, fr.to);
      if (this.embedded.has(old)) this.embedded.set(f.path, this.embedded.get(old)!); // the canvases that show it are rewritten next
      if (isCanvas(f) || old.endsWith('.canvas')) this.run(() => this.engine!.renamed(old, to));
      if (f instanceof TFile && f.extension === 'md' && this.languages) { const lc = this.languages; this.run(() => lc.renamed(old, to)); }
      if (f instanceof TFile && f.extension === 'md') { this.facts?.renamed(old, to); this.lessons?.renamed(old, to); }
    }));
    this.registerEvent(this.app.vault.on('delete', (f) => {
      const at = f.path;
      if (isCanvas(f)) this.run(() => this.engine!.deleted(at));
      this.languages?.fileChanged(at);
      if (f instanceof TFile && f.extension === 'md') { this.languages?.deleted(f.path); this.facts?.deleted(f.path); this.lessons?.deleted(f.path); }
    }));
    // A word selected while reading or writing: right-click, make a card of it.
    this.registerEvent(this.app.workspace.on('editor-menu', (menu: Menu, editor) => {
      const w = editor.getSelection().trim();
      if (!w || w.length > 60 || w.includes('\n')) return;
      const s = this.vocabSettings();
      if (this.languages?.foreign.length) menu.addItem((i) => i.setTitle('Add this word').setIcon('languages').onClick(() => this.newWord(w)));
      if (s.study.on) menu.addItem((i) => i.setTitle(`Learn this ${s.base.name} word`).setIcon('quote').onClick(() => this.ownWord(captured(w))));
    }));
    this.registerEvent(this.app.workspace.on('file-menu', (menu: Menu, f: TAbstractFile) => { if (isCanvas(f)) this.fileMenu(menu, f.path); }));
  }

  /** Whether a link target written in the file at `from` names an existing file (Obsidian's own resolution). */
  private linkResolves(target: string, from: string): boolean {
    const t = target.split('#')[0].trim();
    if (!t) return false;
    const v = this.app.vault, mc = this.app.metadataCache;
    return !!(v.getAbstractFileByPath(t) || v.getAbstractFileByPath(`${t}.canvas`) || mc.getFirstLinkpathDest(t, from) || mc.getFirstLinkpathDest(`${t}.canvas`, from));
  }

  private burstTimer: number | null = null;
  /** Renames come in bursts (a folder, its files, the links Obsidian rewrites): hold queue joins until 1.5 s after the last. */
  private renameBurst(): void {
    const eng = this.engine;
    if (!eng) return;
    eng.holdGate();
    if (this.burstTimer !== null) window.clearTimeout(this.burstTimer);
    this.burstTimer = window.setTimeout(() => { this.burstTimer = null; this.run(() => eng.releaseGate()); }, 1500);
  }

  /**
   * A folder was renamed in Obsidian: the log folder, folders to read or leave out, the subject root and
   * subject names follow, and plans that named a renamed subject are saved again under its new name (logged).
   * Idempotent: once applied, nothing names the old folder, so the folder's own event and its files' events
   * after the first change nothing.
   */
  private followFolder(from: string, to: string): void {
    const what: string[] = [];
    const logTo = movePath(this.data.folder, from, to);
    if (logTo !== null && logTo !== this.data.folder) {
      this.data.folder = logTo;
      this.engine?.files.moveTo(logTo);
      what.push('the log folder');
    }
    const cfg: SubjectConfig = { ...AUTHOR_SUBJECTS, ...this.data.subjects };
    const r = renameInSubjects(cfg, from, to);
    if (r.cfg !== cfg) {
      this.data.subjects = r.cfg;
      const eng = this.engine;
      if (eng) this.run(() => eng.setSubjects(r.cfg));
      what.push(Object.keys(r.ids).length ? `subject ${Object.entries(r.ids).map(([a, b]) => `${a} → ${b}`).join(', ')}` : 'the folders it reads');
    }
    const eng = this.engine;
    if (eng && Object.keys(r.ids).length) {
      for (const plan of Object.values(eng.state.plans)) {
        if (!plan.subjects.some((x) => x in r.ids)) continue;
        this.run(() => eng.savePlan({ ...plan, subjects: plan.subjects.map((x) => r.ids[x] ?? x) }, false));
        what.push(`plan "${plan.name}"`);
      }
    }
    const nc = (this.data.notecards ?? {});
    const ncFolders = renameInList(nc.folders ?? [], from, to), ncExclude = renameInList(nc.exclude ?? [], from, to);
    if (ncFolders || ncExclude) {
      this.data.notecards = { ...nc, ...(ncFolders ? { folders: ncFolders } : {}), ...(ncExclude ? { exclude: ncExclude } : {}) };
      what.push('flashcard folders');
    }
    const vc = (this.data.vocab ?? {}), moved = moveVocabFolders(vc, from, to);
    if (moved) { this.data.vocab = { ...vc, ...moved }; what.push('the languages settings'); }
    if (!what.length) return;
    void this.saveSettings();
    new Notice(`Custom SRS followed the folder rename "${from}" → "${to}": ${what.join(', ')}.`, 8000);
  }

  /** Canvases open here; when one stops being open, the engine judges your edits to it. */
  private trackOpenCanvases(): void {
    const update = () => {
      const now = new Set<string>();
      for (const leaf of this.app.workspace.getLeavesOfType('canvas')) {
        const v = leaf.view;
        if (v instanceof FileView && v.file) now.add(v.file.path);
        // After a reload Obsidian keeps background tabs as deferred placeholders with no addAction;
        // they get the button once they load (layout-change fires then).
        if (v instanceof FileView && typeof v.addAction === 'function' && !this.actions.has(v)) {
          try {
            // Obsidian puts each new action first: flag, then cap, then tick reads tick, cap, flag from left to right.
            // A phone has room for the tick beside its own button: the other two are in that button's menu.
            if (!Platform.isPhone) {
              const flag = v.addAction('flag', 'Flag (Custom SRS)', (evt) => {
                const p = v.file?.path;
                const eng = this.engine;
                if (p && eng) this.flagMenu(evt, eng.flagOf(p), (c) => this.run(() => eng.setFlag([p], c)));
              });
              this.flagActions.set(v, flag);
              const cap = v.addAction('graduation-cap', 'Curricula (Custom SRS)', (evt) => {
                const p = v.file?.path;
                if (p) this.curriculumMenuAt(evt, p);
              });
              this.capActions.set(v, cap);
            }
            const el = v.addAction('check-circle', 'Sign off (Custom SRS)', () => {
              const p = v.file?.path;
              if (p) this.toggleReviewed(p);
            });
            this.actions.set(v, el);
          } catch (e) { console.error('Custom SRS: title-bar button', e); }
        }
      }
      for (const p of this.openCanvases) if (!now.has(p)) this.run(() => this.engine!.canvasClosed(p));
      this.openCanvases = now;
      this.paintActions();
      // The review bar follows its tab through navigation, and the session ends if the tab is closed.
      if (this.session) { this.session.attach(); this.session.render(); }
    };
    this.registerEvent(this.app.workspace.on('window-open', (w) => this.paintWindow(w.doc)));
    this.registerEvent(this.app.workspace.on('window-close', (w) => { this.docs.delete(w.doc); }));
    this.registerEvent(this.app.workspace.on('layout-change', update));
    this.registerEvent(this.app.workspace.on('active-leaf-change', update));
    update();
  }

  private isOpenHere(path: string): boolean {
    return this.app.workspace.getLeavesOfType('canvas').some((l) => l.view instanceof FileView && l.view.file?.path === path);
  }

  // ---- actions ---------------------------------------------------------------------------------

  /**
   * The curricula chips on the dashboard: which curricula count now, and whether canvases in no
   * curriculum do. Same settings as Settings > Curricula (data.json `subjects`); Check and the browser ignore them.
   */
  setStudying(current: string[], noCurriculum: boolean): void {
    const eng = this.engine;
    if (!eng) return;
    this.run(async () => {
      await this.tickCurricula(current, noCurriculum);
      const plan = eng.activePlan();
      // A plan is the sheet remembered: ticking under it changes it. `earlier` (every curriculum) becomes the ticks themselves.
      if (plan) await eng.savePlan({ ...plan, curricula: current, noCurriculum, earlier: false });
    });
  }

  /** Run an engine action in order, show errors, refresh the views. */
  run(task: () => Promise<unknown>, success?: string): void {
    if (!this.engine) { new Notice(this.loadError ?? 'Custom SRS is still loading.'); return; }
    void this.queue.run(task).then(
      () => { if (success) new Notice(success); this.refresh(); },
      (e: Error) => { console.error(e); new Notice(`Custom SRS: ${e.message}`, 8000); this.refresh(); },
    );
  }

  /** Notices say "Reviewed" or "Not reviewed", plus the source-line warning when there is one. */
  markReviewed(path: string): void {
    this.run(async () => {
      const r = await this.engine!.markReviewed(path);
      new Notice(['Signed off: a New card in Learn', ...r.warnings].join('\n'), r.warnings.length ? 6000 : undefined);
    });
  }

  /** The title-bar tick is a toggle: signed off → un-sign; not signed, or changed by Claude since → mark reviewed. */
  toggleReviewed(path: string): void {
    const c = this.engine?.canvasOf(path);
    if (c?.signoff && !c.pending) {
      this.run(() => this.engine!.unsign(path), 'Sign-off undone');
    } else this.markReviewed(path);
  }

  /** The cap button: a menu of your curricula with ticks, to put the canvas in or take it out of each. */
  curriculumMenuAt(evt: MouseEvent, path: string): void {
    const m = new Menu();
    this.curriculumItems(m, path, '');
    m.showAtMouseEvent(evt);
  }

  /**
   * One ticked item per curriculum: click to put the canvas in or take it out. Then, if
   * you have made choices here, one item to drop them so the file's `curriculum` property decides again.
   * Logged; the canvas is never written.
   */
  private curriculumItems(menu: Menu, path: string, prefix: string): void {
    const eng = this.engine;
    if (!eng) return;
    const known = eng.knownCurricula();
    if (!known.length) {
      menu.addItem((i) => i.setTitle(`${prefix}No curricula yet: add them in Settings > Curricula`).setIcon('graduation-cap').setDisabled(true));
      return;
    }
    const inNow = new Set(eng.curriculaOf(path));
    for (const c of known) {
      const on = inNow.has(c.id);
      menu.addItem((i) => i.setTitle(`${prefix}${c.label}${c.now ? '  (studying now)' : ''}`).setIcon('graduation-cap').setChecked(on)
        .onClick(() => this.run(() => eng.setCurriculum([path], c.id, !on), on ? `Out of ${c.label}` : `In ${c.label}`)));
    }
    const mine = Object.keys(eng.canvasOf(path)?.curriculum ?? {});
    if (mine.length) menu.addItem((i) => i.setTitle(`${prefix}Use the file's curriculum property only`).setIcon('rotate-ccw')
      .onClick(() => this.run(async () => { for (const k of mine) await eng.setCurriculum([path], k, null); }, 'Following the file')));
  }

  private fileMenu(menu: Menu, path: string): void {
    const c = this.engine?.canvasOf(path);
    if (!this.engine || !c) return;
    menu.addItem((i) => i.setTitle('Custom SRS: Sign off').setIcon('check-circle').onClick(() => this.markReviewed(path)));
    if (c.signoff) menu.addItem((i) => i.setTitle('Custom SRS: Undo sign-off').setIcon('rotate-ccw').onClick(() => this.run(() => this.engine!.unsign(path), 'Sign-off undone')));
    const by = this.engine.hiddenBy(path, true);
    if (by === 'frontmatter') menu.addItem((i) => i.setTitle('Custom SRS: Hidden by frontmatter (remove srs: hide to show)').setIcon('eye-off').setDisabled(true));
    else menu.addItem((i) => i.setTitle(by ? 'Custom SRS: Show in SRS' : 'Custom SRS: Hide from SRS').setIcon(by ? 'eye' : 'eye-off')
      .onClick(() => this.run(() => this.engine!.setExcluded(path, !by), by ? 'Shown in Custom SRS' : 'Hidden from Custom SRS')));
    if (Platform.isPhone) menu.addItem((i) => i.setTitle('Custom SRS: Flag').setIcon('flag').onClick((e) => { const eng = this.engine!; this.flagMenu(e as MouseEvent, eng.flagOf(path), (f) => this.run(() => eng.setFlag([path], f))); }));
    menu.addSeparator();
    this.curriculumItems(menu, path, 'Custom SRS: in ');
  }

  private onActiveCanvas(checking: boolean, act: (path: string) => void): boolean {
    const v = this.app.workspace.getActiveViewOfType(FileView);
    const path = v?.file?.extension === 'canvas' ? v.file.path : null;
    if (!path || !this.engine) return false;
    if (!checking) act(path);
    return true;
  }

  notice(text: string): void { new Notice(text); }

  /**
   * Colour each canvas's title-bar tick by its state: accent when signed off, orange when Claude has
   * changed it since (sign off again), plain when not yet reviewed.
   */
  private paintActions(): void {
    for (const leaf of this.app.workspace.getLeavesOfType('canvas')) {
      const v = leaf.view;
      const el = this.actions.get(v);
      if (!el || !(v instanceof FileView)) continue;
      const c = v.file && this.engine ? this.engine.canvasOf(v.file.path) : null;
      const state = !c || c.excluded ? 'none' : c.pending ? 'changed' : c.signoff ? 'signed' : 'draft';
      el.toggleClass('csrs-tick-signed', state === 'signed');
      el.toggleClass('csrs-tick-changed', state === 'changed');
      setIcon(el, state === 'signed' ? 'check-circle-2' : 'check-circle');
      el.setAttr('aria-label', state === 'signed' ? 'Signed off (Custom SRS): click to undo'
        : state === 'changed' ? 'Changed by Claude since your sign-off: sign off again (Custom SRS)' : 'Sign off (Custom SRS)');
      this.paintCap(v);
      this.paintFlag(v);
    }
  }

  /** The flag in the title bar: its colour when set, faint when not; gone for a canvas the plugin does not track. */
  private paintFlag(v: FileView): void {
    const el = this.flagActions.get(v);
    if (!el) return;
    const eng = this.engine;
    const path = v.file?.path;
    const c = eng && path ? eng.canvasOf(path) : null;
    el.toggleClass('csrs-action-off', !c);
    const flag = c?.flag ?? null;
    for (const f of FLAGS) el.toggleClass(`csrs-flag-${f}`, f === flag);
    el.toggleClass('csrs-flag-none', !flag);
    el.setAttr('aria-label', flag ? `Flag: ${this.flagName(flag)}. Click to change (Custom SRS)` : 'Flag (Custom SRS)');
  }

  /** Cap: accent when studied now, plain when in no curriculum (counts as current), an archive box when not current; gone with no curricula. */
  private paintCap(v: FileView): void {
    const cap = this.capActions.get(v);
    if (!cap) return;
    const eng = this.engine;
    const path = v.file?.path;
    const off = !eng || !path || !eng.knownCurricula().length;
    cap.toggleClass('csrs-off', off);
    if (off) return;
    const st = eng.curriculumOf(path);
    const labels = eng.curriculaOf(path).map((k) => eng.curriculumLabel(k));
    cap.toggleClass('csrs-cap-current', st === 'current');
    cap.toggleClass('csrs-cap-other', st === 'other');
    setIcon(cap, st === 'other' ? 'archive' : 'graduation-cap');
    const what = labels.length ? `In ${labels.join(', ')}` : 'In no curriculum';
    const now = st === 'current' ? ': studying now' : st === 'other' ? ': not studying now' : st === 'unlabelled' ? ' (counts as current)' : '';
    cap.setAttr('aria-label', `${what}${now}. Click to choose (Custom SRS)`);
  }

  /** Redraw the panel alone: a session moved on, nothing else changed. */
  refreshPanel(): void { for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) if (leaf.view instanceof SrsView) leaf.view.render(); }

  /** Open Obsidian's settings at this plugin, at one of its sections. */
  openSettings(section: string | null = null): void {
    const s = (this.app as unknown as { setting?: { open(): void; openTabById(id: string): unknown; openPagePath?(tab: string, path: string[]): unknown } }).setting;
    if (!s) return;
    s.open();
    // Where Obsidian draws the sections as pages of its own, it also opens them; if it cannot, the list of sections is shown.
    if (requireApiVersion('1.13.0')) {
      if (section && requireApiVersion('1.14.0') && s.openPagePath) s.openPagePath(this.manifest.id, [section]); else s.openTabById(this.manifest.id);
      return;
    }
    s.openTabById(this.manifest.id);
    this.settingTab?.go(section);
  }

  refresh(): void {
    this.refreshPanel();
    for (const leaf of this.app.workspace.getLeavesOfType(VOCAB_VIEW)) if (leaf.view instanceof VocabView) leaf.view.engineReady();
    for (const leaf of this.app.workspace.getLeavesOfType(FACT_VIEW)) if (leaf.view instanceof FactView) leaf.view.factsChanged();
    for (const leaf of this.app.workspace.getLeavesOfType(POEM_LEARN_VIEW)) if (leaf.view instanceof PoemLearnView) leaf.view.poemsChanged();
    for (const leaf of this.app.workspace.getLeavesOfType(BROWSER_VIEW)) if (leaf.view instanceof BrowserView) leaf.view.refreshData();
    this.paintActions();
    if (this.statusEl) {
      // The one count: New, Learning and Due in the chosen decks; zeros left out. A failure here must
      // never stop the views above from refreshing: it shows as "SRS ?" and goes to the console.
      let t: LearnCounts | null = null;
      try { t = this.engine ? this.learnCounts().total : null; } catch (e) { console.error('Custom SRS: counts', e); this.statusEl.setText('SRS ?'); return; }
      const parts = t ? [t.new && `${t.new} new`, t.learning && `${t.learning} learning`, t.due && `${t.due} due`].filter(Boolean) : [];
      this.statusEl.setText(t === null ? 'SRS …' : parts.length ? `SRS ${parts.join(', ')}` : 'SRS done');
      this.statusEl.setAttr('aria-label', 'Open Custom SRS (canvases, words and facts waiting now)');
    }
  }

  async openView(): Promise<SrsView | null> {
    const { workspace } = this.app;
    let leaf: WorkspaceLeaf | undefined = workspace.getLeavesOfType(VIEW_TYPE)[0];
    // On a phone a whole page: the drawer leaves a strip of the note beside it and puts its own three rows of buttons around it.
    if (Platform.isPhone) {
      if (leaf && leaf.getRoot() !== workspace.rootSplit) { leaf.detach(); leaf = undefined; }
      if (!leaf) {
        const at = workspace.getMostRecentLeaf(workspace.rootSplit);
        leaf = at?.view.getViewType() === 'empty' ? at : workspace.getLeaf('tab');
        await leaf.setViewState({ type: VIEW_TYPE, active: true });
      }
    } else if (!leaf) {
      leaf = workspace.getRightLeaf(false) ?? workspace.getLeaf(true);
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    await workspace.revealLeaf(leaf);
    // Revealed is not active: the bars at the top would stay those of the card behind it.
    if (Platform.isPhone) workspace.setActiveLeaf(leaf, { focus: true });
    return leaf.view instanceof SrsView ? leaf.view : null;
  }

  /** Only what was changed on this device; the rest stays as another device saved it. */
  async saveSettings(): Promise<void> { await this.file.save(this.data); }

  /** Obsidian: data.json came from another device. */
  async onExternalSettingsChange(): Promise<void> {
    let was = this.data;
    await this.file.changed(this.data, (next) => { was = this.replaceSettings(next); });
    this.settingsChanged(was);
  }
  /** The same object goes on: an open settings page holds it, and a save may be waiting with it. Returns what it was. */
  private replaceSettings(next: Json): PluginData {
    const now = this.data, was = { ...now };
    for (const k of Object.keys(now)) delete (now as unknown as Record<string, unknown>)[k];
    Object.assign(now, DEFAULT_DATA, next);
    return was;
  }
  private settingsChanged(was: PluginData): void {
    const now = this.data, eng = this.engine;
    const moved = now.folder !== was.folder;
    // The log is still being written to its old place, if that is there: a restart sorts it out, a guess could split it.
    if (moved) new Notice('Custom SRS: the log folder was moved on another device. Restart Obsidian to follow it.', 0);
    const other = (k: 'subjects' | 'vocab' | 'notecards'): boolean => JSON.stringify(was[k]) !== JSON.stringify(now[k]);
    if (eng && other('subjects')) this.run(() => eng.setSubjects({ ...AUTHOR_SUBJECTS, ...now.subjects }));
    if (other('vocab') || other('notecards')) this.languages?.readAgainSoon();
    if (other('notecards')) this.facts?.readAgainSoon();
    this.paintCustomColors();
    this.refresh();
  }

  /**
   * What other devices answered and changed meanwhile. Not while canvases are being reviewed, whose groups could change;
   * an open session with words, facts or poems goes on without the cards answered elsewhere. `anew`: you have just come back.
   */
  async pull(anew = false): Promise<void> {
    const eng = this.engine;
    if (!eng || this.pulling || this.session) return;
    this.pulling = true;
    try {
      if (await this.file.stale()) await this.onExternalSettingsChange();
      if (!await this.serial(() => eng.pull(anew))) return;
      const there = answeredIn(eng.arrived, this.device);
      for (const leaf of [VOCAB_VIEW, FACT_VIEW, POEM_LEARN_VIEW].flatMap((t) => this.app.workspace.getLeavesOfType(t))) {
        const v = leaf.view;
        if (v instanceof VocabView || v instanceof FactView || v instanceof PoemLearnView) v.elsewhere(there);
      }
      await this.takeSettings();
      await this.languages?.writeWaiting();
      this.refresh();
    } catch (e) { console.error('Custom SRS: other devices', e); } finally { this.pulling = false; }
  }
  private pulling = false;
  private soon: number[] = [];
  /** iCloud brings files whenever it likes: looked for when you come back to Obsidian, and once a minute (DEFAULT) while you are here. */
  private watchDevices(): void {
    const look = (): void => { if (document.visibilityState !== 'hidden') void this.pull(); };
    // On a phone iCloud fetches the newest files only once the app is in front, a few seconds after (DEFAULT 4, 12, 30 s).
    const back = (): void => {
      if (document.visibilityState === 'hidden') return;
      void this.pull(true);
      for (const s of this.soon) window.clearTimeout(s);
      this.soon = [4, 12, 30].map((s) => window.setTimeout(look, s * 1000));
    };
    this.register(() => { for (const s of this.soon) window.clearTimeout(s); });
    this.registerDomEvent(document, 'visibilitychange', Platform.isMobile ? back : look);
    if (Platform.isMobile) back();
    this.registerDomEvent(window, 'focus', look);
    this.registerInterval(window.setInterval(look, 60_000));
  }

  /**
   * Move the plugin's folder (log, state, status, backups) to `to`, by one rename of the whole folder, so
   * nothing is copied or rewritten and every device's log moves together. Refuses if `to` holds files.
   * Checks afterwards that every file arrived with its size. Runs in the write queue, so no write is in flight.
   */
  async moveStorage(to = HIDDEN_FOLDER): Promise<string> {
    const eng = this.engine;
    if (!eng) throw new Error('Custom SRS has not started');
    const adapter = this.app.vault.adapter;
    if (Platform.isMobile || !(adapter instanceof FileSystemAdapter)) throw new Error('move it on the computer; this device follows');
    const { moveFolder } = await import('./store.ts');
    const from = this.data.folder.replace(/\/+$/, '');
    const dest = to.replace(/^\/+|\/+$/g, '');
    if (!dest || from === dest) return `Already in ${dest}.`;
    return this.serial(async () => {
      const base = adapter.getBasePath();
      const moved = await moveFolder(base, from, dest);
      this.data.folder = dest;
      eng.files.moveTo(dest);
      await this.saveSettings();
      return `Moved ${moved} files from ${from} to ${dest}.`;
    });
  }

  /** Run a log write in order with every other (canvas events, reviews): one writer at a time. */
  serial<T>(task: () => Promise<T>): Promise<T> { return this.queue.run(task); }

  /** The language screen in a tab of the main area (one at a time). */
  async openVocab(mode: Mode, lang?: string, opts?: VocabStart): Promise<void> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VOCAB_VIEW)[0];
    if (!leaf) { leaf = workspace.getLeaf('tab'); await leaf.setViewState({ type: VOCAB_VIEW, active: true }); }
    await leaf.loadIfDeferred();
    await workspace.revealLeaf(leaf);
    workspace.setActiveLeaf(leaf, { focus: true }); // so Space and the digits work at once, also when started from the panel
    if (leaf.view instanceof VocabView) leaf.view.begin(mode, lang, opts);
    this.refreshPanel();
  }

  /** Facts in a tab of the main area (one at a time): all that count, or one deck. */
  async openFacts(deck: string | null = null, then: Then = null): Promise<void> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(FACT_VIEW)[0];
    if (!leaf) { leaf = workspace.getLeaf('tab'); await leaf.setViewState({ type: FACT_VIEW, active: true }); }
    await leaf.loadIfDeferred();
    await workspace.revealLeaf(leaf);
    workspace.setActiveLeaf(leaf, { focus: true });
    if (leaf.view instanceof FactView) leaf.view.begin(deck, then);
    this.refreshPanel();
  }

  /** Learn by heart: this poem, which is taken up if you have not begun it, or what waits in all of them. */
  async openPoemLearn(path: string | null): Promise<void> {
    if (!this.lessons || (path && !await this.lessons.safely('Not begun', () => this.lessons!.begin(path)))) return;
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(POEM_LEARN_VIEW)[0];
    if (!leaf) { leaf = workspace.getLeaf('tab'); await leaf.setViewState({ type: POEM_LEARN_VIEW, active: true }); }
    await leaf.loadIfDeferred();
    await workspace.revealLeaf(leaf);
    workspace.setActiveLeaf(leaf, { focus: true });
    if (leaf.view instanceof PoemLearnView) leaf.view.begin(path);
    this.refreshPanel();
  }

  /** The poems, in a tab of the main area (one at a time): where you left off, or at the one asked for, covered if you want to say it. */
  async openPoems(path?: string, covered = false): Promise<void> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(POEM_VIEW)[0];
    if (!leaf) { leaf = workspace.getLeaf('tab'); await leaf.setViewState({ type: POEM_VIEW, active: true, state: path ? { poem: path } : {} }); }
    await leaf.loadIfDeferred();
    await workspace.revealLeaf(leaf);
    workspace.setActiveLeaf(leaf, { focus: true });
    if (path && leaf.view instanceof PoemView && leaf.view.getState().poem !== path) await leaf.view.choose(path);
    if (covered && leaf.view instanceof PoemView) leaf.view.fromMemory();
  }

  /** The browser: one tab, reused. */
  async openBrowser(tab?: 'canvases' | 'words' | 'sentences' | 'facts', query?: string): Promise<void> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(BROWSER_VIEW)[0];
    if (!leaf) { leaf = workspace.getLeaf('tab'); await leaf.setViewState({ type: BROWSER_VIEW, active: true }); }
    // A tab in the background since start-up is not loaded yet: load it with its old state first, then show what was asked.
    await leaf.loadIfDeferred();
    await workspace.revealLeaf(leaf);
    if (tab && leaf.view instanceof BrowserView) leaf.view.show(tab, query);
  }

  // ---- the base language ---------------------------------------------------------------

  /** A word of the base language to add, jargon included. */
  ownWord(word = ''): void { new OwnWordModal(this.app, this, word).open(); }

  /** The hotkey: what is selected anywhere in the window, else what was copied last, if it can be a word. */
  async captureWord(): Promise<void> {
    const w = captured(this.app.workspace.activeEditor?.editor?.getSelection() || activeWindow.getSelection()?.toString() || '');
    this.ownWord(w || captured(await navigator.clipboard.readText().catch(() => '')));
  }

  /** The panel at Find a word. */
  async findWord(): Promise<void> {
    const v = await this.openView();
    if (!v) return;
    v.finding = emptyFinding();
    v.push('find', undefined, 'languages');
  }

  /** A word list note to start from; the one there if it exists. */
  async makeWordList(): Promise<string> {
    const s = this.vocabSettings(), folder = `${s.conceptFolder.split('/')[0]}/${s.base.name.toLowerCase()}`, path = normalizePath(`${folder}/word-list.md`);
    if (this.app.vault.getAbstractFileByPath(path)) return path;
    await this.languages!.ensureFolder(folder);
    await this.app.vault.create(path, WORD_LIST_START(this.noteCardSettings().property, s.base.code, s.base.name));
    return path;
  }

  /** The add-word window, with a short selection already looked up; `lang` when the word's language is known. */
  newWord(word?: string, lang?: string): void {
    const chosen = word ?? this.app.workspace.activeEditor?.editor?.getSelection() ?? '';
    new NewWordModal(this.app, this, chosen.trim().split(/\s+/).length <= 4 ? chosen : '', lang).open();
  }

  private lastSearch: { of: string; search: Promise<WordSearch> } | null = null;
  private greekWords: Promise<DictEntry[]> | null = null;
  /** What the add-word window suggests in one language, kept until a word note is added, moved or edited. */
  wordSearch(code: string): Promise<WordSearch> {
    const all = this.languages?.allConcepts() ?? [], isBase = code === this.vocabSettings().base.code;
    const own = all.filter((c) => !c.own).flatMap((c): OwnEntry[] => (isBase ? [{ path: c.path, word: plainEnglish(c.base), forms: [], english: '' }]
      : (c.headwords[code] ?? []).map((word, i) => ({ path: c.path, word, forms: i ? [] : c.forms[code] ?? [], english: c.base.split('\n')[0].trim() }))));
    const of = JSON.stringify([code, own]);
    if (this.lastSearch?.of !== of) {
      // greek-words.txt lies beside main.js; without it, only your own words are suggested.
      if (code === 'el') this.greekWords ??= this.app.vault.adapter.read(`${this.manifest.dir}/greek-words.txt`).then(readDictionary, () => []);
      this.lastSearch = { of, search: (code === 'el' ? this.greekWords! : Promise.resolve([])).then((d) => new WordSearch(code, own, d)) };
    }
    return this.lastSearch.search;
  }

  openMediaHelper(path: string, lang: string | null = null, saved?: () => void): void { new MediaModal(this.app, this, path, lang, saved).open(); }

  noteCardSettings(): NoteCardSettings { return { ...DEFAULT_NOTECARDS, ...this.data.notecards }; }

  factSettings(): FactSettings {
    const s = factSettingsOf(this.data.facts), logged = this.engine?.loggedValue('fsrs.fact');
    return { ...s, newestFirst: this.engine?.settings?.scheduler.newestFirst ?? false, fsrs: fsrsParamsOf(logged && typeof logged === 'object' ? logged : s.fsrs) };
  }

  /**
   * Word and sentence FSRS settings moved from data.json to the log on 2026-12-22, so every device schedules
   * words alike and a rebuilt state has them. Once per device: what this device saved is logged if the log
   * has none yet. data.json keeps its copy (nothing removed), but the log wins from now on.
   */
  private async moveWordSettingsToLog(engine: Engine): Promise<void> {
    if (engine.readOnly || !engine.keeps) return;
    const saved = this.data.vocab?.fsrs;
    for (const k of ['vocab', 'sentence'] as const) {
      if (engine.loggedValue(`fsrs.${k}`) !== undefined || !saved?.[k]) continue;
      await engine.setSetting(`fsrs.${k}`, fsrsParamsOf(saved[k]));
    }
  }

  vocabSettings(): VocabSettings {
    const v = (this.data.vocab ?? {});
    // `retention` was the single vocabulary setting before SPEC 16.3; it seeds the words' FSRS settings when those were never saved.
    const legacy = (v as { retention?: number }).retention;
    // Since 2026-12-22 these live in the log (`fsrs.vocab`, `fsrs.sentence`), so every device schedules words alike.
    // A device that has never seen such an event uses what it saved before, then the defaults.
    const logged = (k: 'vocab' | 'sentence') => { const x = this.engine?.loggedValue(`fsrs.${k}`); return x && typeof x === 'object' ? x as Partial<FsrsParams> : undefined; };
    const fsrs = {
      vocab: fsrsParamsOf(logged('vocab') ?? v.fsrs?.vocab ?? (legacy ? { retention: legacy } : undefined)),
      sentence: fsrsParamsOf(logged('sentence') ?? v.fsrs?.sentence ?? (legacy ? { retention: legacy } : undefined)),
    };
    const base = { ...DEFAULT_VOCAB.base, ...v.base }, study = { ...DEFAULT_VOCAB.study, ...v.study };
    return { ...DEFAULT_VOCAB, ...v, base, study, directions: { ...DEFAULT_VOCAB.directions, ...v.directions }, llm: { ...DEFAULT_VOCAB.llm, ...v.llm }, languages: (v.languages ?? []).filter((l) => l.code !== base.code), sources: sourcesOf(v.sources), fsrs };
  }

  /** Every markdown card and vocabulary concept the current settings find. Reads notes only (Obsidian's cache); writes nothing. */
  async scanNoteCards(): Promise<ScanSummary & { read: number; vocab: VocabSummary }> {
    const s = this.noteCardSettings();
    const v = this.vocabSettings();
    const files = this.app.vault.getMarkdownFiles().filter((f) => noteInScope(f.path, s));
    const scans = [];
    const concepts = [];
    for (const f of files) {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter ?? null;
      const text = await this.app.vault.cachedRead(f);
      scans.push(parseNote(f.path, text, fm, s));
      concepts.push(parseConcept(f.path, text, fm, v, s.property));
    }
    return { ...summarise(scans), read: files.length, vocab: summariseVocab(concepts) };
  }

  /** Open a note with the cursor on a line (1-based). `beside`: in a tab of its own, so that a session stays where it is. */
  async openNoteAt(path: string, line: number, beside = false): Promise<void> {
    const f = this.app.vault.getAbstractFileByPath(path);
    if (!(f instanceof TFile)) { new Notice(`${path} is no longer in the vault.`); return; }
    await this.app.workspace.getLeaf(beside ? 'tab' : false).openFile(f, { eState: { line: Math.max(0, line - 1) } });
  }
}
