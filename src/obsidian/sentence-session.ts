/**
 * A sentence session: the course's sentences one after the other, new ones whole, returning ones from their
 * English alone. You say each, may write it or have it written, and one key goes on.
 *
 * Keys: Enter goes on (new: met; English: show; answer: Good). Shift+Enter: again later (answer: Again). Cmd+Enter: hear
 * it, never on the English side. Cmd+Z: the last step back, if the box is empty. Esc closes. Space is Enter where there is
 * no box. How often and how fast it is said: `voice.ts`. What you said is compared and shown, never rated and never logged.
 */
import { Notice, Platform } from 'obsidian';
import type { LanguageCards } from './language.ts';
import { recallOf, scheduleCard } from '../core/language.ts';
import { compareHeard } from '../core/heard.ts';
import { courseCard, type SoundRules } from '../core/course.ts';
import { arrange, putBack, RETURN_FIRST, returnAfter, stepsLeft, type Step } from '../core/sentence-steps.ts';
import type { Language } from '../core/vocab.ts';
import { icon, keyButton, letterOf } from './parts.ts';

export interface SentenceHost {
  lc: LanguageCards;
  redraw(): void;
  /** The panel shows where the session stands. */
  refresh(): void;
  play(file: string): void;
  stop(): void;
  /** How often and how fast it is said; `again` says it, null where it may not be heard yet. */
  voice(el: HTMLElement, again: (() => void) | null, key: string): void;
  close(): void;
  /** The daily minutes start again from now, and so does the session. */
  keepGoing(code: string): Promise<void>;
}

/** Until a course says what sounds alike in its language. */
export const PLAIN: SoundRules = { marks: true, doubled: false, sounds: [], numbers: [] };

interface Shown { text: string; gloss?: string[]; ipa?: string[]; lang: Language; base: string; rules: SoundRules; typed: string }
/** The sentence, the words you said otherwise underlined, and under each word how it sounds and what it means if the course says so. */
function sentence(el: HTMLElement, x: Shown, unfinished: boolean): void {
  el.empty();
  const marked = compareHeard(x.text, x.typed, x.lang.code, x.rules, unfinished).filter((w) => w.marked);
  const write = (to: HTMLElement, from: number, end: number) => {
    let at = from;
    for (const w of marked) {
      if (w.index < from || w.index >= end) continue;
      to.appendText(x.text.slice(at, w.index));
      to.createSpan({ cls: 'csrs-differs', text: w.word });
      at = w.index + w.word.length;
    }
    to.appendText(x.text.slice(at, end));
  };
  // As large as its length allows: three sizes, each also held by the size of the pane.
  const long = [...x.text].length, words = !!(x.gloss || x.ipa);
  el.toggleClass('is-middle', long > 16 && long <= 32);
  el.toggleClass('is-long', long > 32);
  el.toggleClass('has-words', words);
  if (!words) { write(el, 0, x.text.length); return; }
  [...x.text.matchAll(/\S+/g)].forEach((m, i) => {
    if (i) el.appendText(' ');
    const word = el.createSpan({ cls: 'csrs-word' });
    write(word.createSpan(), m.index, m.index + m[0].length);
    if (x.ipa) word.createSpan({ cls: 'csrs-sounds', text: x.ipa[i], attr: { lang: `${x.lang.code}-fonipa`, dir: 'ltr' } });
    if (x.gloss) word.createSpan({ cls: 'csrs-gloss', text: x.gloss[i], attr: { lang: x.base, dir: 'auto' } });
  });
}

/** The line you write on, or a dictation writes on for you. It grows with what is written. */
function box(el: HTMLElement, x: { lang: Language; typed: string; onType(t: string): void }, hint: string): void {
  const ta = el.createEl('textarea', { cls: 'csrs-line', attr: { rows: '1', lang: x.lang.code, dir: x.lang.dir, placeholder: hint, 'aria-label': hint, spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off', autocomplete: 'off' } });
  ta.value = x.typed;
  // CSS lets it grow; an older iPhone does not know that rule.
  const grow = () => { if (!Platform.isMobile) return; ta.style.height = 'auto'; ta.style.height = `${ta.scrollHeight + 1}px`; };
  ta.oninput = () => { x.onType(ta.value); grow(); };
  window.setTimeout(() => { if (ta.isConnected) ta.focus({ preventScroll: true }); }, 0);
}

export interface Asked extends Shown { english: string; shown: boolean; onType(t: string): void }
/** A returning sentence, here and in Learn: its English and a box, or the answer with what you said under it. */
export function drawAsk(el: HTMLElement, x: Asked): void {
  if (!x.shown) {
    el.createDiv({ cls: 'csrs-say-en is-question', text: x.english, attr: { lang: x.base, dir: 'auto' } });
    box(el, x, `Say it in ${x.lang.name}`);
    return;
  }
  el.createDiv({ cls: 'csrs-say-en', text: x.english, attr: { lang: x.base, dir: 'auto' } });
  sentence(el.createDiv({ cls: 'csrs-say', attr: { lang: x.lang.code, dir: x.lang.dir } }), x, false);
  if (x.typed.trim()) el.createDiv({ cls: 'csrs-line-said', text: x.typed.trim(), attr: { lang: x.lang.code, dir: x.lang.dir } });
}

interface Past { queue: Step[]; i: number; events: string[]; kind: 'met' | 'asked' | 'later'; card: string }

export class SentenceSession {
  private readonly h: SentenceHost;
  private lang: Language | null = null;
  private queue: Step[] = [];
  private i = 0;
  private past: Past[] = [];
  private typed = '';
  private shown = false;
  /** A write is under way, or the course is being read: keys wait. */
  private busy = false;
  private shownAt = 0;
  /** Goes up when the session starts, stops or is left: what was under way for the one before it does no more. */
  private starts = 0;
  private writing: Promise<unknown> = Promise.resolve();

  constructor(h: SentenceHost) { this.h = h; }

  get answered(): boolean { return this.past.length > 0; }

  async start(lang: Language): Promise<void> {
    const mine = ++this.starts;
    this.lang = lang; this.queue = []; this.i = 0; this.past = []; this.busy = true;
    this.fresh();
    await Promise.all([this.h.lc.readCourse(lang.code), this.writing]); // you may have corrected it, or it has just synced
    if (mine !== this.starts) return;
    this.queue = arrange(this.h.lc.courseAsks(lang.code), this.h.lc.courseItems(lang.code));
    this.busy = false;
    this.arrive();
  }

  /** The tab closes, or shows something else. */
  stop(): void { this.starts++; this.queue = []; this.i = 0; this.past = []; this.h.stop(); }

  /** Nothing said yet to the sentence on screen. */
  private fresh(): void { this.typed = ''; this.shown = false; this.shownAt = Date.now(); }
  /** On to the sentence now in turn: draw it, and say it if it is new. */
  private arrive(): void {
    const { lc } = this.h;
    for (let s = this.queue[this.i]; s?.kind === 'ask' && !lc.courseText(s.card); s = this.queue[this.i]) this.queue = this.queue.filter((x) => x !== s); // taken back on another device
    this.fresh();
    this.h.redraw();
    this.h.refresh();
    if (this.queue[this.i]?.kind === 'meet') this.hear();
  }

  progress(): { title: string; detail: string; part: number } | null {
    if (this.i >= this.queue.length) return null;
    const done = this.past.length, all = done + stepsLeft(this.queue, this.i, this.h.lc.settings.fsrs.sentence);
    return { title: 'Sentences', detail: `${done + 1} of ${all}`, part: done / all };
  }

  // ---- drawing ------------------------------------------------------------------------------------

  /** What is on screen: the sentence, and whether its own language may be seen and heard yet. */
  private now(): { text: string; english: string; audio?: string; gloss?: string[]; ipa?: string[]; open: boolean } | null {
    const s = this.queue[this.i];
    if (!s) return null;
    return s.kind === 'meet' ? { ...s.item, open: true } : { ...this.h.lc.courseText(s.card)!, open: this.shown };
  }

  /** Into the card the view has made. */
  draw(card: HTMLElement): void {
    const { lc } = this.h, lang = this.lang, x = this.now();
    if (!lang || (this.busy && !this.queue.length)) return;
    card.addClass('is-sentence');
    this.undoButton(card);
    if (!x) { this.drawEnd(card, lang); return; }
    const body = card.createDiv({ cls: 'csrs-vbody csrs-session' });
    const rules = lc.courseOf(lang.code)?.rules ?? PLAIN, base = lc.settings.base.code;
    const meet = this.queue[this.i].kind === 'meet', under = lc.underWords(x);
    if (meet) {
      body.createDiv({ cls: 'csrs-say-en', text: x.english, attr: { lang: base, dir: 'auto' } });
      const p = body.createDiv({ cls: 'csrs-say', attr: { lang: lang.code, dir: lang.dir } });
      const show = () => sentence(p, { text: x.text, ...under, lang, base, rules, typed: this.typed }, true);
      show();
      // Only the marks are drawn again: the box keeps its text, its place and what a dictation is writing into it.
      box(body, { lang, typed: this.typed, onType: (t) => { this.typed = t; show(); } }, 'Repeat it');
    } else drawAsk(body, { ...x, ...under, lang, base, rules, typed: this.typed, shown: this.shown, onType: (t) => { this.typed = t; } });

    // One row: the voice on the left; on the right what goes on, always in the same place.
    const foot = card.createDiv({ cls: 'csrs-vfoot' });
    if (x.audio) this.h.voice(foot, x.open ? () => this.hear() : null, '⌘↵');
    if (x.open) keyButton(foot, 'csrs-quiet csrs-later', 'Again later', '⇧↵', () => void this.act(true));
    keyButton(foot, 'mod-cta csrs-primary', x.open ? 'Next' : 'Show', '↵', () => void this.act(false));
  }

  /** In the card's top line, once there is something to take back. Cmd+Z does the same. */
  private undoButton(card: HTMLElement): void {
    const top = card.querySelector<HTMLElement>('.csrs-vtop');
    if (!top || !this.past.length) return;
    const b = top.createSpan({ cls: 'csrs-vtools' }).createEl('button', { cls: 'csrs-vundo clickable-icon', attr: { 'aria-label': `Undo${Platform.isMobile ? '' : ' (⌘Z)'}` } });
    icon(b, 'undo-2');
    b.onmousedown = (e) => e.preventDefault(); // the line keeps the cursor
    b.onclick = () => void this.undo();
  }

  private drawEnd(card: HTMLElement, lang: Language): void {
    const { lc } = this.h, course = lc.courseOf(lang.code);
    const body = card.createDiv({ cls: 'csrs-vbody' }).createDiv({ cls: 'csrs-finish' });
    const line = (t: string) => body.createEl('p', { cls: 'csrs-sub', text: t });
    body.createDiv({ cls: 'csrs-head', text: this.past.length ? 'Sentences done' : 'No sentences now' });
    if (this.past.length) {
      const met = new Set(this.past.filter((p) => p.kind === 'met').map((p) => p.card)), back = new Set(this.past.filter((p) => p.kind === 'asked' && !met.has(p.card)).map((p) => p.card));
      line([met.size ? `${met.size} new` : '', back.size ? `${back.size} returning` : ''].filter(Boolean).join(', '));
    }
    if (!course) line(`There is no course for ${lang.name} yet. It is read from ${lc.coursePath(lang)}.`);
    else if (!course.items.length) line(`${lc.coursePath(lang)} could not be read: ${course.problems[0] ?? 'it has no sentences'}.`);
    else if (!lc.settings.newSentences) line('New sentences a day is set to none.');
    else if (course.items.every((x) => lc.state().sentences[courseCard(lang.code, x.id)])) line('You have met every sentence of the course.');
    else line('New ones come tomorrow.');
    const held = lc.courseHeld(lang.code);
    if (held) line(`${held.toLocaleString('en')} more ${held === 1 ? 'waits' : 'wait'} behind your daily minutes.`);
    const foot = card.createDiv({ cls: 'csrs-vfoot' });
    if (held) foot.createEl('button', { text: 'Keep going', attr: { title: 'Your daily minutes start again from now' } }).onclick = () => void this.h.keepGoing(lang.code);
    keyButton(foot, 'mod-cta csrs-primary', 'Close', Platform.isMobile ? '' : 'Esc', () => this.h.close());
  }

  /** The voice, where the sentence itself may be seen. */
  private hear(): void { const x = this.now(); if (x?.open && x.audio) this.h.play(x.audio); }

  // ---- going on -----------------------------------------------------------------------------------

  /** Enter, or Shift+Enter (`later`). */
  private async act(later: boolean): Promise<void> {
    const s = this.queue[this.i];
    if (!s || this.busy) return;
    if (s.kind === 'ask' && !this.shown) { this.shown = true; this.h.redraw(); this.hear(); return; }
    this.h.stop();
    if (s.kind === 'meet' && later) { this.goOn('later', courseCard(this.lang!.code, s.item.id), [], s, RETURN_FIRST); return; }
    const { lc } = this.h, code = this.lang!.code;
    await this.write('Not saved', () => s.kind === 'meet' ? lc.meetSentence(code, s.item) : lc.review(s.card, later ? 1 : 3, Date.now() - this.shownAt, recallOf(s.schedule, lc.today())), (evs) => {
      const p = lc.settings.fsrs.sentence, events = evs.map((e) => e.id);
      if (s.kind === 'meet') { const card = courseCard(code, s.item.id); this.goOn('met', card, events, { kind: 'ask', card, schedule: scheduleCard(lc.today(), [], p) }, RETURN_FIRST); return; }
      const schedule = scheduleCard(s.schedule.start, lc.state().reviews[s.card] ?? [], p);
      this.goOn('asked', s.card, events, { ...s, schedule }, returnAfter(schedule));
    });
  }

  /** One write at a time. `then` is left out when the session has been left meanwhile: what is saved stays saved. */
  private async write<T>(failed: string, task: () => Promise<T>, then: (x: T) => void): Promise<void> {
    const mine = this.starts;
    this.busy = true;
    const work = task();
    this.writing = work.catch(() => {});
    let x: T;
    try { x = await work; }
    catch (e) { new Notice(`${failed}: ${(e as Error).message}`); if (mine === this.starts) this.busy = false; return; }
    if (mine !== this.starts) return;
    this.busy = false;
    then(x);
  }

  private goOn(kind: Past['kind'], card: string, events: string[], back: Step, after: number | null): void {
    this.past.push({ queue: this.queue, i: this.i, events, kind, card });
    if (after !== null) this.queue = putBack(this.queue, this.i, back, after);
    this.i++;
    this.arrive();
  }

  async undo(): Promise<void> {
    const p = this.past.at(-1);
    if (!p || this.busy) return;
    this.h.stop();
    await this.write('Undo failed', async () => { if (p.events.length) await this.h.lc.undo(p.events); }, () => {
      this.past.pop();
      this.queue = p.queue; this.i = p.i;
      this.arrive();
    });
  }

  // ---- keys ---------------------------------------------------------------------------------------

  key(e: KeyboardEvent): void {
    if (e.isComposing || e.altKey) return; // the Enter that ends an accent is not your
    const t = e.target as HTMLElement | null, writing = t?.tagName === 'TEXTAREA', cmd = e.metaKey || e.ctrlKey;
    if (cmd && letterOf(e) === 'z' && !e.shiftKey) { if (!this.past.length || (writing && this.typed)) return; void this.undo(); }
    else if (e.key === 'Enter') {
      if (t?.tagName === 'BUTTON' && !cmd && !e.shiftKey && !e.repeat) return; // the button you went to with Tab
      if (!e.repeat) { if (cmd) this.hear(); else void this.act(e.shiftKey); }
    }
    else if (cmd) return;
    else if (e.key === 'Escape') this.h.close();
    else if (e.key === ' ' && !writing && t?.tagName !== 'BUTTON') { if (!e.repeat) void this.act(false); }
    else return;
    e.preventDefault();
  }
}
