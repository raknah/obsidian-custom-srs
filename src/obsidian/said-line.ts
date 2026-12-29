/**
 * The line of a sentence and its microphone, the same in a session and where you make your own: what you type
 * and what is heard go into one `Line` (core/line.ts), at your cursor. ⌘. stops the microphone for this sentence, so that you
 * can say it to yourself; the next one hears you again. Its button turns it off for good.
 *
 * A phone has no helper. There the keyboard's own dictation writes, in the language you have chosen on the keyboard, and only
 * when you ask for it: every sentence
 * comes with the keyboard away, and a button brings it.
 */
import { Notice, Platform } from 'obsidian';
import type { Row } from '../core/keys.ts';
import { Line } from '../core/line.ts';
import { Ear, type EarParts } from './ear.ts';
import { icon, letterOf } from './parts.ts';

export interface SaidHost {
  mic?: { on(): boolean; set(on: boolean): void; parts?: EarParts };
  /** The language you speak; null when nothing is asked of you. */
  lang(): string | null;
  /** You may speak: not once the answer is there. */
  asks(): boolean;
  /** What is heard may be written now, also the last words after Enter. */
  takes(): boolean;
  /** The line says something else. */
  changed(heard: boolean): void;
  /** The microphone was turned on: the voice stops, so that it is not taken for your. */
  hush?(): void;
}
export const PAUSE_KEY = Platform.isMacOS ? '⌘.' : 'Ctrl+.';

export class SaidLine {
  private readonly h: SaidHost;
  readonly line = new Line();
  readonly ear: Ear;
  /** Off until the next sentence. */
  private paused = false;
  /** You are to be heard, were it not paused. */
  private wanted = false;
  /** It failed: it is not tried again at every sentence, only when you press it or starts a session. */
  private deaf = false;
  private field: HTMLTextAreaElement | null = null;
  /** An accent is half typed: nothing may be written into the line. */
  private accent = false;
  private button: HTMLElement | null = null;
  /** On a phone: you have the keyboard open for this sentence. */
  private writes = false;
  private keyboard: HTMLElement | null = null;

  constructor(h: SaidHost) {
    this.h = h;
    this.ear = new Ear({
      text: (t) => this.heard(t), changed: () => this.show(),
      failed: (why) => { this.deaf = true; new Notice(`The microphone is off: ${why.replace(/\.$/u, '')}.`); },
      slow: () => { new Notice('Speech recognition is getting ready. The first time, macOS downloads the language.'); },
    }, h.mic?.parts);
  }

  get text(): string { return this.line.text; }
  /** There is a microphone to speak of. */
  get can(): boolean { return !!this.h.mic && this.ear.there; }

  // ---- the microphone -------------------------------------------------------------------------------

  /** Another sentence: an empty line, and you are heard again. */
  next(): void { this.paused = this.writes = false; this.line.set(''); this.field = null; this.accent = false; this.ear.turn(); }
  open(): void { const l = this.h.lang(); if (l && !this.deaf && this.h.mic?.on() && this.ear.there) void this.ear.start(l); }
  listen(yes: boolean): void { this.wanted = yes; this.ear.listen(yes && !this.paused); this.show(); }
  close(): void { this.ear.stop(); }
  /** A session starts: it may be tried again. */
  afresh(): void { this.ear.stop(); this.deaf = false; }
  /** The tab is no longer on screen, or is again. */
  away(hidden: boolean): void {
    if (hidden) { this.ear.stop(); return; }
    if (this.ear.on || !this.h.lang()) return;
    this.open();
    if (this.ear.on) { this.turn(); this.listen(this.h.asks()); }
  }

  /** Beside Undo. Full while you are heard, faint while the voice speaks. */
  draw(tools: HTMLElement | null): void {
    this.button = null;
    if (!tools || !this.can) return;
    const b = this.button = tools.createEl('button', { cls: 'csrs-vmic clickable-icon' });
    b.onmousedown = (e) => e.preventDefault(); // the line keeps the cursor
    b.onclick = () => this.press();
    this.show();
  }
  private show(): void {
    const b = this.button;
    if (!b) return;
    const on = this.ear.on && !this.paused;
    b.empty();
    icon(b, on ? 'mic' : 'mic-off');
    b.toggleClass('is-listening', this.ear.listening);
    b.setAttr('aria-pressed', String(on));
    b.setAttr('aria-label', !this.ear.on ? 'Microphone off' : on ? `Microphone on (${PAUSE_KEY}: off for this sentence)` : `Microphone off until the next sentence (${PAUSE_KEY})`);
  }

  /** On a phone, in the row at the bottom: the keyboard with its microphone, or away with it. */
  drawKeyboard(row: HTMLElement): void {
    this.keyboard = null;
    if (!Platform.isMobile || this.can) return;
    const b = this.keyboard = row.createEl('button', { cls: 'csrs-quiet csrs-dictate' });
    b.onmousedown = (e) => e.preventDefault(); // the line keeps the cursor
    b.onclick = () => {
      if (this.writes) { this.field?.blur(); return; }
      this.h.hush?.(); // you are going to speak
      this.field?.focus({ preventScroll: true }); // in the press itself: iOS opens the keyboard for nothing else
    };
    this.showKeyboard();
  }
  private showKeyboard(): void {
    const b = this.keyboard;
    if (!b) return;
    b.empty();
    icon(b, this.writes ? 'keyboard-off' : 'mic');
    b.setAttr('aria-label', this.writes ? 'Put the keyboard away' : 'Dictate or write');
  }

  /** The button: on or off for good, or on again after a pause. */
  private press(): void {
    if (this.ear.on && this.paused) { this.pause(); return; }
    const on = !this.ear.on;
    this.h.mic!.set(on);
    if (!on) { this.ear.stop(); return; }
    this.deaf = this.paused = false;
    this.h.hush?.();
    this.turn();
    this.open();
    this.listen(this.h.asks());
  }
  /** The key: off for this sentence, or on again. The line stays as you see it. False where there is no microphone. */
  pause(): boolean {
    if (!this.can || !this.h.lang()) return false;
    if (!this.ear.on) { this.press(); return true; }
    if (!this.h.asks()) return true; // the answer is there: you are not heard anyway
    this.paused = !this.paused;
    this.turn();
    if (this.paused) this.h.changed(false);
    this.ear.listen(this.wanted && !this.paused);
    this.show();
    return true;
  }
  /** What is written stays; what you say next is a new piece at the cursor. */
  turn(): void { this.line.settle(); this.ear.turn(); }

  // ---- the line -------------------------------------------------------------------------------------

  /** The box on screen, null when there is none. */
  attach(ta: HTMLTextAreaElement | null): void {
    this.field = ta; this.accent = false;
    if (!ta) return;
    ta.setSelectionRange(this.line.caret.from, this.line.caret.to);
    ta.addEventListener('compositionstart', () => { this.accent = true; });
    ta.addEventListener('compositionend', () => { this.accent = false; });
    const moved = () => { if (this.field === ta && !this.accent && ta.value === this.line.text && this.line.place(ta.selectionStart, ta.selectionEnd) && this.ear.heard) this.ear.turn(); };
    for (const e of ['keyup', 'mouseup', 'select', 'click']) ta.addEventListener(e, moved);
    if (!Platform.isMobile) return;
    ta.addEventListener('focus', () => { this.writes = true; this.showKeyboard(); });
    // Drawn anew, the card loses the line without you having put the keyboard away: only a line still on screen counts.
    ta.addEventListener('blur', () => { window.setTimeout(() => { if (this.field === ta && ta.isConnected && ta.ownerDocument.activeElement !== ta) { this.writes = false; this.showKeyboard(); } }, 0); });
    if (this.writes) ta.focus({ preventScroll: true });
  }
  /** You typed. */
  typed(t: string): void {
    this.line.typed(t, this.field ? this.field.selectionStart : t.length);
    if (this.ear.heard) this.ear.turn();
    this.h.changed(false);
  }
  /** The same words, spelled as the language writes them. */
  respell(t: string): void { this.line.respell(t); this.write(); }
  /** Another text: words you did not type. */
  put(t: string): void { this.line.set(t); this.write(); }

  private heard(t: string): void {
    if (!this.h.takes() || this.accent) return;
    const { line, field: ta } = this, was = line.text, here = !ta || (ta.selectionStart === line.caret.from && ta.selectionEnd === line.caret.to), at = ta ? [ta.selectionStart, ta.selectionEnd] : [];
    line.hear(t);
    if (line.text === was) return;
    this.write();
    // You are on your way elsewhere, with an arrow key still down: the cursor stays with you.
    if (ta && !here) { const to = at.map((i) => (i < line.caret.from ? i : Math.max(0, i + line.text.length - was.length))); ta.setSelectionRange(to[0], to[1]); }
    this.h.changed(true);
  }
  private write(): void {
    const ta = this.field;
    if (!ta) return;
    ta.value = this.line.text;
    ta.setSelectionRange(this.line.caret.from, this.line.caret.to);
  }

  /** For the keyboard reminder: what the keys of the line do now. */
  keys(): Row[] {
    const mic: Row[] = this.can && this.h.lang() && (this.h.asks() || !this.ear.on) ? [['Microphone off or on', 'Mod+.']] : [];
    return this.field && this.line.heardWord() ? [...mic, ['Take back a heard word', 'Backspace']] : mic;
  }
  /** Cmd+Z takes back something in the line itself: a heard word, or what you typed. */
  get undoes(): boolean { return !!this.field && (this.line.canGoBack || this.line.his); }

  /** The keys of the line, wherever it is used: true when it was one of them. */
  key(e: KeyboardEvent): boolean {
    const cmd = e.metaKey || e.ctrlKey, writing = !!this.field && e.target === this.field;
    if (cmd && !e.shiftKey && e.key === '.') return e.repeat || this.pause();
    if (writing && cmd && !e.shiftKey && letterOf(e) === 'z' && this.line.canGoBack) return this.edited(() => this.line.back());
    // One press, one word: held down, it would empty the line at once.
    if (writing && !cmd && !e.shiftKey && e.key === 'Backspace') { this.look(); return e.repeat ? !!this.line.heardWord() : this.edited(() => this.line.takeWord()); }
    return false;
  }
  /** Where the cursor is by now, before a key acts on it. */
  private look(): void { const ta = this.field!; if (this.line.place(ta.selectionStart, ta.selectionEnd) && this.ear.heard) this.ear.turn(); }
  private edited(act: () => boolean): boolean {
    if (!act()) return false;
    if (this.ear.heard) this.ear.turn();
    this.write();
    this.h.changed(false);
    return true;
  }
}
