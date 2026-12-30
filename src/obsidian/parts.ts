/**
 * The pieces every page of the panel is made of. One look per kind of destination: a chevron goes deeper
 * in the panel, an arrow opens the main window, a tick does it here. Colours come from the theme only (styles.css).
 */
import { Menu, Platform, setIcon } from 'obsidian';
import type { Grade } from '../core/language.ts';
import { gapLabel } from '../core/steps.ts';

export const icon = (el: HTMLElement, id: string): void => setIcon(el, id);

/** For a field in another language: a phone puts words of its keyboard's language in place of what it does not know. */
export const AS_TYPED = { spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off', autocomplete: 'off' } as const;

/** On a phone the keyboard takes half the card once it is up: what you write in is brought back into view then. */
export function keepInView(field: HTMLElement, what: HTMLElement = field): void {
  const pane = field.closest('.csrs-vbody');
  if (!Platform.isMobile || !pane) return;
  const seen = new ResizeObserver(() => { if (!field.isConnected) seen.disconnect(); else if (field.ownerDocument.activeElement === field) what.scrollIntoView({ block: 'nearest' }); });
  seen.observe(pane);
}

/** Make any element act as a button for the mouse and the keyboard. `key` lets the panel put the focus back after a redraw. */
export function pressable(el: HTMLElement, key: string, act: (e: MouseEvent | KeyboardEvent) => void): void {
  el.setAttrs({ role: 'button', tabindex: '0', 'data-k': key });
  el.onclick = act;
  el.onkeydown = (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === el) { e.preventDefault(); e.stopPropagation(); act(e); } };
}

export type End = 'push' | 'out' | 'none' | 'act';
export interface RowSpec {
  title: string; sub?: string; trail?: string;
  /** What the row is for, where `sub` says how it stands. A phone leaves it out: the title is enough on a small page. */
  hint?: string;
  /** new, learning, due colour the text at the end like the counts; ink makes it plain text. */
  tone?: 'new' | 'learning' | 'due' | 'ink';
  /** An icon's name, or a function that draws what leads the row (a dot, a tick). */
  lead?: string | ((el: HTMLElement) => void);
  end?: End;
  on?: (e: MouseEvent | KeyboardEvent) => void;
  /** Ticked, chosen or not: announced, and drawn by `lead`. */
  checked?: boolean; role?: 'checkbox' | 'radio';
  key?: string; tooltip?: string;
}

/** One row of a group: icon or tick, name, one quiet line, a value, and where it goes. */
export function row(list: HTMLElement, x: RowSpec): HTMLElement {
  const wrap = list.createDiv({ cls: 'csrs-r' });
  const el = wrap.createDiv({ cls: 'csrs-r-main' });
  // What a row holds decides where its line begins and how it wraps: said by a class, since CSS that looks into every row is slow.
  if (x.lead) wrap.addClass(typeof x.lead === 'string' ? 'has-icon' : 'has-mark');
  if (typeof x.lead === 'string') icon(el.createSpan({ cls: 'csrs-r-icon' }), x.lead); else x.lead?.(el);
  const text = el.createDiv({ cls: 'csrs-r-text' });
  text.createDiv({ cls: 'csrs-r-title', text: x.title });
  const under = x.sub || (Platform.isPhone ? '' : x.hint);
  if (under) text.createDiv({ cls: 'csrs-r-sub', text: under });
  if (x.trail) el.createSpan({ cls: `csrs-r-trail${x.tone ? ` is-${x.tone}` : ''}`, text: x.trail.replace(/ min$/, '\u00a0min') });
  if (x.on) {
    pressable(el, x.key ?? x.title, x.on);
    el.addClass('is-pressable');
    if (x.role) el.setAttrs({ role: x.role, 'aria-checked': String(!!x.checked) });
    if (x.end !== 'act' && x.end !== 'none') el.addClass('has-end');
    if (x.end === 'push' || x.end === undefined) icon(el.createSpan({ cls: 'csrs-r-end' }), 'chevron-right');
    if (x.end === 'out') icon(el.createSpan({ cls: 'csrs-r-end' }), 'arrow-up-right');
  }
  if (x.tooltip) el.setAttr('title', x.tooltip);
  return wrap;
}

/** A small button at the end of a row, beside what the row itself does. */
export function rowAction(wrap: HTMLElement, label: string, id: string, act: (e: MouseEvent) => void): HTMLElement {
  wrap.addClass('has-act');
  const b = wrap.createEl('button', { cls: 'csrs-r-act', attr: { 'aria-label': label, 'data-k': label } });
  icon(b, id);
  b.onclick = act;
  return b;
}

/** A titled group of rows; returns the list to add rows to. Never call it with nothing to show. */
export function group(el: HTMLElement, title = '', aside = ''): HTMLElement {
  const s = el.createDiv({ cls: 'csrs-g' });
  if (title) {
    const h = s.createDiv({ cls: 'csrs-g-head' });
    h.createEl('h2', { text: title });
    if (aside) h.createSpan({ text: aside });
  }
  return s.createDiv({ cls: 'csrs-g-list' });
}
export const groupNote = (list: HTMLElement, text: string): void => { list.parentElement!.createDiv({ cls: 'csrs-g-note', text }); };

export const tick = (on: boolean) => (el: HTMLElement): void => { const t = el.createSpan({ cls: `csrs-tick${on ? ' is-on' : ''}` }); if (on) icon(t, 'check'); };
export const radio = (on: boolean) => (el: HTMLElement): void => { const t = el.createSpan({ cls: 'csrs-radio' }); if (on) icon(t, 'check'); };

/** The page's one accent button. Return presses it. */
export function primary(el: HTMLElement, label: string, detail: string, id: string | null, act: () => void): HTMLButtonElement {
  const b = el.createEl('button', { cls: 'mod-cta csrs-primary', attr: { 'data-k': 'primary' } });
  if (id) icon(b.createSpan({ cls: 'csrs-b-icon' }), id);
  b.createSpan({ text: label });
  if (detail) b.createSpan({ cls: 'csrs-primary-detail', text: detail });
  b.onclick = act;
  return b;
}
/** The daily minutes are used up and cards are left: say how many wait, and let you go on. */
export function keepGoing(el: HTMLElement, held: number, noun: string, act: () => void): void {
  if (!held) return;
  const one = held === 1;
  const box = el.createDiv({ cls: 'csrs-more' });
  box.createDiv({ cls: 'csrs-quiet-line', text: `${held.toLocaleString('en')} ${one ? noun : `${noun === 'canvas' ? 'canvase' : noun}s`} ${one ? 'waits' : 'wait'} behind your daily minutes.` });
  secondary(box, 'Keep going', null, act);
}

/** What comes tomorrow, when that includes new words: due cards alone would name a later day. */
export const tomorrowLine = (due: number, fresh: number) => `Tomorrow: ${due ? `${due} due and ` : ''}${fresh} new.`;

export function secondary(el: HTMLElement, label: string, id: string | null, act: (e: MouseEvent) => void): HTMLButtonElement {
  const b = el.createEl('button', { cls: 'csrs-second', attr: { 'data-k': label } });
  if (id) icon(b.createSpan({ cls: 'csrs-b-icon' }), id);
  b.createSpan({ text: label });
  b.onclick = act;
  return b;
}

/** New, Learning, Due: always labelled, a zero is quiet. */
export function counts(el: HTMLElement, c: { new: number; learning: number; due: number }): void {
  const box = el.createDiv({ cls: 'csrs-counts' });
  for (const [k, label] of [['new', 'New'], ['learning', 'Learning'], ['due', 'Due']] as const) {
    const cell = box.createDiv({ cls: `csrs-count-cell is-${k}${c[k] ? '' : ' is-zero'}` });
    cell.createDiv({ cls: 'csrs-count-n', text: String(c[k]) });
    cell.createDiv({ cls: 'csrs-count-label', text: label });
  }
}
export function countsLine(c: { new: number; learning: number; due: number }): string {
  return [c.new && `${c.new} new`, c.learning && `${c.learning} learning`, c.due && `${c.due} due`].filter(Boolean).join(', ');
}

/** What is left of a session as one line, in proportion and in the colours of the counts; `gone` is what is answered. */
export function strip(el: HTMLElement, c: { new: number; learning: number; due: number }, gone = 0): void {
  const box = el.createDiv({ cls: 'csrs-strip', attr: { role: 'img', 'aria-label': `Waiting: ${countsLine(c) || 'nothing'}`, title: countsLine(c) } });
  for (const [k, n] of [['gone', gone], ['new', c.new], ['learning', c.learning], ['due', c.due]] as const) if (n) box.createSpan({ cls: `is-${k}`, attr: { style: `flex:${n}` } });
}

/**
 * The Latin letter of a key, lower case, or the key's own name. By the letter where the keyboard has Latin ones (Z is
 * elsewhere on a German one), by the key's place where it has not (Greek).
 */
export function letterOf(e: KeyboardEvent): string {
  const place = /^Key([A-Z])$/.exec(e.code ?? '')?.[1];
  return (place && /^\p{L}$/u.test(e.key) && !/^\p{Script=Latin}$/u.test(e.key) ? place : e.key).toLowerCase();
}

/** A key you can press, drawn as a key. */
export const kbd = (el: HTMLElement, key: string): void => { el.createEl('kbd', { cls: 'csrs-kbd', text: key }); };
/** A button that says what it does and shows its key. */
export function keyButton(el: HTMLElement, cls: string, label: string, key: string, act: () => void): HTMLButtonElement {
  const b = el.createEl('button', { cls });
  b.createSpan({ text: label });
  if (key) kbd(b, key);
  b.onclick = act;
  return b;
}

/** What each rating says of the answer. *Hard* is a pass: it was there. */
const RATINGS: readonly { g: Grade; label: string; means: string }[] = [
  { g: 1, label: 'Again', means: 'It was not there, or it was wrong' },
  { g: 2, label: 'Hard', means: 'It was there, but slow or with a slip' },
  { g: 3, label: 'Good', means: 'It was there' },
  { g: 4, label: 'Easy', means: 'It was there at once' },
];
/** The four ratings, the same for sentences, words, facts and poems. `when`: what stands under each, and more of it for the tooltip. */
/** Under the answer of a card forgotten often: one quiet line, and what may help. Nothing happens unless you press one. */
export function slipping(el: HTMLElement, times: number, helps: readonly [string, () => void][]): void {
  const line = el.createDiv({ cls: 'csrs-slipping' });
  line.createSpan({ text: `Forgotten ${times} times.` });
  for (const [text, act] of helps) line.createEl('button', { cls: 'csrs-link', text }).onclick = act;
}
export function ratingRow(el: HTMLElement, when: Record<Grade, string>, rate: (g: Grade) => void, x: { keys?: boolean; good?: string; more?: Partial<Record<Grade, string>> } = {}): HTMLElement {
  const list = el.createDiv({ cls: 'csrs-ratings' });
  for (const { g, label, means } of RATINGS) {
    const b = list.createEl('button', { cls: `csrs-rate is-${label.toLowerCase()}`, attr: { title: `${means}.${x.more?.[g] ? ` ${x.more[g]}.` : ''}` } });
    b.createSpan({ cls: 'csrs-rate-label', text: label });
    b.createSpan({ cls: 'csrs-rate-days', text: when[g] });
    if (x.keys !== false) b.createEl('kbd', { text: g === 3 && x.good ? `${x.good} ${g}` : String(g) });
    b.onclick = () => rate(g);
  }
  return list;
}
/** On a phone what a card offers beside its answer stands behind one button. `fill` is asked at the press. */
export function moreButton(el: HTMLElement, fill: (m: Menu) => void, cls = 'csrs-vtool clickable-icon'): HTMLElement {
  const b = el.createEl('button', { cls, attr: { 'aria-label': 'More' } });
  icon(b, 'more-horizontal');
  b.onmousedown = (e) => e.preventDefault(); // a field keeps the cursor
  b.onclick = () => { const m = new Menu(), r = b.getBoundingClientRect(); fill(m); m.showAtPosition({ x: r.left, y: r.bottom + 4 }); };
  return b;
}

/** Minutes as the buttons say them. */
export const gapLabels = (m: Record<Grade, number>): Record<Grade, string> => ({ 1: gapLabel(m[1]), 2: gapLabel(m[2]), 3: gapLabel(m[3]), 4: gapLabel(m[4]) });

export function meter(el: HTMLElement, part: number, label: string): HTMLElement {
  const b = el.createSpan({ cls: 'csrs-meter', attr: { role: 'img', 'aria-label': label } });
  return b.createSpan({ cls: 'csrs-meter-fill', attr: { style: `width:${Math.round(Math.max(0, Math.min(1, part)) * 100)}%` } });
}

/** Minus, number, plus. The number can also be typed. */
export function stepper(el: HTMLElement, label: string, value: number, min: number, by: number, set: (n: number) => void): void {
  el.addClass('has-stepper');
  const box = el.createSpan({ cls: 'csrs-stepper' });
  const mk = (id: string, name: string, d: number) => {
    const b = box.createEl('button', { attr: { 'aria-label': `${name} ${label}`, 'data-k': `${label}${d}` } });
    icon(b, id);
    b.disabled = value + d < min;
    b.onclick = () => set(Math.max(min, value + d));
  };
  mk('minus', 'Fewer', -by);
  const i = box.createEl('input', { type: 'text', attr: { inputmode: 'numeric', 'aria-label': label, 'data-k': label } });
  i.value = String(value);
  i.onchange = () => { const n = Math.floor(Number(i.value)); if (Number.isFinite(n) && n >= min) set(n); else i.value = String(value); };
  mk('plus', 'More', by);
}

export function chip(el: HTMLElement, label: string, on: boolean, act: () => void): void {
  const b = el.createEl('button', { cls: `csrs-chip${on ? ' is-active' : ''}`, text: label, attr: { 'aria-pressed': String(on), 'data-k': `chip ${label}` } });
  b.onclick = act;
}

export function searchBox(el: HTMLElement, placeholder: string, value: string, input: (v: string) => void): HTMLInputElement {
  const box = el.createDiv({ cls: 'csrs-find' });
  icon(box.createSpan(), 'search');
  const i = box.createEl('input', { type: 'text', placeholder, attr: { 'aria-label': placeholder, 'data-k': placeholder, spellcheck: 'false' } });
  i.value = value;
  i.oninput = () => input(i.value);
  return i;
}
