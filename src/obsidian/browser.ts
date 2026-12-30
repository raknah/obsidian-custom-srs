/**
 * The browser: one view with four sub-windows, Canvases,
 * Vocabulary, Sentences and Facts. Search (browse-query.ts), sort, select many, act on all of them at once.
 *
 * Writes only through what already exists: canvas marks are log events (curriculum, tags, note, hide), never the
 * canvas; vocabulary marks go into the note's frontmatter (tags, kind) through Obsidian. Nothing is deleted.
 */
import { ItemView, Notice, TFile, setIcon, type WorkspaceLeaf } from 'obsidian';
import type CanvasSrsPlugin from './main.ts';
import type { BrowseCanvas, Engine } from '../core/engine.ts';
import type { BrowseSentence, BrowseWord } from '../core/language.ts';
import type { NoteCard } from '../core/notecards.ts';
import { oneLine, type FactRecord, type Standing } from '../core/facts.ts';
import type { CardSchedule } from '../core/language.ts';
import { matches, parseQuery, QUERY_HELP, type Searchable } from '../core/browse-query.ts';
import { tagList } from '../core/meta.ts';
import { FLAGS } from '../core/replay.ts';
import { AddLanguageModal } from './vocab-modals.ts';
import { studied } from '../core/vocab.ts';

/** The filters of a sub-window as separate words, to press instead of type. A word ending in a colon waits for its value. */
const tokens = (help: string): string[] => help.split(/[\s·]+/).filter((t) => t && !/^[-(]/.test(t));

export const BROWSER_VIEW = 'csrs-browser';
/** The fields you type in. */
const TYPED = ['csrs-b-note', 'csrs-b-tag', 'csrs-b-search'];

type Tab = 'canvases' | 'words' | 'sentences' | 'facts';
interface FactRow { c: NoteCard; s: { is: Standing; fact: FactRecord | null; schedule: CardSchedule | null }; flag: string | null }
const STANDING: Record<Standing, string> = { found: 'not added', aside: 'left out', new: 'New', learning: 'Learning', due: 'Due', later: 'waiting' };
const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: 'canvases', label: 'Canvases', icon: 'layout-dashboard' },
  { id: 'words', label: 'Vocabulary', icon: 'languages' },
  { id: 'sentences', label: 'Sentences', icon: 'quote' },
  { id: 'facts', label: 'Facts', icon: 'file-text' },
];

interface Col<R> { key: string; label: string; get: (r: R) => string; sort?: (r: R) => string | number; optional?: boolean; cls?: string }
export interface Row<R> { id: string; r: R; s: Searchable }

const STATE_LABEL: Record<string, string> = { draft: 'unread', reviewed: 'learned', queued: 'in review', changed: 'changed', excluded: 'hidden' };
const RATING_SHORT: Record<string, string> = { again: 'Again', hard: 'Hard', good: 'Good', easy: 'Easy', fail: 'Fail', pass: 'Pass' };
const MAX_ROWS = 400;

/** Canvas rows with their search fields: shared by the browser and the drill. */
export function canvasSearchRows(eng: Engine): Row<BrowseCanvas>[] {
  const today = eng.today();
  return eng.browseCanvases().map((r) => {
    // SPEC 16 words: unread (no sign-off yet), signed (signed off), then the card states new, learning, due.
    const is: string[] = [r.state === 'draft' ? 'unread' : 'signed'];
    if (r.card === 'new') is.push('new');
    if (r.card === 'learning' || r.card === 'relearning') is.push('learning');
    if (r.card === 'review' && r.due && r.due <= today) is.push('due');
    if (r.card) is.push('queued');
    if (r.missedLast) is.push('missed');
    if (r.hidden) is.push('hidden');
    if (r.changedSince) is.push('changed');
    if (r.curriculum) is.push(r.curriculum);
    if (r.signedOff?.slice(0, 10) === today) is.push('today');
    return {
      id: r.path, r,
      s: { text: `${r.name} ${r.path} ${r.tags.join(' ')} ${r.note ?? ''}`, fields: { is, tag: r.tags, curriculum: r.curricula, subject: r.subjects.flatMap((x) => [x, eng.subjectLabel(x)]), group: r.groups, path: [r.path], state: [STATE_LABEL[r.state] ?? r.state],
        flag: r.flag ? [r.flag, 'any'] : ['none'], lapses: [String(r.lapses)], reviews: [String(r.reviews)] } },
    };
  });
}

export class BrowserView extends ItemView {
  private plugin: CanvasSrsPlugin;
  private tab: Tab = 'canvases';
  private query: Record<Tab, string> = { canvases: '', words: '', sentences: '', facts: '' };
  private sortBy: Record<Tab, { key: string; dir: 1 | -1 }> = {
    canvases: { key: 'path', dir: 1 }, words: { key: 'english', dir: 1 }, sentences: { key: 'saved', dir: -1 }, facts: { key: 'path', dir: 1 },
  };
  private selected: Record<Tab, Set<string>> = { canvases: new Set(), words: new Set(), sentences: new Set(), facts: new Set() };
  private focus: Record<Tab, string | null> = { canvases: null, words: null, sentences: null, facts: null };
  private anchor: string | null = null;
  private showAll = false;
  private busy = false;
  /** Rows as filtered and sorted at the last draw, for shift-click ranges and select all. */
  private visible: string[] = [];
  /**
   * Repaints what a change of selection or focus touches (row ticks, the header box, the bulk bar, the detail pane)
   * without rebuilding the table. Rebuilding it on every click sent the scroll back to the top, so after about 20 rows
   * the next Shift- or Cmd-click hit another row.
   */
  private repaint: (() => void) | null = null;

  /** After a change of selection or focus: repaint in place when the table is drawn, otherwise draw it. */
  private selectionChanged(): void { if (this.repaint) this.repaint(); else this.draw(); }

  constructor(leaf: WorkspaceLeaf, plugin: CanvasSrsPlugin) { super(leaf); this.plugin = plugin; }
  getViewType(): string { return BROWSER_VIEW; }
  getDisplayText(): string { return 'SRS browser'; }
  getIcon(): string { return 'table'; }

  getState(): Record<string, unknown> { return { tab: this.tab }; }
  async setState(state: unknown, result: Parameters<ItemView['setState']>[1]): Promise<void> {
    const t = (state as { tab?: string } | null)?.tab;
    // The saved tab arrives late when the view was loaded to show something else: what was asked for wins.
    if (!this.asked && TABS.some((x) => x.id === t)) this.tab = t as Tab;
    await super.setState(state, result);
    this.draw();
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass('csrs-browser');
    this.contentEl.tabIndex = 0;
    this.registerDomEvent(this.contentEl, 'keydown', (e) => this.onKey(e));
    this.draw();
  }

  /** The plugin calls this after every change it makes. Keeps the tab, search, selection, scroll, and the field you are
   *  typing in with its text and cursor. */
  refreshData(): void {
    const el = this.contentEl, at = el.ownerDocument.activeElement as HTMLInputElement | null;
    const cls = at && el.contains(at) ? TYPED.find((c) => at.hasClass(c)) : undefined;
    const nth = cls ? [...el.querySelectorAll(`.${cls}`)].indexOf(at!) : -1;
    const from = at?.selectionStart ?? null, to = at?.selectionEnd ?? null;
    this.redrawing = true; // taking the field off the page is not leaving it
    try { this.draw(); } finally { this.redrawing = false; }
    const now = cls ? el.querySelectorAll<HTMLInputElement>(`.${cls}`)[nth] : null;
    if (!now) return;
    now.focus({ preventScroll: true });
    if (from !== null) now.setSelectionRange(from, to);
  }

  /** Typed and not used yet: the note, by canvas, and the fields of the bar for many rows. Every drawing starts from these. */
  private redrawing = false;
  private noteDraft: { path: string; text: string } | null = null;
  private typed = { tag: '', curriculum: '', fresh: '' };

  private asked = false;
  show(tab: Tab, query = ''): void { this.asked = true; this.tab = tab; this.query[tab] = query; this.showAll = false; this.draw(); }

  // ---- rows ---------------------------------------------------------------------------------------

  private today(): string { return this.plugin.engine?.today() ?? new Date().toISOString().slice(0, 10); }

  private canvasRows(): Row<BrowseCanvas>[] {
    const eng = this.plugin.engine;
    return eng ? canvasSearchRows(eng) : [];
  }

  private wordData: { words: BrowseWord[]; sentences: BrowseSentence[] } | null = null;
  private lang() {
    if (!this.plugin.languages) return { words: [], sentences: [] };
    return (this.wordData = this.plugin.languages.browse());
  }

  private wordRows(): Row<BrowseWord>[] {
    const today = this.today();
    return this.lang().words.map((w) => {
      const f = this.app.vault.getAbstractFileByPath(w.path);
      const fm = f instanceof TFile ? this.app.metadataCache.getFileCache(f)?.frontmatter : null;
      const tags = tagList(fm?.tags);
      const is: string[] = [];
      if (w.langs.some((l) => l.met)) is.push('met'); else is.push('new');
      if (w.langs.some((l) => l.cards.some((c) => c.due <= today))) is.push('due');
      if (!w.pictures) is.push('nopicture');
      if (!w.langs.some((l) => l.audio)) is.push('noaudio');
      if (w.memory) is.push('memory');
      if (w.isFunction) is.push('function');
      if (w.langs.some((l) => l.basic)) is.push('basic');
      if (w.langs.some((l) => l.missing.length)) is.push('incomplete');
      const flags = [...new Set(w.langs.flatMap((l) => l.cards.map((c) => this.plugin.languages?.flagOf(c.card) ?? null)).filter((f): f is string => !!f))];
      return { id: w.path, r: w, s: { text: `${w.english} ${Object.values(w.headwords).join(' ')} ${w.path}`, fields: { is, lang: w.langs.map((l) => l.code), lapses: [String(Math.max(0, ...w.langs.flatMap((l) => l.cards.map((c) => c.lapses))))], kind: [w.pos ?? ''], tag: tags, flag: flags.length ? [...flags, 'any'] : ['none'] } } };
    });
  }

  private sentenceRows(): Row<BrowseSentence>[] {
    const today = this.today();
    return (this.wordData ?? this.lang()).sentences.map((x) => ({
      id: x.card, r: x,
      s: { text: x.text, fields: { is: [x.due <= today ? 'due' : '', x.reviews ? '' : 'new'].filter(Boolean), lang: [x.lang], source: [x.source],
        flag: ((f) => (f ? [f, 'any'] : ['none']))(this.plugin.languages?.flagOf(x.card) ?? null) } },
    }));
  }

  /** One row for each card, wherever and however often it stands. */
  private factRows(): Row<FactRow>[] {
    const fc = this.plugin.facts;
    if (!fc?.ready) return [];
    return [...fc.cards().byId.values()].map((c) => {
      const s = fc.standingOf(c), flag = s.fact ? fc.flagOf(s.fact.id) : null, reviews = s.schedule?.reviews ?? 0, lapses = s.schedule?.lapses ?? 0;
      const is = [s.is, ...(s.fact?.aside ? [s.fact.aside.reason] : [])];
      return { id: c.id, r: { c, s, flag }, s: { text: `${c.front} ${c.back} ${c.path}`, fields: { is, template: [c.template], tag: c.tags, flag: flag ? [flag, 'any'] : ['none'], reviews: [String(reviews)], lapses: [String(lapses)] } } };
    });
  }

  // ---- columns ------------------------------------------------------------------------------------

  private canvasCols(): Col<BrowseCanvas>[] {
    const eng = this.plugin.engine;
    const label = (id: string) => eng?.curriculumLabel(id) ?? id;
    return [
      { key: 'name', label: 'Canvas', get: (r) => r.name, cls: 'is-main' },
      { key: 'flag', label: 'Flag', get: (r) => (r.flag ? this.plugin.flagName(r.flag) : ''), sort: (r) => (r.flag ? String(FLAGS.indexOf(r.flag)) : '9'), optional: true },
      { key: 'subject', label: 'Subject', get: (r) => r.subjects.map((x) => eng?.subjectLabel(x) ?? x).join(', '), optional: true },
      { key: 'state', label: 'State', get: (r) => (r.hidden ? `hidden (${r.hidden})` : STATE_LABEL[r.state] ?? r.state) },
      { key: 'curriculum', label: 'Curricula', get: (r) => r.curricula.map(label).join(', '), optional: true },
      { key: 'due', label: 'Due', get: (r) => r.due ?? '', sort: (r) => r.due ?? '9999' },
      { key: 'reviews', label: 'Reviews', get: (r) => (r.reviews ? String(r.reviews) : ''), sort: (r) => r.reviews, optional: true, cls: 'is-num' },
      { key: 'lapses', label: 'Lapses', get: (r) => (r.lapses ? String(r.lapses) : ''), sort: (r) => r.lapses, optional: true, cls: 'is-num' },
      { key: 'last', label: 'Last', get: (r) => (r.lastRating ? RATING_SHORT[r.lastRating] ?? r.lastRating : ''), optional: true },
      { key: 'tags', label: 'Tags', get: (r) => r.tags.map((t) => `#${t}`).join(' '), optional: true },
      { key: 'path', label: 'Folder', get: (r) => r.path.split('/').slice(0, -1).join('/'), sort: (r) => r.path, optional: true, cls: 'is-faint' },
    ];
  }

  private wordCols(): Col<BrowseWord>[] {
    const langs = studied(this.plugin.vocabSettings());
    const nextDue = (w: BrowseWord) => w.langs.flatMap((l) => l.cards.map((c) => c.due)).sort()[0] ?? '';
    return [
      { key: 'english', label: 'Word', get: (w) => w.english || w.path.split('/').pop()!, cls: 'is-main' },
      ...langs.map(({ code, name }) => ({ key: `h-${code}`, label: name, get: (w: BrowseWord) => w.headwords[code] ?? '', cls: 'is-target' })),
      { key: 'kind', label: 'Kind', get: (w) => w.pos ?? '', optional: true },
      { key: 'media', label: 'Pictures', get: (w) => (w.pictures ? String(w.pictures) : ''), sort: (w) => w.pictures, optional: true, cls: 'is-num' },
      { key: 'audio', label: 'Recordings', get: (w) => String(w.langs.reduce((a, l) => a + l.audio, 0) || ''), sort: (w) => w.langs.reduce((a, l) => a + l.audio, 0), optional: true, cls: 'is-num' },
      { key: 'met', label: 'Met', get: (w) => w.langs.map((l) => l.met).filter(Boolean).sort()[0] ?? '', optional: true },
      { key: 'due', label: 'Due', get: nextDue, sort: (w) => nextDue(w) || '9999' },
      { key: 'reviews', label: 'Reviews', get: (w) => String(w.langs.reduce((a, l) => a + l.cards.reduce((b, c) => b + c.reviews, 0), 0) || ''), sort: (w) => w.langs.reduce((a, l) => a + l.cards.reduce((b, c) => b + c.reviews, 0), 0), optional: true, cls: 'is-num' },
    ];
  }

  private sentenceCols(): Col<BrowseSentence>[] {
    return [
      { key: 'text', label: 'Sentence', get: (x) => x.text, cls: 'is-main is-target' },
      { key: 'lang', label: 'Lang', get: (x) => x.lang },
      { key: 'flag', label: 'Flag', get: (x) => ((f) => (f ? this.plugin.flagName(f) : ''))(this.plugin.languages?.flagOf(x.card) ?? null), optional: true },
      { key: 'source', label: 'Source', get: (x) => x.source, optional: true },
      { key: 'saved', label: 'Saved', get: (x) => x.saved, optional: true },
      { key: 'due', label: 'Due', get: (x) => x.due },
      { key: 'reviews', label: 'Reviews', get: (x) => (x.reviews ? String(x.reviews) : ''), sort: (x) => x.reviews, optional: true, cls: 'is-num' },
    ];
  }

  private factCols(): Col<FactRow>[] {
    return [
      { key: 'front', label: 'Question', get: ({ c }) => oneLine(c.front).slice(0, 160), cls: 'is-main' },
      { key: 'back', label: 'Answer', get: ({ c }) => oneLine(c.back).slice(0, 120), optional: true },
      { key: 'state', label: 'State', get: ({ s }) => STANDING[s.is] },
      { key: 'due', label: 'Due', get: ({ s }) => (s.schedule && s.is !== 'new' ? s.schedule.due : ''), sort: ({ s }) => (s.schedule && s.is !== 'new' ? s.schedule.due : '9999') },
      { key: 'flag', label: 'Flag', get: ({ flag }) => (flag ? this.plugin.flagName(flag) : ''), optional: true },
      { key: 'reviews', label: 'Reviews', get: ({ s }) => String(s.schedule?.reviews || ''), sort: ({ s }) => s.schedule?.reviews ?? 0, optional: true, cls: 'is-num' },
      { key: 'lapses', label: 'Lapses', get: ({ s }) => String(s.schedule?.lapses || ''), sort: ({ s }) => s.schedule?.lapses ?? 0, optional: true, cls: 'is-num' },
      { key: 'path', label: 'Note', get: ({ c }) => c.path.split('/').pop()!.replace(/\.md$/, ''), sort: ({ c }) => `${c.path}#${String(c.line).padStart(6, '0')}` },
      { key: 'tags', label: 'Tags', get: ({ c }) => c.tags.map((t) => `#${t}`).join(' '), optional: true },
    ];
  }

  // ---- drawing ------------------------------------------------------------------------------------

  draw(): void {
    // Whatever rebuilds the view keeps the table's scroll when the tab is the same (only a new tab, search or sort starts at the top).
    const keep = this.contentEl.querySelector('.csrs-b-table')?.scrollTop ?? 0;
    const tabBefore = this.drawnTab;
    this.repaint = null;
    this.drawInner();
    this.drawnTab = this.tab;
    const t = this.contentEl.querySelector('.csrs-b-table');
    if (t && tabBefore === this.tab && this.keepScroll) t.scrollTop = keep;
    this.keepScroll = true;
  }

  private drawnTab: Tab | null = null;
  /** Cleared by a new search or sort, so the list starts at its top. */
  private keepScroll = true;

  private drawInner(): void {
    const el = this.contentEl;
    el.empty();
    if (!this.plugin.engine) { el.createDiv({ cls: 'csrs-v-empty', text: 'Custom SRS is starting…' }); return; }
    const shell = el.createDiv({ cls: 'csrs-b-shell' });
    const rail = shell.createDiv({ cls: 'csrs-b-rail' });
    const counts: Record<Tab, number | null> = {
      canvases: this.plugin.engine.browseCanvases().length,
      words: this.plugin.languages ? this.lang().words.length : 0,
      sentences: this.wordData?.sentences.length ?? 0,
      facts: this.plugin.facts?.ready ? this.plugin.facts.cards().byId.size : null,
    };
    for (const t of TABS) {
      const b = rail.createEl('button', { cls: `csrs-b-tab${t.id === this.tab ? ' is-active' : ''}` });
      setIcon(b.createSpan({ cls: 'csrs-b-tab-icon' }), t.icon);
      b.createSpan({ cls: 'csrs-b-tab-label', text: t.label });
      if (counts[t.id] !== null) b.createSpan({ cls: 'csrs-b-tab-count', text: counts[t.id]!.toLocaleString('en') });
      b.onclick = () => { this.tab = t.id; this.showAll = false; this.anchor = null; this.app.workspace.requestSaveLayout(); this.draw(); };
    }
    const main = shell.createDiv({ cls: 'csrs-b-main' });
    if (this.tab === 'canvases') this.drawTab(main, this.canvasRows(), this.canvasCols(), (d, r) => this.canvasDetail(d, r), (bar, rows) => this.canvasBulk(bar, rows));
    else if (this.tab === 'words') this.drawTab(main, this.wordRows(), this.wordCols(), (d, r) => this.wordDetail(d, r), (bar, rows) => this.wordBulk(bar, rows));
    else if (this.tab === 'sentences') this.drawTab(main, this.sentenceRows(), this.sentenceCols(), (d, r) => this.sentenceDetail(d, r), null);
    else this.drawTab(main, this.factRows(), this.factCols(), (d, r) => this.factDetail(d, r), (bar, rows) => this.factActs(bar, rows.map((x) => x.r)));
  }

  private drawTab<R>(main: HTMLElement, rows: Row<R>[], cols: Col<R>[], detail: (el: HTMLElement, r: R) => void, bulk: ((bar: HTMLElement, rows: Row<R>[]) => void) | null): void {
    const tab = this.tab;
    const sel = this.selected[tab];
    // Search
    const top = main.createDiv({ cls: 'csrs-b-top' });
    const input = top.createEl('input', { type: 'search', cls: 'csrs-b-search', attr: { placeholder: 'Search', spellcheck: 'false' } });
    input.value = this.query[tab];
    let timer = 0;
    input.oninput = () => { this.query[tab] = input.value; window.clearTimeout(timer); timer = window.setTimeout(() => { if (this.tab !== tab) return; this.showAll = false; this.keepScroll = false; this.draw(); this.focusSearch(); }, 180); };
    input.onkeydown = (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); this.moveFocus(1); this.contentEl.focus(); } };
    if (tab === 'facts') top.createEl('button', { cls: 'csrs-b-ghost', text: 'Read again' }).onclick = () => this.plugin.facts?.readAgainSoon();
    const now = this.query[tab].split(/\s+/);
    const help = main.createDiv({ cls: 'csrs-b-help', attr: { title: 'Put - in front of a filter to leave those out' } });
    for (const t of tokens(QUERY_HELP[tab])) {
      const on = now.includes(t);
      const b = help.createEl('button', { cls: `csrs-b-token${on ? ' is-on' : ''}`, text: t, attr: { 'aria-pressed': String(on) } });
      b.onclick = () => {
        this.query[tab] = (on ? now.filter((x) => x !== t) : [...now, t]).filter(Boolean).join(' ');
        this.showAll = false; this.keepScroll = false;
        this.draw();
        if (t.endsWith(':')) this.focusSearch();
      };
    }

    // Filter and sort
    const terms = parseQuery(this.query[tab]);
    const found = rows.filter((x) => matches(x.s, terms));
    const sb = this.sortBy[tab];
    const col = cols.find((c) => c.key === sb.key) ?? cols[0];
    const key = (x: Row<R>) => (col.sort ? col.sort(x.r) : col.get(x.r).toLowerCase());
    found.sort((a, b) => { const ka = key(a), kb = key(b); return (ka < kb ? -1 : ka > kb ? 1 : a.id < b.id ? -1 : 1) * sb.dir; });
    this.visible = found.map((x) => x.id);
    for (const id of [...sel]) if (!rows.some((x) => x.id === id)) sel.delete(id); // gone from the vault

    // The count line: one line, the same height with or without a selection, so the rows below never move.
    const bar = main.createDiv({ cls: 'csrs-b-bulk' });
    let acts: HTMLElement | null = null; // the actions, in a bar pinned to the bottom of the table (made below)
    const drawBar = () => {
      bar.empty();
      bar.toggleClass('is-on', sel.size > 0);
      acts?.empty();
      acts?.toggleClass('is-on', sel.size > 0 && !!bulk);
      const chosen = found.filter((x) => sel.has(x.id));
      const count = bar.createSpan({ cls: 'csrs-b-count', text: sel.size ? `${sel.size} selected${chosen.length < sel.size ? ` (${sel.size - chosen.length} hidden by the search)` : ''}` : `${found.length} of ${rows.length}` });
      count.title = 'Click a row to select it, Cmd-click to add or remove, Shift-click for a range, Cmd-A for all shown.';
      if (sel.size) {
        bar.createEl('button', { cls: 'csrs-b-ghost', text: 'Clear' }).onclick = () => { sel.clear(); this.selectionChanged(); };
        if (bulk && acts) bulk(acts, rows.filter((x) => sel.has(x.id)));
      } else if (found.length && bulk) bar.createEl('button', { cls: 'csrs-b-ghost', text: `Select all ${found.length}` }).onclick = () => { found.forEach((x) => sel.add(x.id)); this.selectionChanged(); };
    };

    // Table and detail
    const body = main.createDiv({ cls: 'csrs-b-body' });
    const wrap = body.createDiv({ cls: 'csrs-b-table' });
    const table = wrap.createEl('table');
    const thead = table.createEl('thead').createEl('tr');
    const all = thead.createEl('th', { cls: 'is-check' }).createEl('input', { type: 'checkbox' });
    all.checked = found.length > 0 && found.every((x) => sel.has(x.id));
    all.indeterminate = !all.checked && found.some((x) => sel.has(x.id));
    all.onchange = () => { if (all.checked) found.forEach((x) => sel.add(x.id)); else found.forEach((x) => sel.delete(x.id)); this.selectionChanged(); };
    for (const c of cols) {
      const th = thead.createEl('th', { cls: `${c.optional ? 'is-optional ' : ''}${c.cls ?? ''}`, text: c.label });
      if (c.key === sb.key) setIcon(th.createSpan({ cls: 'csrs-b-sort' }), sb.dir === 1 ? 'chevron-up' : 'chevron-down');
      th.onclick = () => { this.sortBy[tab] = { key: c.key, dir: sb.key === c.key ? (-sb.dir as 1 | -1) : 1 }; this.keepScroll = false; this.draw(); };
    }
    const tbody = table.createEl('tbody');
    const shown = this.showAll ? found : found.slice(0, MAX_ROWS);
    const rowEls = new Map<string, { tr: HTMLElement; cb: HTMLInputElement }>();
    for (const x of shown) {
      const tr = tbody.createEl('tr', { attr: { 'data-id': x.id } });
      const cb = tr.createEl('td', { cls: 'is-check' }).createEl('input', { type: 'checkbox' });
      rowEls.set(x.id, { tr, cb });
      // The box toggles one row and keeps the rest, as Cmd-click does; Shift on the box selects a range.
      cb.onclick = (e) => { e.stopPropagation(); this.clickRow(x.id, e, true); };
      for (const c of cols) tr.createEl('td', { cls: `${c.optional ? 'is-optional ' : ''}${c.cls ?? ''}`, text: c.get(x.r) });
      tr.onclick = (e) => this.clickRow(x.id, e);
      tr.onmousedown = (e) => { if (e.shiftKey) e.preventDefault(); }; // no text selection across the rows
      tr.ondblclick = () => this.openRow(x.id);
    }
    if (!found.length) wrap.createDiv({ cls: 'csrs-b-empty', text: tab === 'facts' && !this.plugin.facts?.ready ? 'Reading your notes…' : rows.length ? 'Nothing matches.' : 'Nothing here yet.' });
    if (shown.length < found.length) wrap.createEl('button', { cls: 'csrs-b-ghost csrs-b-more', text: `Show all ${found.length}` }).onclick = () => { this.showAll = true; this.draw(); };
    // Pinned to the bottom of the scrolling table: when it appears or wraps onto more lines it covers the last
    // rows instead of pushing every row down under the pointer.
    acts = wrap.createDiv({ cls: 'csrs-b-acts' });

    const det = body.createDiv({ cls: 'csrs-b-detail' });
    let detailOf: string | null | undefined;
    const drawDetail = () => {
      if (detailOf === this.focus[tab]) return;
      detailOf = this.focus[tab];
      det.empty();
      const f = rows.find((x) => x.id === detailOf);
      if (f) detail(det, f.r);
      else det.createDiv({ cls: 'csrs-b-faint', text: 'Select a row to see everything the plugin knows about it.' });
      det.toggleClass('is-empty', !det.querySelector('.csrs-b-title'));
    };
    this.repaint = () => {
      for (const [id, { tr, cb }] of rowEls) {
        tr.toggleClass('is-selected', sel.has(id));
        tr.toggleClass('is-focus', this.focus[tab] === id);
        cb.checked = sel.has(id);
      }
      all.checked = found.length > 0 && found.every((x) => sel.has(x.id));
      all.indeterminate = !all.checked && found.some((x) => sel.has(x.id));
      drawBar();
      drawDetail();
    };
    this.repaint();
  }

  private focusSearch(): void {
    const i = this.contentEl.querySelector<HTMLInputElement>('.csrs-b-search');
    if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
  }

  /** A click on a row (or on its box, `box`: a plain click there toggles, as Cmd-click does). */
  private clickRow(id: string, e: MouseEvent, box = false): void {
    const sel = this.selected[this.tab];
    if (e.shiftKey && this.anchor && this.visible.includes(this.anchor)) {
      // Shift adds the range from the last row clicked to this one; with Cmd held too, nothing else changes either.
      const [a, b] = [this.visible.indexOf(this.anchor), this.visible.indexOf(id)].sort((x, y) => x - y);
      for (const x of this.visible.slice(a, b + 1)) sel.add(x);
    } else if (box || e.metaKey || e.ctrlKey) {
      if (sel.has(id)) sel.delete(id); else sel.add(id);
      this.anchor = id;
    } else {
      sel.clear(); sel.add(id); this.anchor = id;
    }
    this.focus[this.tab] = id;
    this.selectionChanged();
    this.contentEl.focus({ preventScroll: true });
  }

  private moveFocus(d: number): void {
    if (!this.visible.length) return;
    const i = this.focus[this.tab] ? this.visible.indexOf(this.focus[this.tab]!) : -1;
    const id = this.visible[Math.max(0, Math.min(this.visible.length - 1, i + d))];
    this.focus[this.tab] = id;
    this.selected[this.tab].clear(); this.selected[this.tab].add(id); this.anchor = id;
    this.selectionChanged();
    this.contentEl.querySelector(`tr[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' });
    this.contentEl.focus({ preventScroll: true });
  }

  private onKey(e: KeyboardEvent): void {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
    if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); this.moveFocus(1); }
    else if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); this.moveFocus(-1); }
    else if (e.key === 'Enter' && this.focus[this.tab]) { e.preventDefault(); this.openRow(this.focus[this.tab]!); }
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); this.visible.forEach((x) => this.selected[this.tab].add(x)); this.selectionChanged(); }
    else if (e.key === '/' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f')) { e.preventDefault(); this.focusSearch(); }
    else if (e.key === 'Escape' && this.selected[this.tab].size) { e.preventDefault(); this.selected[this.tab].clear(); this.selectionChanged(); }
  }

  private openRow(id: string): void {
    if (this.tab === 'facts') { const c = this.plugin.facts?.cards().byId.get(id); if (c) void this.plugin.openNoteAt(c.path, c.line); return; }
    if (this.tab === 'sentences') {
      const x = this.wordData?.sentences.find((s) => s.card === id);
      if (x?.source === 'course') return; // it stands in no note
      const s = this.plugin.vocabSettings(), l = [...s.languages, s.base].find((y) => y.code === x?.lang), at = l && this.plugin.languages?.sentencePath(l);
      if (at) void this.plugin.openNoteAt(at, 1);
      return;
    }
    const f = this.app.vault.getAbstractFileByPath(id);
    if (f instanceof TFile) void this.app.workspace.getLeaf('tab').openFile(f);
  }

  // ---- details --------------------------------------------------------------------------------------

  private fields(el: HTMLElement, pairs: [string, string | HTMLElement | null | undefined][]): void {
    const dl = el.createEl('dl', { cls: 'csrs-b-fields' });
    for (const [k, v] of pairs) {
      if (v === null || v === undefined || v === '') continue;
      dl.createEl('dt', { text: k });
      const dd = dl.createEl('dd');
      if (typeof v === 'string') dd.setText(v); else dd.appendChild(v);
    }
  }

  private canvasDetail(el: HTMLElement, r: BrowseCanvas): void {
    const eng = this.plugin.engine!;
    el.createDiv({ cls: 'csrs-b-title', text: r.name });
    el.createDiv({ cls: 'csrs-b-faint', text: r.path });
    const acts = el.createDiv({ cls: 'csrs-b-actions' });
    acts.createEl('button', { text: 'Open' }).onclick = () => this.openRow(r.path);
    if (r.cid && (r.state === 'queued' || r.state === 'changed')) acts.createEl('button', { text: 'Review now' }).onclick = () => void this.plugin.startSession([r.cid!], r.name);
    if (r.cid && r.signedOff) acts.createEl('button', { text: 'Drill' }).onclick = () => this.plugin.startDrill([r.cid!], r.name, `"${r.name}"`);
    const day = (s: string | null) => s?.slice(0, 10) ?? null;
    const other = (r.curricula.length && r.curriculum === 'other') ? ' (not studied now)' : r.curriculum === 'unlabelled' ? '' : '';
    this.fields(el, [
      ['State', `${STATE_LABEL[r.state] ?? r.state}${r.hidden ? `, hidden by ${r.hidden === 'button' ? 'Hide' : r.hidden}` : ''}${r.changedSince ? ', changed since last review' : ''}`],
      [r.subjects.length === 1 ? 'Subject' : 'Subjects', r.subjects.map((x) => eng.subjectLabel(x)).join(', ')],
      ['Groups', r.groups.join(', ') || 'none'],
      ['Curricula', r.curricula.length ? r.curricula.map((c) => eng.curriculumLabel(c)).join(', ') + other : 'none (counts as current)'],
      ['First pass', r.signedOff ? `${day(r.signedOff)}${r.signoffSource && r.signoffSource !== 'button' ? ` (${r.signoffSource})` : ''}` : 'not yet'],
      ['In review since', r.queuedAt ? `${day(r.queuedAt)}${r.queueGroup ? `, with ${r.queueGroup.replace(/^subject:(.+)$/, (_m, x: string) => eng.subjectLabel(x))}` : ''}` : r.signedOff ? 'waiting for its group' : null],
      ['Due', r.due ? `${r.due}${r.interval !== null ? `, interval ${r.interval} d` : ''}` : null],
      ['Reviews', r.reviews ? `${r.reviews}, ${r.lapses} lapse${r.lapses === 1 ? '' : 's'}, last ${day(r.lastReview)} ${r.lastRating ? RATING_SHORT[r.lastRating] ?? r.lastRating : ''}` : null],
      ['Drills', r.drills ? String(r.drills) : null],
      ['Missed last time', r.missedLast ? `${r.missedLast} card${r.missedLast === 1 ? '' : 's'}` : null],
      ['Cards', String(r.nodes)],
      ['Tags', r.tags.length ? r.tags.map((t) => `#${t}${r.addedTags.includes(t) ? ' (added here)' : ''}`).join(' ') : 'none'],
    ]);
    el.createDiv({ cls: 'csrs-b-label', text: 'Your note', attr: { title: 'Kept in the log, not in the canvas' } });
    const ta = el.createEl('textarea', { cls: 'csrs-b-note', attr: { rows: '3', placeholder: 'Anything to remember about this canvas' } });
    ta.value = this.noteDraft?.path === r.path ? this.noteDraft.text : r.note ?? '';
    ta.oninput = () => { this.noteDraft = { path: r.path, text: ta.value }; };
    ta.onblur = () => {
      const d = this.noteDraft;
      if (this.redrawing || !d || d.path !== r.path) return;
      if (d.text.trim() === (r.note ?? '')) { this.noteDraft = null; return; }
      // Kept until it is saved: a failed save leaves it in the field.
      this.plugin.run(async () => { await eng.setNote(r.path, d.text); if (this.noteDraft === d) this.noteDraft = null; }, 'Note saved');
    };
  }

  private canvasBulk(bar: HTMLElement, rows: Row<BrowseCanvas>[]): void {
    const eng = this.plugin.engine!;
    const paths = rows.map((x) => x.r.path);
    const curr = eng.knownCurricula();
    const pick = bar.createEl('select', { cls: 'dropdown csrs-b-select' });
    pick.createEl('option', { value: '', text: 'Curriculum…' });
    for (const c of curr) pick.createEl('option', { value: c.id, text: `${c.label}${c.now ? ' (now)' : ''}` });
    pick.createEl('option', { value: '+', text: 'New curriculum…' });
    // Electron has no window.prompt: a new name is typed in a field that appears.
    const fresh = bar.createEl('input', { type: 'text', cls: 'csrs-b-tag', attr: { placeholder: 'new, e.g. year-3' } });
    pick.value = this.typed.curriculum; fresh.value = this.typed.fresh;
    if (pick.value !== '+') fresh.hide();
    fresh.oninput = () => { this.typed.fresh = fresh.value; };
    pick.onchange = () => { this.typed.curriculum = pick.value; if (pick.value === '+') { fresh.show(); fresh.focus(); } else fresh.hide(); };
    const cur = () => {
      const c = pick.value === '+' ? fresh.value.trim() : pick.value;
      if (!c) new Notice(pick.value === '+' ? 'Type the new curriculum\'s name.' : 'Choose a curriculum first.');
      return c;
    };
    bar.createEl('button', { text: 'Add to it' }).onclick = () => { const c = cur(); if (c) this.act(() => eng.setCurriculum(paths, c, true), (n) => `${n} marked ${c}`); };
    bar.createEl('button', { text: 'Take out' }).onclick = () => { const c = cur(); if (c) this.act(() => eng.setCurriculum(paths, c, false), (n) => `${n} taken out of ${c}`); };
    bar.createEl('button', { cls: 'csrs-b-ghost', text: 'Reset', attr: { title: 'Back to what the canvas itself says (its curriculum property)' } }).onclick = () => { const c = cur(); if (c) this.act(() => eng.setCurriculum(paths, c, null), (n) => `${n} reset for ${c}`); };
    bar.createSpan({ cls: 'csrs-b-sep' });
    const tag = bar.createEl('input', { type: 'text', cls: 'csrs-b-tag', attr: { placeholder: 'tag' } });
    tag.value = this.typed.tag;
    tag.oninput = () => { this.typed.tag = tag.value; };
    bar.createEl('button', { text: 'Tag' }).onclick = () => { const t = tag.value.trim(); if (t) this.act(() => eng.setTag(paths, t, true), (n) => `#${t.replace(/^#/, '')} added to ${n}`); };
    bar.createEl('button', { cls: 'csrs-b-ghost', text: 'Untag', attr: { title: 'Removes only tags added here; tags written in a canvas stay' } }).onclick = () => { const t = tag.value.trim(); if (t) this.act(() => eng.setTag(paths, t, false), (n) => `#${t.replace(/^#/, '')} removed from ${n}`); };
    bar.createSpan({ cls: 'csrs-b-sep' });
    const hidden = rows.filter((x) => x.r.hidden === 'button').map((x) => x.r.path);
    const shownPaths = rows.filter((x) => !x.r.hidden).map((x) => x.r.path);
    if (shownPaths.length) bar.createEl('button', { cls: 'csrs-b-ghost', text: `Hide ${shownPaths.length}` }).onclick = () => this.act(async () => { for (const p of shownPaths) await eng.setExcluded(p, true); return shownPaths.length; }, (n) => `${n} hidden`);
    if (hidden.length) bar.createEl('button', { cls: 'csrs-b-ghost', text: `Show ${hidden.length}` }).onclick = () => this.act(async () => { for (const p of hidden) await eng.setExcluded(p, false); return hidden.length; }, (n) => `${n} shown again`);
    // Flag: a colour for every row ticked, or none.
    const tracked = rows.filter((x) => x.r.cid).map((x) => x.r.path);
    if (tracked.length) {
      bar.createSpan({ cls: 'csrs-b-sep' });
      const fb = bar.createEl('button', { cls: 'csrs-b-ghost' });
      setIcon(fb.createSpan(), 'flag');
      fb.createSpan({ text: 'Flag…' });
      fb.onclick = (e) => this.plugin.flagMenu(e, null, (c) => this.act(async () => { await eng.setFlag(tracked, c); return tracked.length; }, (n) => (c ? `${n} flagged ${this.plugin.flagName(c)}` : `Flag removed from ${n}`)));
    }
    const learned = rows.filter((x) => x.r.cid && x.r.signedOff).map((x) => x.r.cid!);
    if (learned.length) {
      bar.createSpan({ cls: 'csrs-b-sep' });
      bar.createEl('button', { cls: 'mod-cta', text: `Drill ${learned.length}` }).onclick = () => this.plugin.startDrill(learned, 'Browser selection', this.query.canvases || '(chosen in the browser)');
    }
  }

  private act(fn: () => Promise<number>, msg: (n: number) => string): void {
    if (this.busy) return;
    this.busy = true;
    this.plugin.run(async () => {
      try { const n = await fn(); this.typed = { tag: '', curriculum: '', fresh: '' }; new Notice(msg(n)); } finally { this.busy = false; }
    });
  }

  private wordDetail(el: HTMLElement, w: BrowseWord): void {
    el.createDiv({ cls: 'csrs-b-title', text: w.english || w.path });
    el.createDiv({ cls: 'csrs-b-faint', text: w.path });
    const acts = el.createDiv({ cls: 'csrs-b-actions' });
    acts.createEl('button', { text: 'Open note' }).onclick = () => this.openRow(w.path);
    acts.createEl('button', { text: 'Pictures, sound, IPA' }).onclick = () => this.plugin.openMediaHelper(w.path);
    this.fields(el, [
      ['Kind', w.pos ?? (w.isFunction ? 'function word' : '')],
      ['Pictures', String(w.pictures)],
      ['Its sound', w.sounds ? String(w.sounds) : null],
      ['Memory', w.memory ? 'written' : 'none'],
    ]);
    for (const l of w.langs) {
      const name = this.plugin.vocabSettings().languages.find((x) => x.code === l.code)?.name ?? l.code;
      el.createDiv({ cls: 'csrs-b-label', text: name }).createSpan({ cls: 'is-target', text: w.headwords[l.code], attr: { lang: l.code } });
      this.fields(el, [
        ['IPA', l.ipa ? `/${l.ipa}/` : 'none'],
        ['Recordings', String(l.audio)],
        ['Sentences', String(l.sentences)],
        ['Met', l.met ?? 'not yet'],
        ...l.cards.map((c) => [c.direction === 'say' ? 'Say it' : c.direction === 'hear' ? 'Hear it' : 'Read it', `due ${c.due}, ${c.reviews} review${c.reviews === 1 ? '' : 's'}${c.lapses ? `, ${c.lapses} lapses` : ''}`] as [string, string]),
        ['Cannot make', l.missing.join('; ') || null],
        ['Basic word', l.basic ? 'in your reference list, so no cards' : null],
      ]);
    }
  }

  private wordBulk(bar: HTMLElement, rows: Row<BrowseWord>[]): void {
    const tag = bar.createEl('input', { type: 'text', cls: 'csrs-b-tag', attr: { placeholder: 'tag' } });
    tag.value = this.typed.tag;
    tag.oninput = () => { this.typed.tag = tag.value; };
    const edit = (fn: (fm: Record<string, unknown>) => void) => this.act(async () => {
      let n = 0;
      for (const x of rows) {
        const f = this.app.vault.getAbstractFileByPath(x.r.path);
        if (!(f instanceof TFile)) continue;
        await this.app.fileManager.processFrontMatter(f, fn);
        n++;
      }
      return n;
    }, (n) => `${n} note${n === 1 ? '' : 's'} changed`);
    bar.createEl('button', { text: 'Tag' }).onclick = () => {
      const t = tag.value.trim().replace(/^#/, ''); if (!t) return;
      edit((fm) => { const have = tagList(fm.tags); if (!have.includes(t)) fm.tags = [...have, t]; });
    };
    bar.createEl('button', { cls: 'csrs-b-ghost', text: 'Untag' }).onclick = () => {
      const t = tag.value.trim().replace(/^#/, ''); if (!t) return;
      edit((fm) => { const have = tagList(fm.tags); if (have.includes(t)) { const rest = have.filter((x) => x !== t); if (rest.length) fm.tags = rest; else delete fm.tags; } });
    };
    bar.createSpan({ cls: 'csrs-b-sep' });
    const kind = bar.createEl('select', { cls: 'dropdown csrs-b-select' });
    for (const [v, t] of [['', 'Kind…'], ['noun', 'thing (noun)'], ['verb', 'action (verb)'], ['adjective', 'quality (adjective)'], ['function', 'function word']]) kind.createEl('option', { value: v, text: t });
    kind.onchange = () => { const v = kind.value; if (v) edit((fm) => { fm.pos = v; }); };
    bar.createSpan({ cls: 'csrs-b-sep' });
    bar.createEl('button', { cls: 'csrs-b-ghost', text: 'Add a language…' }).onclick = () => new AddLanguageModal(this.app, this.plugin).open();
  }

  private sentenceDetail(el: HTMLElement, x: BrowseSentence): void {
    el.createDiv({ cls: 'csrs-b-title is-target', text: x.text, attr: { lang: x.lang } });
    if (x.source !== 'course') el.createDiv({ cls: 'csrs-b-actions' }).createEl('button', { text: 'Open sentence note' }).onclick = () => this.openRow(x.card);
    this.fields(el, [['Language', x.lang], ['Source', x.source], ['Saved', x.saved], ['Due', x.due], ['Reviews', `${x.reviews}, ${x.lapses} lapses`], ['Card id', x.card]]);
  }

  private factDetail(el: HTMLElement, { c, s, flag }: FactRow): void {
    const fc = this.plugin.facts!, f = s.fact, sc = s.schedule;
    el.createDiv({ cls: 'csrs-b-title', text: c.front.slice(0, 200) });
    const acts = el.createDiv({ cls: 'csrs-b-actions' });
    acts.createEl('button', { text: 'Open at the card' }).onclick = () => void this.plugin.openNoteAt(c.path, c.line);
    this.factActs(acts, [{ c, s, flag }]);
    const why = f?.aside ? { basic: 'Too basic for you now', check: 'The answer may be wrong', mine: 'Set aside by you' }[f.aside.reason] : null;
    this.fields(el, [['Answer', c.back.slice(0, 600)], ['State', STANDING[s.is]], ['Left out because', why && f?.aside?.note ? `${why}: ${f.aside.note}` : why],
      ['Due', sc && s.is !== 'new' ? sc.due : null], ['Reviews', sc?.reviews ? `${sc.reviews}, ${sc.lapses} lapse${sc.lapses === 1 ? '' : 's'}` : null], ['Added', f?.added?.slice(0, 10)], ['Flag', flag ? this.plugin.flagName(flag) : null],
      ['Written as', c.template], ['Note', (fc.cards().places.get(c.id) ?? []).map((p) => `${p.path}, line ${p.line}`).join('; ')], ['Tags', c.tags.map((t) => `#${t}`).join(' ') || 'none']]);
  }

  /** What can be done with these facts: add, set aside, ask again, flag. */
  private factActs(bar: HTMLElement, rows: FactRow[]): void {
    const fc = this.plugin.facts!, found = rows.filter((x) => x.s.is === 'found').map((x) => x.c), aside = rows.flatMap((x) => (x.s.is === 'aside' ? [x.s.fact!.id] : [])), on = rows.filter((x) => x.s.is !== 'aside').map((x) => x.c);
    const many = rows.length > 1, n = (k: number) => (many ? ` ${k}` : '');
    if (found.length) bar.createEl('button', { cls: many ? 'mod-cta' : '', text: `Add${n(found.length)}` }).onclick = () => this.act(async () => { await fc.takeNow(found, []); return found.length; }, (k) => `${k} added`);
    if (aside.length) bar.createEl('button', { text: `Ask again${n(aside.length)}` }).onclick = () => void fc.askAgain(aside);
    if (on.length) bar.createEl('button', { cls: 'csrs-b-ghost', text: `Set aside${n(on.length)}` }).onclick = () => void fc.setAside(on);
    const facts = rows.flatMap((x) => (x.s.fact ? [x.s.fact.id] : []));
    if (facts.length) bar.createEl('button', { cls: 'csrs-b-ghost', text: 'Flag…' }).onclick = (e) => this.plugin.flagMenu(e, many ? null : rows[0].flag, (c) => void fc.setFlag(facts, c));
  }
}
