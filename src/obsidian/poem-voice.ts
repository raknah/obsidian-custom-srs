/**
 * How a poem is heard: its recording, from the first verse on and not from what the reader says before it, or
 * one sentence of it; without a recording, or where its sentences cannot be told apart, a voice of this device.
 */
import type { App, TFile } from 'obsidian';
import type { Poem, Stanzas } from '../core/poems.ts';
import { stepsOf } from '../core/poem-learn.ts';
import { fitSteps, loudness, spoken, type Span } from '../core/poem-sound.ts';

export interface Player { currentTime: number; onended: unknown; onerror: unknown; play(): Promise<void>; pause(): void }
/** The world outside, replaced in tests. */
export interface SoundParts { player(url: string): Player; decode(b: ArrayBuffer): Promise<{ samples: Float32Array; rate: number }>; /** Milliseconds between two looks at where it is. */ look: number }
const REAL: SoundParts = {
  player: (url) => new Audio(url) as unknown as Player,
  decode: async (b) => { const a = await new OfflineAudioContext(1, 1, 22050).decodeAudioData(b); return { samples: a.getChannelData(0), rate: a.sampleRate }; },
  look: 25,
};
/** A breath before and after, so that no sound is cut. */
const BEFORE = 0.12, AFTER = 0.18;

export interface Heard { runs: Span[]; /** One for each sentence; null when they cannot be told apart. */ spans: Span[] | null }

export class PoemVoice {
  private readonly app: App;
  private readonly parts: SoundParts;
  private now: { stop(): void } | null = null;
  /** What was found in a recording, while Obsidian runs: by file, its time and the words. */
  private static found = new Map<string, Promise<Heard>>();
  constructor(app: App, parts: SoundParts = REAL) { this.app = app; this.parts = parts; }

  private file(p: Pick<Poem, 'sound' | 'path'>): TFile | null { return p.sound ? this.app.metadataCache.getFirstLinkpathDest(p.sound, p.path) : null; }
  private voiceFor(lang: string): SpeechSynthesisVoice | null {
    const all = lang ? window.speechSynthesis?.getVoices().filter((v) => v.lang.toLowerCase().split(/[-_]/u)[0] === lang) ?? [] : [];
    return all.find((v) => /premium|enhanced|siri/iu.test(v.name)) ?? all.find((v) => v.default) ?? all[0] ?? null;
  }
  can(p: Poem): 'recording' | 'device' | null { return this.file(p) ? 'recording' : this.voiceFor(p.lang) ? 'device' : null; }

  /** Where its sentences are in the recording: your marks if you made them for these words, else what the pauses say. */
  async heard(p: Poem): Promise<Heard> {
    const f = this.file(p), steps = stepsOf(p.stanzas).map((s) => s.lines.join(' '));
    if (!f) return { runs: [], spans: null };
    const key = JSON.stringify([f.path, f.stat?.mtime, f.stat?.size, steps]);
    let x = PoemVoice.found.get(key);
    if (!x) PoemVoice.found.set(key, x = (async () => {
      const { samples, rate } = await this.parts.decode(await this.app.vault.readBinary(f)), runs = spoken(loudness(samples, rate));
      return { runs, spans: fitSteps(steps, runs) };
    })().catch((e) => { console.error('Custom SRS: recording not read', e); return { runs: [], spans: null }; }));
    const got = await x;
    return p.times?.length === steps.length ? { ...got, spans: p.times } : got;
  }

  /** The whole poem, or one sentence of it. `ended`: it is over or cannot be played; not when it was stopped. */
  async play(p: Poem, step: number | null, ended: () => void = () => {}): Promise<void> {
    this.stop();
    const f = this.file(p), mine = this.now = { stop() {} };
    const over = () => { if (this.now === mine) { this.now = null; ended(); } };
    const spans = f ? (await this.heard(p)).spans : null;
    if (this.now !== mine) return;
    if (f && (step === null || spans)) {
      const s = spans && (step === null ? { from: spans[0].from, to: spans[spans.length - 1].to } : spans[step]);
      if (s || step === null) { this.run(mine, this.app.vault.getResourcePath(f), s ? Math.max(0, s.from - BEFORE) : 0, s ? Math.min(s.to + AFTER, (step !== null && spans?.[step + 1]?.from) || Infinity) : Infinity, over); return; }
    }
    this.speak(mine, step === null ? p.stanzas : [stepsOf(p.stanzas)[step]?.lines ?? []], p.lang, over);
  }
  /** Words that are not in the recording as they stand: the device's voice, or nothing. */
  say(text: string, lang: string, ended: () => void = () => {}): void {
    this.stop();
    const mine = this.now = { stop() {} };
    this.speak(mine, [text.split(/\s+\/\s+/u)], lang, () => { if (this.now === mine) { this.now = null; ended(); } });
  }
  /** The recording as it is, introduction and all, for marking; gives its clock. */
  raw(p: Poem, ended: () => void): (() => number) | null {
    this.stop();
    const f = this.file(p);
    if (!f) return null;
    const mine = this.now = { stop() {} }, a = this.run(mine, this.app.vault.getResourcePath(f), 0, Infinity, () => { if (this.now === mine) { this.now = null; ended(); } });
    return () => a.currentTime;
  }
  private run(mine: { stop(): void }, url: string, from: number, to: number, over: () => void): Player {
    const a = this.parts.player(url);
    let timer = 0;
    const end = () => { window.clearTimeout(timer); a.pause(); };
    mine.stop = end;
    a.onended = a.onerror = () => { end(); over(); };
    if (from) a.currentTime = from;
    const look = () => { if (a.currentTime >= to) { end(); over(); } else timer = window.setTimeout(look, this.parts.look); };
    if (to < Infinity) look();
    a.play().catch(() => { end(); over(); });
    return a;
  }
  /** Stanza by stanza: a voice given one long text stops in the middle of it. */
  private speak(mine: { stop(): void }, stanzas: Stanzas, lang: string, over: () => void): void {
    const v = this.voiceFor(lang);
    if (!v) { over(); return; }
    mine.stop = () => window.speechSynthesis.cancel();
    stanzas.forEach((s, i) => {
      const u = new SpeechSynthesisUtterance(s.join('\n'));
      u.voice = v; u.lang = v.lang; u.rate = 0.85;
      if (i === stanzas.length - 1) u.onend = over;
      u.onerror = over;
      window.speechSynthesis.speak(u);
    });
  }
  get playing(): boolean { return !!this.now; }
  stop(): void { const n = this.now; this.now = null; n?.stop(); }
}
