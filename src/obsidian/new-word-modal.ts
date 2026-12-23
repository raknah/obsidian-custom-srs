/**
 * New vocabulary card: type or select a word, in any of your languages or in English. The
 * local model names it, DeepL and Wiktionary give it in your other languages, and you pick pictures. Every field is
 * your to correct, and nothing is written before Create. Works with any of the services missing: the fields are
 * then simply empty. No sound is searched for or downloaded.
 */
import { Modal, Notice, Setting, TFile, normalizePath, type App } from 'obsidian';
import type CanvasSrsPlugin from './main.ts';
import { conceptFileName, conceptNote, mergeIntoNote, templateLacks, BUILT_IN_TEMPLATE, type ConceptDraft } from '../core/note-text.ts';
import { lookUp, plainEnglish, KINDS, type HeadwordProposal, type Kind, type WordProposal } from '../core/new-word.ts';
import { listModels } from '../core/sentences.ts';
import type { Concept } from '../core/vocab.ts';
import { obsidianHttp } from './language.ts';
import { PicturePicker } from './picture-picker.ts';

const LAST_LANG = 'csrs-new-word-language';
const KIND_NAMES: Record<Kind, string> = { noun: 'a thing (noun)', verb: 'an action (verb)', adjective: 'a quality (adjective)', adverb: 'an adverb', function: 'a function word', other: 'other' };
const SOURCES: Record<HeadwordProposal['source'], string> = { typed: 'your word', deepl: 'DeepL', local: 'local model', wiktionary: 'Wiktionary', '': '' };
/** Requests have no timeout of their own: a model that hangs must not leave the dialog waiting for ever. */
const within = <T>(p: Promise<T>, s: number): Promise<T> => Promise.race([p, new Promise<T>((_, no) => window.setTimeout(() => no(new Error(`no answer in ${s} s`)), s * 1000))]);

interface Row { word: string; ipa: string; example: number; proposal: HeadwordProposal | null }

export class NewWordModal extends Modal {
  private readonly plugin: CanvasSrsPlugin;
  private readonly pictures: PicturePicker;
  private typed: string;
  private from = '';
  private stage: 'word' | 'looking' | 'card' = 'word';
  private english = '';
  private kind: Kind = 'noun';
  private meanings: string[] = [];
  private rows: Record<string, Row> = {};
  private found: WordProposal | null = null;
  private busy = false;
  private alive = true;
  private footer: HTMLElement | null = null;
  private nameHint: HTMLElement | null = null;

  constructor(app: App, plugin: CanvasSrsPlugin, word = '') {
    super(app);
    this.plugin = plugin;
    this.typed = word.replace(/\s+/g, ' ').trim().slice(0, 80);
    this.pictures = new PicturePicker(app, () => this.drawFooter());
  }

  onOpen(): void {
    const s = this.plugin.vocabSettings();
    this.modalEl.addClass('csrs-newword-modal');
    this.titleEl.setText('New vocabulary card');
    const last = this.app.loadLocalStorage(LAST_LANG) as string | null;
    const codes = [...s.languages.map((l) => l.code), s.base.code];
    this.from = last && codes.includes(last) ? last : (s.languages.find((l) => l.now) ?? s.languages[0] ?? s.base).code;
    this.draw();
    if (this.typed && s.languages.length) void this.look();
  }

  onClose(): void { this.alive = false; this.pictures.close(); this.contentEl.empty(); }

  // ---- drawing -------------------------------------------------------------------------------------

  private draw(): void {
    if (!this.alive) return;
    const s = this.plugin.vocabSettings();
    const el = this.contentEl;
    el.empty();
    this.footer = this.nameHint = null;
    if (!s.languages.some((l) => l.code)) { el.createEl('p', { text: 'Add a language you are learning first: Settings > Custom SRS > Languages.' }); return; }
    const bar = el.createDiv({ cls: 'csrs-picker-bar csrs-newword-bar' });
    const input = bar.createEl('input', { type: 'text', attr: { placeholder: 'A word you came across', 'aria-label': 'Word', spellcheck: 'false' } });
    input.value = this.typed;
    input.oninput = () => { this.typed = input.value; };
    input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); void this.look(); } };
    const lang = bar.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Language of the word' } });
    for (const l of [...s.languages.filter((x) => x.code), s.base]) lang.createEl('option', { value: l.code, text: l.name }).selected = l.code === this.from;
    lang.onchange = () => { this.from = lang.value; this.app.saveLocalStorage(LAST_LANG, this.from); };
    const go = bar.createEl('button', { text: this.stage === 'looking' ? 'Looking up…' : 'Look up', cls: this.stage === 'card' ? '' : 'mod-cta' });
    go.disabled = this.stage === 'looking';
    go.onclick = () => void this.look();
    if (this.stage === 'word') {
      window.setTimeout(() => input.focus(), 30);
      const p = el.createEl('p', { cls: 'csrs-muted csrs-small' });
      p.setText('Your local model names the card in English and suggests pictures; DeepL and Wiktionary give the word in your languages. Only the word itself is sent. ');
      p.createEl('a', { text: 'Fill it in by hand', href: '#' }).onclick = (e) => { e.preventDefault(); this.byHand(); };
      return;
    }
    if (this.stage === 'looking') { el.createDiv({ cls: 'csrs-newword-wait csrs-muted', text: 'Naming it, translating it and finding examples. About ten seconds; the first time longer, while the model loads.' }); return; }

    const known = this.alreadyKnown();
    if (known) {
      const box = el.createDiv({ cls: 'csrs-newword-known' });
      box.createSpan({ text: `You already have this word: ${known.path.split('/').pop()}` });
      box.createEl('button', { text: 'Open it' }).onclick = () => { this.close(); void this.plugin.openNoteAt(known.path, 1); };
    }

    new Setting(el).setName(`${s.base.name} name`).setDesc(createFragment((f) => { this.nameHint = f.createSpan(); }))
      .addText((t) => { t.setValue(this.english).onChange((v) => { this.english = v; this.drawFooter(); }); })
      .addDropdown((d) => { for (const k of KINDS) d.addOption(k, KIND_NAMES[k]); d.setValue(this.kind).onChange((v) => { this.kind = v as Kind; }); });
    if (this.meanings.length) el.createDiv({ cls: 'csrs-muted csrs-small csrs-newword-meanings', text: this.meanings.join('; ') });

    for (const l of s.languages.filter((x) => x.code)) {
      const r = (this.rows[l.code] ??= { word: '', ipa: '', example: -1, proposal: null });
      const p = r.proposal;
      const box = el.createDiv({ cls: 'csrs-newword-lang' });
      const head = box.createDiv({ cls: 'csrs-newword-row' });
      head.createSpan({ cls: 'csrs-newword-name', text: l.name });
      const w = head.createEl('input', { type: 'text', attr: { lang: l.code, dir: l.dir, 'aria-label': `${l.name} word`, placeholder: 'with its article', spellcheck: 'false' } });
      w.value = r.word;
      w.oninput = () => { r.word = w.value; note.setText(''); this.drawFooter(); };
      const ipa = head.createEl('input', { type: 'text', cls: 'csrs-newword-ipa', attr: { 'aria-label': `${l.name} IPA`, placeholder: 'IPA' } });
      ipa.value = r.ipa;
      ipa.oninput = () => { r.ipa = ipa.value; };
      const note = box.createDiv({ cls: 'csrs-muted csrs-small' });
      if (p?.word) note.setText(p.confirmed ? `${SOURCES[p.source]}; Wiktionary has it too${p.gender ? ` (${p.gender})` : ''}` : p.source === 'wiktionary' ? `From Wiktionary${p.gender ? ` (${p.gender})` : ''}` : `${SOURCES[p.source]}; ${p.options.length ? 'Wiktionary has other words: check it' : 'not checked by a dictionary'}`);
      else if (p) note.setText('Nothing found: write it, or leave it empty.');
      // No article came back (no DeepL key, or it declined). The local model's are not used: they are often wrong.
      if (p?.word && this.kind === 'noun' && !/[\s'’]/.test(r.word.trim())) note.appendText(`. Add its article, if ${l.name} has them.`);
      if (p?.options.length) {
        const chips = box.createDiv({ cls: 'csrs-chips' });
        for (const o of p.options) chips.createEl('button', { cls: 'csrs-chip', text: o, attr: { lang: l.code, title: 'Use this word' } }).onclick = () => { r.word = o; r.ipa = ''; this.draw(); };
      }
      if (p?.examples.length) {
        const list = box.createDiv({ cls: 'csrs-newword-examples' });
        p.examples.forEach((x, i) => {
          const line = list.createEl('label');
          const cb = line.createEl('input', { type: 'checkbox' });
          cb.checked = r.example === i;
          cb.onchange = () => { r.example = cb.checked ? i : -1; for (const o of Array.from(list.querySelectorAll('input'))) if (o !== cb) o.checked = false; };
          line.createSpan({ text: x.text, attr: { lang: l.code, dir: l.dir } });
        });
      }
    }
    for (const n of this.found?.notes ?? []) el.createDiv({ cls: 'csrs-muted csrs-small', text: n });

    el.createEl('h4', { cls: 'csrs-subhead', text: 'Pictures' });
    this.pictures.render(el.createDiv());
    this.footer = el.createDiv({ cls: 'csrs-newword-foot' });
    this.drawFooter();
  }

  private drawFooter(): void {
    const el = this.footer;
    if (!el) return;
    el.empty();
    const s = this.plugin.vocabSettings();
    const name = this.english.trim();
    const path = this.path();
    const there = name ? this.app.vault.getAbstractFileByPath(path) : null;
    this.nameHint?.setText(name ? `${path}${there ? ' (exists)' : ''}` : 'Also the file name.');
    const n = this.pictures.count;
    el.createSpan({ cls: 'csrs-muted csrs-small', text: n ? `${n} picture${n > 1 ? 's' : ''} chosen` : 'No picture chosen: the card then needs an example sentence.' });
    const btns = el.createDiv({ cls: 'csrs-newword-btns' });
    const ready = !this.busy && !!name && s.languages.some((l) => this.rows[l.code]?.word.trim());
    const add = (text: string, cta: boolean, act: () => void) => { const b = btns.createEl('button', { text, cls: cta ? 'mod-cta' : '' }); b.disabled = !ready; b.onclick = act; };
    if (this.busy) { btns.createSpan({ cls: 'csrs-muted', text: 'Saving…' }); return; }
    if (there instanceof TFile) {
      add('Make a separate note', false, () => void this.create('new', false));
      add('Add to that note', true, () => void this.create('merge', false));
    } else {
      add('Create and open', false, () => void this.create('new', true));
      add('Create', true, () => void this.create('new', false));
    }
  }

  // ---- looking up ----------------------------------------------------------------------------------

  private byHand(): void {
    const s = this.plugin.vocabSettings();
    if (this.from === s.base.code) this.english = this.typed.trim();
    else if (this.typed.trim()) this.rows[this.from] = { word: this.typed.trim(), ipa: '', example: -1, proposal: null };
    this.pictures.query = plainEnglish(this.english);
    this.stage = 'card';
    this.draw();
  }

  /** The model that names words: your choice, else the sentence model, else the first chat model the server has. */
  private async model(): Promise<string> {
    const { llm } = this.plugin.vocabSettings();
    if (llm.wordModel || llm.model) return llm.wordModel || llm.model;
    const all = await listModels(obsidianHttp, llm.endpoint).catch(() => []);
    return all.find((m) => !/translat/i.test(m)) ?? all[0] ?? '';
  }

  private async look(): Promise<void> {
    if (this.stage === 'looking' || this.busy) return;
    const typed = this.typed.trim();
    if (!typed) { new Notice('Write a word first.'); return; }
    const s = this.plugin.vocabSettings();
    const from = s.languages.find((l) => l.code === this.from) ?? s.base;
    this.stage = 'looking'; this.rows = {}; this.found = null;
    this.draw();
    try {
      const model = await this.model();
      const p = await within(lookUp(obsidianHttp, {
        languages: s.languages, base: s.base, naming: { endpoint: s.llm.endpoint, model },
        translate: { deeplKey: this.plugin.languages!.deeplKey, stopAt: s.deeplStopAt, llm: { endpoint: s.llm.endpoint, model: s.llm.translateModel || model } },
      }, typed, from), 120);
      if (!this.alive) return;
      this.found = p;
      this.english = p.english; this.kind = p.kind; this.meanings = from.code === s.base.code ? [] : p.meanings;
      if (p.lemma) new Notice(`${typed} is a form of ${p.lemma}: the card is for ${p.lemma}.`);
      for (const w of p.words) this.rows[w.code] = { word: w.word, ipa: w.ipa, example: w.examples.length ? 0 : -1, proposal: w };
      this.pictures.ideas = p.pictures;
      this.pictures.query = p.pictures[0] ?? plainEnglish(p.english);
      this.stage = 'card';
      this.draw();
      if (this.kind !== 'function') void this.pictures.search();
    } catch (e) {
      if (!this.alive) return;
      new Notice(`Look up stopped: ${(e as Error).message}. Fill it in by hand.`, 8000);
      this.byHand();
    }
  }

  /** A note that already has one of the words (or lists it as a form). */
  private alreadyKnown(): Concept | null {
    const lc = this.plugin.languages;
    if (!lc) return null;
    const f = (x: string) => x.normalize('NFC').toLowerCase().trim();
    const mine = Object.entries(this.rows).filter(([code, r]) => r.word.trim() && (code === this.from || this.from === this.plugin.vocabSettings().base.code));
    return lc.allConcepts().find((c) => mine.some(([code, r]) => (c.headwords[code] ?? []).some((h) => f(h) === f(r.word) || f(h).split(/\s+/).pop() === f(r.word).split(/\s+/).pop()))) ?? null;
  }

  // ---- writing -------------------------------------------------------------------------------------

  private path(k = 1): string {
    const s = this.plugin.vocabSettings();
    return normalizePath(`${s.conceptFolder}/${conceptFileName(k > 1 ? `${this.english} (${k})` : this.english, s.filePrefix)}`);
  }

  private async create(how: 'new' | 'merge', open: boolean): Promise<void> {
    if (this.busy) return;
    this.busy = true; this.drawFooter();
    const s = this.plugin.vocabSettings();
    const lc = this.plugin.languages!;
    try {
      let path = this.path();
      if (how === 'new') for (let k = 2; await this.app.vault.adapter.exists(path); k++) path = this.path(k);
      const d: ConceptDraft = { english: this.english.replace(/\s+/g, ' ').trim(), headwords: {}, ipa: {}, sentences: {}, credits: [], pos: this.kind === 'other' ? '' : this.kind, extra: this.meanings.filter((m) => plainEnglish(m).toLowerCase() !== plainEnglish(this.english).toLowerCase()).join('; ') };
      for (const l of s.languages) {
        const r = this.rows[l.code];
        const word = r?.word.trim();
        if (!word) continue;
        d.headwords[l.code] = word;
        if (r.ipa.trim()) d.ipa![l.code] = r.ipa.trim().replace(/^[/[]|[/\]]$/g, '');
        const x = r.proposal?.examples[r.example];
        if (x) { d.sentences![l.code] = [x.text]; d.credits!.push(x.credit); }
      }
      if (this.pictures.count) await lc.ensureFolder(s.mediaFolder);
      const saved = this.pictures.count ? await this.pictures.save(s.mediaFolder, path.split('/').pop()!.replace(/\.md$/, '')) : [];
      d.pictures = saved.map((x) => x.file);
      d.credits!.push(...saved.map((x) => x.credit));

      if (how === 'merge') await this.merge(path, d);
      else {
        await lc.ensureFolder(s.conceptFolder);
        const template = await this.template();
        const f = await this.app.vault.create(path, conceptNote(d, s.languages, this.plugin.noteCardSettings().property, s.base.code, s.memoryHeading, template));
        if (template.includes('<%')) await this.runTemplater(f);
      }
      this.close();
      new Notice(how === 'merge' ? `Added to ${path.split('/').pop()}` : `Created ${path.split('/').pop()}: it comes first in Learn's new words.`);
      if (open) await this.plugin.openNoteAt(path, 1);
    } catch (e) {
      new Notice(`Not finished: ${(e as Error).message}`, 8000);
      this.busy = false; this.drawFooter();
    }
  }

  /** Only what the note lacks: nothing you wrote is changed. */
  private async merge(path: string, d: ConceptDraft): Promise<void> {
    const s = this.plugin.vocabSettings();
    const f = this.app.vault.getAbstractFileByPath(path);
    if (!(f instanceof TFile)) throw new Error(`${path} is gone`);
    await this.plugin.languages!.editNote(path, (t) => mergeIntoNote(t, d, s.languages, s.base.code, s.memoryHeading));
    await this.app.fileManager.processFrontMatter(f, (fm: Record<string, unknown>) => {
      for (const [code, w] of Object.entries(d.headwords)) if (!fm[code]) fm[code] = w.includes(',') ? [w] : w;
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
export const templater = (app: App): Templater | null => templaterPlugin(app)?.templater ?? null;
/** Where Templater keeps templates, or null. */
export const templatesFolder = (app: App): string | null => templaterPlugin(app)?.settings?.templates_folder?.trim() || null;

/** Write the built-in layout as a template note for you to change. Never overwrites; returns its path. */
export async function makeTemplate(app: App, ensureFolder: (f: string) => Promise<void>, fallback: string): Promise<string> {
  const folder = templatesFolder(app) ?? fallback;
  const path = normalizePath(`${folder}/note-vocabulary.md`);
  if (!app.vault.getAbstractFileByPath(path)) { await ensureFolder(folder); await app.vault.create(path, BUILT_IN_TEMPLATE); }
  return path;
}
