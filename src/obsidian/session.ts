/**
 * A review session on the canvas itself. The canvas fills the main area in one reused
 * tab; a slim bar docked at the bottom of that view carries the prompt, Show, the ratings, Undo,
 * Skip and End. Recall first hides the cards' body text with a CSS class on the view; headings,
 * callout titles, links and layout stay. Nothing here writes a canvas file.
 *
 * Mode 'learn' is the first pass, called Read since SPEC 16.1: the canvas is fully readable, and the bar offers
 * Sign off (Enter) and Next, walking a group's unread canvases in order. Mode 'review' is Learn: New,
 * learning and due canvases; a canvas still in its learning steps comes back in the same session.
 */
import { FileView, Scope, TFile, setIcon, type KeymapEventHandler, type WorkspaceLeaf, Platform } from 'obsidian';
import type CanvasSrsPlugin from './main.ts';
import { RATING_LABEL, days, minutes, name } from './ui.ts';
import { gapLabel } from '../core/steps.ts';
import { moreButton } from './parts.ts';
import { FLAGS } from '../core/replay.ts';
import type { Keys, Row } from '../core/keys.ts';
import { hotkeysOf, Reminder } from '../shared/reminder.ts';

/** On a phone you tap. Asked when the plugin loads: a device does not change. */
const TAP = Platform.isMobile ? 'Tap' : 'Click';

const STATE_WORD: Record<string, string> = { new: 'New', learning: 'Learning', relearning: 'Relearning', review: 'Due' };

/** One rating made in this session, with what Undo needs to take it back. */
interface Rated {
  /** The log event of the rating. */
  event: string;
  rating: string; cid: string;
  /** Where in the queue it was made: a canvas skipped since does not count as the one before. */
  at: number;
  /** The canvas was put back at the end of the queue. */
  pushed: boolean;
  missed: string[];
}

interface Sidedock { collapsed: boolean; collapse(): void; expand(): void }

/** One run through a list of canvases: Learn, a drill, or a single review. */
export class ReviewSession {
  readonly plugin: CanvasSrsPlugin;
  readonly cids: string[];
  readonly label: string;
  readonly mode: 'review' | 'learn';
  i = 0;
  /** Learn mode: canvases signed off in this session, by id, in order (for Undo mark; a rename does not lose them). */
  signed: string[] = [];
  revealed = false;
  private readonly rated: Rated[] = [];
  private shownAt = Date.now();
  private readonly started = Date.now();
  private leaf: WorkspaceLeaf | null = null;
  private host: HTMLElement | null = null;
  private bar: HTMLElement | null = null;
  private sidebarWasOpen = false;
  private showChanges = false;
  private busy = false;
  private ended = false;
  private readonly onKeyBound = (e: KeyboardEvent) => this.onKey(e);
  private readonly onDownBound = (e: PointerEvent) => { this.down = { x: e.clientX, y: e.clientY, t: Date.now() }; };
  private readonly onUpBound = (e: PointerEvent) => this.onPointerUp(e);
  private down: { x: number; y: number; t: number } | null = null;
  /** While cards are hidden a click on a card only peeks: it must not open a portal's canvas or a link. */
  private readonly onClickBound = (e: MouseEvent) => {
    const t = e.target as HTMLElement | null;
    if (!(this.host?.hasClass('csrs-recall') || this.host?.hasClass('csrs-marking')) || !t?.closest('.canvas-node') || t.closest('.csrs-rbar')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  /** Cards you marked missed on the canvas under review, by node id (step 13). */
  private missed = new Set<string>();
  /** The tab this session opened, so End closes it and nothing else. */
  private ownLeaf = false;
  /** On the bar, so its list lies above it. */
  private readonly reminder = new Reminder({ prefix: 'csrs', up: true, home: () => this.host!, keys: () => this.keys() });

  /**
   * Drill: a temporary deck. A New, learning or due canvas is rated for real; one not yet due is practice,
   * logged as a drill (its misses kept for the next review, the schedule untouched), and comes back at the end after
   * Again until it is rated better.
   */
  readonly drill: boolean;

  constructor(plugin: CanvasSrsPlugin, cids: string[], label: string, mode: 'review' | 'learn' = 'review', drill = false) {
    this.plugin = plugin;
    this.cids = [...cids];
    this.label = label;
    this.mode = mode;
    this.drill = drill;
  }

  get ratings(): string[] { return this.rated.map((r) => r.rating); }
  /** Whether undoing this rating is this session's to do, so that it goes back to the canvas as well. */
  made(event: string | undefined): boolean { return !!event && this.rated.at(-1)?.event === event; }

  get done(): boolean { return this.i >= this.cids.length; }
  get currentPath(): string | null { return this.done ? null : this.plugin.engine?.pathOf(this.cids[this.i]) ?? null; }

  async start(): Promise<void> {
    const side = this.plugin.app.workspace.rightSplit as unknown as Sidedock;
    this.sidebarWasOpen = !side.collapsed;
    if (this.plugin.data.foldSidebar !== false && this.sidebarWasOpen) side.collapse();
    await this.load();
  }

  // ---- moving through the queue -----------------------------------------------------------------

  private async load(): Promise<void> {
    if (this.ended) return; // Escape while a rating was being saved: open nothing more
    while (!this.done && !this.fileOf(this.currentPath)) this.i++;
    this.revealed = false;
    this.showChanges = false;
    this.missed = new Set();
    if (!this.done) {
      if (!this.leafAlive()) { this.leaf = this.plugin.app.workspace.getLeaf('tab'); this.ownLeaf = true; }
      await this.leaf!.openFile(this.fileOf(this.currentPath)!, { active: true });
      if (this.ended) return;
    }
    this.shownAt = Date.now();
    // Claude changed it since the sign-off: show what changed first.
    const p = this.currentPath;
    const w = p ? this.plugin.engine?.whatChanged(p) : null;
    const c = p ? this.plugin.engine?.canvasOf(p) : null;
    // In Learn every changed canvas shows its changes first: the sign-off is what accepts them.
    this.showChanges = !!(p && (c?.pending || (this.mode === 'learn' && c?.signoff)) && w && w.nodes.length + w.edges.length);
    this.attach();
    this.render();
    this.plugin.refreshPanel(); // the panel's session bar shows how far
  }

  private fileOf(path: string | null): TFile | null {
    const f = path ? this.plugin.app.vault.getAbstractFileByPath(path) : null;
    return f instanceof TFile ? f : null;
  }

  private leafAlive(): boolean {
    let alive = false;
    if (this.leaf) this.plugin.app.workspace.iterateAllLeaves((l) => { if (l === this.leaf) alive = true; });
    return alive;
  }

  /** True when the review tab shows the canvas under review (you may have navigated away in it). */
  private onCanvas(): boolean {
    const v = this.leaf?.view;
    return v instanceof FileView && v.file?.path === this.currentPath;
  }

  /** Put the bar and the recall class on the review tab's view (again after any navigation). */
  attach(): void {
    if (this.ended) return;
    if (this.leaf && !this.leafAlive()) { void this.end(); return; }
    const host = this.leaf?.view?.containerEl ?? null;
    if (host !== this.host) {
      this.reminder.close();
      this.unlisten();
      this.host = host;
      this.host?.addEventListener('keydown', this.onKeyBound, true);
      this.listenScope();
      this.host?.addEventListener('pointerdown', this.onDownBound, true);
      this.host?.addEventListener('pointerup', this.onUpBound, true);
      for (const ev of ['click', 'dblclick', 'auxclick'] as const) this.host?.addEventListener(ev, this.onClickBound, true);
    }
    if (!this.host) return;
    this.host.addClass('csrs-reviewing');
    const recall = this.mode === 'review' && !this.done && !this.revealed && this.onCanvas() && this.plugin.data.recallView !== 'off';
    if (!recall) this.host.querySelectorAll('.csrs-peek').forEach((n) => n.removeClass('csrs-peek'));
    this.host.toggleClass('csrs-recall', recall);
    const here = this.mode === 'review' && !this.done && this.onCanvas();
    this.host.toggleClass('csrs-marking', here && this.revealed);
    const was = new Set(here && this.currentPath ? this.plugin.engine?.lastMissed(this.currentPath) ?? [] : []);
    for (const { el, id } of this.ownNodes()) {
      el.toggleClass('csrs-missed', here && this.revealed && this.missed.has(id));
      el.toggleClass('csrs-was-missed', was.has(id) && !(this.revealed && this.missed.has(id)));
    }
    if (!this.bar || this.bar.parentElement !== this.host) {
      this.bar?.remove();
      this.bar = this.host.createDiv({ cls: 'csrs-rbar' });
    }
  }

  reveal(): void {
    if (this.mode === 'learn' || this.done || this.revealed || this.ended) return;
    this.revealed = true;
    this.attach();
    this.render();
  }

  rate(rating: string): void {
    const path = this.currentPath;
    if (!path || !this.revealed || this.busy) return;
    this.busy = true;
    const ms = Date.now() - this.shownAt;
    this.plugin.run(async () => {
      try {
        const eng = this.plugin.engine!;
        const cid = this.cids[this.i];
        const asReview = !this.drill || eng.countsNow(path);
        if (asReview) await eng.rate(path, rating, ms, [...this.missed]);
        else await eng.drill(path, rating, ms, [...this.missed]);
        // Back at the end: a canvas still in its learning steps (due within the learn-ahead), or practice failed.
        const it = eng.schedule.items.get(eng.canvasOf(path)?.cid ?? '');
        const ahead = eng.settings.scheduler.learnAhead * 60_000;
        const learning = asReview && !!it?.due_at && (it.state === 'learning' || it.state === 'relearning') && Date.parse(it.due_at) <= Date.now() + ahead;
        const pushed = (learning || (!asReview && (rating === 'again' || rating === 'fail'))) && !this.cids.slice(this.i + 1).includes(cid);
        if (pushed) this.cids.push(cid);
        this.rated.push({ event: eng.lastReview()?.event ?? '', rating, cid, at: this.i, pushed, missed: [...this.missed] });
        this.i++;
        await this.load();
      } finally { this.busy = false; }
    });
  }

  /** Learn mode: sign this canvas off and move on. */
  markReviewed(): void {
    const path = this.currentPath;
    if (!path || this.mode !== 'learn' || this.busy) return;
    this.busy = true;
    this.plugin.run(async () => {
      try {
        const r = await this.plugin.engine!.markReviewed(path);
        this.plugin.notice(['Signed off: a New card in Learn', ...r.warnings].join('\n'));
        this.signed.push(this.cids[this.i]);
        this.i++;
        await this.load();
      } finally { this.busy = false; }
    });
  }

  skip(): void {
    if (this.done || this.busy) return;
    this.i++;
    void this.load();
  }

  undo(): void {
    if (this.mode === 'learn') { this.undoMark(); return; }
    if (this.busy) return;
    const last = this.rated.at(-1);
    // Only what was rated here: a stray Z must not take back a rating of another day.
    if (!last) { this.plugin.notice('Nothing rated in this session yet.'); return; }
    this.busy = true;
    this.plugin.run(async () => {
      try {
        const eng = this.plugin.engine!, path = eng.pathOf(last.cid);
        const undo = eng.lastReview()?.event === last.event; // else it was undone from the panel or by command
        if (undo) await eng.undoLastReview();
        this.rated.pop();
        const again = last.pushed ? this.cids.lastIndexOf(last.cid) : -1;
        if (again > last.at) this.cids.splice(again, 1);
        this.i = last.at;
        await this.load();
        if (this.cids[this.i] === last.cid) {
          this.missed = new Set(last.missed);
          this.revealed = true;
          this.attach();
          this.render();
        }
        this.plugin.notice(`${undo ? 'Undone' : 'Undone before'}: rating of ${path ? name(path) : 'a canvas'}`);
      } finally { this.busy = false; }
    });
  }

  /** Learn mode: un-sign the canvas just marked and go back to it. */
  private undoMark(): void {
    const cid = this.signed[this.signed.length - 1];
    if (!cid || this.busy) return;
    this.busy = true;
    this.plugin.run(async () => {
      try {
        const eng = this.plugin.engine!;
        const path = eng.pathOf(cid);
        if (!path) { this.signed.pop(); return; }
        await eng.unsign(path);
        this.signed.pop();
        const at = this.cids.lastIndexOf(cid, this.i - 1);
        if (at >= 0) { this.i = at; await this.load(); }
        this.plugin.notice('Sign-off undone');
      } finally { this.busy = false; }
    });
  }

  async end(): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    window.setTimeout(() => this.plugin.bottomBar.update(), 0);
    this.reminder.close();
    this.unlisten();
    this.bar?.remove();
    if (this.ownLeaf && this.leafAlive()) this.leaf!.detach();
    if (this.sidebarWasOpen) (this.plugin.app.workspace.rightSplit as unknown as Sidedock).expand();
    this.plugin.sessionEnded(this);
  }

  /** Bring the review tab back to the front (from the panel). */
  focus(): void {
    if (this.leafAlive()) this.plugin.app.workspace.setActiveLeaf(this.leaf!, { focus: true });
  }

  /**
   * Obsidian reads its own shortcuts before the page sees a key, so Cmd+1 to 7 must be claimed in the view's scope or
   * they switch tabs. The scope also catches a plain key when nothing has focus (a clicked button was redrawn).
   */
  private scopeKey: { scope: Scope; handler: KeymapEventHandler } | null = null;
  private listenScope(): void {
    const v = this.leaf?.view, app = this.plugin.app;
    if (!v) return;
    const scope = v.scope ??= new Scope(app.scope);
    this.scopeKey = { scope, handler: scope.register(null, null, (e) => {
      const t = e.target as Node | null;
      if (!e.metaKey && !e.ctrlKey && t && t !== t.ownerDocument?.body) return undefined; // the listener on the page has it
      this.onKey(e);
      return e.defaultPrevented ? false : undefined;
    }) };
  }

  private unlisten(): void {
    if (this.scopeKey) { this.scopeKey.scope.unregister(this.scopeKey.handler); this.scopeKey = null; }
    const h = this.host;
    if (!h) return;
    h.removeEventListener('keydown', this.onKeyBound, true);
    h.removeEventListener('pointerdown', this.onDownBound, true);
    h.removeEventListener('pointerup', this.onUpBound, true);
    for (const ev of ['click', 'dblclick', 'auxclick'] as const) h.removeEventListener(ev, this.onClickBound, true);
    h.removeClasses(['csrs-reviewing', 'csrs-recall', 'csrs-marking']);
    h.querySelectorAll('.csrs-peek, .csrs-missed, .csrs-was-missed').forEach((n) => n.removeClasses(['csrs-peek', 'csrs-missed', 'csrs-was-missed']));
  }

  /**
   * Peek: a click (not a drag) on a card shows its text; a second click hides it again.
   * The card is the smallest one under the pointer, found by geometry, so cards drawn inside a
   * portal are found even when the portal, not the card, receives the click.
   */
  private onPointerUp(e: PointerEvent): void {
    const d = this.down;
    this.down = null;
    if (!d || e.button !== 0) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4 || Date.now() - d.t > 500) return;
    if ((e.target as HTMLElement | null)?.closest('.csrs-rbar, .csrs-keylist')) return;
    if (this.host?.hasClass('csrs-marking')) { this.toggleMissed(e); return; }
    if (!this.host?.hasClass('csrs-recall')) return;
    let best: HTMLElement | null = null;
    let area = Infinity;
    this.host.querySelectorAll<HTMLElement>('.canvas-node').forEach((n) => {
      const r = n.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
      if (!n.querySelector('.canvas-node-content')) return;
      const a = r.width * r.height;
      if (a < area) { area = a; best = n; }
    });
    (best as HTMLElement | null)?.toggleClass('csrs-peek', !(best as HTMLElement | null)?.hasClass('csrs-peek'));
  }

  /** This canvas's own cards (not those drawn inside a portal), with their node ids. Empty if the view hides them. */
  private ownNodes(): { el: HTMLElement; id: string }[] {
    const canvas = (this.leaf?.view as unknown as { canvas?: { nodes?: Map<string, { id?: string; nodeEl?: HTMLElement }> } } | undefined)?.canvas;
    const out: { el: HTMLElement; id: string }[] = [];
    if (!(canvas?.nodes instanceof Map)) return out;
    for (const [key, n] of canvas.nodes) if (n?.nodeEl?.instanceOf(HTMLElement)) out.push({ el: n.nodeEl, id: n.id ?? key });
    return out;
  }

  /** After Show: a click on a card marks it missed, a second click clears it. A card inside a portal marks the portal. */
  private toggleMissed(e: PointerEvent): void {
    let best: { el: HTMLElement; id: string } | null = null;
    let area = Infinity;
    for (const n of this.ownNodes()) {
      const r = n.el.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) continue;
      if (r.width * r.height < area) { area = r.width * r.height; best = n; }
    }
    if (!best) return;
    if (this.missed.has(best.id)) this.missed.delete(best.id); else this.missed.add(best.id);
    this.attach();
    this.render();
  }

  // ---- keys -------------------------------------------------------------------------------------

  /** Something of this session can be taken back. */
  private get undoable(): boolean { return (this.mode === 'learn' ? this.signed : this.rated).length > 0; }

  /** The keyboard reminder: what `onKey` does now, and the hotkeys you gave the same commands in Obsidian. */
  private keys(): Keys {
    const { app, manifest, data } = this.plugin, his = (id: string) => hotkeysOf(app, `${manifest.id}:${id}`);
    const undo: Row[] = this.undoable ? [['Undo', 'z', ...his('undo-rating')]] : [];
    if (this.done) return [[['Done', 'Enter']], [...undo, ['Close', 'Escape', ...his('end-review')]]];
    const last: Row[] = [...undo, this.showChanges ? ['Close the changes', 'Escape'] : [this.mode === 'learn' ? 'End reading' : 'End', 'Escape', ...his('end-review')]];
    if (this.mode === 'learn') return [[['Sign off', 'Enter', ...his('mark-reviewed')], ['Next without marking', 'Shift+ArrowRight']], last];
    const flag: Row[] = [['Flag', 'Mod+1..7']];
    if (!this.revealed) return [[['Show', ' ', ...his('reveal')], ...(data.recallView === 'off' ? [] : [['Peek at a card', '~click']] as Row[])], flag, last];
    const names = this.ratingKeys().map((k) => RATING_LABEL[k]);
    return [[[names.join(', '), `1..${names.length}`], ...names.map((n): Row => [n, ...his(`rate-${{ Fail: 'again', Pass: 'good' }[n] ?? n.toLowerCase()}`)]), ['Mark a missed card', '~click']], flag, last];
  }

  private onKey(e: KeyboardEvent): void {
    if (this.reminder.key(e)) return;
    // Cmd (or Ctrl) + 1 to 7 flags the canvas, as in Anki; the same digit again clears it.
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && /^[1-7]$/u.test(e.key) && this.mode === 'review' && !this.done) {
      e.preventDefault(); e.stopPropagation();
      this.toggleFlag(FLAGS[Number(e.key) - 1]);
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
    const act = (f: () => void) => { e.preventDefault(); e.stopPropagation(); f(); };
    if (e.key === 'Escape' && !this.showChanges) return act(() => void this.end());
    if (e.key === 'Escape') return act(() => { this.showChanges = false; this.render(); });
    if ((e.key === 'z' || e.key === 'Z') && (!this.done || this.undoable)) return act(() => this.undo());
    if (this.done) { if (e.key === 'Enter') act(() => void this.end()); return; }
    if (this.mode === 'learn') {
      if (e.key === 'Enter') act(() => this.markReviewed());
      else if (e.key === 'ArrowRight' && e.shiftKey) act(() => this.skip());
      return;
    }
    if (!this.revealed && (e.key === ' ' || e.key === 'Enter')) return act(() => this.reveal());
    if (!this.revealed) return;
    const keys = this.ratingKeys();
    const k = keys[Number(e.key) - 1];
    if (k) act(() => this.rate(k));
  }

  /** Set or clear the flag of the canvas on screen. */
  toggleFlag(color: string | null): void {
    const path = this.currentPath;
    const eng = this.plugin.engine;
    if (!path || !eng) return;
    const next = color && eng.flagOf(path) === color ? null : color;
    this.plugin.run(async () => { await eng.setFlag([path], next); this.render(); this.plugin.refreshFlags(path); });
  }

  ratingKeys(): string[] {
    return this.plugin.engine?.settings.scheduler.buttons === 'two' ? ['fail', 'pass'] : ['again', 'hard', 'good', 'easy'];
  }

  // ---- the bar ----------------------------------------------------------------------------------

  render(): void {
    const bar = this.bar;
    if (!bar || !this.plugin.engine || this.ended) return;
    this.renderBar(bar);
    this.reminder.draw(() => bar.querySelector<HTMLElement>('.csrs-rbar-tools'), 'csrs-rbar-icon');
    this.plugin.bottomBar.update();
  }
  private renderBar(bar: HTMLElement): void {
    const eng = this.plugin.engine!;
    bar.empty();
    const prog = bar.createDiv({ cls: 'csrs-rbar-progress' });
    prog.createDiv({ cls: 'csrs-rbar-progress-fill', attr: { style: `width:${(Math.min(this.i, this.cids.length) / Math.max(1, this.cids.length)) * 100}%` } });

    if (this.done) { this.renderDone(bar); return; }
    const path = this.currentPath!;
    const c = eng.canvasOf(path);

    if (!this.onCanvas()) {
      const row = bar.createDiv({ cls: 'csrs-rbar-row' });
      row.createDiv({ cls: 'csrs-rbar-hint', text: `${this.mode === 'learn' ? 'Reading paused' : 'Learn paused'}: you left ${name(path)}.` });
      const back = row.createEl('button', { cls: 'mod-cta', text: `Back to ${name(path)}` });
      back.onclick = () => void this.load();
      this.endButton(row);
      return;
    }

    const changed = eng.whatChanged(path);
    const nChanged = changed ? changed.nodes.length + changed.edges.length : 0;
    if (this.showChanges && changed && nChanged) this.renderChanges(bar, changed);

    const row = bar.createDiv({ cls: 'csrs-rbar-row' });
    const who = row.createDiv({ cls: 'csrs-rbar-who' });
    const top = who.createDiv({ cls: 'csrs-rbar-meta' });
    const slot = eng.subjectSlot(path);
    if (slot !== null) this.plugin.paintSubject(top.createSpan({ cls: 'csrs-dot', attr: { title: eng.subjectLabel(eng.subjectOf(path)!) } }), eng.subjectOf(path));
    top.createSpan({ text: `${this.i + 1} of ${this.cids.length}` });
    if (this.mode === 'learn' || this.drill) top.createSpan({ text: `${this.mode === 'learn' ? 'Read' : 'Drill'} ${this.label}` });
    const cur = c ? eng.schedule.items.get(c.cid) : undefined;
    if (this.mode === 'review' && cur) top.createSpan({ cls: `csrs-state is-${cur.state ?? 'review'}`, text: this.drill && !eng.countsNow(path) ? 'Practice' : STATE_WORD[cur.state ?? 'review'] });
    const it = eng.itemOf(path);
    if (it?.reviews && (cur?.state ?? 'review') === 'review') top.createSpan({ text: `last gap ${days(it.interval ?? 0)}` });
    if (!Platform.isPhone) who.createDiv({ cls: 'csrs-rbar-title', text: name(path), attr: { title: path } }); // there it stands at the top of the screen

    const mid = row.createDiv({ cls: 'csrs-rbar-mid' });
    if (this.mode === 'learn') {
      mid.createDiv({ cls: 'csrs-rbar-hint', text: c?.signoff ? 'Read the changes, then sign it off again.' : 'Read it, refine it, then sign it off: it becomes a New card in Learn.' });
      mid.addClass('has-show');
      const b = mid.createEl('button', { cls: 'mod-cta csrs-rbar-show' });
      b.createSpan({ text: 'Sign off' });
      b.createEl('kbd', { text: 'Enter' });
      b.onclick = () => this.markReviewed();
    } else if (!this.revealed) {
      if (!Platform.isPhone || !this.i) mid.createDiv({ cls: 'csrs-rbar-hint', text: this.plugin.data.recallView === 'off' ? 'Recall what this canvas holds, then rate it.' : `Recall each card. ${TAP} a card to peek.` });
      mid.addClass('has-show');
      const show = mid.createEl('button', { cls: 'mod-cta csrs-rbar-show' });
      show.createSpan({ text: 'Show' });
      show.createEl('kbd', { text: 'Space' });
      show.onclick = () => this.reveal();
    } else {
      // A drill rating that will not touch the schedule shows no intervals, and says so.
      const practice = this.drill && !eng.countsNow(path);
      const pre: Record<string, number> = practice ? {} : eng.previewGaps(path, [...this.missed]);
      const n = this.missed.size;
      const lead = practice ? 'Practice: not due yet, so the schedule is not changed. ' : '';
      mid.createDiv({ cls: 'csrs-rbar-hint', text: lead + (n ? `${n} ${n === 1 ? 'card' : 'cards'} missed: kept for next time. ${TAP} again to clear.` : `${TAP} any card you missed, then rate.`) });
      const keys = this.ratingKeys();
      const grid = mid.createDiv({ cls: 'csrs-rbar-ratings' });
      keys.forEach((k, n) => {
        const b = grid.createEl('button', { cls: `csrs-rate is-${k}` });
        b.createSpan({ cls: 'csrs-rate-label', text: RATING_LABEL[k] });
        b.createSpan({ cls: 'csrs-rate-days', text: pre[k] !== undefined ? gapLabel(pre[k]) : '' });
        b.createEl('kbd', { text: String(n + 1) });
        b.onclick = () => this.rate(k);
      });
      if (c && eng.needsResignoff(c)) mid.createDiv({ cls: 'csrs-rbar-note', text: 'Rating also marks this changed canvas reviewed.' });
    }

    const tools = row.createDiv({ cls: 'csrs-rbar-tools' });
    if (nChanged) {
      const b = this.iconButton(tools, 'diff', `${nChanged} change${nChanged > 1 ? 's' : ''} since your sign-off`);
      b.addClass('is-changed');
      b.createSpan({ cls: 'csrs-rbar-count', text: String(nChanged) });
      b.onclick = () => { this.showChanges = !this.showChanges; this.render(); };
    }
    if (Platform.isPhone) {
      const flag = eng.flagOf(path), learn = this.mode === 'learn';
      if (flag && !learn) this.flagButton(tools, path);
      this.undoButton(tools);
      moreButton(tools, (m) => {
        if (!flag && !learn) m.addItem((x) => x.setTitle('Flag').setIcon('flag').onClick((e) => this.plugin.flagMenu(e as MouseEvent, null, (f) => this.toggleFlag(f))));
        m.addItem((x) => x.setTitle(learn ? 'Next without marking' : 'Skip for now').setIcon('skip-forward').onClick(() => this.skip()));
      }, 'csrs-rbar-icon');
      this.endButton(tools);
      return;
    }
    if (this.mode === 'review') this.flagButton(tools, path);
    this.undoButton(tools);
    this.iconButton(tools, 'skip-forward', this.mode === 'learn' ? 'Next without marking' : 'Skip for now').onclick = () => this.skip();
    this.endButton(tools);
  }

  private renderDone(bar: HTMLElement): void {
    const eng = this.plugin.engine!;
    if (this.mode === 'learn') { this.renderLearnDone(bar); return; }
    const row = bar.createDiv({ cls: 'csrs-rbar-row is-done' });
    const who = row.createDiv({ cls: 'csrs-rbar-who' });
    who.createDiv({ cls: 'csrs-rbar-meta', text: this.label });
    who.createDiv({ cls: 'csrs-rbar-title', text: this.ratings.length ? `${this.ratings.length} rated in ${minutes((Date.now() - this.started) / 60000)}` : 'Nothing rated' });
    const mid = row.createDiv({ cls: 'csrs-rbar-mid' });
    const tally = mid.createDiv({ cls: 'csrs-tally' });
    for (const k of ['again', 'hard', 'good', 'easy', 'fail', 'pass']) {
      const n = this.ratings.filter((x) => x === k).length;
      if (n) tally.createSpan({ cls: `csrs-pill is-${k}`, text: `${RATING_LABEL[k]} ${n}` });
    }
    const tomorrow = eng.forecast(2)[1];
    const later = eng.learnQueue().later;
    const at = later[0]?.at.slice(11, 16);
    mid.createDiv({ cls: 'csrs-rbar-hint', text: (later.length ? `${later.length} still learning, back from ${at} today. ` : '') +
      (tomorrow.count ? `Tomorrow: ${tomorrow.count} due, about ${minutes(tomorrow.minutes)}` : 'No canvas due tomorrow') });
    const tools = row.createDiv({ cls: 'csrs-rbar-tools' });
    this.undoButton(tools);
    const b = tools.createEl('button', { cls: 'mod-cta', text: 'Done' });
    b.onclick = () => void this.end();
  }

  private renderLearnDone(bar: HTMLElement): void {
    const row = bar.createDiv({ cls: 'csrs-rbar-row is-done' });
    const who = row.createDiv({ cls: 'csrs-rbar-who' });
    who.createDiv({ cls: 'csrs-rbar-meta', text: `Read ${this.label}` });
    who.createDiv({ cls: 'csrs-rbar-title', text: `${this.signed.length} signed off in ${minutes((Date.now() - this.started) / 60000)}` });
    const mid = row.createDiv({ cls: 'csrs-rbar-mid' });
    mid.createDiv({ cls: 'csrs-rbar-hint', text: this.learnSummary() });
    const tools = row.createDiv({ cls: 'csrs-rbar-tools' });
    this.undoButton(tools);
    const b = tools.createEl('button', { cls: 'mod-cta', text: 'Done' });
    b.onclick = () => void this.end();
  }

  /** What the learn session achieved: for a group, whether it cleared; for a subject, how much of it is reviewed. */
  private learnSummary(): string {
    const eng = this.plugin.engine!;
    const g = eng.groupViews().find((x) => x.parent === this.label);
    if (g) {
      const left = g.members.filter((m) => m.state === 'draft' || m.state === 'missing').length;
      return g.cleared ? `Group read: all ${g.members.length} canvases are signed off.` : `${left} still to read in this group.`;
    }
    const v = eng.subjectViews().find((x) => x.label === this.label);
    if (!v) return '';
    return v.done === v.total ? `All ${v.total} canvases in ${v.label} are signed off.` : `${v.done} of ${v.total} canvases in ${v.label} signed off.`;
  }

  private renderChanges(bar: HTMLElement, w: NonNullable<ReturnType<NonNullable<CanvasSrsPlugin['engine']>['whatChanged']>>): void {
    const box = bar.createDiv({ cls: 'csrs-rbar-changes' });
    box.createDiv({ cls: 'csrs-card-title', text: 'Changed since your sign-off' });
    for (const n of w.nodes) {
      const item = box.createDiv({ cls: `csrs-change is-${n.change}` });
      item.createDiv({ cls: 'csrs-small csrs-muted', text: n.change === 'edited' ? `Edited, ${Math.round(n.share * 100)} percent of the card` : n.change === 'added' ? 'Added' : 'Removed' });
      if (n.before !== null) item.createEl('pre', { cls: 'csrs-before', text: n.before });
      if (n.after !== null) item.createEl('pre', { cls: 'csrs-after', text: n.after });
    }
    if (w.edges.length) box.createDiv({ cls: 'csrs-muted csrs-small', text: `${w.edges.length} arrow change${w.edges.length > 1 ? 's' : ''}` });
  }

  /** Undo answer: visible whenever this session has rated something; Z does the same. */
  private undoButton(el: HTMLElement): void {
    const last = this.mode === 'learn' ? (this.signed.length ? 'mark' : null) : this.ratings[this.ratings.length - 1];
    if (!last) return;
    const b = el.createEl('button', { cls: 'csrs-rbar-undo', attr: { 'aria-label': this.mode === 'learn' ? 'Undo the sign-off just made (Z)' : 'Undo answer (Z)' } });
    setIcon(b.createSpan(), 'undo-2');
    b.createSpan({ text: last === 'mark' ? 'Undo sign-off' : `Undo ${RATING_LABEL[last] ?? last}` });
    b.onclick = () => this.undo();
  }

  /** The flag of the canvas on screen: a flag icon in its colour; click for the colours (Cmd+1 to 7 does the same). */
  private flagButton(el: HTMLElement, path: string): void {
    const eng = this.plugin.engine!;
    const flag = eng.flagOf(path);
    const b = this.iconButton(el, 'flag', (flag ? `Flag: ${this.plugin.flagName(flag)}` : 'Flag') + (Platform.isMobile ? '' : ' (Cmd+1 to 7)'));
    if (flag) b.addClasses(['has-flag', `csrs-flag-${flag}`]);
    b.onclick = (e) => this.plugin.flagMenu(e, flag, (c) => this.toggleFlag(c));
  }

  private iconButton(el: HTMLElement, icon: string, label: string): HTMLButtonElement {
    const b = el.createEl('button', { cls: 'csrs-rbar-icon', attr: { 'aria-label': label } });
    setIcon(b.createSpan(), icon);
    return b;
  }

  private endButton(el: HTMLElement): void {
    this.iconButton(el, 'x', this.mode === 'learn' ? 'End reading (Esc)' : 'End (Esc)').onclick = () => void this.end();
  }
}
