/**
 * The microphone of a sentence session, at the Mac: Obsidian listens, the helper sentence-ear writes down
 * what it hears, on this Mac. The helper is a program outside the vault (tools/install-ear.sh); where it is missing, as
 * on a phone, there is no microphone and nothing says so. Nothing is recorded or kept.
 *
 * It is open for the whole session. What reaches the helper is decided here: nothing while the voice speaks.
 */
import { Platform } from 'obsidian';

/** The helper while it runs. */
export interface Helper { send(kind: number, content?: Uint8Array): void; end(): void }
/** The world outside, replaced in tests. */
export interface EarParts {
  there(): boolean;
  helper(lang: string, on: { line(o: Record<string, unknown>): void; gone(why: string): void }): Helper;
  /** Asks for the microphone; `sound` gets 16 kHz mono, 16 bit. */
  mic(sound: (pcm: Int16Array) => void): Promise<{ close(): void }>;
}
export interface EarHost {
  /** What was heard since the last `page`, whole each time. */
  text(t: string): void;
  /** It opened, paused or closed. */
  changed(): void;
  failed(why: string): void;
  /** The recogniser is not ready yet: the first time, macOS gets the language. */
  slow(): void;
}
const SLOW = 4000;
const SOUND = 0, PAGE = 1, SETTLE = 2, OPEN = 3;

export class Ear {
  private readonly h: EarHost;
  private readonly parts: EarParts;
  private run: { helper: Helper | null; mic: { close(): void } | null; lang: string; ready: boolean } | null = null;
  private page = 0;
  private wanted = false;
  private late = 0;
  /** Something was heard on this page. */
  heard = false;

  constructor(h: EarHost, parts: EarParts = MAC) { this.h = h; this.parts = parts; }

  get there(): boolean { return this.parts.there(); }
  get on(): boolean { return !!this.run; }
  /** What you say now is written. */
  get listening(): boolean { return this.wanted && !!this.run?.mic && this.run.ready; }

  /** Opens the microphone and the helper, or leaves them open. */
  async start(lang: string): Promise<void> {
    if (this.run?.lang === lang) return;
    this.stop();
    const mine: NonNullable<typeof this.run> = this.run = { helper: null, mic: null, lang, ready: false };
    this.late = window.setTimeout(() => { if (this.run === mine && !mine.ready) this.h.slow(); }, SLOW);
    const fail = (why: string) => { if (this.run === mine) { this.stop(); this.h.failed(why); } };
    try {
      mine.helper = this.parts.helper(lang, {
        line: (o) => {
          if (this.run !== mine) return;
          if (typeof o.error === 'string') fail(o.error);
          else if (o.state === 'ready') { mine.ready = true; this.h.changed(); }
          else if (o.page === this.page && typeof o.text === 'string') { this.heard = true; this.h.text(o.text); }
        },
        gone: fail,
      });
      this.number();
      const mic = await this.parts.mic((pcm) => { if (this.run === mine && this.wanted) mine.helper?.send(SOUND, new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)); });
      if (this.run !== mine) { mic.close(); return; }
      mine.mic = mic;
      if (this.wanted) mine.helper.send(OPEN);
      this.h.changed();
    } catch (e) { fail((e as Error).name === 'NotAllowedError' ? 'Obsidian may not use the microphone. Allow it in System Settings, Privacy & Security, Microphone' : (e as Error).message); }
  }

  stop(): void {
    const r = this.run;
    this.run = null; this.wanted = false;
    window.clearTimeout(this.late);
    if (!r) return;
    r.mic?.close(); r.helper?.end();
    this.h.changed();
  }

  /** You may speak, or the voice does. */
  listen(yes: boolean): void {
    if (this.wanted === yes) return;
    this.wanted = yes;
    if (yes && this.run?.mic) this.run.helper?.send(OPEN);
    if (this.run) this.h.changed();
  }
  /** What was heard so far is done with: the next words start a new text. */
  turn(): void { this.page++; this.heard = false; this.number(); if (this.wanted && this.run?.mic) this.run.helper?.send(OPEN); }
  /** You are done speaking: the last words are written now, and still belong to this page. */
  settle(): void { this.run?.helper?.send(SETTLE); }

  private number(): void { this.run?.helper?.send(PAGE, new Uint8Array(new Uint32Array([this.page]).buffer)); }
}

// ---- the real microphone and helper ------------------------------------------------------------------------------------

declare const require: { (n: 'path'): typeof import('path'); (n: 'os'): typeof import('os'); (n: 'fs'): typeof import('fs'); (n: 'child_process'): typeof import('child_process') };
/** Loaded when they are needed: a phone has none of them. */
const helperPath = (): string => require('path').join(require('os').homedir(), 'Library/Application Support/Custom SRS/sentence-ear');

/** The helper is on this Mac. */
export const earThere = (): boolean => MAC.there();
/** How to get it: the plugin never downloads or installs a program. */
export const EAR_PAGE = 'https://github.com/raknah/custom-srs-microphone#readme';
/** It is missing here, and this may be a Mac that can have it. */
export const earWanted = (): boolean => Platform.isMacOS && !Platform.isMobile && !MAC.there();
export const MAC: EarParts = {
  there: () => { try { return Platform.isMacOS && !Platform.isMobile && require('fs').existsSync(helperPath()); } catch { return false; } },
  helper: (lang, on) => {
    const p = require('child_process').spawn(helperPath(), [lang], { stdio: ['pipe', 'pipe', 'ignore'] });
    let rest = '', ended = false;
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d: string) => {
      const lines = (rest + d).split('\n');
      rest = lines.pop()!;
      for (const l of lines) { let o: Record<string, unknown>; try { o = JSON.parse(l) as Record<string, unknown>; } catch { continue; } on.line(o); }
    });
    p.stdin.on('error', () => {}); // it has gone: `close` says so
    p.on('error', (e: Error) => { if (!ended) on.gone(e.message); });
    p.on('close', () => { if (!ended) on.gone('the helper that writes down what you say has stopped'); });
    return {
      send: (kind, content = new Uint8Array(0)) => {
        if (ended || !p.stdin.writable) return;
        const b = new Uint8Array(5 + content.length);
        b[0] = kind; new DataView(b.buffer).setUint32(1, content.length, true); b.set(content, 5);
        p.stdin.write(b);
      },
      end: () => { ended = true; p.stdin.end(); window.setTimeout(() => { if (p.exitCode === null) p.kill(); }, 1000); },
    };
  },
  mic: async (sound) => {
    let closed = false, now: { close(): void } | null = null, waits = 0;
    const open = async () => {
      // As it comes: these three are made for calls, and the recogniser was tried without them.
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
      const ctx = new AudioContext({ sampleRate: 16000 }), from = ctx.createMediaStreamSource(stream), step = ctx.createScriptProcessor(1024, 1, 1);
      step.onaudioprocess = (e) => {
        const x = e.inputBuffer.getChannelData(0), y = new Int16Array(x.length);
        for (let i = 0; i < x.length; i++) y[i] = Math.max(-1, Math.min(1, x[i])) * 32767;
        sound(y);
      };
      from.connect(step); step.connect(ctx.destination); // it runs only when connected; what it gives out is silence
      void ctx.resume();
      return { close: () => { step.onaudioprocess = null; from.disconnect(); step.disconnect(); for (const t of stream.getTracks()) t.stop(); void ctx.close(); } };
    };
    now = await open();
    // Headphones put on or taken off: on with the microphone the Mac uses now.
    const again = () => { window.clearTimeout(waits); waits = window.setTimeout(() => { if (closed) return; now?.close(); now = null; void open().then((x) => { if (closed) x.close(); else now = x; }, () => {}); }, 500); };
    navigator.mediaDevices.addEventListener('devicechange', again);
    return { close: () => { closed = true; window.clearTimeout(waits); navigator.mediaDevices.removeEventListener('devicechange', again); now?.close(); now = null; } };
  },
};
