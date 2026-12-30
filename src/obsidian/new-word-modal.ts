/**
 * Add a word: type it any way, Enter, look,
 * Cmd+Enter, and the window is ready for the next one. The dictionary answers; the local model may improve the English
 * name after that, never over something you typed. Nothing is written before Add. Works with any of the services missing.
 */
import { Modal, Notice, Platform, Scope, TFile, normalizePath, setIcon, type App } from 'obsidian';
import type CanvasSrsPlugin from './main.ts';
import { addEnglish, conceptFileName, conceptNote, headwordList, headwordValue, mergeIntoNote, templateLacks, BUILT_IN_TEMPLATE, type ConceptDraft } from '../core/note-text.ts';
import { lookUp, nameWord, plainEnglish, proposeWord, translationsPage, KINDS, type HeadwordProposal, type Kind, type LookUpConfig } from '../core/new-word.ts';
import { lookupWord } from '../core/media.ts';
import type { Concept, Language } from '../core/vocab.ts';
import { hasGreek } from '../core/greek-search.ts';
import type { WordHit } from '../core/word-search.ts';
import { obsidianHttp, wordModel, within } from './language.ts';
import { PicturePicker } from './picture-picker.ts';
import { AS_TYPED } from './parts.ts';

const LAST_LANG = 'csrs-new-word-language';
const RECENT = 'csrs-new-word-recent';
const KIND_NAMES: Record<Kind, string> = { noun: 'a thing (noun)', verb: 'an action (verb)', adjective: 'a quality (adjective)', adverb: 'an adverb', function: 'a function word', other: 'other' };

/** `has`: the note already has the word in this language, so it is shown and not asked for. */
interface Row { word: string; ipa: string; example: string; english: string; has: boolean; hasIpa: boolean; proposal: HeadwordProposal | null }
interface Recent { path: string; word: string; english: string }
/** Language -> sentence -> its English. */
type English = Record<string, Record<string, string>>;
interface Card {
  /** The note you have for the word, or null for a new one. */
  concept: Concept | null;
  typed: string; english: string; kind: Kind; meanings: string[]; inDictionary: boolean; notes: string[];
  rows: Record<string, Row>;
  /** What you changed yourself: an answer that comes later leaves it alone. */
  touched: Set<'english' | 'kind'>;
}

const withEnglish = (text: string, languages: readonly Language[], e: English): string =>
  languages.reduce((t, l) => (e[l.code] ? addEnglish(t, l, (x) => (e[l.code][x] ? { text: e[l.code][x], machine: false } : null)).text : t), text);
const newRow = (p: HeadwordProposal | null = null, word = ''): Row => ({ word: p?.word ?? word, ipa: p?.ipa ?? '', example: p?.examples[0]?.text ?? '', english: p?.examples[0]?.english ?? '', has: false, hasIpa: false, proposal: p });
const same = (a: string, b: string) => a.normalize('NFC').trim().toLowerCase() === b.normalize('NFC').trim().toLowerCase();

export class NewWordModal extends Modal {
  private readonly plugin: CanvasSrsPlugin;
  private pictures: PicturePicker;
  private typed: string;
  private code = '';
  private card: Card | null = null;
  /** Each look up has a number: an answer to an earlier one is dropped. */
  private turn = 0;
  private looking = false;
  private saving = false;
  private alive = true;
  /** The text you were last asked about: Enter again takes it as typed. */
  private asked = '';
  private timer = 0;
  private box!: HTMLInputElement;
  private lang!: HTMLSelectElement;
  private says!: HTMLElement;
  private learn!: HTMLElement;
  private body!: HTMLElement;
  private recent!: HTMLElement;
  private foot: HTMLElement | null = null;
  /** The IPA fields of the card, by language. */
  private ipaBoxes = new Map<string, HTMLInputElement>();

  /** `code`: the language of the word, when it comes from a text in that language. */
  constructor(app: App, plugin: CanvasSrsPlugin, word = '', code = '') {
    super(app);
    this.plugin = plugin;
    this.code = code;
    this.typed = word.replace(/\s+/g, ' ').trim().slice(0, 80);
    this.pictures = new PicturePicker(app, () => this.drawFoot());
    // A scope of its own, because Obsidian's closes the window on every Escape.
    this.scope = new Scope(app.scope);
    this.scope.register([], 'Escape', () => { if (this.card || this.looking || this.box?.value) this.clear(); else this.close(); return false; });
    this.scope.register(['Mod'], 'Enter', () => { void this.add(); return false; });
  }

  onOpen(): void {
    const s = this.plugin.vocabSettings(), el = this.contentEl;
    this.modalEl.addClass('csrs-newword-modal'); this.containerEl.addClass('csrs-over');
    this.titleEl.setText('Add a word');
    el.empty();
    const mine = s.languages.filter((l) => l.code);
    if (!mine.length || !this.plugin.languages) { el.createEl('p', { text: mine.length ? 'Custom SRS is still starting. Try again in a moment.' : 'Add a language you are learning first: Settings > Custom SRS > Languages.' }); return; }
    const last = this.app.loadLocalStorage(LAST_LANG) as string | null;
    const all = [...mine.map((l) => l.code), s.base.code];
    this.code = all.includes(this.code) ? this.code : last && all.includes(last) ? last : (mine.find((l) => l.now) ?? mine[0]).code;

    const bar = el.createDiv({ cls: 'csrs-add-bar' });
    this.box = bar.createEl('input', { type: 'text', cls: 'csrs-add-box', attr: { 'aria-label': 'Word', ...AS_TYPED, enterkeyhint: 'search' } });
    this.box.value = this.typed;
    this.box.oninput = () => this.onType();
    this.box.onkeydown = (e) => { if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.isComposing) { e.preventDefault(); void this.look(); } };
    this.lang = bar.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Language of the word' } });
    for (const l of [...mine, s.base]) this.lang.createEl('option', { value: l.code, text: l.name });
    this.lang.onchange = () => { this.setLanguage(this.lang.value); this.box.focus(); if (this.box.value.trim()) this.onType(); };
    this.learn = el.createDiv({ cls: 'csrs-chips' });
    const mod = Platform.isMacOS ? '\u2318' : 'Ctrl+';
    const keys = el.createDiv({ cls: 'csrs-add-keys' });
    for (const [k, t] of [['\u21a9', 'look up'], [`${mod}\u21a9`, 'add'], ['esc', 'clear']]) { const x = keys.createSpan(); x.createEl('kbd', { text: k }); x.appendText(` ${t}`); }
    this.says = el.createDiv({ cls: 'csrs-add-says', attr: { 'aria-live': 'polite' } });
    this.body = el.createDiv();
    this.recent = el.createDiv({ cls: 'csrs-add-recent' });
    this.setLanguage(this.code);
    this.drawRecent();
    window.setTimeout(() => this.box.focus(), 30);
    if (this.typed) void this.look();
  }

  onClose(): void { this.alive = false; window.clearTimeout(this.timer); this.pictures.close(); this.contentEl.empty(); }

  // ---- the box ---------------------------------------------------------------------------------------

  private setLanguage(code: string): void {
    this.code = code; this.lang.value = code; this.asked = '';
    this.app.saveLocalStorage(LAST_LANG, code);
    this.box.placeholder = code === 'el' ? (Platform.isPhone ? 'Greek or Latin letters' : 'A Greek word, in Greek or Latin letters') : `A word in ${this.name(code)}`;
    void this.plugin.wordSearch(code); // the word list is read now, not at the first letter
    this.offerLearn();
  }
  private name(code: string): string { const s = this.plugin.vocabSettings(); return s.languages.find((l) => l.code === code)?.name ?? s.base.name; }

  /** A word of your own language typed here asks how to say it in another; you may want to learn the word itself. */
  private offerLearn(): void {
    this.learn.empty();
    const s = this.plugin.vocabSettings(), word = this.box.value.replace(/\s+/g, ' ').trim();
    if (!word || this.code !== s.base.code) return;
    this.learn.createEl('button', { cls: 'csrs-chip', text: `Learn this ${s.base.name} word` }).onclick = () => { this.plugin.ownWord(word); this.close(); };
  }

  private onType(): void {
    window.clearTimeout(this.timer);
    this.offerLearn();
    this.asked = '';
    if (this.box.value.trim().length < 2) { this.says.empty(); return; }
    this.timer = window.setTimeout(() => {
      const q = this.box.value.trim(), code = this.code;
      if (!this.alive || !q) return;
      // Asked each time: a word note may have moved or changed while the window is open.
      void this.plugin.wordSearch(code).then((x) => { if (this.alive && this.code === code && this.box.value.trim() === q && !this.looking && !this.card) this.say('', x.search(q)); });
    }, 90);
  }

  /** A line under the box: a few words, and what you can press. */
  private say(text: string, hits: readonly WordHit[] = []): HTMLElement {
    this.says.empty();
    if (text) this.says.createSpan({ text });
    for (const h of hits) {
      const b = this.says.createEl('button', { cls: 'csrs-chip csrs-add-hit' });
      if (h.path) setIcon(b.createSpan({ cls: 'csrs-add-tick', attr: { 'aria-label': 'You have it' } }), 'check');
      b.createSpan({ text: h.word, attr: { lang: this.code } });
      if (h.note) b.createSpan({ cls: 'csrs-add-note', text: plainEnglish(h.note) });
      b.onclick = () => { this.box.value = h.word; this.offerLearn(); if (h.path) this.showOwn(h.path); else void this.look(h.word); };
    }
    return this.says;
  }

  /** `next`: what you have typed for the next word already. */
  private clear(next = ''): void {
    this.turn++; this.looking = false; this.card = null; this.asked = ''; this.typed = '';
    window.clearTimeout(this.timer);
    if (this.box.value !== next) this.box.value = next;
    this.offerLearn();
    this.says.empty(); this.body.empty(); this.foot = null;
    this.drawRecent();
    this.box.focus();
  }

  // ---- looking up ------------------------------------------------------------------------------------

  /** `word`: one you picked, already a dictionary's spelling. */
  private async look(word = ''): Promise<void> {
    window.clearTimeout(this.timer);
    const typed = this.box.value.trim(), s = this.plugin.vocabSettings(), lc = this.plugin.languages;
    if (!typed || this.saving || !lc) return;
    if (Platform.isMobile) this.box.blur(); // the keyboard would cover what comes
    if (hasGreek(typed) && this.code !== 'el' && s.languages.some((l) => l.code === 'el')) this.setLanguage('el');
    const code = this.code, turn = ++this.turn;
    const search = await this.plugin.wordSearch(code); // kept by the plugin, and new again once the notes changed
    if (turn !== this.turn || !this.alive) return;
    let others: WordHit[] = [];
    if (!word) {
      const r = this.asked === typed && hasGreek(typed) ? { word: typed, others: [] } : search.resolve(typed);
      if ('none' in r) {
        this.showNothing();
        const a = this.say('No Greek word sounds like that. Type it in Greek letters, or ').createEl('a', { text: `look it up as ${s.base.name}`, href: '#' });
        a.onclick = (e) => { e.preventDefault(); this.setLanguage(s.base.code); void this.look(); };
        return;
      }
      if ('pick' in r) { this.showNothing(); this.asked = typed; this.say('Which one?', r.pick); if (hasGreek(typed)) this.says.createSpan({ text: 'Enter again keeps it as typed.' }); return; }
      word = r.word; others = r.others;
    }
    const mine = search.own(word);
    if (mine) { this.showOwn(mine); if (others.length) this.say('Also sounds like', others); return; }

    this.looking = true; this.card = null; this.foot = null;
    this.say(others.length ? 'Also sounds like' : '', others);
    this.body.empty(); this.recent.empty();
    this.body.createDiv({ cls: 'csrs-newword-wait csrs-muted', text: `Looking up ${word}\u2026` });
    const from = s.languages.find((l) => l.code === code) ?? s.base, isBase = code === s.base.code;
    try {
      // A word of your own language is looked up in what you are learning now; any other only in its own language.
      const now = s.languages.filter((l) => l.code && l.now), languages = isBase ? (now.length ? now : s.languages.filter((l) => l.code)) : [from as Language];
      const p = await within(lookUp(obsidianHttp, { ...this.config(await this.model()), languages, naming: null }, word, from), 60);
      if (turn !== this.turn || !this.alive) return;
      this.looking = false;
      const lemma = p.lemma && search.own(p.lemma);
      if (lemma) { this.showOwn(lemma); this.say(`${word} is a form of ${p.lemma}.`); return; }
      if (p.lemma) this.say(`${word} is a form of ${p.lemma}.`);
      this.card = { concept: null, typed: p.lemma ?? word, english: p.english, kind: p.kind, meanings: isBase ? [] : p.meanings, inDictionary: p.inDictionary, notes: p.notes, rows: Object.fromEntries(p.words.map((w) => [w.code, newRow(w)])), touched: new Set() };
      this.freshPictures(p.english, p.pictures);
      this.draw(true);
      if (p.kind !== 'function') void this.pictures.search();
      void this.improve(turn, from, isBase);
    } catch (e) {
      if (turn !== this.turn || !this.alive) return;
      this.looking = false;
      this.card = { concept: null, typed: word, english: isBase ? word : '', kind: 'noun', meanings: [], inDictionary: true, notes: [`Nothing could be looked up (${(e as Error).message}). Fill it in yourself.`], rows: isBase ? {} : { [code]: newRow(null, word) }, touched: new Set() };
      if (isBase) for (const l of s.languages) if (l.code && l.now) this.card.rows[l.code] = newRow();
      this.freshPictures(this.card.english, []);
      this.draw(true);
    }
  }

  private showNothing(): void { this.looking = false; this.card = null; this.foot = null; this.body.empty(); }

  /** The local model's name for the word and its picture searches, when they come. You have the card already. */
  private async improve(turn: number, from: { code: string; name: string }, isBase: boolean): Promise<void> {
    const c = this.card;
    if (!c) return;
    try {
      const model = await this.model();
      const n = await within(nameWord(obsidianHttp, { endpoint: this.plugin.vocabSettings().llm.endpoint, model }, c.typed, from.name, c.meanings), 60);
      if (turn !== this.turn || !this.alive || this.saving || this.card !== c) return;
      this.pictures.suggest(n.pictures);
      if (isBase || c.touched.has('english') || c.inDictionary && c.english) return;
      // Only a word the dictionary lacks is renamed: its own meaning is surer than the model's.
      c.english = n.english;
      if (!c.touched.has('kind')) c.kind = n.kind;
      if (!this.body.contains(activeDocument.activeElement)) this.draw(false); else { const e = this.body.querySelector<HTMLInputElement>('.csrs-add-english'); if (e && e !== activeDocument.activeElement) e.value = c.english; }
      this.drawFoot();
    } catch { /* the card stands without it */ }
  }

  private config(model: string): Omit<LookUpConfig, 'languages' | 'naming'> {
    const s = this.plugin.vocabSettings();
    return { base: s.base, translate: { deeplKey: this.plugin.languages!.deeplKey, stopAt: s.deeplStopAt, llm: { endpoint: s.llm.endpoint, model: s.llm.translateModel || model } } };
  }
  /** The model that names words: your choice, else the sentence model, else the first chat model the server has. */
  private model(): Promise<string> { return wordModel(this.plugin.vocabSettings().llm); }

  private freshPictures(english: string, ideas: string[]): void {
    this.pictures.close();
    this.pictures = new PicturePicker(this.app, () => this.drawFoot());
    this.pictures.ideas = ideas;
    this.pictures.query = ideas[0] ?? plainEnglish(english).replace(/^to /i, '');
  }

  /** A word you have: its note as it is, and room for what it lacks. */
  private showOwn(path: string): void {
    const c = this.plugin.languages?.allConcepts().find((x) => x.path === path);
    if (!c) { this.say('The note for this word was moved or deleted just now. Press Enter to look again.'); return; }
    this.turn++; this.looking = false; this.says.empty(); this.recent.empty();
    const rows: Record<string, Row> = {};
    for (const l of this.plugin.vocabSettings().languages) if (c.headwords[l.code]?.length) rows[l.code] = { ...newRow(null, c.headwords[l.code][0]), ipa: c.sections[l.code]?.ipa ?? '', has: true, hasIpa: !!c.sections[l.code]?.ipa };
    this.card = { concept: c, typed: this.box.value.trim(), english: c.base.split('\n')[0].trim(), kind: 'other', meanings: [], inDictionary: true, notes: [], rows, touched: new Set() };
    this.freshPictures(c.base, []);
    this.draw(true);
    if (!c.pictures.length && !c.isFunction) void this.pictures.search();
  }

  // ---- the card --------------------------------------------------------------------------------------

  private draw(focus: boolean): void {
    const c = this.card, el = this.body, s = this.plugin.vocabSettings();
    el.empty(); this.recent.empty(); this.foot = null; this.ipaBoxes.clear();
    if (!c) return;
    if (c.concept) {
      const has = el.createDiv({ cls: 'csrs-newword-known' });
      has.createSpan({ text: `You have this word${c.concept.pictures.length ? '' : ', without a picture'}.` });
      has.createEl('button', { text: 'Open its note' }).onclick = () => { this.close(); void this.plugin.openNoteAt(c.concept!.path, 1); };
    }
    // The language you typed first; the others only once you ask for them, unless the note has them.
    const shown = s.languages.filter((l) => l.code && c.rows[l.code]).sort((a, b) => Number(b.code === this.code) - Number(a.code === this.code));
    shown.forEach((l, i) => this.drawRow(el, l, c, i === 0, shown.length > 1));
    if (!shown.length) this.drawEnglish(el.createDiv({ cls: 'csrs-add-head' }), c);
    if (!c.inDictionary) el.createDiv({ cls: 'csrs-muted csrs-small', text: `Wiktionary does not have ${c.typed}. Check the spelling${shown.length === 1 && c.kind === 'noun' ? ' and its article' : ''}.` });
    for (const n of c.notes) el.createDiv({ cls: 'csrs-muted csrs-small', text: n });

    const pics = el.createDiv({ cls: 'csrs-add-pictures' });
    if (c.concept?.pictures.length) {
      const row = pics.createDiv({ cls: 'csrs-add-has' });
      for (const x of c.concept.pictures) { const u = this.plugin.languages!.resourceUrl(x, c.concept.path); if (u) row.createEl('img', { attr: { src: u, alt: '' } }); }
    }
    this.pictures.render(pics.createDiv());

    const more = el.createEl('details', { cls: 'csrs-add-more' });
    more.createEl('summary', { text: 'Details' });
    if (c.meanings.length) more.createDiv({ cls: 'csrs-muted csrs-small', text: c.meanings.join('; ') });
    for (const l of shown) {
      const r = c.rows[l.code], f = more.createDiv({ cls: 'csrs-add-field' });
      f.createSpan({ text: shown.length > 1 ? `${l.name} IPA` : 'IPA' });
      const i = f.createEl('input', { type: 'text', attr: { 'aria-label': `${l.name} IPA`, ...AS_TYPED } });
      this.ipaBoxes.set(l.code, i);
      i.value = r.ipa; i.disabled = r.hasIpa; i.oninput = () => { r.ipa = i.value; this.drawFoot(); };
    }
    if (!c.concept) {
      const f = more.createDiv({ cls: 'csrs-add-field' });
      f.createSpan({ text: 'Kind' });
      const k = f.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Kind of word' } });
      for (const x of KINDS) k.createEl('option', { value: x, text: KIND_NAMES[x] }).selected = x === c.kind;
      k.onchange = () => { c.kind = k.value as Kind; c.touched.add('kind'); };
    }
    const rest = s.languages.filter((l) => l.code && !c.rows[l.code]);
    if (rest.length) {
      const f = el.createDiv({ cls: 'csrs-chips csrs-add-others' });
      for (const l of rest) { const b = f.createEl('button', { cls: 'csrs-chip', text: `Also in ${l.name}` }); b.onclick = () => { b.disabled = true; b.setText(`${l.name}\u2026`); void this.also(l); }; }
    }
    this.foot = el.createDiv({ cls: 'csrs-newword-foot' });
    this.drawFoot();
    if (focus && Platform.isMobile) this.box.blur();
    else if (focus) { const f = el.querySelector<HTMLInputElement>(c.concept ? '.csrs-add-example' : '.csrs-add-english'); f?.focus(); if (!c.concept) f?.select(); }
  }

  private drawRow(el: HTMLElement, l: Language, c: Card, first: boolean, label: boolean): void {
    const r = c.rows[l.code], box = el.createDiv({ cls: 'csrs-add-lang' }), p = r.proposal;
    if (label) box.createDiv({ cls: 'csrs-label', text: l.name });
    const head = box.createDiv({ cls: 'csrs-add-head' });
    const w = head.createEl('input', { type: 'text', cls: 'csrs-add-word', attr: { lang: l.code, dir: l.dir, 'aria-label': `${l.name} word`, placeholder: 'with its article', ...AS_TYPED } });
    w.value = r.word; w.readOnly = r.has; w.oninput = () => { r.word = w.value; keep(); this.drawFoot(); };
    if (first) this.drawEnglish(head, c);
    if (p?.options.length && p.source !== 'typed') {
      const chips = box.createDiv({ cls: 'csrs-chips' });
      for (const o of p.options) chips.createEl('button', { cls: 'csrs-chip', text: o, attr: { lang: l.code, title: 'Use this word' } }).onclick = () => { r.word = o; r.ipa = ''; r.example = r.english = ''; this.draw(false); };
    }
    if (r.has && !first) return; // your other languages are shown, and asked for nothing
    const ex = box.createDiv({ cls: 'csrs-add-sentence' });
    const t = ex.createEl('input', { type: 'text', cls: 'csrs-add-example', attr: { lang: l.code, dir: l.dir, 'aria-label': `${l.name} example`, placeholder: r.has && c.concept?.sections[l.code]?.sentences.length ? 'Another example' : 'An example sentence', ...AS_TYPED } });
    const e = ex.createEl('input', { type: 'text', attr: { 'aria-label': 'The example in English', placeholder: 'In English' } });
    t.value = r.example; e.value = r.english;
    /** The sound and the example found for a word go when you write another in its place, and come back with it. What you typed yourself stays. */
    const keep = () => {
      const found = p?.examples[0];
      if (!p?.word) return;
      const it = same(lookupWord(r.word), lookupWord(p.word)), i = this.ipaBoxes.get(l.code);
      if (p.ipa && r.ipa === (it ? '' : p.ipa)) { r.ipa = it ? p.ipa : ''; if (i) i.value = r.ipa; }
      if (it ? found && !r.example : p.examples.some((x) => x.text === r.example)) { r.example = t.value = it ? found!.text : ''; r.english = e.value = it ? found!.english ?? '' : ''; }
    };
    t.oninput = () => { r.example = t.value; this.drawFoot(); };
    e.oninput = () => { r.english = e.value; };
    const all = p?.examples ?? [];
    if (all.length > 1) {
      const b = ex.createEl('button', { cls: 'csrs-add-next', attr: { 'aria-label': 'Another example' } });
      setIcon(b, 'refresh-cw');
      b.onclick = () => { const x = all[(all.findIndex((y) => y.text === r.example) + 1) % all.length]; r.example = t.value = x.text; r.english = e.value = x.english ?? ''; this.drawFoot(); };
    }
  }

  private drawEnglish(head: HTMLElement, c: Card): void {
    const e = head.createEl('input', { type: 'text', cls: 'csrs-add-english', attr: { autocapitalize: 'off', 'aria-label': `${this.plugin.vocabSettings().base.name} name`, placeholder: `In ${this.plugin.vocabSettings().base.name}` } });
    e.value = c.english; e.readOnly = !!c.concept;
    e.oninput = () => { c.english = e.value; c.touched.add('english'); this.drawFoot(); };
  }

  /** The same thing in one more of your languages. */
  private async also(l: Language): Promise<void> {
    const c = this.card, turn = this.turn;
    if (!c) return;
    let p: HeadwordProposal | null = null;
    try {
      const model = await this.model();
      p = await within((async () => proposeWord(obsidianHttp, this.config(model), { english: c.english, kind: c.concept ? (KINDS.find((k) => k === c.concept!.pos) ?? 'other') : c.kind, page: await translationsPage(obsidianHttp, c.english), typed: null }, l))(), 60);
    } catch { /* an empty row, for you to fill */ }
    if (turn !== this.turn || !this.alive || this.card !== c || c.rows[l.code]) return;
    c.rows[l.code] = newRow(p);
    this.draw(false);
  }

  // ---- adding ----------------------------------------------------------------------------------------

  /** Where Add would write: your note for the word, a note of the same English name that lacks this language, or a new one. */
  private target(): { path: string; how: 'new' | 'merge'; onto: Concept | null } {
    const c = this.card!, s = this.plugin.vocabSettings();
    if (c.concept) return { path: c.concept.path, how: 'merge', onto: c.concept };
    const at = (k: number) => normalizePath(`${s.conceptFolder}/${conceptFileName(k > 1 ? `${c.english} (${k})` : c.english, s.filePrefix)}`);
    const there = this.app.vault.getAbstractFileByPath(at(1)), onto = there ? this.plugin.languages!.allConcepts().find((x) => x.path === at(1)) ?? null : null;
    const words = Object.entries(c.rows).filter(([, r]) => r.word.trim());
    if (onto && !words.some(([code, r]) => (onto.headwords[code] ?? []).length && !onto.headwords[code].some((h) => headwordList(r.word).some((x) => same(h, x))))) return { path: at(1), how: 'merge', onto };
    let k = 1;
    while (this.app.vault.getAbstractFileByPath(at(k))) k++;
    return { path: at(k), how: 'new', onto: null };
  }

  /** Whether there is anything to write. */
  private ready(): boolean {
    const c = this.card;
    if (!c || this.saving) return false;
    const rows = Object.values(c.rows);
    if (c.concept) return this.pictures.count > 0 || rows.some((r) => r.example.trim() || (!r.has && r.word.trim()) || (!r.hasIpa && r.has && r.ipa.trim()));
    return !!c.english.trim() && rows.some((r) => r.word.trim());
  }

  private drawFoot(): void {
    const el = this.foot, c = this.card;
    if (!el || !c) return;
    el.empty();
    const n = this.pictures.count, t = c.english.trim() ? this.target() : null;
    const joins = t?.how === 'merge' && !c.concept ? `Joins your note for ${plainEnglish(t.onto!.base)} (${Object.values(t.onto!.headwords).map((h) => h[0]).filter(Boolean).join(', ')}).` : '';
    el.createSpan({ cls: 'csrs-muted csrs-small', text: [joins, n ? `${n} picture${n > 1 ? 's' : ''} chosen.` : ''].filter(Boolean).join(' ') });
    const b = el.createDiv({ cls: 'csrs-newword-btns' }).createEl('button', { cls: 'mod-cta', text: this.saving ? 'Adding\u2026' : c.concept ? 'Add to its note' : 'Add' });
    b.disabled = !this.ready();
    b.onclick = () => void this.add();
  }

  private async add(): Promise<void> {
    const c = this.card, lc = this.plugin.languages;
    if (!c || !lc || !this.ready()) return;
    const typed = this.box.value;
    this.saving = true; this.drawFoot();
    const s = this.plugin.vocabSettings(), { path, how } = this.target();
    try {
      const d: ConceptDraft = { english: c.english.replace(/\s+/g, ' ').trim(), headwords: {}, ipa: {}, sentences: {}, credits: [], pos: c.kind === 'other' ? '' : c.kind, extra: c.meanings.filter((m) => plainEnglish(m).toLowerCase() !== plainEnglish(c.english).toLowerCase()).join('; ') };
      const english: English = {};
      for (const l of s.languages) {
        const r = c.rows[l.code], word = r?.word.trim();
        if (!word) continue;
        d.headwords[l.code] = word;
        if (r.ipa.trim() && !r.hasIpa) d.ipa![l.code] = r.ipa.trim().replace(/^[/[]|[/\]]$/g, '');
        const text = r.example.replace(/\s+/g, ' ').trim();
        if (!text) continue;
        d.sentences![l.code] = [text];
        if (r.english.trim()) english[l.code] = { [text]: r.english.trim() };
        const from = r.proposal?.examples.find((x) => x.text === text);
        if (from) d.credits!.push(from.credit);
      }
      if (this.pictures.count) {
        await lc.ensureFolder(s.mediaFolder);
        const saved = await this.pictures.save(s.mediaFolder, path.split('/').pop()!.replace(/\.md$/, ''));
        d.pictures = saved.map((x) => x.file);
        d.credits!.push(...saved.map((x) => x.credit).filter(Boolean));
      }
      if (how === 'merge') await this.merge(path, d, english);
      else {
        await lc.ensureFolder(s.conceptFolder);
        const template = await this.template();
        lc.mine.add(path);
        const f = await this.app.vault.create(path, withEnglish(conceptNote(d, s.languages, this.plugin.noteCardSettings().property, s.base.code, s.memoryHeading, template), s.languages, english));
        if (template.includes('<%')) await this.runTemplater(f);
      }
      const word = d.headwords[this.code] ?? Object.values(d.headwords)[0] ?? d.english;
      this.remember({ path, word, english: plainEnglish(d.english) });
      new Notice(how === 'merge' ? `Added to ${plainEnglish(d.english)}.` : `${word} added. Learn shows it next.`);
      this.saving = false;
      if (!this.alive) return;
      this.freshPictures('', []);
      this.setLanguage(this.code);
      const next = this.box.value === typed ? '' : this.box.value;
      this.clear(next);
      if (next) this.onType();
    } catch (e) {
      this.saving = false;
      new Notice(`Not added: ${(e as Error).message}`, 8000);
      if (this.alive) this.drawFoot();
    }
  }

  // ---- what you added last, on this device --------------------------------------------------------------

  private recents(): Recent[] { const x = this.app.loadLocalStorage(RECENT) as unknown; return Array.isArray(x) ? (x as Recent[]).filter((r) => r && typeof r.path === 'string') : []; }
  private remember(r: Recent): void { this.app.saveLocalStorage(RECENT, [r, ...this.recents().filter((x) => x.path !== r.path)].slice(0, 8)); }
  private drawRecent(): void {
    const el = this.recent, l = this.recents().filter((r) => this.app.vault.getAbstractFileByPath(r.path));
    el.empty();
    if (!l.length || this.card) return;
    el.createDiv({ cls: 'csrs-label', text: 'Added last' });
    for (const r of l) {
      const b = el.createEl('button', { cls: 'csrs-add-row', attr: { title: 'Open its note' } });
      b.createSpan({ text: r.word }); b.createSpan({ cls: 'csrs-muted', text: r.english });
      b.onclick = () => { this.close(); void this.plugin.openNoteAt(r.path, 1); };
    }
  }

  // ---- writing ---------------------------------------------------------------------------------------

  /** Only what the note lacks: nothing you wrote is changed. */
  private async merge(path: string, d: ConceptDraft, english: English): Promise<void> {
    const s = this.plugin.vocabSettings();
    const f = this.app.vault.getAbstractFileByPath(path);
    if (!(f instanceof TFile)) throw new Error(`${path} is gone`);
    await this.plugin.languages!.editNote(path, (t) => withEnglish(mergeIntoNote(t, d, s.languages, s.base.code, s.memoryHeading), s.languages, english));
    await this.app.fileManager.processFrontMatter(f, (fm: Record<string, unknown>) => {
      for (const [code, w] of Object.entries(d.headwords)) if (!fm[code]) fm[code] = headwordValue(w);
      if (!d.credits?.length) return;
      const list = Array.isArray(fm['media-credits']) ? (fm['media-credits'] as unknown[]).map(String) : [];
      fm['media-credits'] = [...list, ...d.credits.filter((c) => !list.includes(c))];
    });
  }

  /** Your template note, or the built-in layout when none is set, it is missing, or it would not make a card. */
  private async template(): Promise<string> {
    const p = this.plugin.vocabSettings().template.trim();
    if (!p) return BUILT_IN_TEMPLATE;
    const f = this.app.vault.getAbstractFileByPath(normalizePath(/\.md$/i.test(p) ? p : `${p}.md`));
    if (!(f instanceof TFile)) { new Notice(`Template ${p} not found: used the built-in layout.`, 8000); return BUILT_IN_TEMPLATE; }
    const t = await this.app.vault.cachedRead(f);
    const lacks = templateLacks(t);
    if (lacks.length) { new Notice(`The template lacks ${lacks.map((x) => `{{${x}}}`).join(', ')}: used the built-in layout.`, 8000); return BUILT_IN_TEMPLATE; }
    return t;
  }

  /** Run the template's own Templater commands on the new note. Words put into it can never be commands (note-text.ts). */
  private async runTemplater(f: TFile): Promise<void> {
    const t = templater(this.app);
    if (!t) { new Notice('The template has Templater commands, but Templater is not on: they are left in the note.', 8000); return; }
    await t.overwrite_file_commands(f);
  }
}

interface Templater { overwrite_file_commands(f: TFile, active?: boolean): Promise<void> }
interface TemplaterPlugin { templater?: Templater; settings?: { templates_folder?: string } }
const templaterPlugin = (app: App) => (app as unknown as { plugins?: { plugins?: Record<string, TemplaterPlugin> } }).plugins?.plugins?.['templater-obsidian'];
/** Templater's own object, or null when it is off. */
const templater = (app: App): Templater | null => templaterPlugin(app)?.templater ?? null;
/** Where Templater keeps templates, or null. */
const templatesFolder = (app: App): string | null => templaterPlugin(app)?.settings?.templates_folder?.trim() || null;

/** Write the built-in layout as a template note for you to change. Never overwrites; returns its path. */
export async function makeTemplate(app: App, ensureFolder: (f: string) => Promise<void>, fallback: string): Promise<string> {
  const folder = templatesFolder(app) ?? fallback;
  const path = normalizePath(`${folder}/note-vocabulary.md`);
  if (!app.vault.getAbstractFileByPath(path)) { await ensureFolder(folder); await app.vault.create(path, BUILT_IN_TEMPLATE); }
  return path;
}
