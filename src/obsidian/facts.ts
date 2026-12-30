/**
 * The Obsidian side of facts: reads the flashcards in notes, follows their changes, logs what you do.
 * The rules are in core/facts.ts. Reads notes only; never writes one.
 */
import { Notice, TFile, type App } from 'obsidian';
import type CanvasSrsPlugin from './main.ts';
import type { SrsEvent } from '../core/log.ts';
import { noteInScope, parseNote, type NoteCard } from '../core/notecards.ts';
import { extendFacts, factCard, factsForecast, factsToday, followFacts, gather, lostFacts, replayFacts, standing, suggestionsOf,
  type AsideReason, type FactCards as Cards, type FactRecord, type FactSettings, type FactState, type FactsToday, type FactSuggestion } from '../core/facts.ts';
import type { Grade, ScheduleMemo } from '../core/language.ts';

/** A list of cards somebody proposes to leave out, beside the log. */
export const SUGGESTED = 'facts-suggested.json';
type Item = { type: string; unit: { kind: string; id: string } | null; data: Record<string, unknown> };

export class FactNotes {
  private readonly plugin: CanvasSrsPlugin;
  private readonly app: App;
  /** Cards by note. A note read once stays listed when its last card goes, so that its cards count as gone, not as unread. */
  private notes = new Map<string, NoteCard[]>();
  private gathered: Cards | null = null;
  private cache: { n: number; lastId: string; st: FactState } | null = null;
  readonly memo: ScheduleMemo = new Map();
  suggested: FactSuggestion[] = [];
  /** Every note has been read once: only then can a question be missing. */
  ready = false;
  /** The last *Add* of this session, so that it can be taken back in one press. */
  lastAdd: { events: string[]; added: number } | null = null;

  constructor(plugin: CanvasSrsPlugin) { this.plugin = plugin; this.app = plugin.app; }

  get settings(): FactSettings { return this.plugin.factSettings(); }
  private today(): string { return this.plugin.engine?.today() ?? new Date().toISOString().slice(0, 10); }
  private since(): string | null { const k = this.plugin.data.keepGoing?.facts; return typeof k === 'string' ? k : null; }

  cards(): Cards { return (this.gathered ??= gather([...this.notes.values()].flat())); }

  state(): FactState {
    const evs = this.plugin.engine?.events ?? [], c = this.cache, last = evs.at(-1)?.id ?? '';
    if (c && c.n === evs.length && c.lastId === last) return c.st;
    if (c && c.n <= evs.length && (c.n === 0 || evs[c.n - 1]?.id === c.lastId) && extendFacts(c.st, evs.slice(c.n))) { c.n = evs.length; c.lastId = last; return c.st; }
    this.cache = { n: evs.length, lastId: last, st: replayFacts(evs) };
    return this.cache.st;
  }

  todayWork(only: string | null = null): FactsToday {
    const eng = this.plugin.engine;
    return factsToday(this.state(), this.cards(), this.settings, this.today(), eng?.nowIso(), eng?.settings.scheduler.learnAhead ?? 20, this.memo, this.since(), only);
  }
  forecast(days: number): number[] { return factsForecast(this.state(), this.cards(), this.settings, this.today(), days, this.memo); }
  standingOf(c: NoteCard): ReturnType<typeof standing> { return standing(this.state(), c, this.settings, this.today(), this.memo); }
  answeredToday(): number { const day = this.today(); return Object.values(this.state().reviews).reduce((n, rs) => n + rs.filter((r) => r.day === day).length, 0); }
  /** The card of a fact as its note has it now. */
  cardOf(fact: string): NoteCard | null { const f = this.state().facts[fact]; return f ? this.cards().byId.get(f.key) ?? null : null; }

  /** In the notes and neither added nor set aside, in the order of the notes. */
  found(): NoteCard[] { const st = this.state(); return [...this.cards().byId.values()].filter((c) => { const f = st.facts[st.keys[c.id]]; return !f || (!f.added && !f.aside); }); }
  aside(): { fact: FactRecord; card: NoteCard }[] { return Object.values(this.state().facts).flatMap((f) => { const card = f.aside ? this.cards().byId.get(f.key) : undefined; return card ? [{ fact: f, card }] : []; }); }
  /** Added, answered at least once, and no longer in any note. */
  lost(): FactRecord[] { return this.ready ? lostFacts(this.state(), this.cards()).filter((f) => !f.aside && this.state().reviews[f.id]?.length) : []; }

  // ---- reading the notes ----------------------------------------------------------------------------

  /** Whether a note can hold a card, from what Obsidian already knows of it, so that thousands of others are not opened. */
  private mayHold(f: TFile): boolean {
    const s = this.plugin.noteCardSettings();
    if (!noteInScope(f.path, s)) return false;
    const cache = this.app.metadataCache.getFileCache(f), fm = cache?.frontmatter, mode = String(fm?.[s.property] ?? '').trim().toLowerCase();
    if (mode === 'vocab') return false;
    const tag = s.tag.replace(/^#/, '').toLowerCase();
    if (!tag || mode === 'headings' || mode === 'table') return true;
    const is = (t: unknown) => { const x = String(t).trim().replace(/^#/, '').toLowerCase(); return x === tag || x.startsWith(`${tag}/`); };
    const own = (fm?.tags ?? fm?.tag) as unknown;
    return !!cache?.tags?.some((t) => is(t.tag)) || (Array.isArray(own) ? own as unknown[] : typeof own === 'string' ? own.split(',') : []).some(is);
  }
  private candidates(): TFile[] { return this.app.vault.getMarkdownFiles().filter((f) => this.mayHold(f)); }

  /** Notes read again by `noteChanged` during a full read: that reading is the newer. */
  private touched: Set<string> | null = null;
  async scanAll(): Promise<void> {
    this.touched = new Set();
    const next = new Map<string, NoteCard[]>(), unread: string[] = [], files = this.candidates();
    for (let i = 0; i < files.length; i += 50) await Promise.all(files.slice(i, i + 50).map(async (f) => {
      const at = f.path;
      try { next.set(at, this.parse(f, await this.app.vault.cachedRead(f))); } catch (e) {
        console.error(`Custom SRS: ${at} not read`, e); unread.push(at);
        const old = this.notes.get(at); if (old) next.set(at, old);
      }
    }));
    for (const p of this.touched) { const c = this.notes.get(p); if (c) next.set(p, c); else next.delete(p); }
    this.touched = null;
    this.notes = next; this.gathered = null; this.ready = true;
    if (unread.length) new Notice(`Custom SRS: ${unread.length === 1 ? 'one note' : `${unread.length} notes`} with facts could not be read: ${unread.slice(0, 3).join(', ')}. Nothing in the history changes.`, 10_000);
    await this.readSuggested();
    this.settleSoon();
  }
  private parse(f: TFile, text: string): NoteCard[] { return parseNote(f.path, text, this.app.metadataCache.getFileCache(f)?.frontmatter ?? null, this.plugin.noteCardSettings()).cards; }

  async readSuggested(): Promise<void> {
    try { this.suggested = suggestionsOf(await this.app.vault.adapter.read(`${this.plugin.data.folder.replace(/\/+$/, '')}/${SUGGESTED}`)); } catch { this.suggested = []; }
  }

  /** Obsidian has finished indexing: read again if it knows of notes with cards that were not read. */
  checkComplete(): void { if (!this.closed && !this.touched && this.ready && this.candidates().some((f) => !this.notes.has(f.path))) this.readAgainSoon(); }

  async noteChanged(f: TFile): Promise<void> {
    this.touched?.add(f.path);
    if (!this.mayHold(f) && !this.notes.has(f.path)) return;
    const was = this.notes.get(f.path) ?? [], now = noteInScope(f.path, this.plugin.noteCardSettings()) ? this.parse(f, await this.app.vault.cachedRead(f)) : [];
    this.notes.set(f.path, now);
    this.gathered = null;
    if (JSON.stringify(was) !== JSON.stringify(now)) this.settleSoon();
  }
  renamed(from: string, to: string): void {
    const c = this.notes.get(from);
    if (!c) return;
    this.notes.delete(from); this.touched?.add(from); this.touched?.add(to);
    if (!this.notes.has(to)) this.notes.set(to, c.map((x) => ({ ...x, path: to })));
    this.gathered = null; this.settleSoon();
  }
  /** Its cards are gone from here; a note deleted counts as read, so a question moved and reworded can still be known. */
  deleted(path: string): void { this.touched?.add(path); if (this.notes.delete(path)) { this.gathered = null; this.settleSoon(); } }

  private closed = false;
  private settling: number | null = null;
  private rereading: number | null = null;
  unload(): void { this.closed = true; for (const t of [this.settling, this.rereading]) if (t !== null) window.clearTimeout(t); this.settling = this.rereading = null; }
  readAgainSoon(): void {
    if (this.closed) return;
    if (this.rereading !== null) window.clearTimeout(this.rereading);
    this.rereading = window.setTimeout(() => { this.rereading = null; void this.scanAll().catch((e: Error) => { console.error('Custom SRS: facts', e); new Notice(`Custom SRS: facts not read: ${e.message}`, 8000); }); }, 700);
  }

  /** An edited question is followed once the notes have been still this long (DEFAULT): not at every pause in your typing. */
  stillFor = 4000;
  private settleSoon(): void {
    if (this.closed) return;
    if (this.settling !== null) window.clearTimeout(this.settling);
    this.settling = window.setTimeout(() => { this.settling = null; void this.follow().then(() => this.plugin.refresh(), (e: Error) => { console.error('Custom SRS: facts', e); this.plugin.refresh(); }); }, this.stillFor);
  }

  /** Log which fact each edited question is; then, if you want that, add the cards never seen. */
  follow(): Promise<void> { return this.plugin.serial(() => this.followNow()); }
  async followNow(): Promise<void> {
    const eng = this.plugin.engine;
    if (!eng || eng.readOnly || this.closed || !this.ready) return;
    const moves = followFacts(this.state(), this.cards(), new Set(this.notes.keys()), (p) => this.app.vault.getAbstractFileByPath(p) !== null);
    const items: Item[] = moves.map((m) => ({ type: 'fact.moved', unit: { kind: 'fact', id: m.fact }, data: { to: m.to, how: 'edited' } }));
    if (items.length) await eng.logOther(items);
    if (!this.settings.auto) return;
    const left = new Set(this.suggested.map((x) => x.id)), fresh = this.found().filter((c) => !left.has(c.id));
    if (fresh.length) await eng.logOther([{ type: 'fact.added', unit: null, data: { cards: fresh.map(factCard), how: 'auto' } }]);
  }

  // ---- what you do ---------------------------------------------------------------------------------

  private async log(items: Item[]): Promise<SrsEvent[]> {
    const eng = this.plugin.engine;
    if (!eng) throw new Error('Custom SRS has not started');
    const evs = await this.plugin.serial(() => eng.logOther(items));
    this.plugin.refresh();
    return evs;
  }
  /** Add these, and set those aside, in one step that can be undone. Run inside `plugin.run`, which holds the queue. */
  async takeNow(add: readonly NoteCard[], leave: readonly { card: NoteCard; reason: AsideReason; note?: string }[]): Promise<void> {
    const eng = this.plugin.engine, items: Item[] = [];
    if (add.length) items.push({ type: 'fact.added', unit: null, data: { cards: add.map(factCard) } });
    for (const reason of ['basic', 'check', 'mine'] as const) {
      const xs = leave.filter((x) => x.reason === reason);
      if (xs.length) items.push({ type: 'fact.aside', unit: null, data: { reason, cards: xs.map((x) => ({ ...factCard(x.card), ...(x.note ? { note: x.note } : {}) })) } });
    }
    if (!items.length || !eng) return;
    this.lastAdd = { events: (await eng.logOther(items)).map((e) => e.id), added: add.length };
  }
  setAside(cards: readonly NoteCard[], reason: AsideReason = 'mine'): Promise<SrsEvent[]> { return this.log([{ type: 'fact.aside', unit: null, data: { reason, cards: cards.map(factCard) } }]); }
  askAgain(facts: readonly string[]): Promise<SrsEvent[]> { return this.log([{ type: 'fact.returned', unit: null, data: { cards: [...facts] } }]); }
  /** You say which card in the notes this fact is now. */
  becomes(fact: string, card: NoteCard): Promise<SrsEvent[]> { return this.log([{ type: 'fact.moved', unit: { kind: 'fact', id: fact }, data: { to: factCard(card), how: 'his' } }]); }
  review(fact: string, rating: Grade, ms: number, predicted: number | null): Promise<SrsEvent[]> { return this.log([{ type: 'fact.review', unit: null, data: { card: fact, rating, ms: Math.round(ms), predicted } }]); }
  undo(events: readonly string[]): Promise<SrsEvent[]> { return this.log([{ type: 'fact.undone', unit: null, data: { events: [...events] } }]); }
  setFlag(facts: readonly string[], color: string | null): Promise<SrsEvent[]> { return this.log(facts.map((id) => ({ type: 'flag', unit: { kind: 'fact', id }, data: { color } }))); }
  flagOf(fact: string): string | null { return this.state().flags[fact] ?? null; }
}
