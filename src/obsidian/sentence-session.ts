/**
 * A sentence session: the course's sentences one after the other, whole until you have seen them often enough,
 * then from their English alone. You say each, may write it or have it written, and one key goes on. An answer has the four
 * ratings of every card.
 *
 * Keys: Enter goes on (whole: next; English: show; answer: Good). 1 to 4 rate an answer; Shift+Enter is Again. Tab on the English
 * side: the next word. Cmd+Enter: hear it, never on the English side. Cmd+Z: the last step back, if the box is empty. Esc closes. Space is Enter where there is
 * no box. Tab on a sentence shown whole: you know it, so it is asked next. ⌘. stops the microphone for this sentence. The line, by hand and by microphone: said-line.ts. A returning sentence said right shows itself; anything else waits for Enter. How often and how fast it is said: `voice.ts`. What you said is compared and shown, never rated and never logged.
 */
import { Notice, Platform } from 'obsidian';
import type { LanguageCards } from './language.ts';
import { paramsOf, recallOf, MORE, scheduleCard, showings, type Elsewhere, type Grade, without } from '../core/language.ts';
import { gapLabel, type FsrsParams } from '../core/steps.ts';
import { compareHeard, saidWhole } from '../core/heard.ts';
import type { EarParts } from './ear.ts';
import { SaidLine } from './said-line.ts';
import { courseCard, type SoundRules } from '../core/course.ts';
import { afterShowing, isAsked, previewSentence, putBack, returnAfter, stepsLeft, whatFollows, type Step } from '../core/sentence-steps.ts';
import { asideOf, type Language } from '../core/vocab.ts';
import type { Keys, Row } from '../core/keys.ts';
import { AS_TYPED, icon, keepInView, keyButton, letterOf, ratingRow } from './parts.ts';

export interface SentenceHost {
  lc: LanguageCards;
  redraw(): void;
  /** The panel shows where the session stands. */
  refresh(): void;
  /** `ended`: it has been said, as often as you set. */
  play(file: string, ended?: () => void): void;
  stop(): void;
  /** How often and how fast it is said; `again` says it, null where it may not be heard yet. */
  voice(el: HTMLElement, again: (() => void) | null, key: string): void;
  close(): void;
  /** Every sentence is done: true when something else follows by itself. */
  after?(): boolean;
  openNote?(path: string): void;
  /** Your settings for the microphone; `parts` only in tests. */
  mic?: { on(): boolean; shows(): boolean; set(on: boolean): void; parts?: EarParts };
  /** The daily minutes start again from now, and so does the session. */
  keepGoing(code: string): Promise<void>;
  /** Ten new sentences more today, and the session with them. */
  more(code: string): Promise<void>;
}

/** The voice has ended: its echo in the room is not your. And: said right and unchanged for so long, it is an answer. */
const ECHO = 50, SURE = 350;

/** Until a course says what sounds alike in its language. */
export const PLAIN: SoundRules = { marks: true, doubled: false, sounds: [], numbers: [] };

interface Shown { text: string; gloss?: string[]; ipa?: string[]; lang: Language; base: string; rules: SoundRules; typed: string; /** The word that is new to you, by its key. */ fresh?: string; /** Which words can be opened, and how. */ words?: (string | null)[]; onWord?(key: string): void }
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
  const long = [...x.text].length, under = !!(x.gloss || x.ipa), words = under || !!x.words;
  el.toggleClass('is-middle', long > 16 && long <= 32);
  el.toggleClass('is-long', long > 32);
  el.toggleClass('has-words', under);
  if (!words) { write(el, 0, x.text.length); return; }
  [...x.text.matchAll(/\S+/g)].forEach((m, i) => {
    if (i) el.appendText(' ');
    const word = el.createSpan({ cls: 'csrs-word' }), key = x.words?.[i];
    if (key && key === x.fresh) word.addClass('is-new');
    if (key && x.onWord) {
      word.addClass('is-open'); word.setAttr('role', 'button');
      word.onmousedown = (e) => e.preventDefault(); // the line keeps the cursor
      word.onclick = () => x.onWord!(key);
    }
    write(word.createSpan(), m.index, m.index + m[0].length);
    if (x.ipa) word.createSpan({ cls: 'csrs-sounds', text: x.ipa[i], attr: { lang: `${x.lang.code}-fonipa`, dir: 'ltr' } });
    if (x.gloss) word.createSpan({ cls: 'csrs-gloss', text: x.gloss[i], attr: { lang: x.base, dir: 'auto' } });
  });
}

/** The line you write on, or a dictation writes on for you. It grows with what is written. */
export function box(el: HTMLElement, x: { lang: Language; typed: string; onType(t: string): void }, hint: string): HTMLTextAreaElement {
  const ta = el.createEl('textarea', { cls: 'csrs-line', attr: { rows: '1', lang: x.lang.code, dir: x.lang.dir, placeholder: hint, 'aria-label': hint, ...AS_TYPED } });
  ta.value = x.typed;
  // CSS lets it grow; an older iPhone does not know that rule.
  const grow = () => { if (!Platform.isMobile) return; ta.style.removeProperty('height'); ta.addClass('is-measuring'); const h = ta.scrollHeight + 1; ta.removeClass('is-measuring'); ta.style.height = `${h}px`; };
  ta.oninput = () => { x.onType(ta.value); grow(); };
  if (!Platform.isMobile) window.setTimeout(() => { if (ta.isConnected) ta.focus({ preventScroll: true }); }, 0); // a phone: only when you ask (said-line.ts)
  keepInView(ta);
  return ta;
}

interface Asked extends Shown { english: string; shown: boolean; help: number; onType(t: string): void }
/** A returning sentence: its English and a box, or the answer with what you said under it. `help`: so many of its words are shown before you answer. */
function drawAsk(el: HTMLElement, x: Asked): HTMLTextAreaElement | null {
  if (!x.shown) {
    el.createDiv({ cls: 'csrs-say-en is-question', text: x.english, attr: { lang: x.base, dir: 'auto' } });
    if (x.help) {
      const p = el.createDiv({ cls: 'csrs-help', attr: { lang: x.lang.code, dir: x.lang.dir } });
      x.text.split(/\s+/).forEach((w, i) => { if (i) p.appendText(' '); if (i < x.help) p.createSpan({ text: w }); else p.createSpan({ cls: 'csrs-help-gap', attr: { 'aria-hidden': 'true' } }); });
    }
    return box(el, x, `Say it in ${x.lang.name}`);
  }
  el.createDiv({ cls: 'csrs-say-en', text: x.english, attr: { lang: x.base, dir: 'auto' } });
  sentence(el.createDiv({ cls: 'csrs-say', attr: { lang: x.lang.code, dir: x.lang.dir } }), x, false);
  if (x.typed.trim()) el.createDiv({ cls: 'csrs-line-said', text: x.typed.trim(), attr: { lang: x.lang.code, dir: x.lang.dir } });
  return null;
}

/** A sentence you have met with one of its words marked, its English, and its voice: here, and on the cards of words. */
export function knownSentence(el: HTMLElement, s: { x: { text: string; english: string }; at: number }, lang: Language, base: string, play: (() => void) | null): void {
  const row = el.createDiv({ cls: 'csrs-known' });
  if (play) {
    const b = row.createEl('button', { cls: 'csrs-play is-small', attr: { 'aria-label': 'Hear the sentence' } });
    b.createSpan({ cls: 'csrs-play-icon' });
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = play;
  }
  const t = row.createDiv(), p = t.createDiv({ cls: 'csrs-known-text', attr: { lang: lang.code, dir: lang.dir } });
  s.x.text.split(/\s+/).forEach((w, i) => { if (i) p.appendText(' '); if (i === s.at) p.createSpan({ cls: 'csrs-mark', text: w }); else p.appendText(w); });
  if (s.x.english) t.createDiv({ cls: 'csrs-known-en', text: s.x.english, attr: { lang: base, dir: 'auto' } });
}

interface Past { queue: Step[]; i: number; events: string[]; kind: 'met' | 'knew' | 'seen' | 'asked' | 'brought'; card: string }

export class SentenceSession {
  private readonly h: SentenceHost;
  private lang: Language | null = null;
  private queue: Step[] = [];
  private i = 0;
  private past: Past[] = [];
  private shown = false;
  /** Words of the answer you asked for, one at a time. Neither logged nor rated. */
  private help = 0;
  /** The word you opened. */
  private word: string | null = null;
  /** A write is under way, or the course is being read: keys wait. */
  private busy = false;
  private shownAt = 0;
  /** Goes up when the session starts, stops or is left: what was under way for the one before it does no more. */
  private starts = 0;
  private writing: Promise<unknown> = Promise.resolve();

  /** What you type and what is heard. */
  private readonly said: SaidLine;
  private mark: (() => void) | null = null;
  private sure = 0;

  constructor(h: SentenceHost) {
    this.h = h;
    this.said = new SaidLine({ mic: h.mic, lang: () => (this.now() ? this.lang!.code : null), asks: () => !this.shown, takes: () => !!this.now() && !this.busy, changed: (heard) => this.wrote(heard), hush: () => h.stop() });
  }

  get answered(): boolean { return this.past.length > 0; }

  async start(lang: Language): Promise<void> {
    const mine = ++this.starts;
    this.lang = lang; this.queue = []; this.i = 0; this.past = []; this.busy = true;
    this.fresh();
    this.said.afresh(); // another language, perhaps
    await Promise.all([this.h.lc.readCourse(lang.code), this.writing]); // you may have corrected it, or it has just synced
    if (mine !== this.starts) return;
    this.queue = this.h.lc.courseQueue(lang.code);
    this.busy = false;
    this.arrive();
  }

  /** The tab closes, or shows something else. */
  stop(): void { this.further = null; this.said.close(); window.clearTimeout(this.sure); this.starts++; this.queue = []; this.i = 0; this.past = []; this.h.stop(); }

  /** Nothing said yet to the sentence on screen. */
  private fresh(): void { window.clearTimeout(this.sure); this.said.next(); this.shown = false; this.help = 0; this.word = null; this.shownAt = Date.now(); }
  /** On to the sentence now in turn: draw it, and say it if it is shown whole. */
  private arrive(): void {
    const { lc } = this.h;
    for (let s = this.queue[this.i]; s && s.kind !== 'meet' && !lc.courseText(s.card); s = this.queue[this.i]) this.queue = this.queue.filter((x) => x !== s); // taken back on another device
    this.fresh();
    const s = this.queue[this.i];
    if (s) this.said.open(); else this.said.close();
    if (!s && this.h.after?.()) return;
    this.h.redraw();
    this.h.refresh();
    if (s && !isAsked(s)) this.hear(); else this.said.listen(!!s);
  }

  /** Answered or shown on another device meanwhile: not again here. The sentence you are at stays. */
  elsewhere(there: Elsewhere): void {
    const lang = this.lang, now = this.queue[this.i];
    if (!lang || !now) return;
    this.queue = without(this.queue, this.i, this.shown || !!this.said.text, (s) => there.cards.has(s.kind === 'meet' ? courseCard(lang.code, s.item.id) : s.card));
    if (this.queue[this.i] !== now) this.arrive();
  }

  private params(): FsrsParams { return paramsOf(this.h.lc.settings, 'sentence', this.lang?.code ?? ''); }

  progress(): { title: string; detail: string; part: number } | null {
    if (this.i >= this.queue.length) return null;
    const done = this.past.length, all = done + stepsLeft(this.queue, this.i, this.params());
    return { title: 'Sentences', detail: `${done + 1} of ${all}`, part: done / all };
  }

  // ---- drawing ------------------------------------------------------------------------------------

  /** What is on screen: the sentence, and whether its own language may be seen and heard yet. */
  private now(): { text: string; english: string; audio?: string; gloss?: string[]; ipa?: string[]; words?: (string | null)[]; open: boolean } | null {
    const s = this.queue[this.i];
    if (!s) return null;
    return s.kind === 'meet' ? { ...s.item, open: !s.first || this.shown } : { ...this.h.lc.courseText(s.card, s.swap)!, open: s.kind !== 'ask' || this.shown };
  }

  /** Into the card the view has made. */
  draw(card: HTMLElement): void {
    this.further = null;
    const { lc } = this.h, lang = this.lang, x = this.now();
    if (!lang || (this.busy && !this.queue.length)) return;
    card.addClass('is-sentence');
    this.undoButton(card);
    this.said.draw(null);
    if (!x) { this.drawEnd(card, lang); return; }
    this.seenDots(card);
    if (this.said.can) this.said.draw(this.tools(card));
    const body = card.createDiv({ cls: 'csrs-vbody csrs-session' });
    const rules = lc.courseOf(lang.code)?.rules ?? PLAIN, base = lc.settings.base.code;
    this.mark = null;
    const typed = this.said.text, type = (t: string) => this.said.typed(t);
    const step = this.queue[this.i], whole = !isAsked(step), under = { ...lc.underWords(x), words: x.words, fresh: step.kind === 'bring' ? step.swap : undefined, onWord: (key: string) => { this.word = this.word === key ? null : key; this.drawWord(card); } };
    if (whole) {
      body.createDiv({ cls: 'csrs-say-en', text: x.english, attr: { lang: base, dir: 'auto' } });
      const p = body.createDiv({ cls: 'csrs-say', attr: { lang: lang.code, dir: lang.dir } });
      const show = () => sentence(p, { text: x.text, ...under, lang, base, rules, typed: this.said.text }, true);
      show();
      this.mark = show;
      // Only the marks are drawn again: the box keeps its text, its place and what a dictation is writing into it.
      this.said.attach(box(body, { lang, typed, onType: type }, 'Repeat it'));
    } else this.said.attach(drawAsk(body, { ...x, ...under, lang, base, rules, typed, shown: this.shown, help: this.help, onType: type }));

    // One row: the voice on the left; on the right what goes on, always in the same place.
    const foot = card.createDiv({ cls: 'csrs-vfoot' });
    if (x.audio) this.h.voice(foot, x.open ? () => this.hear() : null, '⌘↵');
    foot.toggleClass('is-next', x.open && whole);
    if (whole || !x.open) this.said.drawKeyboard(foot);
    if (!x.open) keyButton(foot, 'csrs-quiet csrs-later', 'Next word', '⇥', () => this.nextWord());
    if (this.spare()) keyButton(foot, 'csrs-quiet csrs-later', 'I know it', '⇥', () => void this.enough()).title = 'It is not shown again: you are asked for it next';
    if (!whole && x.open) this.ratings(foot, step);
    else keyButton(foot, 'mod-cta csrs-primary', x.open ? 'Next' : 'Show', '↵', () => void this.act());
    this.drawWord(card);
  }

  /** Under each rating what it does: it returns after so many others in this session, or in so many days. */
  private ratings(foot: HTMLElement, s: Step): void {
    const { lc } = this.h, fresh = s.kind === 'meet', schedule = fresh ? scheduleCard(lc.today(), [], this.params()) : s.schedule;
    const p = previewSentence(schedule, lc.nowIso(), this.params(), fresh ? [] : lc.state().reviews[s.card] ?? [], this.queue.length - this.i - 1);
    const when = {} as Record<Grade, string>, more: Partial<Record<Grade, string>> = {};
    for (const g of [1, 2, 3, 4] as Grade[]) {
      const x = p[g];
      when[g] = 'minutes' in x ? gapLabel(x.minutes) : x.after ? `after ${x.after}` : 'next';
      if ('after' in x) more[g] = g === 1 ? (fresh ? 'It is new to you: you see it whole again before you are asked' : 'You see it whole twice more, then you are asked again') : 'It returns in this session';
    }
    ratingRow(foot, when, (g) => void this.act(g), { good: '↵', more });
  }

  /** One more word of the answer: enough to go on by yourself. After the last one the answer is there. */
  private nextWord(): void {
    const s = this.queue[this.i], x = this.now();
    if (!isAsked(s) || !x || this.shown || this.busy) return;
    if (++this.help >= x.text.split(/\s+/).length) { void this.act(); return; }
    this.h.redraw();
  }

  /** How often you have seen a sentence that is not asked yet, of how often you will. */
  private seenDots(card: HTMLElement): void {
    const s = this.queue[this.i], { lc } = this.h, rec = s.kind === 'see' ? lc.state().sentences[s.card] : null;
    if (s.kind === 'bring') { this.tools(card)?.createSpan({ cls: 'csrs-new-word', text: 'New word' }); return; }
    if (isAsked(s) || rec?.asked) return;
    const n = (rec?.seen ?? 0) + 1, all = rec ? n - 1 + showings(rec, lc.settings.seenFirst) : lc.showingsOf(this.lang!.code, this.now()!.text);
    if (all < 2) return;
    const tools = this.tools(card);
    const dots = tools?.createSpan({ cls: 'csrs-seen', attr: { role: 'img', 'aria-label': `Seen ${n} of ${all} times`, title: 'When every dot is full, you say it from the English' } });
    for (let i = 0; i < all; i++) dots?.createSpan({ cls: i < n ? 'is-full' : '' });
  }

  /** A word you opened, over the lower part of the card: what it is, and the sentences you know it from. */
  private drawWord(card: HTMLElement): void {
    card.querySelector('.csrs-wordcard')?.remove();
    const { lc } = this.h, lang = this.lang!, w = this.word ? lc.courseWord(lang.code, this.word) : null, here = this.now();
    if (!w || !here?.open) return;
    const box = card.createDiv({ cls: 'csrs-wordcard' }), top = box.createDiv({ cls: 'csrs-wordcard-top' });
    top.createSpan({ cls: 'csrs-wordcard-head', text: w.head, attr: { lang: lang.code, dir: lang.dir } });
    if (w.ipa) top.createSpan({ cls: 'csrs-muted', text: `/${w.ipa}/` });
    const x = top.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Close' } });
    icon(x, 'x'); x.onclick = () => { this.word = null; this.drawWord(card); };
    box.createDiv({ cls: 'csrs-wordcard-en', text: w.english, attr: { lang: lc.settings.base.code, dir: 'auto' } });
    const others = lc.sentencesWith(lang.code, [w.head]).filter((s) => s.x.text !== here.text).slice(0, 3);
    if (others.length) box.createDiv({ cls: 'csrs-label', text: 'You know it from' });
    for (const s of others) knownSentence(box, s, lang, lc.settings.base.code, s.x.audio ? () => this.h.play(s.x.audio!) : null);
    const note = w.note?.concept.path;
    if (note && this.h.openNote) box.createEl('button', { cls: 'csrs-link', text: 'Open its note' }).onclick = () => this.h.openNote!(note);
  }

  /** In the card's top line, once there is something to take back. Cmd+Z does the same. */
  private undoButton(card: HTMLElement): void {
    const tools = this.past.length ? this.tools(card) : null;
    if (!tools) return;
    const b = tools.createEl('button', { cls: 'csrs-vundo clickable-icon', attr: { 'aria-label': `Undo${Platform.isMobile ? '' : ' (⌘Z)'}` } });
    icon(b, 'undo-2');
    b.onmousedown = (e) => e.preventDefault(); // the line keeps the cursor
    b.onclick = () => void this.undo();
  }

  private tools(card: HTMLElement): HTMLElement | null {
    return card.querySelector<HTMLElement>('.csrs-vtools') ?? card.querySelector<HTMLElement>('.csrs-vtop')?.createSpan({ cls: 'csrs-vtools' }) ?? null;
  }

  // ---- the microphone -----------------------------------------------------------------------------

  /** The tab is no longer on screen, or is again. */
  away(hidden: boolean): void { this.said.away(hidden); }

  /** The line says something else, by your hand or as it was heard. */
  private wrote(heard: boolean): void {
    const s = this.queue[this.i], x = this.now();
    window.clearTimeout(this.sure);
    if (!s || !x) return;
    if (isAsked(s) && this.shown) { this.h.redraw(); return; } // the last words, after Enter
    this.mark?.();
    // Right, and nothing more for a moment: it shows itself. A pause to think is no answer, so anything else waits for you.
    if (heard && isAsked(s) && this.h.mic?.shows() && saidWhole(x.text, this.said.text, this.lang!.code, this.h.lc.courseOf(this.lang!.code)?.rules ?? PLAIN)) this.sure = window.setTimeout(() => { if (this.queue[this.i] === s && !this.shown) void this.act(); }, SURE);
  }

  private drawEnd(card: HTMLElement, lang: Language): void {
    const { lc } = this.h, course = lc.courseOf(lang.code), { sentences: more, sentencesToday: today } = lc.todayWork().ahead[lang.code] ?? { sentences: 0, sentencesToday: 0 };
    const per = asideOf(lc.settings, lang.code) ? 0 : lc.settings.newSentences;
    const body = card.createDiv({ cls: 'csrs-vbody' }).createDiv({ cls: 'csrs-finish' });
    const line = (t: string) => body.createEl('p', { cls: 'csrs-sub', text: t });
    body.createDiv({ cls: 'csrs-head', text: this.past.length ? 'Sentences done' : 'No sentences now' });
    if (this.past.length) {
      const of = (k: Past['kind']) => new Set(this.past.filter((p) => p.kind === k).map((p) => p.card));
      const met = of('met'), knew = of('knew'), asked = new Set([...of('asked')].filter((c) => !knew.has(c))), brought = this.past.filter((p) => p.kind === 'brought').length, seen = [...of('seen')].filter((c) => !met.has(c) && !asked.has(c)).length;
      line([met.size ? `${met.size} new` : '', knew.size ? `${knew.size} you knew` : '', brought ? `${brought} new ${brought === 1 ? 'word' : 'words'} in one you know` : '', seen ? `${seen} seen again` : '', asked.size ? `${asked.size} from memory` : ''].filter(Boolean).join(', '));
    }
    if (!course) line(`There is no course for ${lang.name} yet. It is read from ${lc.coursePath(lang)}.`);
    else if (!course.items.length) line(`${lc.coursePath(lang)} could not be read: ${course.problems[0] ?? 'it has no sentences'}.`);
    else if (!more) line('You have met every sentence of the course.');
    else line(today > per ? `${today} new today${per ? `; ${per} ${per === 1 ? 'is' : 'are'} recommended` : ''}.` : per ? `That’s the ${per} recommended for a day.` : 'New ones come when you ask for them.');
    const held = lc.courseHeld(lang.code);
    if (held) line(`${held.toLocaleString('en')} more ${held === 1 ? 'waits' : 'wait'} behind your daily minutes.`);
    const foot = card.createDiv({ cls: 'csrs-vfoot is-end' });
    // What is due comes first; Enter takes the one that stands last.
    const offers: [string, string, () => void][] = [];
    if (more) offers.push([`${Math.min(MORE, more)} more`, 'New sentences, beyond what is recommended for a day', () => void this.h.more(lang.code)]);
    if (held) offers.push(['Keep going', 'Your daily minutes start again from now', () => void this.h.keepGoing(lang.code)]);
    this.further = offers.at(-1)?.[2] ?? null;
    keyButton(foot, offers.length ? '' : 'mod-cta csrs-primary', 'Close', Platform.isMobile ? '' : 'Esc', () => this.h.close());
    offers.forEach(([label, title, act], i) => { keyButton(foot, i === offers.length - 1 ? 'mod-cta csrs-primary' : '', label, i === offers.length - 1 && !Platform.isMobile ? '↵' : '', act).title = title; });
  }
  /** What Enter does once the session is over. */
  private further: (() => void) | null = null;

  /** The voice, where the sentence itself may be seen. */
  private hear(): void {
    const x = this.now(), s = this.queue[this.i], mine = this.starts;
    if (!x?.open) return;
    // After it you repeat a new sentence; an answer is only heard.
    const then = () => { if (mine === this.starts && s === this.queue[this.i] && !this.shown) this.said.listen(true); };
    if (!x.audio) { then(); return; }
    this.said.listen(false);
    this.h.play(x.audio, () => window.setTimeout(then, ECHO));
  }

  // ---- going on -----------------------------------------------------------------------------------

  /** On to the answer, or from it with a rating; Enter is Good. */
  private async act(g: Grade = 3): Promise<void> {
    const s = this.queue[this.i];
    if (!s && !this.busy && g === 3) this.further?.();
    if (!s || this.busy) return;
    if (isAsked(s) && !this.shown) { window.clearTimeout(this.sure); this.shown = true; this.said.ear.settle(); this.said.listen(false); this.h.redraw(); this.hear(); return; }
    if (!isAsked(s) && g !== 3) return; // nothing was asked: it comes back anyway
    await this.answer(s, g, false);
  }

  /** Shown whole, with more showings to come after this one: you may say that you know it. */
  private spare(): boolean {
    const s = this.queue[this.i], { lc } = this.h;
    if (s?.kind === 'meet') return !s.first && lc.showingsOf(this.lang!.code, s.item.text) > 1;
    return s?.kind === 'see' && showings(lc.state().sentences[s.card], lc.settings.seenFirst) > 1;
  }
  private async enough(): Promise<void> { const s = this.queue[this.i]; if (s && !this.busy && this.spare()) await this.answer(s, 3, true); }

  private async answer(s: Step, g: Grade, enough: boolean): Promise<void> {
    this.h.stop();
    const { lc } = this.h, code = this.lang!.code, card = s.kind === 'meet' ? courseCard(code, s.item.id) : s.card;
    const ms = Date.now() - this.shownAt, knew = s.kind === 'meet' && !!s.first && g > 1; // not known: an ordinary new sentence, and no failure
    await this.write('Not saved', () => s.kind === 'meet' ? (knew ? lc.knewSentence(code, s.item, g, ms) : lc.meetSentence(code, s.item, enough)) : s.kind === 'see' ? lc.seeSentence(code, card, enough) : s.kind === 'bring' ? lc.bringWord(code, card, s.swap) : lc.review(card, g, ms, recallOf(s.schedule, lc.today()), s.swap), (evs) => {
      const { seenFirst } = lc.settings, st = lc.state(), rec = st.sentences[card];
      const schedule = scheduleCard(s.kind === 'meet' ? lc.today() : s.schedule.start, st.reviews[card] ?? [], this.params()), after = returnAfter(schedule, g);
      const asked = s.kind === 'ask' || knew;
      const back = !asked || (rec && showings(rec, seenFirst)) ? rec && afterShowing(rec, seenFirst, lc.today(), schedule) : after === null ? null : { step: { kind: 'ask' as const, card, schedule }, after };
      this.goOn(knew ? 'knew' : s.kind === 'meet' ? 'met' : s.kind === 'see' ? 'seen' : s.kind === 'bring' ? 'brought' : 'asked', card, evs.map((e) => e.id), whatFollows(knew && s.kind === 'meet' ? { kind: 'ask', card, schedule, next: s.next } : s, back ?? null, g >= 3, schedule));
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

  private goOn(kind: Past['kind'], card: string, events: string[], back: { step: Step; after: number } | null): void {
    this.past.push({ queue: this.queue, i: this.i, events, kind, card });
    if (back) this.queue = putBack(this.queue, this.i, back.step, back.after);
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

  /** For the keyboard reminder: what `key` does now. `voice`: the keys of the voice. */
  keys(voice: Row[]): Keys {
    const s = this.queue[this.i], x = this.now(), undo: Row[] = this.past.length || this.said.undoes ? [['Undo', 'Mod+z']] : [], last: Row[] = [...undo, ['Close', 'Escape']];
    if (!s || !x) return [[...(this.further ? [['Go on', 'Enter']] as Row[] : []), ...last]];
    const on: Row[] = !isAsked(s) ? [['Next', 'Enter'], ...(this.spare() ? [['I know it', 'Tab']] as Row[] : [])] : x.open ? [['Good', 'Enter'], ['Again', 'Shift+Enter'], ['Again, Hard, Good, Easy', '1..4']] : [['Show', 'Enter'], ['Next word', 'Tab']];
    return [on, [...(x.open && x.audio ? [['Hear it', 'Mod+Enter']] as Row[] : []), ...voice], this.said.keys(), last];
  }

  key(e: KeyboardEvent): void {
    if (e.isComposing || e.altKey) return; // the Enter that ends an accent is not your
    const t = e.target as HTMLElement | null, writing = t?.tagName === 'TEXTAREA', cmd = e.metaKey || e.ctrlKey;
    if (this.said.key(e)) { /* its own */ }
    else if (cmd && letterOf(e) === 'z' && !e.shiftKey) { if (!this.past.length || (writing && this.said.line.his)) return; void this.undo(); }
    else if (e.key === 'Enter') {
      if (t?.tagName === 'BUTTON' && !cmd && !e.shiftKey && !e.repeat) return; // the button you went to with Tab
      if (!e.repeat) { if (cmd) this.hear(); else void this.act(e.shiftKey ? 1 : 3); }
    }
    else if (cmd) return;
    else if (/^[1-4]$/u.test(e.key) && !writing && this.shown && isAsked(this.queue[this.i])) { if (!e.repeat) void this.act(Number(e.key) as Grade); }
    else if (e.key === 'Tab' && !e.shiftKey && t?.tagName !== 'BUTTON' && isAsked(this.queue[this.i]) && !this.shown) { if (!e.repeat) this.nextWord(); }
    else if (e.key === 'Tab' && !e.shiftKey && t?.tagName !== 'BUTTON' && this.spare()) { if (!e.repeat) void this.enough(); }
    else if (e.key === 'Escape' && this.word) { this.word = null; this.h.redraw(); }
    else if (e.key === 'Escape') this.h.close();
    else if (e.key === ' ' && !writing && t?.tagName !== 'BUTTON') { if (!e.repeat) void this.act(); }
    else return;
    e.preventDefault();
  }
}
