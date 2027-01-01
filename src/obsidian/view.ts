/**
 * The Custom SRS panel: tabs that are pages and nothing else, pages that go deeper with a named way back,
 * sheets that decide what counts, and a bar at the foot while a session runs. Built for the narrow right sidebar.
 * Each page is drawn by its own file; this one only moves between them and keeps scroll, focus and typing across redraws.
 */
import { ItemView, Menu, Platform, type WorkspaceLeaf } from 'obsidian';
import type CanvasSrsPlugin from './main.ts';
import { RATING_LABEL, name } from './ui.ts';
import { icon, meter, pressable } from './parts.ts';
import { todayPage } from './page-today.ts';
import { canvasesPage, checkPage, subjectPage, vaultPage } from './page-canvases.ts';
import { languagesPage, picturesPage, sentencesPage, wordsPage } from './page-languages.ts';
import { deckPage, factsPage, factsSheet, FIRST_ROWS, foundInPage, foundPage, leftOutPage, lostPage } from './page-facts.ts';
import { findPage, knownPage, lookingPage, type Finding } from './page-own.ts';
import { beginSheet, drillSheet, languageSheet, planSheet, scopeSheet, setSheet, tagSheet, type DrillDraft, type PlanDraft } from './sheets.ts';
import type { WordSet } from '../core/vocab.ts';
import type { PicturePicker } from './picture-picker.ts';

export const VIEW_TYPE = 'canvas-srs-main';
export type Tab = 'today' | 'canvases' | 'languages' | 'facts';
export type Deeper = 'subject' | 'check' | 'vault' | 'words' | 'sentences' | 'pictures' | 'find' | 'looking' | 'known-words' | 'found' | 'found-in' | 'deck' | 'left-out' | 'lost';
export type Sheet = 'scope' | 'tag' | 'plan' | 'drill' | 'language' | 'set' | 'begin' | 'facts';
interface Place { page: Tab | Deeper; key?: string; scroll: number }
const TABS: [Tab, string][] = [['today', 'Today'], ['canvases', 'Canvases'], ['languages', 'Languages'], ['facts', 'Facts']];

export class SrsView extends ItemView {
  readonly plugin: CanvasSrsPlugin;
  private tab: Tab = 'today';
  /** Where you are in each tab: coming back to a tab finds it as you left it. */
  private stacks: Record<Tab, Place[]> = { today: [{ page: 'today', scroll: 0 }], canvases: [{ page: 'canvases', scroll: 0 }], languages: [{ page: 'languages', scroll: 0 }], facts: [{ page: 'facts', scroll: 0 }] };
  private sheets: Sheet[] = [];
  private sheetScroll = 0;
  private opening = false;
  private scroller: HTMLElement | null = null;
  private sheetBody: HTMLElement | null = null;
  // What pages and sheets remember while the panel is open.
  readonly openGroups = new Set<string>();
  query = '';
  /** Cards found in the notes that you do not want (ids); null until you open the page. */
  unticked: Set<string> | null = null;
  /** Rows drawn of a long list. */
  shownRows = FIRST_ROWS;
  hideRead = false;
  planDraft: PlanDraft | null = null;
  drillDraft: DrillDraft = { query: 'is:missed', limit: 20, order: 'random' };
  setDraft: WordSet | null = null;
  pictures: { queue: string[]; i: number; picker: PicturePicker } | null = null;
  /** Find a word: what you asked and what came back. */
  finding: Finding | null = null;
  /** A picture was ticked or unticked: the pictures page updates its button. */
  picked: (() => void) | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: CanvasSrsPlugin) { super(leaf); this.plugin = plugin; }
  getViewType(): string { return VIEW_TYPE; }
  getDisplayText(): string { return 'Custom SRS'; }
  getIcon(): string { return 'layers'; }

  async onOpen(): Promise<void> {
    this.contentEl.addClass('canvas-srs');
    this.contentEl.tabIndex = -1;
    this.registerDomEvent(this.contentEl, 'keydown', (e) => this.onKey(e));
    this.render();
  }
  async onClose(): Promise<void> { this.dropPictures(); this.contentEl.empty(); }

  // ---- moving -----------------------------------------------------------------------------------

  private get stack(): Place[] { return this.stacks[this.tab]; }
  /** The page the back button leads to. */
  get below(): string | undefined { return this.stack[this.stack.length - 2]?.page; }
  private get place(): Place { return this.stack[this.stack.length - 1]; }
  private keep(): void { if (this.scroller) this.place.scroll = this.scroller.scrollTop; }

  /** Pages you can reach: one switched off in settings has no tab. */
  private tabs(): [Tab, string][] { const hide = this.plugin.data.panel?.hide ?? []; return TABS.filter(([t]) => t === 'today' || !hide.includes(t)); }

  go(tab: Tab): void {
    this.keep();
    if (tab === this.tab) { this.stacks[tab] = [{ page: tab, scroll: 0 }]; if (this.scroller) this.scroller.scrollTop = 0; } // a second click: back to the top page
    this.tab = tab; this.sheets = []; this.leavePictures(); this.render();
  }
  /** Deeper in this tab, or into another tab's page. */
  push(page: Deeper, key?: string, tab: Tab = this.tab): void {
    this.keep();
    if (tab !== this.tab) { this.tab = tab; this.stacks[tab] = [{ page: tab, scroll: 0 }]; }
    this.query = ''; this.shownRows = FIRST_ROWS;
    this.stack.push({ page, key, scroll: 0 });
    this.sheets = []; this.render();
  }
  back(): void { if (this.stack.length > 1) { this.stack.pop(); this.leavePictures(); this.render(); } }
  openSheet(sheet: Sheet): void { this.sheets.push(sheet); this.sheetScroll = 0; this.opening = true; this.render(); }
  closeSheet(all = false): void { this.sheets = all ? [] : this.sheets.slice(0, -1); this.sheetScroll = 0; this.render(); }
  /** From a command: a page, and a sheet on it. */
  show(tab: Tab, sheet?: Sheet): void {
    this.keep(); this.tab = tab; this.stacks[tab] = [{ page: tab, scroll: 0 }]; this.sheets = [];
    if (sheet) this.openSheet(sheet); else this.render();
  }

  private leavePictures(): void { if (!Object.values(this.stacks).some((s) => s.some((p) => p.page === 'pictures'))) this.dropPictures(); }
  private dropPictures(): void { this.pictures?.picker.close(); this.pictures = null; }

  private onKey(e: KeyboardEvent): void {
    const t = e.target as HTMLElement;
    const typing = t.matches('input, textarea, select');
    if (e.key === 'Escape') {
      if (this.sheets.length) this.closeSheet(); else if (this.stack.length > 1) this.back(); else return;
      e.preventDefault(); e.stopPropagation(); return;
    }
    if (e.key !== 'Enter' || typing || t.matches('button, a, [role="button"], [role="checkbox"], [role="radio"]')) return;
    const all = this.contentEl.querySelectorAll<HTMLButtonElement>(this.sheets.length ? '.csrs-sheet .csrs-primary' : '.csrs-page .csrs-primary');
    if (all[0] && !all[0].disabled) { e.preventDefault(); all[0].click(); }
  }

  // ---- frame ------------------------------------------------------------------------------------

  render(): void {
    const el = this.contentEl;
    if (!el.hasClass('canvas-srs')) return; // not open yet
    // What a redraw must not lose: the scroll of page and sheet, the focus, and the cursor in a text box.
    if (this.scroller) this.place.scroll = this.drawn === this.place ? this.scroller.scrollTop : this.place.scroll;
    if (this.sheetBody && !this.opening) this.sheetScroll = this.sheetBody.scrollTop;
    const at = el.ownerDocument.activeElement, was = at?.instanceOf(HTMLElement) && el.contains(at) ? at : null; // a pop-out window has its own page and classes
    const key = was?.getAttribute('data-k') ?? null;
    const typed = was?.instanceOf(HTMLInputElement) || was?.instanceOf(HTMLTextAreaElement) ? { v: was.value, a: was.selectionStart, b: was.selectionEnd } : null;
    el.empty();
    this.scroller = null; this.sheetBody = null; this.offers = null;
    const eng = this.plugin.engine;
    if (!eng) { el.createDiv({ cls: 'csrs-empty', text: this.plugin.loadError ?? 'Loading the log and the canvases…' }); return; }
    if (!this.tabs().some(([t]) => t === this.tab)) this.tab = 'today';

    const nav = el.createDiv({ cls: 'csrs-nav' }).createDiv({ cls: 'csrs-tabs', attr: { role: 'tablist', 'aria-label': 'Custom SRS' } });
    for (const [t, label] of this.tabs()) {
      const b = nav.createEl('button', { cls: `csrs-tab${t === this.tab ? ' is-active' : ''}`, text: label, attr: { role: 'tab', 'aria-selected': String(t === this.tab), 'data-k': `tab ${t}` } });
      b.onclick = () => this.go(t);
    }
    const scroller = this.scroller = el.createDiv({ cls: 'csrs-scroll' });
    const page = scroller.createDiv({ cls: 'csrs-page' });
    // Read only, waiting for sync, a damaged file: they matter on every page.
    for (const n of eng.vaultCheck().notices) {
      const a = page.createDiv({ cls: 'csrs-alert', attr: { role: 'alert' } });
      icon(a.createSpan(), 'alert-triangle');
      a.createDiv({ text: n });
    }
    const run = this.plugin.running();
    try { this.draw(page); } catch (e) {
      console.error('Custom SRS: panel', e);
      page.createDiv({ cls: 'csrs-alert', attr: { role: 'alert' } }).createDiv({ text: `This page could not be drawn: ${(e as Error).message}. Your history is not affected.` });
    }
    if (run) this.dock(el, run);
    scroller.toggleClass('has-dock', !!run);
    if (this.sheets.length) this.drawSheet(el);
    this.opening = false;
    this.clearStatusBar();

    this.drawn = this.place;
    scroller.scrollTop = this.place.scroll;
    if (key) {
      const again = el.querySelector<HTMLElement>(`[data-k="${CSS.escape(key)}"]`);
      again?.focus({ preventScroll: true });
      if (typed && (again?.instanceOf(HTMLInputElement) || again?.instanceOf(HTMLTextAreaElement))) { again.value = typed.v; again.setSelectionRange(typed.a, typed.b); }
    } else if (was) el.focus({ preventScroll: true });
  }
  private drawn: Place | null = null;

  onResize(): void { this.clearStatusBar(); }
  /** Obsidian's status bar floats over the foot of the window, whatever its height in this theme: leave that much free. */
  private clearStatusBar(): void {
    const el = this.contentEl, bar = el.ownerDocument.querySelector('.status-bar');
    const a = el.getBoundingClientRect(), b = bar?.getBoundingClientRect();
    const over = b && b.height && b.left < a.right && b.right > a.left ? Math.max(0, Math.min(80, a.bottom - b.top)) : 0;
    el.style.setProperty('--csrs-covered', `${Math.round(over)}px`);
  }

  private draw(el: HTMLElement): void {
    const p = this.place;
    switch (p.page) {
      case 'today': return todayPage(this, el);
      case 'canvases': return canvasesPage(this, el);
      case 'subject': return subjectPage(this, el, p.key ?? '');
      case 'check': return checkPage(this, el);
      case 'vault': return vaultPage(this, el);
      case 'languages': return languagesPage(this, el);
      case 'words': return wordsPage(this, el);
      case 'sentences': return sentencesPage(this, el);
      case 'pictures': return picturesPage(this, el);
      case 'find': return findPage(this, el);
      case 'looking': return lookingPage(this, el);
      case 'known-words': return knownPage(this, el);
      case 'facts': return factsPage(this, el);
      case 'found': return foundPage(this, el);
      case 'found-in': return foundInPage(this, el, p.key ?? '');
      case 'deck': return deckPage(this, el, p.key ?? '');
      case 'left-out': return leftOutPage(this, el);
      case 'lost': return lostPage(this, el);
    }
  }

  private drawSheet(el: HTMLElement): void {
    const scrim = el.createDiv({ cls: `csrs-scrim${this.opening ? ' is-opening' : ''}` });
    scrim.onclick = () => this.closeSheet(true);
    const s = el.createDiv({ cls: `csrs-sheet${this.opening ? ' is-opening' : ''}`, attr: { role: 'dialog', 'aria-modal': 'true' } });
    const head = s.createDiv({ cls: 'csrs-sheet-head' });
    const body = this.sheetBody = s.createDiv({ cls: 'csrs-sheet-body' });
    const foot = s.createDiv({ cls: 'csrs-sheet-foot' });
    /** The head: a quiet button on the left, the title, and what closes the sheet on the right. */
    const top = (title: string, left: { label: string; act: () => void } | null, done: { label: string; act: () => void }) => {
      s.setAttr('aria-label', title);
      const l = head.createDiv();
      if (left) { const b = l.createEl('button', { text: left.label, attr: { 'data-k': 'sheet left' } }); b.onclick = left.act; }
      head.createEl('h2', { text: title });
      const r = head.createDiv();
      const b = r.createEl('button', { cls: 'is-done', text: done.label, attr: { 'data-k': 'sheet done' } });
      b.onclick = done.act;
    };
    const parts = { top, body, foot };
    switch (this.sheets[this.sheets.length - 1]) {
      case 'scope': scopeSheet(this, parts); break;
      case 'tag': tagSheet(this, parts); break;
      case 'plan': planSheet(this, parts); break;
      case 'drill': drillSheet(this, parts); break;
      case 'language': languageSheet(this, parts); break;
      case 'set': setSheet(this, parts); break;
      case 'begin': beginSheet(this, parts); break;
      case 'facts': factsSheet(this, parts); break;
    }
    if (!foot.childElementCount) foot.remove();
    body.scrollTop = this.sheetScroll;
    if (this.opening) { s.tabIndex = -1; s.focus({ preventScroll: true }); }
  }

  /** The bar of a running session: what, how far, End, Go back. It stands on every page in place of the accent button. */
  private dock(el: HTMLElement, run: NonNullable<ReturnType<CanvasSrsPlugin['running']>>): void {
    const d = el.createDiv({ cls: 'csrs-dock', attr: { role: 'region', 'aria-label': 'Session' } });
    const text = d.createDiv({ cls: 'csrs-dock-text' });
    text.createDiv({ cls: 'csrs-dock-title', text: run.title });
    text.createDiv({ cls: 'csrs-dock-sub', text: run.detail });
    const end = d.createEl('button', { cls: 'csrs-second', text: 'End', attr: { 'data-k': 'dock end', title: 'What you have rated is kept' } });
    end.onclick = run.end;
    const go = d.createEl('button', { cls: 'mod-cta', text: 'Go back', attr: { 'data-k': 'dock go' } });
    go.onclick = run.focus;
    meter(d, run.part, run.detail).parentElement!.addClass('csrs-dock-meter');
  }

  // ---- what pages share ---------------------------------------------------------------------------

  /** On a phone what a page offers is in Obsidian's own menu at the top: one such button on the screen. */
  onPaneMenu(menu: Menu, source: string): void {
    if (Platform.isPhone && source === 'more-options' && this.offers) { this.offers(menu); menu.addSeparator(); }
    super.onPaneMenu(menu, source);
  }
  private offers: ((m: Menu) => void) | null = null;

  /** The page's head: a named way back, the title (which is the filter when it opens a sheet), and its two buttons. */
  head(el: HTMLElement, o: { title: string; sub?: string; back?: string; sheet?: Sheet; browse?: { tab: 'canvases' | 'words' | 'sentences' | 'facts'; query?: string }; more?: (m: Menu) => void }): void {
    const h = el.createDiv({ cls: 'csrs-head-block' });
    if (o.back) {
      const b = h.createDiv({ cls: 'csrs-back' });
      icon(b.createSpan(), 'chevron-left');
      b.createSpan({ text: o.back });
      pressable(b, 'back', () => this.back());
    }
    const line = h.createDiv({ cls: 'csrs-head-line' });
    const t = line.createDiv({ cls: 'csrs-title' });
    t.createEl('h1', { text: o.title });
    if (o.sheet) {
      const sheet = o.sheet;
      icon(t.createSpan({ cls: 'csrs-title-chev' }), 'chevron-down');
      pressable(t, 'title', () => this.openSheet(sheet));
      t.setAttr('aria-haspopup', 'dialog');
    }
    const inMenu = Platform.isPhone && o.browse && o.more ? o.browse : null; // one button in the head of a small page
    if (o.browse && !inMenu) {
      const { tab, query } = o.browse;
      const b = line.createDiv({ cls: 'csrs-browse', attr: { 'aria-label': 'Browse in the main window' } });
      b.createSpan({ cls: 'csrs-browse-word', text: 'Browse' });
      icon(b.createSpan(), 'arrow-up-right');
      pressable(b, 'browse', () => void this.plugin.openBrowser(tab, query ?? ''));
    }
    if (o.more && Platform.isPhone) {
      const more = o.more;
      this.offers = (m) => { more(m); if (inMenu) m.addItem((i) => i.setTitle('Browse').setIcon('arrow-up-right').onClick(() => void this.plugin.openBrowser(inMenu.tab, inMenu.query ?? ''))); };
    } else if (o.more) {
      const more = o.more;
      const b = line.createEl('button', { cls: 'csrs-icon-btn', attr: { 'aria-label': 'More', 'data-k': 'more' } });
      icon(b, 'more-horizontal');
      b.onclick = () => { const m = new Menu(); more(m); const r = b.getBoundingClientRect(); m.showAtPosition({ x: r.left, y: r.bottom + 4 }); };
    }
    if (o.sub) h.createDiv({ cls: 'csrs-head-sub', text: o.sub });
  }

  /** Undo of the last canvas rating, while it is today's. */
  undoItem(m: Menu): void {
    const eng = this.plugin.engine!;
    const last = eng.lastReview();
    if (!last || last.at.slice(0, 10) !== eng.today()) return;
    m.addItem((i) => i.setTitle(`Undo ${RATING_LABEL[last.rating] ?? last.rating} on ${last.path ? name(last.path) : 'a canvas'}`).setIcon('undo-2').onClick(() => {
      if (this.plugin.session?.made(eng.lastReview()?.event)) { this.plugin.session.undo(); return; }
      this.plugin.run(async () => { const u = await eng.undoLastReview(); if (u) this.plugin.notice(`Undone: rating of ${u.path ? name(u.path) : 'a canvas'}`); });
    }));
  }

  openPath(path: string): void { void this.app.workspace.openLinkText(path, '', 'tab'); }
}
