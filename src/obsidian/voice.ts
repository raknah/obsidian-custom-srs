/**
 * What is heard on a card. A word is said once. A sentence is said as often and as fast as you set it, and both are
 * changed where you are, on the card: by a press or by a key, also while you write and while it speaks.
 *
 * Keys: Cmd (or Ctrl) and the up or down arrow: faster, slower. With Shift: more often, less often. Esc closes the settings.
 */
import { Platform } from 'obsidian';
import type { Row } from '../core/keys.ts';
import { icon, kbd } from './parts.ts';

export interface Sound { playbackRate: number; onended: unknown; play(): Promise<void>; pause(): void }
export interface VoiceSettings { voiceTimes: number; voiceSpeed: number }
interface Host {
  how(): VoiceSettings;
  save(patch: Partial<VoiceSettings>): void;
  make?(url: string): Sound;
  /** Milliseconds between two times. */
  gap?: number;
}

const TIMES = { min: 1, max: 9, by: 1 }, SPEED = { min: 0.5, max: 1.5, by: 0.1 };
/** data.json can be damaged or edited by hand: what is no number is 1, and nothing goes beyond what can be understood. */
const within = (v: unknown, r: { min: number; max: number }) => Math.min(r.max, Math.max(r.min, typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : 1));

export class Voice {
  private readonly h: Host;
  private now: { sound: Sound; sentence: boolean; said: number; wait: number } | null = null;
  private box: { el: HTMLElement; how: HTMLElement; panel: HTMLElement; open: boolean; again: (() => void) | null; show(): void } | null = null;

  constructor(h: Host) { this.h = h; }

  private get times(): number { return Math.round(within(this.h.how().voiceTimes, TIMES)); }
  private get speed(): number { return within(this.h.how().voiceSpeed, SPEED); }

  /** `ended`: it has been said as often as it should, or cannot be; not when it was stopped. */
  start(url: string, sentence: boolean, ended?: () => void): void {
    this.stop();
    const sound = this.h.make ? this.h.make(url) : new Audio(url) as Sound;
    const mine = this.now = { sound, sentence, said: 0, wait: 0 };
    const say = () => {
      if (this.now !== mine) return;
      if (sentence) sound.playbackRate = this.speed;
      sound.play().catch(() => { if (this.now === mine) { this.now = null; ended?.(); } });
    };
    sound.onended = () => {
      if (this.now !== mine) return;
      mine.said++;
      if (!sentence || mine.said >= this.times) { this.now = null; ended?.(); return; }
      mine.wait = window.setTimeout(say, this.h.gap ?? 700);
    };
    say();
  }

  stop(): void {
    const n = this.now;
    this.now = null;
    if (n) { window.clearTimeout(n.wait); n.sound.pause(); }
  }

  /** On to the next card: a sentence is not repeated into it. A word is let finish, as before. */
  leave(): void { if (this.now?.sentence) this.stop(); }

  /**
   * One control: the sound, and how it is said in words (*Twice at 0.9×*), which opens both settings. `again` says the
   * sentence on screen, null where it may not be heard yet; `key` is the key that does the same.
   */
  draw(el: HTMLElement, again: (() => void) | null, key = ''): void {
    const box = el.createDiv({ cls: 'csrs-sound' }), shows: (() => void)[] = [];
    const press = (to: HTMLElement, cls: string, attr: Record<string, string>, act: () => void) => {
      const b = to.createEl('button', { cls: `csrs-quiet ${cls}`, attr });
      b.onmousedown = (e) => e.preventDefault(); // the box keeps the cursor, and a dictation goes on
      b.onclick = act;
      return b;
    };
    const hear = press(box, 'csrs-hear', { 'aria-label': `Hear it${key && !Platform.isMobile ? ` (${key})` : ''}` }, () => {
      again?.();
      if (!Platform.isMobile) (el.closest('.csrs-vcard')?.querySelector('textarea') ?? el.closest<HTMLElement>('.csrs-vocab'))?.focus(); // so that Enter goes on; on a phone it would open the keyboard
    });
    icon(hear, 'volume-2');
    hear.disabled = !again;
    const how = press(box, 'csrs-how', { 'aria-expanded': 'false' }, () => this.open(!this.box?.open));
    shows.push(() => { const all = `${this.times === 1 ? 'Once' : this.times === 2 ? 'Twice' : `${this.times} times`} at ${this.speed.toFixed(1)}×`; how.setText(Platform.isPhone ? `${this.speed.toFixed(1)}×` : all); if (Platform.isPhone) how.setAttr('aria-label', all); });
    const panel = box.createDiv({ cls: 'csrs-sound-panel is-closed' });
    const one = (label: string, keys: string, names: [string, string], value: () => string, room: (d: number) => boolean, move: (d: number) => void) => {
      const id = `csrs-sound-${label.toLowerCase()}`; // named by the word itself: an aria-label would show it again as a tooltip
      const g = panel.createDiv({ cls: 'csrs-sound-one', attr: { role: 'group', 'aria-labelledby': id } });
      g.createSpan({ cls: 'csrs-sound-name', text: label, attr: { id } });
      const step = (icn: string, name: string, d: number) => {
        const b = press(g, 'csrs-sound-step', { 'aria-label': name }, () => move(d));
        icon(b, icn);
        shows.push(() => { b.disabled = !room(d); });
      };
      step('minus', names[0], -1);
      const v = g.createSpan({ cls: 'csrs-sound-value', attr: { 'aria-live': 'polite' } });
      shows.push(() => { v.setText(value()); });
      step('plus', names[1], 1);
      kbd(g, keys);
    };
    one('Times', '⇧⌘↑↓', ['Fewer times', 'More times'], () => String(this.times), (d) => this.room('voiceTimes', d), (d) => this.change('voiceTimes', d));
    one('Speed', '⌘↑↓', ['Slower', 'Faster'], () => `${this.speed.toFixed(1)}×`, (d) => this.room('voiceSpeed', d), (d) => this.change('voiceSpeed', d));
    this.box = { el: box, how, panel, open: false, again, show: () => { for (const f of shows) f(); } };
    this.box.show();
  }

  /** The two settings, opened over the card. A press anywhere else closes them. */
  private open(on: boolean): void {
    const b = this.box;
    if (!b) return;
    b.open = on;
    b.panel.toggleClass('is-closed', !on);
    b.how.setAttr('aria-expanded', String(on));
    if (!on) return;
    const page = b.el.ownerDocument;
    const away = (e: Event) => {
      if (b.open && b.el.isConnected && b.el.contains(e.target as Node)) return;
      page.removeEventListener('pointerdown', away, true);
      if (b === this.box && b.open) this.open(false);
    };
    page.addEventListener('pointerdown', away, true);
  }

  private after(k: keyof VoiceSettings, d: number): number { return k === 'voiceTimes' ? within(this.times + d * TIMES.by, TIMES) : within(this.speed + d * SPEED.by, SPEED); }
  private room(k: keyof VoiceSettings, d: number): boolean { return this.after(k, d) !== (k === 'voiceTimes' ? this.times : this.speed); }

  private change(k: keyof VoiceSettings, d: number): void {
    if (!this.room(k, d)) return;
    this.h.save({ [k]: this.after(k, d) });
    this.box?.show();
    if (this.now?.sentence) this.now.sound.playbackRate = this.speed; // from here on
    else if (k === 'voiceSpeed' || d > 0) this.box?.again?.();
  }

  /** For the keyboard reminder. */
  keys(): Row[] { return this.box?.el.isConnected ? [['Slower, faster', 'Mod+ArrowDown', 'Mod+ArrowUp'], ['Fewer, more times', 'Shift+Mod+ArrowDown', 'Shift+Mod+ArrowUp']] : []; }

  /** True if the key was for the voice. Only where the control is on screen. */
  key(e: KeyboardEvent): boolean {
    const b = this.box;
    if (!b?.el.isConnected || e.altKey || e.isComposing) return false;
    const cmd = e.metaKey || e.ctrlKey, t = e.target as HTMLElement | null;
    if (!cmd && !e.shiftKey && b.open && e.key === 'Escape') { e.preventDefault(); this.open(false); return true; } // not the tab
    // Its own buttons, reached with Tab: the browser presses them, and the card does not go on.
    if (!cmd && !e.shiftKey && (e.key === 'Enter' || e.key === ' ') && t?.tagName === 'BUTTON' && b.el.contains(t)) { if (e.repeat) e.preventDefault(); return true; }
    const d = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;
    if (!cmd || !d) return false;
    e.preventDefault();
    this.change(e.shiftKey ? 'voiceTimes' : 'voiceSpeed', d);
    return true;
  }
}
