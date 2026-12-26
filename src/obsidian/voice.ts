/**
 * What is heard on a card. A word is said once. A sentence is said as often and as fast as you set it, and both are
 * changed where you are, on the card: by a press or by a key, also while you write and while it speaks.
 *
 * Keys: Cmd (or Ctrl) and the up or down arrow: faster, slower. With Shift: more often, less often.
 */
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
  private box: { el: HTMLElement; again: (() => void) | null; show(): void } | null = null;

  constructor(h: Host) { this.h = h; }

  private get times(): number { return Math.round(within(this.h.how().voiceTimes, TIMES)); }
  private get speed(): number { return within(this.h.how().voiceSpeed, SPEED); }

  start(url: string, sentence: boolean): void {
    this.stop();
    const sound = this.h.make ? this.h.make(url) : new Audio(url) as Sound;
    const mine = this.now = { sound, sentence, said: 0, wait: 0 };
    const say = () => {
      if (this.now !== mine) return;
      if (sentence) sound.playbackRate = this.speed;
      sound.play().catch(() => { if (this.now === mine) this.now = null; });
    };
    sound.onended = () => {
      if (this.now !== mine) return;
      mine.said++;
      if (!sentence || mine.said >= this.times) { this.now = null; return; }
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

  /** Both controls. `again` says the sentence on screen; null where it may not be heard yet. */
  draw(el: HTMLElement, again: (() => void) | null): void {
    const box = el.createDiv({ cls: 'csrs-voice' }), shows: (() => void)[] = [];
    const one = (label: string, keys: string, names: [string, string], value: () => string, room: (d: number) => boolean, move: (d: number) => void) => {
      const g = box.createDiv({ cls: 'csrs-voice-one', attr: { role: 'group', 'aria-label': label } });
      g.createSpan({ cls: 'csrs-voice-name', text: label });
      const step = (id: string, name: string, d: number) => {
        const b = g.createEl('button', { cls: 'csrs-quiet', attr: { 'aria-label': name } });
        icon(b, id);
        b.onmousedown = (e) => e.preventDefault(); // the box keeps the cursor, and a dictation goes on
        b.onclick = () => move(d);
        shows.push(() => { b.disabled = !room(d); });
      };
      step('minus', names[0], -1);
      const v = g.createSpan({ cls: 'csrs-voice-value', attr: { 'aria-live': 'polite' } });
      shows.push(() => { v.setText(value()); });
      step('plus', names[1], 1);
      kbd(g, keys);
    };
    one('Times', '⇧⌘↑↓', ['Fewer times', 'More times'], () => String(this.times), (d) => this.room('voiceTimes', d), (d) => this.change('voiceTimes', d));
    one('Speed', '⌘↑↓', ['Slower', 'Faster'], () => `${this.speed.toFixed(1)}×`, (d) => this.room('voiceSpeed', d), (d) => this.change('voiceSpeed', d));
    this.box = { el: box, again, show: () => { for (const f of shows) f(); } };
    this.box.show();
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

  /** True if the key was for the voice. Only where the controls are on screen. */
  key(e: KeyboardEvent): boolean {
    if (!this.box?.el.isConnected || !(e.metaKey || e.ctrlKey) || e.altKey || e.isComposing) return false;
    const d = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;
    if (!d) return false;
    e.preventDefault();
    this.change(e.shiftKey ? 'voiceTimes' : 'voiceSpeed', d);
    return true;
  }
}
