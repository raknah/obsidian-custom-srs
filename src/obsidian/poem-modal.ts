/**
 * All poems, and new ones. Your own come first, then suggestions by what they are about, then what Wikisource
 * finds. Typing narrows what is here; only Enter asks Wikisource. A text is shown to be corrected before it is a note.
 */
import { Modal, Notice, type App } from 'obsidian';
import type CanvasSrsPlugin from './main.ts';
import { POEM_IDEAS, ideaTitle, type PoemIdea } from '../core/poem-ideas.ts';
import { mixedWords, pageUrl, poemPage, readFound, searchUrl, wikiLink, type PoemSound } from '../core/wikisource.ts';
import type { PoemDraft } from '../core/poems.ts';
import { obsidianHttp, within } from './language.ts';
import { group, icon, row, secondary } from './parts.ts';
import { languageName } from './poem-view.ts';

const LAST_LANG = 'csrs-poem-language';
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export class PoemModal extends Modal {
  private readonly plugin: CanvasSrsPlugin;
  private code = '';
  private typed = '';
  private found: { title: string; snippet: string }[] | null = null;
  private message = '';
  private busy = '';
  /** Each question has a number: an answer to an earlier one is dropped. */
  private turn = 0;
  private body!: HTMLElement;

  constructor(app: App, plugin: CanvasSrsPlugin) { super(app); this.plugin = plugin; }

  private codes(): string[] {
    const s = this.plugin.vocabSettings();
    return [...new Set([...s.languages.map((l) => l.code), ...POEM_IDEAS.map((x) => x.lang), s.base.code].filter(Boolean))];
  }
  onOpen(): void {
    this.modalEl.addClass('csrs-poem-modal'); this.containerEl.addClass('csrs-over');
    const all = this.codes(), last = this.app.loadLocalStorage(LAST_LANG) as string | null;
    this.code = last && all.includes(last) ? last : all[0];
    this.list();
  }
  onClose(): void { this.turn++; this.contentEl.empty(); }

  // ---- choosing ------------------------------------------------------------------------------------------

  private list(): void {
    const el = this.contentEl;
    this.titleEl.setText('Poems');
    el.empty();
    const bar = el.createDiv({ cls: 'csrs-add-bar' });
    const box = bar.createEl('input', { type: 'text', cls: 'csrs-add-box', attr: { 'aria-label': 'Search', placeholder: 'A poet, a title, or a line you remember', spellcheck: 'false', autocapitalize: 'off', enterkeyhint: 'search' } });
    box.value = this.typed;
    box.oninput = () => { this.typed = box.value; this.found = null; this.message = ''; this.turn++; this.busy = ''; this.rows(); };
    box.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void this.search(); } };
    const lang = bar.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Language of the poem' } });
    for (const c of this.codes()) lang.createEl('option', { value: c, text: languageName(this.plugin, c) });
    lang.value = this.code;
    lang.onchange = () => { this.code = lang.value; this.app.saveLocalStorage(LAST_LANG, this.code); this.found = null; this.message = ''; this.turn++; this.busy = ''; this.rows(); };
    this.body = el.createDiv({ cls: 'csrs-poem-list' });
    this.rows();
    window.setTimeout(() => { if (box.isConnected) box.focus(); }, 30);
  }

  private rows(): void {
    const el = this.body, q = fold(this.typed.trim()), here = (...xs: string[]) => !q || xs.some((x) => fold(x).includes(q));
    el.empty();
    const notes = this.plugin.poems.notes(), mine = notes.filter((n) => n.lang === this.code && here(n.title, n.author));
    if (this.busy || this.message) el.createDiv({ cls: 'csrs-poem-says', text: this.busy || this.message, attr: { role: 'status' } });
    if (this.found?.length) {
      const g = group(el, 'On Wikisource');
      for (const f of this.found) row(g, { title: f.title, sub: f.snippet, on: () => void this.take(f.title, null, null) });
    }
    if (mine.length) {
      const g = group(el, 'Yours');
      for (const n of mine) row(g, { title: n.title, sub: n.author, end: 'none', key: n.path, on: () => { this.close(); void this.plugin.openPoems(n.path); } });
    }
    const has = new Set(notes.map((n) => n.source));
    const ideas = POEM_IDEAS.filter((x) => x.lang === this.code && here(ideaTitle(x.page), x.by, x.about) && !has.has(wikiLink(x.lang, x.page)));
    if (ideas.length) {
      const g = group(el, 'To begin with');
      for (const x of ideas) row(g, { title: ideaTitle(x.page), sub: x.about, trail: x.by, key: x.page, on: () => void this.take(x.page, x, null) });
    }
    const foot = el.createDiv({ cls: 'csrs-poem-acts' });
    if (q && !this.found && !this.busy) secondary(foot, `Search Wikisource for “${this.typed.trim()}”`, 'search', () => void this.search());
    secondary(foot, 'Paste a poem', 'clipboard-paste', () => this.form({ lang: this.code, title: '', author: '', year: '', source: '', text: '' }, null));
  }

  private async ask<T>(what: string, url: string, read: (json: unknown) => T): Promise<T | null> {
    const n = ++this.turn;
    this.busy = what; this.message = ''; this.rows();
    try {
      const r = await within(obsidianHttp({ url, method: 'GET', headers: { 'Api-User-Agent': 'CustomSRS-Obsidian-plugin/0.1 (poems)' } }), 25);
      if (n !== this.turn) return null;
      if (r.status === 429) throw new Error('Wikisource asks to wait half a minute.');
      if (r.status >= 400) throw new Error(`Wikisource answered ${r.status}.`);
      this.busy = '';
      return read(r.json);
    } catch (e) {
      if (n !== this.turn) return null;
      this.busy = ''; this.message = (e as Error).message; this.rows();
      return null;
    }
  }

  private async search(): Promise<void> {
    const q = this.typed.trim();
    if (!q) return;
    const got = await this.ask('Searching Wikisource…', searchUrl(this.code, q), readFound);
    if (!got) return;
    this.found = got;
    this.message = got.length ? '' : `Wikisource has nothing in ${languageName(this.plugin, this.code)} for these words. Poems still under copyright are not there: paste those.`;
    this.rows();
  }

  /** Fetch a page. `idea` knows the poet where the page does not say; `voice` comes from a page that led here. */
  private async take(title: string, idea: PoemIdea | null, voice: PoemSound | null): Promise<void> {
    const lang = this.code, page = await this.ask(`Fetching ${ideaTitle(title)}…`, pageUrl(lang, title), (j) => ({ p: poemPage(j) }));
    if (!page) return;
    const p = page.p, sound = p?.sound ?? voice;
    if (p?.text) { this.form({ lang, title: p.title, author: p.author || idea?.by || '', year: p.year, source: wikiLink(lang, title), text: p.text }, sound); return; }
    this.message = p?.editions.length ? 'This page leads to several. Choose one.' : 'No poem could be read from that page.';
    if (p?.editions.length) { this.choices(p.editions, idea, sound); return; }
    this.rows();
  }
  private choices(titles: string[], idea: PoemIdea | null, voice: PoemSound | null): void {
    const el = this.body;
    el.empty();
    el.createDiv({ cls: 'csrs-poem-says', text: this.message, attr: { role: 'status' } });
    this.message = '';
    const g = group(el);
    for (const t of titles) row(g, { title: t, on: () => void this.take(t, idea, voice) });
    secondary(el.createDiv({ cls: 'csrs-poem-acts' }), 'Back', null, () => this.rows());
  }

  // ---- before it is a note ---------------------------------------------------------------------------------

  private form(d: PoemDraft, sound: PoemSound | null): void {
    const el = this.contentEl;
    this.turn++; this.busy = ''; this.message = '';
    this.titleEl.setText(d.text ? 'Look it over' : 'Paste a poem');
    el.empty();
    const line = el.createDiv({ cls: 'csrs-poem-fields' });
    const field = (label: string, value: string, set: (v: string) => void, cls = '') => {
      const l = line.createEl('label', { cls: `csrs-poem-field ${cls}` });
      l.createSpan({ text: label });
      const i = l.createEl('input', { type: 'text', attr: { spellcheck: 'false' } });
      i.value = value; i.oninput = () => { set(i.value); check(); };
    };
    field('Title', d.title, (v) => { d.title = v; });
    field('Poet', d.author, (v) => { d.author = v; });
    field('Year', d.year, (v) => { d.year = v; }, 'is-short');
    if (!d.source.startsWith('[')) field('Where it is from', d.source, (v) => { d.source = v; });
    const ta = el.createEl('textarea', { cls: 'csrs-poem-text', attr: { 'aria-label': 'The poem', lang: d.lang, spellcheck: 'false', rows: '14', placeholder: 'One verse a line, an empty line between stanzas' } });
    ta.value = d.text;
    ta.oninput = () => { d.text = ta.value; check(); };
    const warn = el.createDiv({ cls: 'csrs-poem-warn', attr: { role: 'status' } });
    let keep = !!sound;
    if (sound) {
      const l = el.createEl('label', { cls: 'csrs-poem-check' }), c = l.createEl('input', { type: 'checkbox' });
      c.checked = true; c.onchange = () => { keep = c.checked; };
      l.createSpan({ text: `Keep the recording by a person${sound.seconds ? `, ${sound.seconds} seconds` : ''}` });
    }
    const foot = el.createDiv({ cls: 'csrs-poem-acts' });
    secondary(foot, 'Back', null, () => this.list());
    const add = foot.createEl('button', { cls: 'mod-cta', text: 'Add' });
    add.onclick = async () => {
      if (add.disabled) return;
      add.disabled = true; add.setText('Adding…');
      try {
        const path = await this.plugin.poems.keep(d, keep ? sound : null);
        this.close();
        await this.plugin.openPoems(path);
      } catch (e) { new Notice(`Not added: ${(e as Error).message}`, 8000); add.setText('Add'); check(); }
    };
    const check = () => {
      add.disabled = !d.title.trim() || !d.text.trim();
      const odd = mixedWords(d.text);
      warn.empty();
      if (odd.length) { icon(warn.createSpan(), 'alert-triangle'); warn.createSpan({ text: `${odd.slice(0, 4).join(', ')}: letters of two alphabets in one word. Probably a slip of whoever typed the page.` }); }
    };
    check();
    if (!d.text) window.setTimeout(() => ta.focus(), 30);
  }
}
