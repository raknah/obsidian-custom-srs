/**
 * Poems: one poem fills the page. Reading is never scheduled, counted or logged; looking writes nothing.
 * Learning one by heart has a page of its own (poem-learn-view.ts), and here you can say a poem from memory, unrated.
 * Keys: M the meaning, L listen, B learn by heart, the arrows right and left another poem and the one before, Esc closes a word.
 */
import { ItemView, Menu, Notice, Platform, Scope, TFile, normalizePath, requestUrl, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import type CanvasSrsPlugin from './main.ts';
import { glossOf, meaningLines, parsePoem, poemFileName, poemNote, setMeaning, setSeen, translatePoem, Wander, wordsOf, type Poem, type PoemDraft } from '../core/poems.ts';
import type { PoemSound } from '../core/wikisource.ts';
import { commonsSound, creditLine, downloadProblem, mediaFileName, USER_AGENT } from '../core/media.ts';
import { sha1Hex } from '../core/sha1.ts';
import { obsidianHttp, within, wordModel } from './language.ts';
import { typeOf } from './picture-picker.ts';
import { PoemModal } from './poem-modal.ts';
import { icon, kbd, letterOf } from './parts.ts';
import { PoemVoice } from './poem-voice.ts';
import type { Keys, Row } from '../core/keys.ts';
import { Reminder } from '../shared/reminder.ts';
import { gapsOf, stepsOf } from '../core/poem-learn.ts';
import { spansFrom, writeTimes, type Span } from '../core/poem-sound.ts';

export const POEM_VIEW = 'csrs-poem';

/** A language by its code, in English: your own name for it first. */
export function languageName(plugin: CanvasSrsPlugin, code: string): string {
  const s = plugin.vocabSettings(), mine = [...s.languages, s.base].find((l) => l.code === code)?.name;
  if (mine) return mine;
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code; } catch { return code; }
}

/** A line of your note with its *emphasis* drawn. */
export function written(el: HTMLElement, text: string): void {
  text.split(/\*([^*]+)\*/u).forEach((x, i) => { if (x) if (i % 2) el.createEl('em', { text: x }); else el.createSpan({ text: x }); });
}

/** A line with its words covered: the first letter of each, if you ask for it, and the length of the rest. */
export function gaps(el: HTMLElement, line: string, letters: boolean): void {
  for (const g of gapsOf(line)) {
    if (typeof g === 'string') { el.createSpan({ text: letters ? g : g.replace(/[^\s]/gu, '') || ' ' }); continue; }
    const w = el.createSpan({ cls: 'csrs-poem-gap', attr: { style: `--n:${g.rest + (letters ? 0 : 1)}` } });
    if (letters) w.createSpan({ text: g.first });
  }
}

/** The poems of the vault: found by `cards: poem`, read when shown, written only when you press something that says so. */
export class Poems {
  /** Lines you began and has not saved, by note: kept while Obsidian runs. */
  readonly drafts = new Map<string, string>();
  readonly wander = new Wander(Math.random);
  private readonly plugin: CanvasSrsPlugin;
  constructor(plugin: CanvasSrsPlugin) { this.plugin = plugin; }
  private get app() { return this.plugin.app; }

  private front(f: TFile): Record<string, unknown> { return (this.app.metadataCache.getFileCache(f)?.frontmatter ?? {}); }
  /** The notes that say they are poems, with what their frontmatter says. */
  notes(): { path: string; title: string; author: string; lang: string; source: string }[] {
    const key = this.plugin.noteCardSettings().property, str = (x: unknown) => (typeof x === 'string' || typeof x === 'number' ? String(x).trim() : '');
    return this.app.vault.getMarkdownFiles().flatMap((f) => {
      const fm = this.front(f);
      return str(fm[key]).toLowerCase() === 'poem' ? [{ path: f.path, title: str(fm.title) || f.basename.replace(/^poem-/u, ''), author: str(fm.author), lang: str(fm.language).toLowerCase(), source: str(fm.source) }] : [];
    }).sort((a, b) => a.title.localeCompare(b.title));
  }
  all(): string[] { return this.notes().map((n) => n.path); }

  private file(path: string): TFile | null { const f = this.app.vault.getAbstractFileByPath(path); return f instanceof TFile ? f : null; }
  has(path: string): boolean { return !!this.file(path); }
  isPoem(path: string): boolean { const f = this.file(path); return !!f && String(this.front(f)[this.plugin.noteCardSettings().property] ?? '').trim().toLowerCase() === 'poem'; }
  async read(path: string): Promise<Poem | null> {
    const f = this.file(path);
    return f ? parsePoem(path, this.front(f), await this.app.vault.cachedRead(f)) : null;
  }
  async edit(path: string, change: (text: string) => string): Promise<void> {
    const f = this.file(path);
    if (!f) throw new Error(`${path} is no longer there`);
    await this.app.vault.process(f, change);
  }

  /** A new note for a poem, with its recording if there is one. A note that is there is never touched. */
  async keep(d: PoemDraft, sound: PoemSound | null): Promise<string> {
    const s = this.plugin.vocabSettings(), folder = normalizePath(s.poemFolder), lc = this.plugin.languages;
    if (!lc) throw new Error('Custom SRS is still starting. Try again in a moment.');
    let voice: { file: string; credit: string } | null = null;
    if (sound) try { voice = await this.keepSound(d.title, sound, s.mediaFolder); } catch (e) { new Notice(`The poem is added without its recording: ${(e as Error).message}`, 8000); }
    await lc.ensureFolder(folder);
    const name = poemFileName(d.title), at = (n: number) => normalizePath(`${folder}/${n > 1 ? name.replace(/\.md$/u, ` (${n}).md`) : name}`);
    let n = 1;
    while (await this.app.vault.adapter.exists(at(n))) n++;
    await this.app.vault.create(at(n), poemNote({ ...d, sound: voice?.file, credits: voice ? [voice.credit] : [] }, this.plugin.noteCardSettings().property));
    return at(n);
  }

  private async keepSound(title: string, sound: PoemSound, folder: string): Promise<{ file: string; credit: string }> {
    const c = await commonsSound(obsidianHttp, sound.file);
    if (!c) throw new Error('who read it could not be found');
    const file = mediaFileName(title, { ...c, url: sound.url, ext: sound.url.split('?')[0].split('.').pop()!.toLowerCase() }, sha1Hex), path = normalizePath(`${folder}/${file}`);
    if (!this.has(path)) {
      const r = await within(Promise.resolve(requestUrl({ url: sound.url, method: 'GET', headers: { 'User-Agent': USER_AGENT }, throw: false })), 60);
      if (r.status >= 400) throw new Error(`Wikimedia answered ${r.status}`);
      const bad = downloadProblem(typeOf(r), r.arrayBuffer.byteLength);
      if (bad) throw new Error(bad);
      await this.plugin.languages!.ensureFolder(folder);
      await this.app.vault.createBinary(path, r.arrayBuffer);
    }
    return { file, credit: creditLine(file, c) };
  }

  /** The meaning by a machine, into the note and marked as such. */
  async translate(p: Poem): Promise<void> {
    const s = this.plugin.vocabSettings(), { llm } = s, deeplKey = this.plugin.languages?.deeplKey ?? '';
    const of = (code: string) => s.languages.find((l) => l.code === code) ?? { code, name: languageName(this.plugin, code) };
    const got = await within((async () => translatePoem(obsidianHttp, { deeplKey, stopAt: s.deeplStopAt, llm: { endpoint: llm.endpoint, model: llm.translateModel || await wordModel(llm) } }, p.stanzas, of(p.lang), s.base))(), 150);
    await this.edit(p.path, (t) => setMeaning(t, got));
  }
}

export class PoemView extends ItemView {
  private readonly plugin: CanvasSrsPlugin;
  private path: string | null = null;
  private poem: Poem | null = null;
  private meaning = false;
  /** The word that is open: stanza, line and place in the line. */
  private word: { s: number; l: number; at: number } | null = null;
  private translating = new Set<string>();
  private readonly voice: PoemVoice;
  /** Saying it from memory: how many sentences are uncovered, and whether first letters help. */
  private memory: { shown: number; letters: boolean } | null = null;
  /** Marking the sentences in the recording: when each began, by its clock. */
  private marking: { at: number[]; clock: () => number } | null = null;
  private speaking = false;
  /** Each reading aloud has a number too: the end of one that was stopped is not the end of the next. */
  private saying = 0;
  /** Each showing has a number: a note read for an earlier one is dropped. */
  private turn = 0;
  private page: HTMLElement | null = null;
  private readonly reminder = new Reminder({ prefix: 'csrs', home: () => this.containerEl, keys: () => this.keys() });

  constructor(leaf: WorkspaceLeaf, plugin: CanvasSrsPlugin) { super(leaf); this.plugin = plugin; this.voice = new PoemVoice(this.app ?? plugin.app); }
  getViewType(): string { return POEM_VIEW; }
  getDisplayText(): string { return this.poem?.title ?? 'Poems'; }
  getIcon(): string { return 'feather'; }
  private get poems() { return this.plugin.poems; }

  async onOpen(): Promise<void> {
    this.contentEl.addClass('csrs-vocab', 'csrs-poem');
    this.scope = new Scope(this.app.scope);
    this.scope.register(null, null, (e) => { this.onKey(e); return e.defaultPrevented ? false : undefined; });
    this.registerEvent(this.app.metadataCache.on('changed', (f) => { void this.noteChanged(f.path); }));
    this.registerEvent(this.app.metadataCache.on('resolved', () => { if (!this.path) this.wanderOn(); }));
    this.registerEvent(this.app.vault.on('rename', (f, old) => this.noteMoved(old, f.path)));
    this.registerEvent(this.app.vault.on('delete', (f) => { if (f.path === this.path) { this.path = null; this.wanderOn(); } }));
    const voices = window.speechSynthesis as SpeechSynthesis | undefined;
    if (voices && 'addEventListener' in voices) this.registerDomEvent(voices as unknown as HTMLElement, 'voiceschanged' as keyof HTMLElementEventMap, () => this.draw()); // Chrome names them a moment after the first question
    // Obsidian gives the state after this; without one, any poem.
    window.setTimeout(() => { if (!this.path && this.page === null) this.wanderOn(); }, 0);
  }
  async onClose(): Promise<void> { this.reminder.close(); this.hush(); this.turn++; }

  getState(): Record<string, unknown> { return { ...super.getState(), poem: this.path }; }
  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const path = (state as { poem?: unknown } | null)?.poem;
    if (typeof path === 'string' && this.poems.has(path)) await this.display(path);
    else if (!this.path) await this.display(this.poems.wander.next(this.poems.all(), null));
    await super.setState(state, result);
  }

  // ---- going from poem to poem ---------------------------------------------------------------------------

  /** Show this one, chosen by you. */
  async choose(path: string): Promise<void> { this.poems.wander.chose(this.path, path); await this.display(path); }
  private wanderOn(): void { void this.display(this.poems.wander.next(this.poems.all(), this.path)); }
  private wanderBack(): void { const p = this.poems.wander.back(this.poems.all()); if (p) void this.display(p); else this.draw(); }

  private async display(path: string | null): Promise<void> {
    const n = ++this.turn, other = path !== this.path;
    if (other) { this.hush(); this.word = null; this.meaning = false; this.memory = null; }
    this.path = path;
    const poem = path ? await this.poems.read(path) : null;
    if (n !== this.turn) return;
    this.poem = poem;
    this.draw(other);
    if (other) { void this.app.workspace.requestSaveLayout(); (this.leaf as WorkspaceLeaf & { updateHeader?(): void }).updateHeader?.(); }
  }

  async noteChanged(path: string): Promise<void> {
    if (!this.path) { if (this.poems.all().includes(path)) await this.display(path); return; }
    if (path !== this.path) return;
    const n = this.turn, next = await this.poems.read(path), was = JSON.stringify(this.poem?.stanzas);
    // A note saved again without a change draws nothing anew. The properties count: Obsidian reads those of a new note a moment later.
    if (n !== this.turn || JSON.stringify(next) === JSON.stringify(this.poem)) return;
    this.poem = next;
    if (JSON.stringify(next?.stanzas) !== was) { this.word = null; this.memory = null; if (this.marking) this.hush(); } // it may stand elsewhere now
    this.draw();
  }
  private noteMoved(from: string, to: string): void {
    this.poems.wander.renamed(from, to);
    const d = this.poems.drafts.get(from);
    if (d !== undefined) { this.poems.drafts.delete(from); this.poems.drafts.set(to, d); }
    if (this.path === from) { this.path = to; if (this.poem) this.poem.path = to; void this.app.workspace.requestSaveLayout(); }
  }

  // ---- the page --------------------------------------------------------------------------------------------

  private draw(fresh = false, opening = false): void {
    const el = this.contentEl, active = el.ownerDocument.activeElement, box = active?.tagName === 'TEXTAREA' && el.contains(active) ? active as HTMLTextAreaElement : null;
    const key = active && el.contains(active) ? active.getAttribute('data-k') : null, caret = box?.selectionStart ?? 0, top = this.page?.scrollTop ?? 0;
    el.empty();
    const bar = el.createDiv({ cls: 'csrs-poem-top' });
    this.drawTop(bar);
    const page = this.page = el.createDiv({ cls: 'csrs-poem-page', attr: { tabindex: '-1' } });
    const p = this.poem;
    if (!p) this.drawNone(page);
    else { this.drawPoem(page.createDiv({ cls: `csrs-poem-body${fresh ? ' is-new' : ''}${opening ? ' is-opening' : ''}` }), p); this.drawFoot(el.createDiv({ cls: 'csrs-poem-foot' }), p); }
    if (!fresh) page.scrollTop = top;
    // The keys work from anywhere on the page, and the arrows up and down move a long poem.
    const back = box ? page.querySelector('textarea') : key ? [...el.querySelectorAll<HTMLElement>('button, .csrs-poem-w')].find((x) => x.getAttribute('data-k') === key) : null;
    if (box && back) { back.focus({ preventScroll: true }); (back as HTMLTextAreaElement).setSelectionRange(caret, caret); }
    else if (active && (active === el || el.contains(active) || !active.isConnected)) (back ?? page).focus({ preventScroll: true });
    this.reminder.draw(() => bar, 'csrs-poem-icon');
  }

  private button(el: HTMLElement, cls: string, label: string, id: string, act: (e: MouseEvent) => void): HTMLButtonElement {
    const b = el.createEl('button', { cls: `csrs-poem-icon ${cls}`, attr: { 'aria-label': label, 'data-k': label } });
    icon(b, id); b.onclick = act;
    return b;
  }
  private drawTop(el: HTMLElement): void {
    if (this.poems.wander.canGoBack) this.button(el, 'is-back', 'The poem before', 'chevron-left', () => this.wanderBack());
    this.button(el, 'is-more', 'More', 'ellipsis', (e) => {
      const m = new Menu();
      m.addItem((i) => i.setTitle('All poems, and new ones').setIcon('search').onClick(() => this.find()));
      const p = this.poem;
      if (this.path) m.addItem((i) => i.setTitle('Open the note').setIcon('file-text').onClick(() => void this.plugin.openNoteAt(this.path!, 1)));
      if (p) {
        m.addSeparator();
        m.addItem((i) => i.setTitle('Say it from memory').setIcon('eye-off').onClick(() => this.fromMemory()));
        if (this.plugin.lessons?.progress(p.path)?.on) m.addItem((i) => i.setTitle('Stop learning this poem').setIcon('circle-pause').onClick(() => void this.stopLearning(p)));
        if (this.voice.can(p) === 'recording') m.addItem((i) => i.setTitle('Mark the sentences in the recording').setIcon('audio-lines').onClick(() => this.mark(p)));
        if (p.times) m.addItem((i) => i.setTitle('Forget my marks in the recording').setIcon('eraser').onClick(() => void this.saveMarks(p, null)));
      }
      m.showAtMouseEvent(e);
    });
  }
  private find(): void { new PoemModal(this.app, this.plugin).open(); }

  private drawNone(el: HTMLElement): void {
    const box = el.createDiv({ cls: 'csrs-poem-none' });
    box.createDiv({ cls: 'csrs-poem-none-head', text: this.path ? 'This note has no poem in it' : 'No poems yet' });
    box.createDiv({ cls: 'csrs-sub', text: this.path ? 'Write it under the note’s properties, before the first heading.' : 'Choose one by what it is about, look for a poet, or paste one you were given.' });
    if (this.path) this.text(box, 'csrs-poem-main', 'Open the note', '', () => void this.plugin.openNoteAt(this.path!, 1));
    this.text(box, this.path ? 'csrs-poem-quiet' : 'csrs-poem-main', 'Find a poem', '', () => this.find());
  }
  private text(el: HTMLElement, cls: string, label: string, key: string, act: () => void): HTMLButtonElement {
    const b = el.createEl('button', { cls, attr: { 'data-k': label } });
    b.createSpan({ text: label });
    if (key) kbd(b, key);
    b.onclick = act;
    return b;
  }

  private drawPoem(el: HTMLElement, p: Poem): void {
    const src = p.picture && this.link(p.picture);
    if (src) el.createEl('img', { cls: 'csrs-poem-picture', attr: { src, alt: '', draggable: 'false' } });
    const all = p.stanzas.flat(), n = Math.max(...all.map((l) => [...l].length));
    // As large as the page allows: the longest line fits its width and, when it can, the whole poem its height.
    const verse = el.createDiv({ cls: 'csrs-poem-verse', attr: { lang: p.lang, dir: 'auto', style: `--csrs-poem-n:${n};--csrs-poem-rows:${all.length + p.stanzas.length + (src ? 9 : 1)}` } });
    const under = this.meaning ? meaningLines(p) : null, steps = this.memory || this.marking ? stepsOf(p.stanzas) : [], now = this.marking ? this.marking.at.length : -1;
    p.stanzas.forEach((s, i) => {
      const box = verse.createDiv({ cls: 'csrs-poem-stanza' });
      s.forEach((line, j) => {
        const step = steps.findIndex((x) => x.stanza === i && j >= x.line && j < x.line + x.lines.length);
        if (this.memory && step >= this.memory.shown) { gaps(box.createDiv({ cls: 'csrs-poem-line is-covered' }), line, this.memory.letters); return; }
        this.drawLine(box, p, line, i, j, this.marking ? (step === now ? ' is-next' : step > now ? ' is-far' : '') : '');
        if (this.word?.s === i && this.word.l === j) this.drawWord(box, p, wordsOf(line)[this.word.at]?.text ?? '');
        if (under) written(box.createDiv({ cls: 'csrs-poem-mean', attr: { lang: this.plugin.vocabSettings().base.code } }), under[i][j]);
      });
    });
    const by = verse.createDiv({ cls: 'csrs-poem-by' });
    if (p.author) by.createDiv({ text: p.author });
    by.createDiv({ cls: 'csrs-poem-title', text: [p.title, p.year].filter(Boolean).join(', ') });
    const far = this.plugin.lessons?.progress(p.path);
    if (far?.on) by.createDiv({ cls: 'csrs-poem-far', text: far.known === far.all ? 'Known by heart' : `${far.known} of ${far.all} sentences by heart` });
    if (this.meaning) this.drawMeaning(el, p, !!under);
  }

  private drawLine(box: HTMLElement, p: Poem, line: string, s: number, l: number, cls: string): void {
    const el = box.createDiv({ cls: `csrs-poem-line${cls}` });
    wordsOf(line).forEach((w, at) => {
      if (!w.word) { el.createSpan({ text: w.text }); return; }
      const k = this.meaning ? glossOf(p, w.text) : null, here = this.word?.s === s && this.word.l === l && this.word.at === at;
      const x = el.createSpan({ cls: `csrs-poem-w${k ? ' is-known' : ''}${here ? ' is-open' : ''}`, text: w.text, attr: { 'data-k': `w${s}.${l}.${at}` } });
      const act = () => { this.word = here ? null : { s, l, at }; this.draw(); };
      x.onclick = () => { if (!activeWindow.getSelection()?.toString()) act(); }; // you are marking text to copy it
      if (!k) return; // with the meaning open, the words the note explains can be reached with the Tab key
      x.setAttrs({ role: 'button', tabindex: '0', 'aria-expanded': String(here) });
      x.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); act(); } };
    });
  }

  private drawWord(box: HTMLElement, p: Poem, w: string): void {
    const el = box.createDiv({ cls: 'csrs-poem-word', attr: { role: 'status', lang: this.plugin.vocabSettings().base.code } }), k = glossOf(p, w);
    const say = el.createDiv({ cls: 'csrs-poem-word-text' });
    say.createSpan({ cls: 'csrs-poem-word-name', text: k?.word ?? w, attr: { lang: p.lang } });
    written(say.createSpan(), k?.means || 'The note does not explain this word.');
    if (k?.old) say.createSpan({ cls: 'csrs-poem-old', text: 'Nobody says this today.' });
    if (this.plugin.vocabSettings().languages.some((x) => x.code === p.lang)) this.text(el, 'csrs-poem-quiet', 'Add to my words', '', () => this.plugin.newWord(k?.word ?? w, p.lang));
  }

  private drawMeaning(el: HTMLElement, p: Poem, inLines: boolean): void {
    const base = this.plugin.vocabSettings().base, box = el.createDiv({ cls: 'csrs-poem-more' });
    if (!p.meaning.length) {
      const busy = this.translating.has(p.path), none = box.createDiv({ cls: 'csrs-poem-part' });
      none.createDiv({ cls: 'csrs-sub', text: 'The note has no meaning yet. Write it there under “Meaning”, a line for each line, or have a machine draft one.' });
      const b = this.text(none, 'csrs-poem-quiet', busy ? 'Translating…' : `Translate with ${this.plugin.languages?.deeplKey ? 'DeepL' : 'the model on this computer'}`, '', () => void this.translate(p));
      b.disabled = busy;
    } else {
      if (!inLines) { // laid out otherwise than the poem: whole, so that no line stands under the wrong one
        const whole = box.createDiv({ cls: 'csrs-poem-part csrs-poem-whole', attr: { lang: base.code } });
        for (const s of p.meaning) { const g = whole.createDiv({ cls: 'csrs-poem-stanza' }); for (const l of s) written(g.createDiv(), l); }
      }
      if (p.machine) box.createDiv({ cls: 'csrs-sub', text: 'Translated by a machine, not checked.' });
    }
    if (p.today.length) {
      const g = box.createDiv({ cls: 'csrs-poem-part' });
      g.createEl('h2', { text: 'What people say today' });
      for (const t of p.today) { const r = g.createDiv({ cls: 'csrs-poem-today' }); r.createDiv({ text: t.text, attr: { lang: p.lang } }); if (t.means) written(r.createDiv({ cls: 'csrs-sub' }), t.means); }
    }
    this.drawSeen(box.createDiv({ cls: 'csrs-poem-part' }), p);
  }

  private drawSeen(el: HTMLElement, p: Poem): void {
    const { drafts } = this.poems, id = 'csrs-poem-seen';
    el.createEl('h2', { text: 'What I see', attr: { id } });
    const ta = el.createEl('textarea', { attr: { rows: '2', 'aria-labelledby': id, placeholder: 'The picture this leaves in you' } });
    ta.value = drafts.get(p.path) ?? p.seen;
    const save = this.text(el, 'csrs-poem-quiet', 'Save', Platform.isMobile ? '' : '↩', () => void this.saveSeen(p.path, ta.value));
    const mark = () => { save.toggleClass('is-hidden', ta.value.trim() === p.seen); };
    ta.oninput = () => { if (ta.value.trim() === p.seen) drafts.delete(p.path); else drafts.set(p.path, ta.value); mark(); };
    ta.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); e.stopPropagation(); void this.saveSeen(p.path, ta.value); } };
    mark();
  }
  private async saveSeen(path: string, line: string): Promise<void> {
    try {
      await this.poems.edit(path, (t) => setSeen(t, line));
      if (this.poems.drafts.get(path) === line) this.poems.drafts.delete(path);
      await this.noteChanged(path);
    } catch (e) { new Notice(`Not saved: ${(e as Error).message}`, 8000); }
  }

  private async translate(p: Poem): Promise<void> {
    if (this.translating.has(p.path)) return;
    this.translating.add(p.path); this.draw();
    try { await this.poems.translate(p); } catch (e) { new Notice(`Not translated: ${(e as Error).message}`, 8000); }
    this.translating.delete(p.path);
    await this.noteChanged(p.path);
    if (this.path === p.path) this.draw();
  }

  private drawFoot(el: HTMLElement, p: Poem): void {
    const key = (k: string) => (Platform.isMobile ? '' : k);
    if (this.marking) {
      const all = stepsOf(p.stanzas).length, n = this.marking.at.length;
      el.createSpan({ cls: 'csrs-poem-foot-says', text: n < all ? 'Press when the lit sentence begins.' : 'Press when the poem is over.' });
      this.text(el, 'csrs-poem-main', n < all ? 'It begins' : 'It is over', key('Space'), () => this.tap());
      this.text(el, 'csrs-poem-quiet', 'Cancel', key('Esc'), () => { this.hush(); this.draw(); });
      return;
    }
    if (this.memory) {
      const done = this.memory.shown >= stepsOf(p.stanzas).length;
      if (!done) this.text(el, 'csrs-poem-quiet', 'First letters', key('H'), () => this.letters()).setAttr('aria-pressed', String(this.memory.letters));
      this.text(el, done ? 'csrs-poem-quiet' : 'csrs-poem-main', done ? 'Again' : 'Next sentence', key('Space'), () => this.uncover());
      this.text(el, 'csrs-poem-quiet', 'Done', key('Esc'), () => { this.memory = null; this.draw(); });
      return;
    }
    this.text(el, 'csrs-poem-quiet', 'Meaning', key('M'), () => this.turnMeaning()).setAttr('aria-pressed', String(this.meaning));
    const how = this.canSay(p);
    if (how) this.text(el, 'csrs-poem-quiet', this.speaking ? 'Stop' : 'Listen', key('L'), () => this.listen()).setAttr('title', how === 'recording' ? 'A recording by a person' : 'A voice of this device, not a person');
    if (this.plugin.lessons) this.text(el, 'csrs-poem-quiet', 'By heart', key('B'), () => void this.plugin.openPoemLearn(p.path)).setAttr('title', 'Learn it, a sentence at a time');
    if (this.poems.all().length > 1) this.text(el, 'csrs-poem-quiet', 'Another', key('→'), () => this.wanderOn());
  }
  private turnMeaning(): void { this.meaning = !this.meaning; this.word = null; this.draw(false, this.meaning); }

  // ---- listening ---------------------------------------------------------------------------------------------

  private link(l: string): string | null { const f = this.app.metadataCache.getFirstLinkpathDest(l, this.path ?? ''); return f ? this.app.vault.getResourcePath(f) : null; }
  private canSay(p: Poem): 'recording' | 'device' | null { return this.voice.can(p); }

  private listen(): void {
    const p = this.poem;
    if (!p) return;
    if (this.speaking) { this.hush(); this.draw(); return; }
    if (!this.voice.can(p)) return;
    this.speaking = true;
    const mine = ++this.saying;
    void this.voice.play(p, null, () => { if (this.speaking && mine === this.saying) { this.speaking = false; this.draw(); } });
    this.draw();
  }
  private hush(): void {
    if (!this.speaking && !this.marking) return;
    this.speaking = false; this.marking = null;
    this.voice.stop();
  }

  // ---- by heart ------------------------------------------------------------------------------------------------

  /** All of it covered; you say it and uncovers it sentence by sentence. Nothing is rated or logged. */
  fromMemory(): void { this.hush(); this.word = null; this.meaning = false; this.memory = { shown: 0, letters: false }; this.draw(true); }
  private uncover(): void { const m = this.memory!; if (m.shown >= stepsOf(this.poem!.stanzas).length) m.shown = 0; else m.shown++; this.draw(); }
  private letters(): void { this.memory!.letters = !this.memory!.letters; this.draw(); }
  private async stopLearning(p: Poem): Promise<void> {
    if (await this.plugin.lessons!.safely('Not saved', () => this.plugin.lessons!.stop(p.path))) new Notice('It is not asked any more. By heart takes it up again where you were.');
    this.draw();
  }

  /** The recording runs from its beginning and you press at each sentence: for one whose pauses do not tell. */
  private mark(p: Poem): void {
    this.hush(); this.word = null; this.meaning = false; this.memory = null;
    const clock = this.voice.raw(p, () => { if (this.marking) { if (this.marking.at.length === stepsOf(p.stanzas).length) this.tap(); else { this.marking = null; new Notice('The recording ended before every sentence was marked. Nothing is saved.', 8000); this.draw(); } } });
    if (!clock) return;
    this.marking = { at: [], clock };
    this.draw();
  }
  private tap(): void {
    const m = this.marking, p = this.poem;
    if (!m || !p) return;
    const t = m.clock();
    if (m.at.length < stepsOf(p.stanzas).length) { m.at.push(t); this.draw(); return; }
    this.hush();
    void this.voice.heard(p).then(({ runs }) => {
      const spans = spansFrom(m.at, t, runs);
      if (spans) { void this.saveMarks(p, spans); return; }
      new Notice('Two sentences were marked at one moment. Nothing is saved.', 8000); this.draw();
    });
  }
  private async saveMarks(p: Poem, at: Span[] | null): Promise<void> {
    try { await this.poems.edit(p.path, (t) => writeTimes(t, at)); p.times = at; if (at) new Notice('Marked. The marks are in the note’s properties.'); } catch (e) { new Notice(`Not saved: ${(e as Error).message}`, 8000); }
    this.draw();
  }

  /** The keyboard reminder: what `onKey` does now, and nothing else. */
  private keys(): Keys {
    const p = this.poem, el = this.contentEl, active = el.ownerDocument.activeElement;
    if (!p) return [];
    if (this.marking) return [[[this.marking.at.length < stepsOf(p.stanzas).length ? 'It begins' : 'It is over', ' ']], [['Cancel', 'Escape']]];
    if (this.memory) return [this.memory.shown < stepsOf(p.stanzas).length ? [['Next sentence', ' '], ['First letters', 'h']] : [['Again', ' ']], [['Done', 'Escape']]];
    if (active?.tagName === 'TEXTAREA' && el.contains(active)) return [[['Save', 'Enter']]];
    const go: Row[] = [...(this.poems.all().length > 1 ? [['Another poem', 'ArrowRight']] as Row[] : []), ...(this.poems.wander.canGoBack ? [['The one before', 'ArrowLeft']] as Row[] : [])];
    return [[['Meaning', 'm'], ...(this.canSay(p) ? [[this.speaking ? 'Stop' : 'Listen', 'l']] as Row[] : []), ...(this.plugin.lessons ? [['Learn it by heart', 'b']] as Row[] : [])], go, this.word ? [['Close the word', 'Escape']] : []];
  }

  private onKey(e: KeyboardEvent): void {
    if (this.reminder.key(e)) return;
    const t = e.target as HTMLElement | null;
    if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || t?.closest('textarea, input, .modal')) return;
    const k = letterOf(e);
    if (this.poem && (this.memory || this.marking)) {
      const on = this.marking ? { ' ': () => this.tap(), escape: () => { this.hush(); this.draw(); } }[k]
        : { ' ': () => this.uncover(), h: () => this.letters(), escape: () => { this.memory = null; this.draw(); } }[k];
      if (on) { e.preventDefault(); if (!e.repeat) on(); }
      return;
    }
    const act = { m: () => this.turnMeaning(), l: () => this.listen(), b: () => void this.plugin.openPoemLearn(this.path), arrowright: () => this.wanderOn(), arrowleft: () => this.wanderBack(), escape: () => { this.word = null; this.draw(); } }[k];
    if (!act || !this.poem || (k === 'escape' && !this.word)) return;
    e.preventDefault();
    if (!e.repeat) act();
  }
}
