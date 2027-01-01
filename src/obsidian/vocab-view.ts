/**
 * The language screen: review, Learn (first meeting, then Write a memory) and sentence
 * practice, in one tab in the main area. Its look follows the design canvas "Custom SRS vocabulary cards"
 *, drawn with Obsidian's theme variables so it follows your theme.
 *
 * Keys: Space shows, then rates Good; 1 to 4 rate; R plays again; E shows English; P adds pictures, sound and IPA;
 * Z undoes; Esc closes. Learn begins with the sentences of a course, which have keys of their own (sentence-session.ts),
 * and goes on to the words by itself. English is not on screen unless you ask for it, and every reveal is
 * logged. Exceptions, your decisions: a sentence of the course is asked from its English, and stands with it
 * on the card of a word it holds; a new word of those sentences shows what it means.
 */
import { ItemView, type Menu, Notice, Platform, Scope, setIcon, type WorkspaceLeaf } from 'obsidian';
import { FLAGS } from '../core/replay.ts';
import type CanvasSrsPlugin from './main.ts';
import { checkSentence, exposedForms, fromEnglish, makesNow, MORE, paramsOf, pickPictures, previewRatings, recallOf, gapInSentence, scheduleCard, type Grade, type Elsewhere, type QueueCard, without } from '../core/language.ts';
import { lookupWord } from '../core/media.ts';
import { chat, opinionPrompt, parseSentences, sentencePrompt, translate } from '../core/sentences.ts';
import { setMemory } from '../core/note-text.ts';
import { asideOf, glossWithout, type Concept, type Language } from '../core/vocab.ts';
import { modelHere, obsidianHttp } from './language.ts';
import { MakeCards } from './make-cards.ts';
import type { ToMake } from '../core/make-sentence.ts';
import { OwnCards } from './own-cards.ts';
import { knownSentence, SentenceSession } from './sentence-session.ts';
import { keepsSlipping, stepOver } from '../core/steps.ts';
import { AS_TYPED, gapLabels, keepInView, keyButton, letterOf, ratingRow, slipping, strip } from './parts.ts';
import { Voice } from './voice.ts';
import type { Keys, Row } from '../core/keys.ts';
import { Reminder } from '../shared/reminder.ts';

export const VOCAB_VIEW = 'csrs-vocab';
/** How Learn opens this view: which cards, and what follows them (facts, canvases). */
/** `make`: only the sentences of your own that wait today. `extra`: a language on the side, its due cards and then more of it. */
export interface VocabStart { make?: boolean; extra?: boolean; then?: { label: string; detail: string; run: () => void } | null }
/** A word shown whole for the first time, inside Learn; its first card follows a few cards later. */
/** `word`: with no note yet, from the base language's list or the sentences of a course. */
interface MeetItem { meet: true; concept: string; lang: string; word?: string }
/** A sentence of your own to make with a word that is your by now: after the words, or before everything if you owe it. */
interface MakeItem { make: ToMake; lang: string }
type Item = QueueCard | MeetItem | MakeItem;
const isMeet = (x: Item): x is MeetItem => 'meet' in x;
const isMake = (x: Item | undefined): x is MakeItem => !!x && 'make' in x;
const isCard = (x: Item | undefined): x is QueueCard => !!x && 'card' in x;
/** A word just met is asked for after this many other cards. DEFAULT 3. */
const ASK_AFTER = 3;
const BUCKET_WORD: Record<string, string> = { new: 'New', learning: 'Learning', due: 'Due' };
export type Mode = 'review' | 'learn' | 'practice' | 'sentences';

export class VocabView extends ItemView {
  private readonly plugin: CanvasSrsPlugin;
  private mode: Mode = 'review';
  // review
  private queue: Item[] = [];
  private i = 0;
  private revealed = false;
  private shownAt = Date.now();
  /** What each step logged and which item it added to the queue, for Undo. */
  private history: { i: number; events: string[]; added: Item | null; rated: boolean; back?: () => Promise<void> }[] = [];
  private done = 0;
  // practice
  private lang: Language | null = null;
  private sentences: { text: string; unknown: string[] }[] = [];
  private practiceTab: 'generated' | 'mine' = 'generated';
  private busy = false;
  // shared
  private english = false;
  private readonly voice: Voice;
  private lastAudio: (() => void) | null = null;
  /** Translations asked for this session, by language and sentence: a redraw does not ask again. */
  private translated = new Map<string, string>();
  /** Pictures picked for what is on screen: shuffled once per showing, kept while the card redraws (E, Show). */
  private picks = new Map<string, string[]>();
  private readonly own: OwnCards;
  private readonly course: SentenceSession;
  private readonly make: MakeCards;
  private readonly reminder = new Reminder({ prefix: 'csrs', home: () => this.containerEl, keys: () => this.keys() });

  constructor(leaf: WorkspaceLeaf, plugin: CanvasSrsPlugin) {
    super(leaf);
    this.plugin = plugin;
    const lc = () => this.lc;
    this.own = new OwnCards({
      get lc() { return lc(); }, redraw: () => this.draw(), run: (task) => this.once(task),
      met: (id, events) => this.wrote(id, events), skipped: (events, back, replace) => this.skipped(events, back, replace),
    });
    this.voice = new Voice({
      how: () => this.plugin.vocabSettings(),
      // Nothing else on screen depends on it, so nothing else is drawn again: the box keeps what is being written.
      save: (patch) => { this.plugin.data.vocab = { ...this.plugin.data.vocab, ...patch }; void this.plugin.saveSettings(); },
    });
    this.make = new MakeCards({
      get lc() { return lc(); }, redraw: () => this.draw(), run: (task) => this.once(task), play: (file) => this.play([file], '', true)(), close: () => this.leaf.detach(),
      made: (events, back) => { this.goOnFrom({ i: this.i, events, added: null, rated: false, back }); },
      another: () => this.anotherWord(), undo: { able: () => this.history.length > 0, run: () => void this.undo() },
      mic: { on: () => this.begun && this.plugin.vocabSettings().mic, set: (mic) => { this.plugin.data.vocab = { ...this.plugin.data.vocab, mic }; void this.plugin.saveSettings(); } },
    });
    this.course = new SentenceSession({
      get lc() { return lc(); }, redraw: () => this.draw(), refresh: () => this.plugin.refreshPanel(), close: () => this.leaf.detach(),
      play: (file, ended) => this.play([file], '', true, ended)(), stop: () => this.voice.stop(), voice: (el, again, key) => this.voice.draw(el, again, key),
      // Not in a tab Obsidian restored at start-up: only you open the microphone.
      mic: { on: () => this.begun && this.plugin.vocabSettings().mic, shows: () => this.plugin.vocabSettings().saidShows, set: (mic) => { this.plugin.data.vocab = { ...this.plugin.data.vocab, mic }; void this.plugin.saveSettings(); } },
      keepGoing: async (code) => { await this.plugin.keepGoing({ words: true, lang: code }); this.start('sentences', code); },
      // Within Learn their words come too, and Learn goes on as it was asked to.
      more: async (code) => {
        const learn = this.learning, lang = this.only, then = this.then;
        await this.lc.more(code, learn ? 'both' : 'sentences');
        if (learn) this.start('review', lang, { then }); else this.start('sentences', code);
      },
      after: () => this.afterSentences(), openNote: (path) => void this.plugin.openNoteAt(path, 1),
    });
  }

  getViewType(): string { return VOCAB_VIEW; }
  getDisplayText(): string { return this.mode === 'learn' ? 'Learn: new words' : this.mode === 'practice' ? 'Sentence practice' : this.mode === 'sentences' ? 'Sentences' : 'Learn: words'; }
  getIcon(): string { return 'languages'; }

  async onOpen(): Promise<void> {
    this.contentEl.addClass('csrs-vocab');
    // Through Obsidian's scope, not the page: Obsidian reads its own shortcuts first (Cmd+1 is "go to tab 1"), and a
    // click on a button that is then redrawn leaves nothing focused, so a listener on the page would miss the next key.
    this.scope = new Scope(this.app.scope);
    this.scope.register(null, null, (e) => { this.onKey(e); return e.defaultPrevented ? false : undefined; });
    this.contentEl.tabIndex = 0;
    // A session in a tab behind another does not listen.
    const away = () => { const hidden = !this.contentEl.isShown(); if (this.mode === 'sentences') this.course.away(hidden); else if (this.mode === 'review' && isMake(this.queue[this.i])) this.make.away(hidden); };
    this.registerEvent(this.app.workspace.on('active-leaf-change', away));
    this.registerEvent(this.app.workspace.on('layout-change', away));
    if (Platform.isPhone) this.addAction('x', 'Back to Today: your place is kept', () => void this.plugin.openView());
    this.draw();
  }

  async onClose(): Promise<void> {
    this.reminder.close();
    this.voice.stop();
    this.course.stop();
    this.make.leave();
    this.queue = [];
    window.setTimeout(() => this.plugin.refreshPanel(), 0); // the panel's session bar goes with the session
  }

  /** Where the session stands, for the panel's bar; null when none is running. */
  progress(): { title: string; detail: string; part: number } | null {
    if (this.mode === 'sentences') return this.begun || this.course.answered ? this.course.progress() : null;
    // A tab Obsidian restored at start-up shows its cards, but it is no session until you start or answers one.
    if (this.mode === 'practice' || !this.queue.length || this.i >= this.queue.length || (!this.begun && !this.history.length)) return null;
    const then = this.then ? `, ${this.then.detail}` : '';
    return { title: this.mode === 'learn' ? 'New words' : 'Learning', detail: `${this.i + 1} of ${this.queue.length}${then}`, part: this.i / this.queue.length };
  }

  /** Another device's answers have come: what was answered there is not asked again. A card you are answering stays. */
  elsewhere(there: Elsewhere): void {
    if (this.mode === 'sentences') { this.course.elsewhere(there); return; }
    if (this.mode === 'practice' || this.i >= this.queue.length) return;
    const now = this.queue[this.i], busy = this.revealed || isMake(now) || (isMeet(now) && this.lc.isOwn(now.lang));
    this.queue = without(this.queue, this.i, busy, (x) => (isMeet(x) ? there.met.has(`${x.concept}:${x.lang}`) : isCard(x) && there.cards.has(x.card)));
    if (this.queue[this.i] !== now) { this.next(); this.shownAt = Date.now(); this.draw(); }
  }

  /** Opened before the plugin finished starting (a restored tab after a reload): start once it has. */
  needsStart = false;
  getState(): Record<string, unknown> { return { mode: this.mode }; }
  async setState(state: unknown, result: Parameters<ItemView['setState']>[1]): Promise<void> {
    const m = (state as { mode?: string } | null)?.mode;
    // Obsidian applies a restored tab's saved state when the tab is first shown, which can be after Learn has started in it.
    if (this.begun) { await super.setState(state, result); return; }
    if (m === 'review' || m === 'learn' || m === 'practice' || m === 'sentences') this.mode = m;
    await super.setState(state, result);
    if (this.begun) return; // started while the line above waited
    if (this.plugin.languages && this.plugin.engine) this.start(this.mode); else this.needsStart = true;
  }
  /** Called by the plugin whenever it refreshes. */
  engineReady(): void { if (this.needsStart && this.plugin.languages && this.plugin.engine) { this.needsStart = false; this.start(this.mode); } }

  get lc() { return this.plugin.languages!; }

  private then: VocabStart['then'] = null;
  /** The one language this session is about, if it is. */
  private only: string | undefined;

  /** Started by you, from the panel or a command. */
  private begun = false;
  begin(mode: Mode, lang?: string, opts?: VocabStart): void { this.begun = true; this.needsStart = false; this.start(mode, lang, opts); }

  /** Learn is on its sentences: the languages with sentences still to come, and what Learn does after them. */
  private first: { langs: Language[]; go(): void } | null = null;
  /** The words follow the sentences by themselves, and Undo leads back. */
  private afterSentences(): boolean {
    const f = this.first;
    if (!f) return false;
    const next = f.langs.shift();
    if (next) { this.lang = next; void this.course.start(next); return true; }
    this.first = null;
    if (!this.waits(this.only)) { if (!this.then) return false; }
    f.go();
    this.plugin.refreshPanel(); // its bar counts the words now
    return true;
  }
  /** Words waiting now; course sentences are not among them. */
  private waits(lang?: string): number {
    const w = this.lc.todayWork(), only = (l: string) => !lang || l === lang;
    return makesNow(w, lang) + w.queue.filter((q) => only(q.lang) && q.sentence?.source !== 'course').length + Object.entries(w.next).reduce((n, [c, xs]) => n + (only(c) ? xs.length : 0), 0);
  }

  /** The sentences you left undone on your last day of study are before you: Learn begins with them, and goes on by itself. */
  private owing: (() => void) | null = null;
  /** The sentences on screen are part of Learn. */
  private learning = false;
  private start(mode: Mode, lang?: string, opts?: VocabStart, paid = false): void {
    this.first = null; this.owing = null; this.learning = false;
    if (opts?.make) { this.course.stop(); this.words('review', lang, opts, this.toMake(lang)); return; }
    if (opts?.extra && lang) { this.course.stop(); this.words('review', lang, opts); return; }
    const owed = mode === 'review' && !paid ? this.toMake(lang, true) : [];
    if (owed.length) { this.course.stop(); this.words('review', lang, opts, owed); this.owing = () => this.start('review', lang, opts, true); return; }
    const langs = mode === 'review' ? this.lc.courseLanguages().filter((l) => !lang || l.code === lang) : [];
    if (langs.length) {
      const [one, ...rest] = langs;
      this.start('sentences', one.code, opts);
      this.only = lang; this.learning = true;
      this.first = { langs: rest, go: () => this.words('review', lang, opts) };
      return;
    }
    this.course.stop();
    this.words(mode, lang, opts);
  }
  private toMake(lang?: string, owed = false): MakeItem[] {
    return Object.entries(this.lc.todayWork().make).flatMap(([c, w]) => ((!lang || c === lang) && (!owed || w.owed) ? w.items.map((make) => ({ make, lang: c })) : []));
  }
  /** Another word instead of this one: the next that is your and not in this session yet. */
  private anotherWord(): boolean {
    const m = this.queue[this.i];
    if (!isMake(m)) return false;
    const seen = new Set([...this.queue.filter(isMake).map((x) => x.make.concept), ...(this.passed ?? [])]);
    const x = this.lc.makeInstead(m.lang, seen);
    if (!x) return false;
    this.passed = [...(this.passed ?? []), m.make.concept];
    this.queue[this.i] = { make: x, lang: m.lang };
    this.next(); this.draw();
    return true;
  }
  private passed: string[] | null = null;

  private words(mode: Mode, lang?: string, opts?: VocabStart, owed: MakeItem[] | null = null): void {
    this.mode = mode;
    this.passed = null;
    this.english = false;
    this.history = [];
    this.done = 0;
    this.then = opts?.then ?? null;
    if (mode !== 'practice') this.only = lang;
    if (mode === 'sentences') {
      const at = lang ?? this.plugin.data.panel?.lang;
      this.lang = this.lc.foreign.find((l) => l.code === at) ?? this.lc.foreign[0] ?? null;
      this.queue = [];
      if (this.lang) void this.course.start(this.lang);
    } else if (mode !== 'practice') {
      const w = this.lc.todayWork();
      const only = (l: string) => !lang || l === lang;
      const meets: Item[] = Object.entries(w.next).filter(([c]) => only(c)).flatMap(([c, xs]) => xs.map((x) => ({ meet: true as const, concept: x.concept, lang: c, ...(x.word ? { word: x.word } : {}) })));
      const own = meets.filter((m) => this.lc.isOwn(m.lang)), others = meets.filter((m) => !this.lc.isOwn(m.lang));
      // Learning cards first, then due, then New; words to meet come last and bring their cards with them. New words of
      // the base language come before everything: writing a sentence is the part most easily put off.
      this.queue = mode === 'learn' ? [...own, ...others] : [...own, ...w.queue.filter((q) => only(q.lang) && q.sentence?.source !== 'course'), ...(opts?.extra && lang ? w.more[lang] ?? [] : []), ...others, ...this.toMake(lang)];
      if (owed) this.queue = owed;
      this.i = 0; this.revealed = false; this.shownAt = Date.now();
    }
    if (mode === 'practice') {
      this.lang = this.lc.foreign.find((l) => l.code === lang) ?? this.lc.foreign[0] ?? null;
      this.sentences = [];
    }
    this.next();
    this.retitle();
    this.draw();
  }

  // ---- drawing ------------------------------------------------------------------------------------

  private retitle(): void {
    const t = this.getDisplayText();
    const v = this as unknown as { titleEl?: HTMLElement };
    const l = this.leaf as unknown as { tabHeaderInnerTitleEl?: HTMLElement; updateHeader?: () => void };
    v.titleEl?.setText(t);
    l.tabHeaderInnerTitleEl?.setText(t);
    l.updateHeader?.();
  }

  /** A new card or word: new pictures next time. */
  private next(): void { this.voice.leave(); this.picks.clear(); this.english = false; this.own.reset(); this.make.reset(); }

  /** True for the one drawing that turns the card over: only then does the answer move. */
  private turning = false;

  private draw(): void {
    const el = this.contentEl;
    el.empty();
    // Keys go to this view: keep the focus here unless a text box is on screen (it takes it itself).
    window.setTimeout(() => {
      const page = el.ownerDocument, a = page.activeElement; // its own window's page: it may be a pop-out
      if ((Platform.isMobile || !el.querySelector('textarea')) && (!a || !el.contains(a) || a === page.body)) el.focus({ preventScroll: true });
    }, 0);
    if (!this.plugin.languages || !this.plugin.engine) { this.needsStart = true; el.createDiv({ cls: 'csrs-v-empty', text: 'Custom SRS is starting…' }); return; }
    if (this.mode === 'sentences' || this.mode === 'practice' || !isMake(this.queue[this.i])) this.make.leave();
    this.lastAudio = null; // R says what this card says, not what an earlier one did
    if (this.mode === 'sentences') this.drawSentences(el); else if (this.mode === 'practice') this.drawPractice(el); else this.drawReview(el);
    this.reminder.draw(() => { const top = el.querySelector<HTMLElement>('.csrs-vtop'); return top && (top.querySelector<HTMLElement>('.csrs-vtools') ?? top.createSpan({ cls: 'csrs-vtools' })); });
    this.plugin.bottomBar.update();
  }

  /** On a phone what a card offers beside its answer is in Obsidian's own menu at the top: one such button on the screen. */
  onPaneMenu(menu: Menu, source: string): void {
    if (Platform.isPhone && source === 'more-options' && this.offers) { this.offers(menu); menu.addSeparator(); }
    super.onPaneMenu(menu, source);
  }
  private offers: ((m: Menu) => void) | null = null;
  /** Opens the box for a memory of your own, on a phone from the card's menu; null where there is none to add. */
  private remember: (() => void) | null = null;
  private card(el: HTMLElement, left: string, right: string, lang?: Language): HTMLElement {
    this.remember = this.offers = null;
    const c = el.createDiv({ cls: 'csrs-vcard' });
    if (lang) c.setAttr('lang', lang.code);
    const top = c.createDiv({ cls: 'csrs-vtop' });
    top.createSpan({ text: left });
    if (right) top.createSpan({ text: right });
    return c;
  }

  /** The session along the card's top edge: what is answered, then what waits, by state. */
  private sessionStrip(card: HTMLElement): void {
    const c = { new: 0, learning: 0, due: 0 };
    for (const x of this.queue.slice(this.i)) c[isMeet(x) ? 'new' : isMake(x) ? 'due' : x.bucket]++;
    strip(card, c, this.i);
  }

  /** A sentence with its missing word drawn as a blank to fill. */
  private gap(el: HTMLElement, text: string, lang: Language): void {
    const p = el.createDiv({ cls: 'csrs-gap', attr: { lang: lang.code, dir: lang.dir } });
    text.split('[…]').forEach((part, i) => {
      if (i) p.createSpan({ cls: 'csrs-blank', attr: { role: 'img', 'aria-label': 'missing word' } });
      p.appendText(part);
    });
  }

  /** In the card's top line: its state (New, Learning, Due) and its flag. */
  private cardTools(card: HTMLElement, q: QueueCard): void {
    const top = card.querySelector('.csrs-vtop');
    if (!top?.instanceOf(HTMLElement)) return;
    const tools = top.createSpan({ cls: 'csrs-vtools' });
    if (Platform.isMobile && this.history.length) {
      const u = tools.createEl('button', { cls: 'csrs-vundo clickable-icon', attr: { 'aria-label': 'Undo' } }); // no Z on a phone
      setIcon(u, 'undo-2');
      u.onclick = () => void this.undo();
    }
    const flag = this.lc.flagOf(q.card), k = q.concept ? this.lc.conceptById(q.concept) : null;
    if (Platform.isPhone) { // the strip above has the state's colour; the rest is one press away, and a flag you set stays in sight
      if (flag) setIcon(tools.createSpan({ cls: `csrs-vflag has-flag csrs-flag-${flag}`, attr: { role: 'img', 'aria-label': `Flag: ${this.plugin.flagName(flag)}` } }), 'flag');
      this.offers = (m) => {
        if (this.revealed && this.remember) m.addItem((i) => i.setTitle('Add a memory').setIcon('pen-line').onClick(() => this.remember?.()));
        if (this.revealed && k && !k.concept.own && !k.concept.isFunction) m.addItem((i) => i.setTitle('Pictures, sound, IPA').setIcon('image').onClick(() => this.addMedia(k.concept, q.lang)));
        m.addItem((i) => i.setTitle(flag ? 'Change the flag' : 'Flag').setIcon('flag').onClick((e) => this.plugin.flagMenu(e as MouseEvent, flag, (c) => void this.flag(q, c))));
        if (this.revealed && k) m.addItem((i) => i.setTitle('Open the note').setIcon('file-text').onClick(() => void this.plugin.openNoteAt(k.concept.path, 0, true)));
      };
      return;
    }
    tools.createSpan({ cls: `csrs-state is-${q.bucket}`, text: BUCKET_WORD[q.bucket] });
    const b = tools.createEl('button', { cls: `csrs-vflag clickable-icon${flag ? ` has-flag csrs-flag-${flag}` : ''}`, attr: { 'aria-label': (flag ? `Flag: ${this.plugin.flagName(flag)}` : 'Flag') + (Platform.isMobile ? '' : ' (Cmd+1 to 7)') } });
    setIcon(b, 'flag');
    b.onclick = (e) => this.plugin.flagMenu(e, flag, (c) => void this.flag(q, c));
  }

  private async flag(q: QueueCard, color: string | null): Promise<void> {
    try { await this.lc.setFlag(q.card, color); } catch (e) { new Notice(`Not saved: ${(e as Error).message}`); }
    this.draw();
  }

  private langOf(code: string): Language {
    return this.lc.learning.find((l) => l.code === code) ?? this.lc.settings.languages.find((l) => l.code === code) ?? { code, name: code, dir: 'ltr', now: true };
  }

  /** The language named in itself (Ελληνικά), falling back to your name for it. */
  private endonym(l: Language): string {
    try { return new Intl.DisplayNames([l.code], { type: 'language' }).of(l.code) ?? l.name; } catch { return l.name; }
  }

  private collage(el: HTMLElement, c: Concept, small = false): void {
    if (!c.pictures.length || c.isFunction) return;
    const key = `${c.path}|${small ? 's' : 'l'}`;
    const pics = this.picks.get(key) ?? pickPictures(c.pictures, this.lc.settings.pictures, Math.random);
    this.picks.set(key, pics);
    const box = el.createDiv({ cls: `csrs-collage is-n${pics.length}${small ? ' is-strip' : ''}` });
    for (const p of pics) {
      const url = this.lc.resourceUrl(p, c.path);
      const cell = box.createDiv({ cls: 'csrs-collage-cell' });
      if (url) cell.createEl('img', { attr: { src: url, alt: '', draggable: 'false' } });
      else cell.createSpan({ cls: 'csrs-v-missing', text: `missing: ${p}` });
    }
  }

  private headword(el: HTMLElement, text: string, lang: Language, big = true): void {
    const h = el.createDiv({ cls: big ? 'csrs-head' : 'csrs-head is-small', attr: { lang: lang.code, dir: lang.dir } });
    const ws = text.trim().split(/\s+/);
    // A short first word before the noun is usually an article: muted, so the word itself stands out.
    if (ws.length === 2 && [...ws[0]].length <= 3) { h.createSpan({ cls: 'csrs-article', text: `${ws[0]} ` }); h.appendText(ws[1]); }
    else h.setText(text);
  }

  private play(files: string[], from: string, sentence = false, ended?: () => void): () => void {
    return () => {
      if (!files.length) return;
      const f = files[Math.floor(Math.random() * files.length)];
      const url = this.lc.resourceUrl(f, from);
      if (!url) { new Notice(`Sound not found: ${f}`); ended?.(); return; }
      this.voice.start(url, sentence, ended);
    };
  }

  private pron(el: HTMLElement, c: Concept, lang: Language, autoplay: boolean): void {
    const sec = c.sections[lang.code];
    const row = el.createDiv({ cls: 'csrs-pron' });
    if (sec?.ipa) row.createSpan({ cls: 'csrs-ipa', text: `/${sec.ipa}/` });
    if (c.pos) row.createSpan({ cls: 'csrs-pos', text: c.pos });
    const sound = this.lc.soundOf(c, lang.code);
    if (sound.length) {
      const fn = this.play(sound, c.path);
      this.lastAudio = fn;
      const b = row.createEl('button', { cls: 'csrs-play', attr: { 'aria-label': 'Play (R)' } });
      b.createSpan({ cls: 'csrs-play-icon' });
      b.onclick = fn;
      if (autoplay) window.setTimeout(fn, 120);
    }
    if (!row.childElementCount) row.remove();
  }

  /** The sentences of the course you have met with this word: they come first, whole, with their voice and English. */
  private knownFrom(el: HTMLElement, c: Concept, lang: Language): string[] {
    const known = this.lc.sentencesWith(lang.code, c.headwords[lang.code] ?? []).slice(0, 2);
    if (!known.length) return [];
    const box = el.createDiv({ cls: 'csrs-knowns' });
    for (const s of known) knownSentence(box, s, lang, this.lc.settings.base.code, s.x.audio ? this.play([s.x.audio], '', true) : null);
    return known.map((s) => s.x.text);
  }

  private sentencesOf(el: HTMLElement, c: Concept, lang: Language): void {
    const known = this.knownFrom(el, c, lang), ss = known.length ? [] : c.sections[lang.code]?.sentences ?? []; // one kind is enough on a card
    if (!ss.length) return;
    const box = el.createDiv({ cls: 'csrs-sentences', attr: { lang: lang.code, dir: lang.dir } });
    const target = lookupWord(c.headwords[lang.code]?.[0] ?? '').normalize('NFC').toLocaleLowerCase(lang.code);
    for (const [i, s] of ss.slice(0, 3).entries()) {
      const p = box.createEl('p');
      const idx = target ? s.normalize('NFC').toLocaleLowerCase(lang.code).indexOf(target) : -1;
      if (idx < 0) p.setText(s);
      else {
        const n = s.normalize('NFC');
        p.appendText(n.slice(0, idx));
        p.createSpan({ cls: 'csrs-mark', text: n.slice(idx, idx + target.length) });
        p.appendText(n.slice(idx + target.length));
      }
      if (this.english) this.sentenceEnglish(box, c, lang, s, i);
    }
  }

  /** Under its sentence, once you ask: the English written in the note, or else a translation asked for now. */
  private sentenceEnglish(box: HTMLElement, c: Concept, lang: Language, text: string, i: number): void {
    const line = box.createEl('p', { cls: 'csrs-sentence-en', attr: { lang: this.lc.settings.base.code, dir: 'ltr' } });
    const written = c.sections[lang.code]?.english?.[i];
    if (written) { line.setText(written.machine ? `${written.text}  (machine)` : written.text); return; }
    const key = `${lang.code}|${text}`, had = this.translated.get(key);
    if (had) { line.setText(had); return; }
    line.setText('…');
    void translate(obsidianHttp, { deeplKey: this.lc.deeplKey, stopAt: this.lc.settings.deeplStopAt, llm: this.llm(true) }, text, lang, this.lc.settings.base).then((t) => {
      const shown = `${t.text}  (${t.service === 'deepl' ? 'DeepL' : 'machine'})`;
      this.translated.set(key, shown);
      line.setText(shown);
    }, (e: Error) => line.setText(`(no translation: ${e.message})`));
  }

  /**
   * The base-language section, without what now stands under the sentences. A note of several languages may explain another
   * one there: then the meaning is the course's, if it has the word.
   */
  private glossOf(c: Concept, lang: string): string | null {
    const course = Object.keys(c.headwords).filter((l) => l !== this.lc.settings.base.code).length > 1 ? this.lc.courseMeaning(lang, c.headwords[lang] ?? []) : null;
    if (course) return course;
    const shown = Object.values(c.sections).flatMap((sec) => (sec.english ?? []).flatMap((e) => (e ? [e.text] : [])));
    return glossWithout(c.base, shown) || null;
  }

  /**
   * Your own memory of the thing. Shown when written;
   * otherwise one quiet line that opens a small text box in place. Never asked for, never for function words.
   */
  private memory(el: HTMLElement, c: Concept, conceptId: string | null, slips = 0): void {
    const heading = this.lc.settings.memoryHeading;
    const box = el.createDiv({ cls: 'csrs-memory-slot' });
    const open = () => {
      box.empty();
      box.addClass('is-editing');
      const ta = box.createEl('textarea', { cls: 'csrs-textarea is-memory', attr: { rows: '3', placeholder: 'A moment of your own with it: where, how it looked, sounded, felt. Any language.' } });
      ta.value = c.memory.trim();
      const row = box.createDiv({ cls: 'csrs-memory-actions' });
      const save = async () => {
        const text = ta.value.trim();
        if (text === c.memory.trim()) { this.draw(); return; }
        try {
          await this.lc.editNote(c.path, (t) => setMemory(t, text, heading, this.lc.settings.base.code));
          if (conceptId) await this.plugin.serial(() => this.plugin.engine!.logOther([{ type: 'vocab.memory', unit: { kind: 'concept', id: conceptId }, data: { chars: text.length } }]));
          c.memory = text; // until the note is read again
        } catch (e) { new Notice(`Not saved: ${(e as Error).message}`); }
        this.draw();
      };
      row.createEl('button', { cls: 'csrs-link', text: 'Cancel' }).onclick = () => this.draw();
      keyButton(row, 'csrs-link is-accent', 'Save', '⌘↵', () => void save());
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.draw(); }
      });
      window.setTimeout(() => ta.focus(), 20);
      keepInView(ta, box);
    };
    if (slips) {
      const helps: [string, () => void][] = [['Open the note', () => void this.plugin.openNoteAt(c.path, 0, true)]];
      if (!c.pictures.length && !c.isFunction && conceptId) { const lang = (this.queue[this.i] as QueueCard).lang; helps.unshift(['Add a picture', () => this.addMedia(c, lang)]); }
      if (!c.memory.trim() && !c.isFunction) helps.unshift(['Add a memory', open]);
      slipping(el, slips, helps);
    }
    if (c.memory.trim()) {
      const m = box.createDiv({ cls: 'csrs-memory', attr: { title: 'Click to edit' } });
      m.createEl('p', { text: c.memory.trim() });
      m.onclick = open;
      return;
    }
    if (c.isFunction) { box.remove(); return; }
    this.remember = open;
    if (!slips && !(Platform.isPhone && isCard(this.queue[this.i]))) box.createEl('button', { cls: 'csrs-link csrs-memory-add', text: 'Add a memory of your own' }).onclick = open;
  }

  /** The thing's own sound (a bark, a crunch): no words, so it belongs with the pictures. */
  private thingSound(el: HTMLElement, c: Concept): void {
    if (!c.sounds.length) return;
    const b = el.createEl('button', { cls: 'csrs-thing-sound', attr: { 'aria-label': 'Its sound' } });
    b.createSpan({ cls: 'csrs-play-icon' });
    b.createSpan({ text: 'Its sound' });
    b.onclick = this.play(c.sounds, c.path);
  }

  /** Pictures, sound and IPA for the word on screen; the card shows them as soon as they are saved. */
  private addMedia(c: Concept, lang: string): void {
    this.voice.stop();
    this.plugin.openMediaHelper(c.path, lang, () => { this.picks.clear(); this.draw(); });
  }

  /** Where the picture belongs on a word that has none: one press to find one. Never for function words. */
  private mediaSlot(el: HTMLElement, c: Concept, lang: string): void {
    if (c.pictures.length || c.isFunction) return;
    keyButton(el, 'csrs-media-slot', 'Add pictures, sound, IPA', 'P', () => this.addMedia(c, lang));
  }

  private englishButton(el: HTMLElement, text: () => Promise<string | null> | string | null, log: () => void): void {
    const box = el.createDiv({ cls: 'csrs-english' });
    if (this.english) {
      const t = text();
      const show = (s: string | null) => { box.empty(); box.createSpan({ cls: 'csrs-label', text: this.lc.settings.base.name }); box.createEl('p', { text: s ?? 'none written' }); };
      if (t instanceof Promise) { box.setText('…'); void t.then(show, (e: Error) => show(`(${e.message})`)); } else show(t);
      return;
    }
    keyButton(box, 'csrs-quiet', `Show ${this.lc.settings.base.name}`, 'E', () => { this.english = true; log(); this.draw(); });
  }

  // ---- review -------------------------------------------------------------------------------------

  private drawReview(el: HTMLElement): void {
    const q = this.queue[this.i];
    if (!q) { this.drawDone(el); return; }
    if (isMeet(q)) { this.drawMeet(el, q); return; }
    if (isMake(q)) { this.drawMake(el, q); return; }
    const lang = this.langOf(q.lang);
    const left = this.queue.length - this.i;
    if (q.kind === 'sentence') { this.drawSentenceCard(el, q, lang, left); return; }
    const k = this.lc.conceptById(q.concept!);
    if (!k || !q.plan) { this.i++; this.draw(); return; }
    const c = k.concept;
    const card = this.card(el, this.endonym(lang), `${left} left`, lang);
    this.sessionStrip(card);
    this.cardTools(card, q);
    const body = card.createDiv({ cls: `csrs-vbody${this.turning ? ' is-answer' : ''}` });
    const head = c.headwords[q.lang]?.[0] ?? '';
    if (c.own && this.lc.isOwn(q.lang)) {
      if (this.revealed) { this.own.drawBack(body, q, c); this.ratings(card, q); return; }
      this.own.drawFront(body, q, c, () => this.reveal());
      keyButton(card.createDiv({ cls: 'csrs-vfoot is-center' }), 'mod-cta csrs-primary', 'Show', body.querySelector('textarea') ? '↵' : 'Space', () => this.reveal());
      return;
    }
    if (!this.revealed) {
      if (q.plan.front === 'picture') { this.collage(body, c); this.thingSound(body, c); }
      else if (q.plan.front === 'gap') {
        // A sentence you know before one you have never seen; the newest you met.
        const s = this.lc.sentencesWith(q.lang, c.headwords[q.lang] ?? [])[0], known = s && gapInSentence(s.x.text, s.at, q.lang);
        this.gap(body, known || (q.plan.gap ?? ''), lang);
        // Without it too many words fit the blank.
        const en = known ? s.x.english : q.plan.english;
        if (this.lc.settings.gapEnglish && en) body.createDiv({ cls: 'csrs-gap-en', text: en });
      }
      else if (q.plan.front === 'audio') {
        const fn = this.play(this.lc.soundOf(c, q.lang), c.path);
        this.lastAudio = fn;
        const b = body.createEl('button', { cls: 'csrs-play-ring', attr: { 'aria-label': 'Play (R)' } });
        b.createSpan({ cls: 'csrs-play-icon' });
        b.onclick = fn;
        window.setTimeout(fn, 150);
      } else this.headword(body, head, lang);
      const foot = card.createDiv({ cls: 'csrs-vfoot is-center' });
      keyButton(foot, 'mod-cta csrs-primary', 'Show', 'Space', () => this.reveal());
      return;
    }
    // Hear it asks for the thing itself, so its picture comes first and full size, with its own sound.
    const heard = q.plan.direction === 'hear';
    this.collage(body, c, !heard);
    if (heard) body.querySelector('.csrs-collage')?.addClass('is-back');
    if (heard) { if (!Platform.isPhone) this.mediaSlot(body, c, q.lang); this.thingSound(body, c); }
    this.headword(body, head, lang, !(heard && c.pictures.length > 0 && !c.isFunction));
    this.pron(body, c, lang, q.plan.direction !== 'hear');
    this.sentencesOf(body, c, lang);
    const notes = c.sections[q.lang]?.notes, slips = this.lc.settings.oftenMissed && keepsSlipping(q.schedule) ? q.schedule.lapses : 0;
    if (notes) body.createDiv({ cls: 'csrs-notes', text: notes });
    this.memory(body, c, q.concept ?? null, slips);
    this.englishButton(body, () => this.glossOf(c, q.lang), () => void this.lc.english(q.card, q.lang, 'review'));
    this.ratings(card, q);
  }

  private drawMake(el: HTMLElement, q: MakeItem): void {
    const lang = this.langOf(q.lang), card = this.card(el, `${this.endonym(lang)}, your own`, `${this.queue.length - this.i} left`, lang);
    this.sessionStrip(card);
    if (this.make.draw(card, q.make, lang)) return;
    this.queue.splice(this.i, 1); // its note has gone
    if (!this.queue[this.i] && this.owing) { const go = this.owing; this.owing = null; go(); return; }
    this.draw();
  }

  private drawSentenceCard(el: HTMLElement, q: QueueCard, lang: Language, left: number): void {
    const card = this.card(el, `${this.endonym(lang)}, a sentence`, `${left} left`, lang);
    this.sessionStrip(card);
    this.cardTools(card, q);
    const body = card.createDiv({ cls: 'csrs-vbody' }), en = fromEnglish(q.sentence!) ? q.sentence!.english! : '';
    if (en) body.createDiv({ cls: `csrs-say-en${this.revealed ? '' : ' is-question'}`, text: en, attr: { lang: this.lc.settings.base.code, dir: 'auto' } });
    if (!en || this.revealed) body.createDiv({ cls: 'csrs-gap', text: q.sentence!.text, attr: { lang: lang.code, dir: lang.dir } });
    if (!this.revealed) {
      const foot = card.createDiv({ cls: 'csrs-vfoot is-center' });
      keyButton(foot, 'mod-cta csrs-primary', 'Show', 'Space', () => this.reveal());
      card.createDiv({ cls: 'csrs-hint', text: en ? `Say it in ${lang.name}, as you made it, then show.` : 'Say it aloud and mean it, then show.' });
      return;
    }
    if (!en) this.englishButton(body, () => this.lc.sentenceEnglish(lang, q.sentence!.text), () => void this.lc.english(q.card, q.lang, 'review'));
    this.ratings(card, q);
  }

  private ratings(card: HTMLElement, q: QueueCard): void {
    const prev = previewRatings(q.schedule, this.lc.nowIso(), paramsOf(this.lc.settings, q.kind, q.lang), this.lc.state().reviews[q.card] ?? []);
    ratingRow(card, gapLabels(prev), (g) => void this.rate(g));
  }

  private reveal(): void {
    const q = this.queue[this.i];
    if (this.mode === 'practice' || this.revealed || !isCard(q)) return;
    this.revealed = true;
    this.turning = true;
    this.draw();
    this.turning = false;
    // The bark with the picture of the dog: once, at the reveal, not each time the card is redrawn.
    const c = q.plan?.direction === 'hear' ? this.lc.conceptById(q.concept!)?.concept : null;
    if (c?.sounds.length) window.setTimeout(this.play(c.sounds, c.path), 120);
  }

  private async rate(g: Grade): Promise<void> {
    const q = this.queue[this.i];
    if (!isCard(q) || !this.revealed || this.busy) return;
    this.busy = true;
    try {
      const evs = await this.lc.review(q.card, g, Date.now() - this.shownAt, recallOf(q.schedule, this.lc.today()));
      // Learning steps: a card still in its steps comes back in this session when its step ends within the
      // learn-ahead (20 minutes, Anki's); later ones wait for a later session today.
      const sc = scheduleCard(q.schedule.start, this.lc.state().reviews[q.card] ?? [], paramsOf(this.lc.settings, q.kind, q.lang));
      const ahead = (this.plugin.engine?.settings.scheduler.learnAhead ?? 20) * 60_000;
      const pushed = (sc.state === 'learning' || sc.state === 'relearning') && sc.dueAt !== null &&
        Date.parse(sc.dueAt) <= Date.now() + ahead && !this.queue.slice(this.i + 1).some((x) => isCard(x) && x.card === q.card);
      const added: Item | null = pushed ? { ...q, schedule: sc, bucket: 'learning' } : null;
      if (added) this.queue.splice(this.beforeMakes(), 0, added);
      this.history.push({ i: this.i, events: evs.map((e) => e.id), added, rated: true });
      const own = q.concept && this.lc.isOwn(q.lang) ? this.lc.conceptById(q.concept)?.concept : null;
      if (own?.own) await this.own.rated(q, own);
      this.done++;
      this.i++;
      this.steps();
      this.revealed = false;
      this.next();
      this.shownAt = Date.now();
    } catch (e) { new Notice(`Not saved: ${(e as Error).message}`); }
    this.busy = false;
    this.draw();
    this.plugin.refreshPanel();
  }

  /** A card whose step has ended is next, before what you have not seen today. */
  private steps(): void { this.queue = stepOver(this.queue, this.i, (x) => (isCard(x) && x.bucket === 'learning' ? x.schedule.dueAt : null), Date.now()); }

  /** Where the words end: the sentences of your own stay last. */
  private beforeMakes(): number { const at = this.queue.findIndex((x, j) => j > this.i && isMake(x)); return at < 0 ? this.queue.length : at; }

  private async undo(): Promise<void> {
    const h = this.history.at(-1);
    if (!h && !this.busy && this.mode === 'review' && this.course.answered) { // back over the seam, into the sentences
      const lang = this.only, then = this.then;
      this.mode = 'sentences'; this.first = { langs: [], go: () => this.words('review', lang, { then }) };
      this.retitle();
      await this.course.undo();
      return;
    }
    if (!h || this.busy) return;
    this.busy = true;
    const logged = h.events.length > 0;
    try {
      if (logged) await this.lc.undo(h.events);
      h.events = []; // logged: a second try, should the next line fail, must not undo them again
      await h.back?.();
      this.history.pop(); // only once it is undone
      if (h.added) { const at = this.queue.lastIndexOf(h.added); if (at >= 0) this.queue.splice(at, 1); }
      this.i = h.i;
      if (h.rated) this.done--;
      this.revealed = false;
      this.next();
      new Notice(h.rated ? 'Last rating undone.' : isMake(this.queue[this.i]) ? 'Your sentence is taken back.' : h.back || !logged ? 'The word is back.' : 'New word undone.');
    } catch (e) { new Notice(`Undo failed: ${(e as Error).message}`); }
    this.busy = false;
    this.draw();
    this.plugin.refreshPanel();
  }

  private drawDone(el: HTMLElement): void {
    const card = this.card(el, 'Words', '');
    const body = card.createDiv({ cls: 'csrs-vbody' }).createDiv({ cls: 'csrs-finish' });
    const w = this.lc.todayWork();
    // Cards, not answers: a card answered twice on its learning steps counts once.
    const cards = new Set(this.queue.slice(0, this.i).flatMap((x) => (isCard(x) ? [x.card] : []))).size;
    const made = this.queue.slice(0, this.i).filter(isMake).length, did = this.done > 0 || made > 0 || this.course.answered; // the sentences before them count
    if (did) setIcon(body.createDiv({ cls: 'csrs-done-icon' }), 'check');
    body.createDiv({ cls: 'csrs-head is-small', text: this.course.answered ? 'Done for now' : did ? 'Words done' : 'No words to learn now' });
    if (cards) body.createEl('p', { cls: 'csrs-sub', text: `You answered ${cards} card${cards === 1 ? '' : 's'}${this.done > cards ? `, some of them again: ${this.done} answers` : ''}.` });
    if (made) body.createEl('p', { cls: 'csrs-sub', text: `You made ${made === 1 ? 'a sentence' : `${made} sentences`} of your own. ${made === 1 ? 'It comes' : 'They come'} back from ${made === 1 ? 'its' : 'their'} English.` });
    if (w.later.length) body.createEl('p', { cls: 'csrs-sub', text: `${w.later.length === 1 ? '1 is' : `${w.later.length} are`} still being learned. Come back from ${w.later[0].at.slice(11, 16)}.` });
    const held = this.plugin.heldBack(w, this.only).words;
    if (held) body.createEl('p', { cls: 'csrs-sub', text: `${held.toLocaleString('en')} more ${held === 1 ? 'waits' : 'wait'} behind your daily minutes.` });
    else if (w.waiting) body.createEl('p', { cls: 'csrs-sub', text: `${w.waiting.toLocaleString('en')} more can wait for another day.`, attr: { title: 'Not asked today: a card of the same word came up, or the day has its new words' } });
    const foot = card.createDiv({ cls: 'csrs-vfoot is-center' }), side = this.lc.foreign.find((l) => l.code === this.only && w.more[l.code]?.length);
    if (this.then) {
      const t = this.then;
      keyButton(foot, 'mod-cta csrs-primary', t.label, 'Enter', () => this.goOn(t));
    }
    if (held && this.mode === 'review') foot.createEl('button', { text: 'Keep going', attr: { title: 'Your daily minutes start again from now' } }).onclick = () => {
      const lang = this.only, then = this.then;
      void this.plugin.keepGoing({ words: true, lang }).then(() => this.start('review', lang, { then }));
    };
    // Beyond the recommended number: a language on the side only where the session was about it.
    const further = this.mode !== 'review' ? [] : this.lc.foreign.filter((l) => l.now && (this.only ? l.code === this.only : !asideOf(this.lc.settings, l.code)) && (w.ahead[l.code]?.sentences || w.ahead[l.code]?.words));
    for (const l of further) {
      const { sentences, words } = w.ahead[l.code], then = this.then, lang = this.only;
      const b = foot.createEl('button', { text: `${Math.min(MORE, sentences || words)} ${asideOf(this.lc.settings, l.code) ? 'new' : 'more'}${further.length > 1 || side ? ` ${l.name}` : ''}`, attr: { title: 'New sentences and words, beyond what is recommended for a day' } });
      b.onclick = () => void this.lc.more(l.code).then(() => this.start('review', lang, { then }));
    }

    if (side && this.mode === 'review') foot.createEl('button', { text: `More ${side.name}`, attr: { title: 'Those you have most likely forgotten first' } }).onclick = () => this.start('review', side.code, { extra: true, then: this.then });
    if (this.lc.foreign.length) foot.createEl('button', { text: 'Practise sentences' }).onclick = () => this.start('practice');
    if (Platform.isMobile && this.history.length) foot.createEl('button', { text: 'Undo' }).onclick = () => void this.undo();
    foot.createEl('button', { text: 'Close' }).onclick = () => this.leaf.detach();
  }

  // ---- a new word, inside Learn -------------------------------------------------------------------

  /** One thing at a time: a second press while something is being written does nothing. */
  private async once(task: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try { await task(); } catch (e) { new Notice(`Not saved: ${(e as Error).message}`, 8000); }
    this.busy = false;
    this.draw();
    this.plugin.refreshPanel();
  }

  /** You kept your first sentence: the word is met, and its first card comes back after a few others. */
  private wrote(id: string, events: string[]): void {
    const m = this.queue[this.i];
    if (!m || !isMeet(m)) return;
    m.concept = id; delete m.word; // after an undo the note is there, with your sentence in it
    const card = this.lc.todayWork().queue.find((q) => q.concept === id && q.lang === m.lang) ?? null;
    if (card) this.queue.splice(Math.min(this.i + 1 + ASK_AFTER, this.beforeMakes()), 0, card);
    this.goOnFrom({ i: this.i, events, added: card, rated: false });
  }

  /** Not today, or known already. A known word is replaced by the next one; one put off is not. */
  private skipped(events: string[], back: (() => Promise<void>) | null, replace: boolean): void {
    const m = this.queue[this.i];
    if (!m || !isMeet(m)) return;
    let added: Item | null = null;
    if (replace) {
      const here = new Set(this.queue.filter(isMeet).map((x) => x.word ?? x.concept));
      const x = (this.lc.todayWork().next[m.lang] ?? []).find((y) => !here.has(y.word ?? y.concept));
      if (x) { added = { meet: true, concept: x.concept, lang: m.lang, ...(x.word ? { word: x.word } : {}) }; this.queue.splice(this.i + 1, 0, added); }
    }
    this.goOnFrom({ i: this.i, events, added, rated: false, ...(back ? { back } : {}) });
  }

  private goOnFrom(h: { i: number; events: string[]; added: Item | null; rated: boolean; back?: () => Promise<void> }): void {
    this.history.push(h);
    this.i++;
    this.steps();
    this.revealed = false;
    this.shownAt = Date.now();
    this.next();
    if (this.i >= this.queue.length && this.owing) { const go = this.owing; this.owing = null; go(); }
  }

  private drawMeet(el: HTMLElement, m: MeetItem): void {
    const k = this.lc.conceptById(m.concept);
    if (this.lc.isOwn(m.lang) && (k?.concept.own || (m.word && this.lc.entryOf(m.word)))) {
      const lang = this.langOf(m.lang), left = this.queue.slice(this.i).filter((x) => isMeet(x) && x.lang === m.lang).length;
      const card = this.card(el, this.endonym(lang), `${left} to write`, lang);
      this.sessionStrip(card);
      this.own.drawNew(card.createDiv({ cls: 'csrs-vbody' }), card.createDiv({ cls: 'csrs-vfoot' }), k?.concept ?? null, m.word ?? '');
      return;
    }
    const c = k?.concept ?? (m.word ? this.lc.courseConcept(m.lang, m.word) : null);
    if (!c) { this.queue.splice(this.i, 1); this.draw(); return; }
    const lang = this.langOf(m.lang);
    const head = c.headwords[m.lang]?.[0] ?? '';
    {
      const card = this.card(el, this.endonym(lang), `${this.queue.length - this.i} left`, lang);
      this.sessionStrip(card);
      const tools = card.querySelector<HTMLElement>('.csrs-vtop')!.createSpan({ cls: 'csrs-vtools' });
      tools.createSpan({ cls: 'csrs-state is-new', text: 'New word' });
      const body = card.createDiv({ cls: 'csrs-vbody' });
      this.collage(body, c);
      body.querySelector('.csrs-collage')?.addClass('is-back');
      const known = this.lc.sentencesWith(m.lang, c.headwords[m.lang] ?? []).length > 0;
      if (k && !known) this.mediaSlot(body, c, m.lang); // your sentences come before an empty frame: then it is a button below
      this.thingSound(body, c);
      this.headword(body, head, lang);
      this.pron(body, c, lang, true);
      // You have read it in a sentence with its English, so there is nothing to keep from you.
      if (known) body.createDiv({ cls: 'csrs-meaning', text: this.glossOf(c, m.lang) ?? '', attr: { lang: this.lc.settings.base.code, dir: 'auto' } });
      this.sentencesOf(body, c, lang);
      const notes = c.sections[m.lang]?.notes;
      if (notes) body.createDiv({ cls: 'csrs-notes', text: notes });
      if (k) this.memory(body, c, m.concept);
      if (!known) this.englishButton(body, () => this.glossOf(c, m.lang), () => void this.lc.english(null, m.lang, 'learn'));
      const foot = card.createDiv({ cls: 'csrs-vfoot' });
      if (k && (known || c.pictures.length || c.isFunction)) keyButton(foot, 'csrs-quiet', 'Pictures, sound, IPA', 'P', () => this.addMedia(c, m.lang));
      if (k) foot.createEl('button', { cls: 'csrs-quiet', text: 'Open note' }).onclick = () => void this.plugin.openNoteAt(c.path, 1);
      keyButton(foot, 'mod-cta csrs-primary', 'Next', 'Space', () => void this.met());
    }
  }

  private async met(): Promise<void> {
    const m = this.queue[this.i];
    if (!m || !isMeet(m) || this.busy) return;
    if (this.lc.isOwn(m.lang)) { this.contentEl.querySelector('textarea')?.focus(); return; } // met by writing, not by going past
    this.busy = true;
    try {
      const made = m.concept || !m.word ? null : await this.lc.meetCourseWord(m.lang, m.word);
      if (made) { m.concept = made.id; delete m.word; } // after an undo the note is there
      const evs = made?.events ?? await this.lc.exposed(m.concept, m.lang);
      // Its first card (the queue decides which, siblings wait) comes back after a few others, or at the end.
      const card = this.lc.todayWork().queue.find((q) => q.concept === m.concept && q.lang === m.lang) ?? null;
      if (card) this.queue.splice(Math.min(this.i + 1 + ASK_AFTER, this.beforeMakes()), 0, card);
      this.history.push({ i: this.i, events: evs.map((e) => e.id), added: card, rated: false });
      this.i++;
      this.steps();
      this.revealed = false;
      this.shownAt = Date.now();
      this.next();
    } catch (e) { new Notice(`Not saved: ${(e as Error).message}`); }
    this.busy = false;
    this.draw();
    this.plugin.refreshPanel();
  }

  // ---- a sentence session -------------------------------------------------------------------

  private drawSentences(el: HTMLElement): void {
    const lang = this.lang;
    if (!lang) { el.createDiv({ cls: 'csrs-v-empty', text: 'No language is ticked Learning now (Settings > Custom SRS > Languages).' }); return; }
    this.course.draw(this.card(el, `${this.endonym(lang)}, sentences`, this.course.progress()?.detail ?? '', lang));
  }

  // ---- practice -------------------------------------------------------------------------------------

  private drawPractice(el: HTMLElement): void {
    const lang = this.lang;
    if (!lang) { el.createDiv({ cls: 'csrs-v-empty', text: 'No language is ticked Learning now (Settings > Custom SRS > Languages).' }); return; }
    const model = modelHere(this.lc.settings.llm.endpoint); // on a phone nobody would write them
    if (!model) this.practiceTab = 'mine';
    const tabs = el.createDiv({ cls: 'csrs-tabs' });
    if (model) for (const [k, label] of [['generated', 'Generated sentences'], ['mine', 'Your own sentence']] as const) {
      const b = tabs.createEl('button', { text: label, cls: this.practiceTab === k ? 'is-active' : '' });
      b.onclick = () => { this.practiceTab = k; this.next(); this.draw(); };
    }
    if (this.lc.foreign.length < 2) { if (!model) tabs.remove(); }
    else {
      const sel = tabs.createEl('select', { cls: 'dropdown' });
      for (const l of this.lc.foreign) sel.createEl('option', { value: l.code, text: l.name }).selected = l.code === lang.code;
      sel.onchange = () => this.start('practice', sel.value);
    }
    const known = exposedForms(this.lc.state(), this.lc.known(), lang.code, this.lc.basicForms(lang.code));
    if (this.practiceTab === 'mine') { this.drawOwn(el, lang, known); return; }
    const s = this.sentences[0];
    const card = this.card(el, `${this.endonym(lang)}, practice`, s ? `${this.sentences.length} left` : '', lang);
    const body = card.createDiv({ cls: 'csrs-vbody' });
    if (!s) {
      body.createDiv({ cls: 'csrs-head is-small', text: known.size < 5 ? 'Meet a few more words first' : 'Sentences from words you have met' });
      body.createEl('p', { cls: 'csrs-sub', text: `${known.size} word forms met in ${lang.name}. The local model writes ${this.lc.settings.sentencesPerRound} sentences using only those; anything new is marked.` });
      const foot = card.createDiv({ cls: 'csrs-vfoot is-center' });
      const b = foot.createEl('button', { cls: 'mod-cta csrs-primary', text: this.busy ? 'Writing…' : 'Write sentences' });
      b.disabled = this.busy || known.size < 2;
      b.onclick = () => void this.generate(lang, known);
      return;
    }
    const chips = body.createDiv({ cls: 'csrs-chips' });
    chips.createSpan({ cls: 'csrs-chip is-warn', text: 'Generated, not checked' });
    chips.createSpan({ cls: 'csrs-chip', text: s.unknown.length ? `${s.unknown.length} word${s.unknown.length > 1 ? 's' : ''} not met yet` : 'Only words you have met' });
    const p = body.createDiv({ cls: 'csrs-gap', attr: { lang: lang.code, dir: lang.dir } });
    const unknown = new Set(s.unknown);
    const ws = checkSentence(s.text, lang.code, known).words;
    let at = 0;
    for (const w of ws) {
      p.appendText(s.text.slice(at, w.index));
      if (unknown.has(w.word)) p.createSpan({ cls: 'csrs-unknown', text: w.word, attr: { title: 'Not met yet' } }); else p.appendText(w.word);
      at = w.index + w.word.length;
    }
    p.appendText(s.text.slice(at));
    let english: string | undefined;
    this.englishButton(body, async () => {
      const t = await translate(obsidianHttp, { deeplKey: this.lc.deeplKey, stopAt: this.lc.settings.deeplStopAt, llm: this.llm(true) }, s.text, lang, this.lc.settings.base);
      english = t.text;
      return `${t.text}  (${t.service === 'deepl' ? 'DeepL' : `local model${t.note ? `; ${t.note}` : ''}`})`;
    }, () => void this.lc.english(null, lang.code, 'practice'));
    const foot = card.createDiv({ cls: 'csrs-vfoot' });
    foot.createEl('button', { text: 'Another' }).onclick = () => { this.sentences.shift(); this.next(); this.draw(); };
    foot.createEl('button', { cls: 'mod-cta csrs-primary', text: 'Save as a card' }).onclick = async () => {
      try { if (await this.lc.saveSentence(lang, s.text, 'generated', english)) new Notice('Saved as a card.'); } catch (e) { new Notice(`Not saved: ${(e as Error).message}`); }
      this.sentences.shift(); this.next(); this.draw();
    };
  }

  private drawOwn(el: HTMLElement, lang: Language, known: Set<string>): void {
    const card = this.card(el, 'Describe the picture', this.endonym(lang), lang);
    const body = card.createDiv({ cls: 'csrs-vbody is-left' });
    const met = this.lc.known().filter((k) => this.lc.state().exposed[k.id]?.[lang.code] && k.concept.pictures.length);
    if (met.length) this.collage(body, met[Math.floor(Math.random() * met.length)].concept, true);
    const ta = body.createEl('textarea', { cls: 'csrs-textarea is-serif', attr: { rows: '3', lang: lang.code, dir: lang.dir, placeholder: '…', ...AS_TYPED } });
    const opinion = body.createDiv({ cls: 'csrs-opinion' });
    const foot = card.createDiv({ cls: 'csrs-vfoot' });
    if (modelHere(this.lc.settings.llm.endpoint)) foot.createEl('button', { text: 'Ask the model' }).onclick = async () => {
      if (!ta.value.trim()) return;
      opinion.empty();
      opinion.createSpan({ cls: 'csrs-label', text: "The local model's opinion, not a correction" });
      const p = opinion.createEl('p', { text: '…' });
      const unknown = checkSentence(ta.value, lang.code, known).unknown;
      try { p.setText(await chat(obsidianHttp, this.llm(false), opinionPrompt(lang.name, ta.value.trim()), 0.2)); } catch (e) { p.setText(`(${(e as Error).message})`); }
      if (unknown.length) opinion.createEl('p', { cls: 'csrs-sub', text: `Not met yet: ${unknown.join(', ')}` });
    };
    foot.createEl('button', { cls: 'mod-cta csrs-primary', text: 'Save as a card' }).onclick = async () => {
      const t = ta.value.trim();
      if (!t) return;
      try { if (await this.lc.saveSentence(lang, t, 'mine')) { new Notice('Saved as a card.'); this.draw(); } } catch (e) { new Notice(`Not saved: ${(e as Error).message}`); }
    };
  }

  private llm(translating: boolean) {
    const l = this.lc.settings.llm;
    return { endpoint: l.endpoint, model: translating && l.translateModel ? l.translateModel : l.model };
  }

  private async generate(lang: Language, known: Set<string>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.draw();
    try {
      const n = this.lc.settings.sentencesPerRound;
      const words = [...known].sort(() => Math.random() - 0.5);
      const out = parseSentences(await chat(obsidianHttp, this.llm(false), sentencePrompt(lang.name, words, n)));
      const checked = out.map((t) => ({ text: t, unknown: checkSentence(t, lang.code, known).unknown }));
      const kept = this.lc.settings.unknownWords === 'drop' ? checked.filter((x) => !x.unknown.length) : checked;
      this.sentences = kept.sort((a, b) => a.unknown.length - b.unknown.length);
      if (!this.sentences.length) new Notice(out.length ? 'Every sentence used words not met yet; none kept.' : 'The model gave no sentences.');
    } catch (e) {
      new Notice(`The local model could not be reached at ${this.lc.settings.llm.endpoint}: ${(e as Error).message}. Is LM Studio's server running?`, 8000);
    }
    this.busy = false;
    this.draw();
    this.plugin.refreshPanel();
  }

  // ---- keys ---------------------------------------------------------------------------------------

  /** On to what follows. The finished words tab closes, so that the day leaves no tabs behind. */
  private goOn(t: { run: () => void }): void { this.then = null; t.run(); this.leaf.detach(); }

  /** The keyboard reminder: what `onKey` does now, and nothing else. */
  private keys(): Keys {
    if (!this.plugin.languages || !this.plugin.engine) return [];
    if (this.mode === 'sentences') return this.lang ? this.course.keys(this.voice.keys()) : [];
    const q = this.queue[this.i], el = this.contentEl, active = el.ownerDocument.activeElement, box = active?.tagName === 'TEXTAREA' && el.contains(active) ? active : null;
    if (this.mode === 'review' && isMake(q)) return this.make.keys();
    const hear: Row[] = this.lastAudio ? [['Hear it', 'r']] : [], english: Row[] = !this.english && el.querySelector('.csrs-english button') ? [[`Show ${this.lc.settings.base.name}`, 'e']] : [];
    if (this.mode === 'practice') return box ? [] : [[...hear, ...english], [['Close', 'Escape']]];
    if (box?.hasClass('is-memory')) return [[['Save', 'Mod+Enter']], [['Cancel', 'Escape']]];
    const last: Row[] = [...(this.history.length || (this.mode === 'review' && this.course.answered) ? [['Undo', 'z']] as Row[] : []), ['Close', 'Escape']];
    if (!q) return [this.mode === 'review' && this.then ? [[this.then.label, 'Enter']] : [], last];
    const own = this.lc.isOwn(q.lang), media: Row[] = !own && !isMake(q) && q.concept && this.lc.conceptById(q.concept) ? [['Pictures, sound, IPA', 'p']] : [];
    if (isMeet(q)) return own ? [[[this.own.does, 'Enter']], box ? [['Leave the line', 'Escape']] : last] : [[['Next', ' ']], [...hear, ...english, ...media], last];
    if (!isCard(q)) return [last];
    if (box) return [[['Show', 'Enter']], [['Leave the line', 'Escape']]];
    const on: Row[] = this.revealed ? [['Good', ' '], ['Again, Hard, Good, Easy', '1..4']] : [['Show', ' ']];
    return [on, [...hear, ...english, ...(this.revealed ? media : [])], [['Flag', 'Mod+1..7']], last];
  }

  private onKey(e: KeyboardEvent): void {
    if (this.reminder.key(e) || this.voice.key(e)) return;
    if (this.mode === 'sentences') { this.course.key(e); return; }
    if (this.mode === 'review' && isMake(this.queue[this.i])) { this.make.key(e); return; }
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    // Cmd (or Ctrl) + 1 to 7: flag the card on screen; the same colour again clears it.
    if ((e.metaKey || e.ctrlKey) && !e.altKey && /^[1-7]$/u.test(e.key) && this.mode !== 'practice' && this.queue[this.i]) {
      const q = this.queue[this.i];
      if (!isCard(q)) return; // nothing to flag yet: its cards do not exist
      e.preventDefault(); e.stopPropagation();
      const c = FLAGS[Number(e.key) - 1];
      void this.flag(q, this.lc.flagOf(q.card) === c ? null : c);
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const now = this.queue[this.i];
    if (now && isMeet(now) && this.lc.isOwn(now.lang) && this.mode !== 'practice' && e.key === 'Enter' && t?.tagName !== 'BUTTON') { e.preventDefault(); this.own.act?.(); return; }
    if (this.mode === 'review' && !this.queue[this.i] && this.then && e.key === 'Enter') { e.preventDefault(); this.goOn(this.then); return; }
    const k = letterOf(e);
    let used = true;
    if (k === 'escape') this.leaf.detach();
    else if (k === 'r') this.lastAudio?.();
    else if (k === 'e' && !this.english) { this.contentEl.querySelector<HTMLButtonElement>('.csrs-english button')?.click(); }
    else if (this.mode !== 'practice') {
      const q = this.queue[this.i];
      if (k === ' ') { if (q && isMeet(q)) void this.met(); else if (this.revealed) void this.rate(3); else this.reveal(); }
      else if (['1', '2', '3', '4'].includes(k) && this.revealed) void this.rate(Number(k) as Grade);
      else if (k === 'p' && q && !isMake(q) && !this.lc.isOwn(q.lang) && (isMeet(q) || (this.revealed && q.concept))) { const c = this.lc.conceptById(q.concept!)?.concept; if (c) this.addMedia(c, q.lang); }
      else if (k === 'z') void this.undo();
      else used = false;
    } else used = false;
    if (used) e.preventDefault();
  }
}
