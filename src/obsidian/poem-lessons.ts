/**
 * The poems you learn by heart: reads the notes, follows corrections, logs what you do. The rules are in
 * core/poem-learn.ts. A poem that is only read is never logged. Notes are not written here.
 */
import { Notice, type TFile } from 'obsidian';
import type CanvasSrsPlugin from './main.ts';
import type { SrsEvent } from '../core/log.ts';
import { factCard, type FactState } from '../core/facts.ts';
import type { Grade, ScheduleMemo } from '../core/language.ts';
import { cardsOf, followPoems, poemsToday, progressOf, replayPoems, type Lesson, type PoemCard, type PoemSettings, type PoemsToday } from '../core/poem-learn.ts';
import type { Poem } from '../core/poems.ts';

type Item = { type: string; unit: { kind: string; id: string } | null; data: Record<string, unknown> };

export class PoemLessons {
  private readonly plugin: CanvasSrsPlugin;
  private notes = new Map<string, { poem: Poem; lesson: Lesson }>();
  private cache: { n: number; last: string; st: FactState } | null = null;
  private readonly memo: ScheduleMemo = new Map();
  ready = false;
  private closed = false;
  private settling: number | null = null;
  /** A corrected line is followed once the notes have been still this long: not at every pause in your typing. */
  stillFor = 4000;
  constructor(plugin: CanvasSrsPlugin) { this.plugin = plugin; }

  get settings(): PoemSettings {
    const n = (this.plugin.data.poems as { newPerDay?: unknown } | undefined)?.newPerDay;
    return { newPerDay: typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 2, fsrs: this.plugin.vocabSettings().fsrs.sentence };
  }
  state(): FactState {
    const evs = this.plugin.engine?.events ?? [], last = evs.at(-1)?.id ?? '', c = this.cache;
    if (c && c.n === evs.length && c.last === last) return c.st;
    // Poems are few: folded again, unless what was added is not about them.
    const st = c && c.n <= evs.length && (c.n === 0 || evs[c.n - 1]?.id === c.last) && !evs.slice(c.n).some((e) => e.type.startsWith('poem.')) ? c.st : replayPoems(evs);
    this.cache = { n: evs.length, last, st };
    return st;
  }
  poem(path: string): Poem | null { return this.notes.get(path)?.poem ?? null; }
  private lessons(): Lesson[] { return [...this.notes.values()].map((x) => x.lesson); }
  today(more: { only?: string | null; extra?: number } = {}): PoemsToday {
    const eng = this.plugin.engine!;
    return poemsToday(this.state(), this.lessons(), this.settings, eng.today(), eng.nowIso(), eng.settings.scheduler.learnAhead, more, this.memo);
  }
  progress(path: string): ReturnType<typeof progressOf> | null { const l = this.notes.get(path)?.lesson; return l ? progressOf(this.state(), l, this.settings) : null; }
  /** A quote in the note takes its words from this sentence. */
  hasMoment(card: PoemCard): boolean { return !!this.notes.get(card.path)?.lesson.cards.some((c) => c.kind === 'quote' && c.step === card.step); }
  reviewsOf(card: PoemCard) { const st = this.state(); return st.reviews[st.keys[card.id] ?? ''] ?? []; }

  // ---- reading the notes ------------------------------------------------------------------------------------

  async readAll(): Promise<void> {
    for (const n of this.plugin.poems.notes()) if (!this.notes.has(n.path)) await this.read(n.path);
    this.ready = true;
    this.settleSoon();
  }
  private async read(path: string): Promise<boolean> {
    const was = JSON.stringify(this.notes.get(path)), poem = this.plugin.poems.isPoem(path) ? await this.plugin.poems.read(path) : null;
    if (poem) this.notes.set(path, { poem, lesson: { path, title: poem.title, cards: cardsOf(poem) } }); else this.notes.delete(path);
    return JSON.stringify(this.notes.get(path)) !== was;
  }
  /** Obsidian has finished indexing: poems it did not know before are read now. */
  checkComplete(): void { if (this.ready && !this.closed && this.plugin.poems.all().some((p) => !this.notes.has(p))) void this.readAll().then(() => this.plugin.refresh()); }
  async noteChanged(f: Pick<TFile, 'path'>): Promise<void> {
    if (!this.notes.has(f.path) && !this.plugin.poems.isPoem(f.path)) return;
    if (await this.read(f.path)) this.settleSoon();
  }
  renamed(from: string, to: string): void {
    const x = this.notes.get(from);
    if (!x) return;
    this.notes.delete(from);
    this.notes.set(to, { poem: { ...x.poem, path: to }, lesson: { ...x.lesson, path: to, cards: x.lesson.cards.map((c) => ({ ...c, path: to })) } });
  }
  deleted(path: string): void { this.notes.delete(path); }
  unload(): void { this.closed = true; if (this.settling !== null) window.clearTimeout(this.settling); }

  private settleSoon(): void {
    if (this.closed) return;
    if (this.settling !== null) window.clearTimeout(this.settling);
    this.settling = window.setTimeout(() => { this.settling = null; void this.follow().then(() => this.plugin.refresh(), (e: Error) => console.error('Custom SRS: poems', e)); }, this.stillFor);
  }
  /** Which sentence each corrected one is, into the log. */
  follow(): Promise<void> {
    return this.plugin.serial(async () => {
      const eng = this.plugin.engine;
      if (!eng || eng.readOnly || !eng.keeps || this.closed || !this.ready) return;
      const moves = followPoems(this.state(), this.lessons(), new Set(this.notes.keys()), (p) => this.plugin.poems.has(p));
      if (moves.length) await eng.logOther(moves.map((m) => ({ type: 'poem.moved', unit: { kind: 'poem', id: m.fact }, data: { to: m.to, how: 'edited' } })));
    });
  }

  // ---- what you do -----------------------------------------------------------------------------------------

  private async log(items: Item[]): Promise<SrsEvent[]> {
    const eng = this.plugin.engine;
    if (!eng) throw new Error('Custom SRS has not started');
    const evs = await this.plugin.serial(() => eng.logOther(items));
    this.plugin.refresh();
    return evs;
  }
  /** Learn this one by heart, or take it up again. */
  async begin(path: string): Promise<void> {
    if (!this.notes.has(path)) await this.read(path);
    const l = this.notes.get(path)?.lesson, st = this.state();
    if (!l) throw new Error('this note has no poem in it');
    const rec = (id: string) => st.facts[st.keys[id]], fresh = l.cards.filter((c) => c.kind === 'line' && !rec(c.id)?.added), back = l.cards.flatMap((c) => { const f = rec(c.id); return f?.aside && f.added ? [f.id] : []; });
    const items: Item[] = [];
    if (fresh.length) items.push({ type: 'poem.added', unit: null, data: { cards: fresh.map(factCard) } });
    if (back.length) items.push({ type: 'poem.returned', unit: null, data: { cards: back } });
    if (items.length) await this.log(items);
  }
  /** Not to be asked any more; what you did stays. */
  async stop(path: string): Promise<void> {
    const l = this.notes.get(path)?.lesson, st = this.state();
    const cards = l?.cards.filter((c) => { const f = st.facts[st.keys[c.id]]; return f?.added && !f.aside; }) ?? [];
    if (cards.length) await this.log([{ type: 'poem.aside', unit: null, data: { reason: 'mine', cards: cards.map(factCard) } }]);
  }
  /** A card the poem got after you began (a line added, a moment, a phrase) enters the log with its first answer. */
  async review(card: PoemCard, rating: Grade, ms: number, predicted: number | null): Promise<SrsEvent[]> {
    const rec = () => { const st = this.state(); return st.facts[st.keys[card.id]]; };
    const first = rec()?.added ? [] : await this.log([{ type: 'poem.added', unit: null, data: { cards: [factCard(card)] } }]);
    return [...first, ...await this.log([{ type: 'poem.review', unit: null, data: { card: rec().id, rating, ms: Math.round(ms), predicted } }])];
  }
  undo(events: readonly string[]): Promise<SrsEvent[]> { return this.log([{ type: 'poem.undone', unit: null, data: { events: [...events] } }]); }

  async safely(what: string, task: () => Promise<unknown>): Promise<boolean> {
    try { await task(); return true; } catch (e) { new Notice(`${what}: ${(e as Error).message}`, 8000); return false; }
  }
}
