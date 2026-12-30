/**
 * Learning facts: question, Show, answer, one of four buttons. Question and answer are drawn by Obsidian, so
 * maths, code, pictures and links look as in the note. The keys are those of the words: Space shows, then rates Good;
 * 1 to 4 rate; O opens the note; X sets the card aside; Z undoes; Cmd+1 to 7 flags; Esc closes.
 */
import { ItemView, type Menu, MarkdownRenderer, Component, Notice, Platform, Scope, setIcon, type WorkspaceLeaf } from 'obsidian';
import type CanvasSrsPlugin from './main.ts';
import { FLAGS } from '../core/replay.ts';
import type { FactItem } from '../core/facts.ts';
import type { NoteCard } from '../core/notecards.ts';
import { previewRatings, recallOf, scheduleCard, type Elsewhere, type Grade, without } from '../core/language.ts';
import { keepsSlipping, stepOver } from '../core/steps.ts';
import { gapLabels, keyButton, letterOf, ratingRow, slipping, strip } from './parts.ts';
import type { Keys, Row } from '../core/keys.ts';
import { Reminder } from '../shared/reminder.ts';

export const FACT_VIEW = 'csrs-facts';
/** What follows the last fact: the canvases, when Learn was pressed on Today. */
export type Then = { label: string; detail: string; run: () => void } | null;
const WORD: Record<string, string> = { new: 'New', learning: 'Learning', due: 'Due' };
/** Answers longer than this, or of several lines, are set like a page and not like a headline. */
const SHORT = 160;

export class FactView extends ItemView {
  private readonly plugin: CanvasSrsPlugin;
  private queue: FactItem[] = [];
  private i = 0;
  private revealed = false;
  private turning = false;
  private shownAt = Date.now();
  private busy = false;
  private begun = false;
  private answers = 0;
  private then: Then = null;
  private deck: string | null = null;
  private history: { i: number; events: string[]; added: FactItem | null; rated: boolean }[] = [];
  /** What the note said when the card was drawn: a note saved again without a change draws nothing anew. */
  private drawnAs = '';
  private drawing: Component | null = null;
  private readonly reminder = new Reminder({ prefix: 'csrs', home: () => this.containerEl, keys: () => this.keys() });

  constructor(leaf: WorkspaceLeaf, plugin: CanvasSrsPlugin) { super(leaf); this.plugin = plugin; }
  getViewType(): string { return FACT_VIEW; }
  getDisplayText(): string { return 'Learn: facts'; }
  getIcon(): string { return 'file-text'; }
  private get fc() { return this.plugin.facts!; }

  async onOpen(): Promise<void> {
    this.contentEl.addClass('csrs-vocab');
    this.scope = new Scope(this.app.scope); // Obsidian reads its own shortcuts first (Cmd+1 is "go to tab 1")
    this.scope.register(null, null, (e) => { this.onKey(e); return e.defaultPrevented ? false : undefined; });
    this.contentEl.tabIndex = 0;
    if (Platform.isPhone) this.addAction('x', 'Back to Today: your place is kept', () => void this.plugin.openView());
    this.draw();
  }
  async onClose(): Promise<void> { this.reminder.close(); this.forget(); this.queue = []; window.setTimeout(() => this.plugin.refreshPanel(), 0); }
  private forget(): void { if (this.drawing) { this.removeChild(this.drawing); this.drawing = null; } }

  begin(deck: string | null, then: Then): void {
    this.begun = true; this.deck = deck; this.then = then;
    this.queue = this.fc.todayWork(deck).queue; this.i = 0; this.history = []; this.answers = 0; this.revealed = false; this.shownAt = Date.now();
    this.draw();
  }

  progress(): { title: string; detail: string; part: number } | null {
    if (!this.begun || this.i >= this.queue.length) return null;
    return { title: 'Learning facts', detail: `${this.i + 1} of ${this.queue.length}${this.then ? `, ${this.then.detail}` : ''}`, part: this.i / this.queue.length };
  }

  elsewhere(there: Elsewhere): void {
    const now = this.queue[this.i];
    this.queue = without(this.queue, this.i, this.revealed, (x) => there.cards.has(x.fact));
    if (this.queue[this.i] !== now) { this.shownAt = Date.now(); this.draw(); }
  }
  /** The plugin has read the notes again: the card on screen follows its note. */
  factsChanged(): void { const q = this.queue[this.i]; if (!q ? !this.queue.length : this.textOf(q) !== this.drawnAs) this.draw(); }
  private textOf(q: FactItem): string { const c = this.fc.cardOf(q.fact) ?? q.card; return JSON.stringify([c.front, c.back]); }

  // ---- drawing ------------------------------------------------------------------------------------

  private draw(): void {
    this.drawCard();
    const el = this.contentEl;
    this.reminder.draw(() => el.querySelector<HTMLElement>('.csrs-vtools') ?? el.querySelector<HTMLElement>('.csrs-vtop')?.createSpan({ cls: 'csrs-vtools' }) ?? null);
    this.plugin.bottomBar.update();
  }
  private drawCard(): void {
    const el = this.contentEl;
    this.forget();
    this.offers = null;
    el.empty();
    window.setTimeout(() => { const a = el.ownerDocument.activeElement; if (!a || !el.contains(a) || a === el.ownerDocument.body) el.focus({ preventScroll: true }); }, 0);
    if (!this.plugin.facts || !this.plugin.engine) { el.createDiv({ cls: 'csrs-v-empty', text: 'Custom SRS is starting…' }); return; }
    // A tab Obsidian brought back at start-up is no session until you start one.
    if (!this.begun) { this.closing(el, 'Facts', 'Start from the panel: Facts, Learn facts.'); return; }
    const q = this.queue[this.i];
    if (!q) { this.finished(el); return; }
    this.drawnAs = this.textOf(q);
    const c = this.fc.cardOf(q.fact) ?? q.card;
    const card = el.createDiv({ cls: 'csrs-vcard csrs-fact' });
    const top = card.createDiv({ cls: 'csrs-vtop' });
    const where = c.path.split('/').pop()!.replace(/\.md$/u, '');
    top.createSpan({ text: this.revealed ? where : q.deck || 'Facts' }); // the note's name often gives the answer away
    const left = { new: 0, learning: 0, due: 0 };
    for (const x of this.queue.slice(this.i)) left[x.bucket]++;
    strip(card, left, this.i);
    this.tools(top, q, c);
    const body = card.createDiv({ cls: `csrs-vbody${this.turning ? ' is-answer' : ''}` });
    this.drawing = this.addChild(new Component());
    const long = c.front.length > SHORT;
    this.markdown(body.createDiv({ cls: `csrs-fact-q markdown-rendered${long ? ' is-long' : ''}` }), c.front, c.path);
    if (!this.revealed) {
      keyButton(card.createDiv({ cls: 'csrs-vfoot is-center' }), 'mod-cta csrs-primary', 'Show', 'Space', () => this.reveal());
      return;
    }
    const page = c.back.length > SHORT || c.back.includes('\n');
    this.markdown(body.createDiv({ cls: `csrs-fact-a markdown-rendered${page ? ' is-long' : ''}` }), c.back, c.path);
    if (this.plugin.vocabSettings().oftenMissed && keepsSlipping(q.schedule)) slipping(body, q.schedule.lapses, [['Open the note to reword it', () => void this.plugin.openNoteAt(c.path, c.line, true)]]);
    const prev = previewRatings(q.schedule, this.plugin.engine.nowIso(), this.fc.settings.fsrs, this.fc.state().reviews[q.fact] ?? []);
    ratingRow(card, gapLabels(prev), (g) => void this.rate(g));
  }
  private markdown(el: HTMLElement, text: string, path: string): void { void MarkdownRenderer.render(this.app, text, el, path, this.drawing!).catch(() => el.setText(text)); }

  /** On a phone what a card offers beside its answer is in Obsidian's own menu at the top: one such button on the screen. */
  onPaneMenu(menu: Menu, source: string): void {
    if (Platform.isPhone && source === 'more-options' && this.offers) { this.offers(menu); menu.addSeparator(); }
    super.onPaneMenu(menu, source);
  }
  private offers: ((m: Menu) => void) | null = null;
  private tools(top: HTMLElement, q: FactItem, c: NoteCard): void {
    const t = top.createSpan({ cls: 'csrs-vtools' });
    const small = (id: string, label: string, act: (e: MouseEvent) => void, cls = 'csrs-vtool') => { const b = t.createEl('button', { cls: `${cls} clickable-icon`, attr: { 'aria-label': label } }); setIcon(b, id); b.onclick = act; };
    if (Platform.isMobile && this.history.length) small('undo-2', 'Undo', () => void this.undo());
    if (Platform.isPhone) { // as on a word card
      const flag = this.fc.flagOf(q.fact);
      if (flag) setIcon(t.createSpan({ cls: `csrs-vflag has-flag csrs-flag-${flag}`, attr: { role: 'img', 'aria-label': `Flag: ${this.plugin.flagName(flag)}` } }), 'flag');
      this.offers = (m) => {
        m.addItem((i) => i.setTitle('Open the note').setIcon('file-text').onClick(() => void this.plugin.openNoteAt(c.path, c.line, true)));
        m.addItem((i) => i.setTitle(flag ? 'Change the flag' : 'Flag').setIcon('flag').onClick((e) => this.plugin.flagMenu(e as MouseEvent, flag, (x) => void this.flag(q, x))));
        m.addItem((i) => i.setTitle('Don’t ask this again').setIcon('archive').onClick(() => void this.setAside()));
      };
      return;
    }
    t.createSpan({ cls: `csrs-state is-${q.bucket}`, text: WORD[q.bucket] });
    small('file-text', 'Open the note (O)', () => void this.plugin.openNoteAt(c.path, c.line, true));
    small('archive', 'Set aside: do not ask this again (X)', () => void this.setAside());
    const flag = this.fc.flagOf(q.fact);
    small('flag', flag ? `Flag: ${this.plugin.flagName(flag)}` : 'Flag', (e) => this.plugin.flagMenu(e, flag, (x) => void this.flag(q, x)), `csrs-vflag${flag ? ` has-flag csrs-flag-${flag}` : ''}`);
  }
  private async flag(q: FactItem, color: string | null): Promise<void> { try { await this.fc.setFlag([q.fact], color); } catch (e) { new Notice(`Not saved: ${(e as Error).message}`); } this.draw(); }

  /** A card with only words and buttons. */
  private closing(el: HTMLElement, title: string, ...lines: string[]): HTMLElement {
    const card = el.createDiv({ cls: 'csrs-vcard' });
    if (this.begun) card.createDiv({ cls: 'csrs-vtop' }).createSpan({ text: 'Facts' });
    const body = card.createDiv({ cls: 'csrs-vbody' }).createDiv({ cls: 'csrs-finish' });
    if (this.answers) setIcon(body.createDiv({ cls: 'csrs-done-icon' }), 'check');
    body.createDiv({ cls: 'csrs-head is-small', text: title });
    for (const l of lines) body.createEl('p', { cls: 'csrs-sub', text: l });
    return card.createDiv({ cls: 'csrs-vfoot is-center' });
  }
  private finished(el: HTMLElement): void {
    const w = this.fc.todayWork(this.deck), cards = new Set(this.queue.slice(0, this.i).map((x) => x.fact)).size, lines: string[] = [];
    if (this.answers) lines.push(`You answered ${cards} card${cards === 1 ? '' : 's'}${this.answers > cards ? `, some of them again: ${this.answers} answers` : ''}.`);
    if (w.later.length) lines.push(`${w.later.length === 1 ? '1 is' : `${w.later.length} are`} still being learned. Come back from ${w.later[0].at.slice(11, 16)}.`);
    if (w.over) lines.push(`${w.over.toLocaleString('en')} more ${w.over === 1 ? 'waits' : 'wait'} behind your daily minutes.`);
    const foot = this.closing(el, this.answers ? 'Facts done' : 'No facts to learn now', ...lines);
    if (this.then) keyButton(foot, 'mod-cta csrs-primary', this.then.label, 'Enter', () => this.goOn());
    if (w.over) foot.createEl('button', { text: 'Keep going', attr: { title: 'Your daily minutes start again from now' } }).onclick = () => { const { deck, then } = this; void this.plugin.keepGoing({ facts: true }).then(() => this.begin(deck, then)); };
    if (Platform.isMobile && this.history.length) foot.createEl('button', { text: 'Undo' }).onclick = () => void this.undo();
    foot.createEl('button', { text: 'Close' }).onclick = () => this.leaf.detach();
  }
  private goOn(): void { const t = this.then; this.then = null; t?.run(); this.leaf.detach(); }

  // ---- answering ------------------------------------------------------------------------------------

  private reveal(): void { if (this.revealed || !this.queue[this.i]) return; this.revealed = true; this.turning = true; this.draw(); this.turning = false; }
  private next(): void { this.i++; this.queue = stepOver(this.queue, this.i, (x) => (x.bucket === 'learning' ? x.schedule.dueAt : null), Date.now()); this.revealed = false; this.shownAt = Date.now(); }

  /** One thing at a time: a second press while something is being written does nothing. */
  private async once(what: string, task: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try { await task(); } catch (e) { new Notice(`${what}: ${(e as Error).message}`); }
    this.busy = false;
    this.draw();
    this.plugin.refreshPanel();
  }

  private rate(g: Grade): Promise<void> | void {
    const q = this.queue[this.i];
    if (!q || !this.revealed) return;
    return this.once('Not saved', async () => {
      const evs = await this.fc.review(q.fact, g, Date.now() - this.shownAt, recallOf(q.schedule, this.plugin.engine!.today(), this.fc.settings.fsrs.weights ?? null));
      // Still in its steps and due within the learn-ahead: it comes back in this session, as for words.
      const sc = scheduleCard(q.schedule.start, this.fc.state().reviews[q.fact] ?? [], this.fc.settings.fsrs), ahead = (this.plugin.engine?.settings.scheduler.learnAhead ?? 20) * 60_000;
      const again = sc.dueAt !== null && Date.parse(sc.dueAt) <= Date.now() + ahead && !this.queue.slice(this.i + 1).some((x) => x.fact === q.fact);
      const added: FactItem | null = again ? { ...q, schedule: sc, bucket: 'learning' } : null;
      if (added) this.queue.push(added);
      this.history.push({ i: this.i, events: evs.map((e) => e.id), added, rated: true });
      this.answers++;
      this.next();
    });
  }

  private setAside(): Promise<void> | void {
    const q = this.queue[this.i], c = q && (this.fc.cardOf(q.fact) ?? q.card);
    if (!q || !c) return;
    return this.once('Not saved', async () => {
      const evs = await this.fc.setAside([c]);
      this.history.push({ i: this.i, events: evs.map((e) => e.id), added: null, rated: false });
      this.next();
      new Notice(`Set aside. It is under Facts, Left out${Platform.isMobile ? '' : '; Z brings it back'}.`);
    });
  }

  private undo(): Promise<void> | void {
    const h = this.history.at(-1);
    if (!h) return;
    return this.once('Undo failed', async () => {
      if (h.events.length) await this.fc.undo(h.events);
      this.history.pop();
      if (h.added) { const at = this.queue.lastIndexOf(h.added); if (at >= 0) this.queue.splice(at, 1); }
      this.i = h.i; this.revealed = false; this.shownAt = Date.now();
      if (h.rated) this.answers--;
      new Notice(h.rated ? 'Last rating undone.' : 'The card is back.');
    });
  }

  /** The keyboard reminder: what `onKey` does now, and nothing else. */
  private keys(): Keys {
    if (!this.begun) return [];
    const last: Row[] = [...(this.history.length ? [['Undo', 'z']] as Row[] : []), ['Close', 'Escape']];
    if (!this.queue[this.i]) return [this.then ? [[this.then.label, 'Enter']] : [], last];
    return [this.revealed ? [['Good', ' '], ['Again, Hard, Good, Easy', '1..4']] : [['Show', ' ']], [['Open the note', 'o'], ['Set aside', 'x'], ['Flag', 'Mod+1..7']], last];
  }

  private onKey(e: KeyboardEvent): void {
    if (this.reminder.key(e)) return;
    const q = this.queue[this.i], t = e.target as HTMLElement | null;
    if (!this.begun || (t && /^(TEXTAREA|INPUT|SELECT)$/u.test(t.tagName))) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && /^[1-7]$/u.test(e.key) && q) {
      e.preventDefault(); e.stopPropagation();
      const c = FLAGS[Number(e.key) - 1];
      void this.flag(q, this.fc.flagOf(q.fact) === c ? null : c);
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    const k = letterOf(e);
    if (k === 'escape') this.leaf.detach();
    else if (k === 'enter' && !q && this.then && t?.tagName !== 'BUTTON') this.goOn();
    else if (k === ' ' && q) { if (this.revealed) void this.rate(3); else this.reveal(); }
    else if (/^[1-4]$/u.test(k) && this.revealed) void this.rate(Number(k) as Grade);
    else if (k === 'o' && q) { const c = this.fc.cardOf(q.fact) ?? q.card; void this.plugin.openNoteAt(c.path, c.line, true); }
    else if (k === 'x' && q) void this.setAside();
    else if (k === 'z') void this.undo();
    else return;
    e.preventDefault();
  }
}
