/**
 * Dialogs for language cards: the importer, and adding a language to notes that exist. A new word has its own
 * (new-word-modal.ts), and so have pictures, sound and IPA (media-sheet.ts).
 * Each writes only when you press the button that says what it will write.
 */
import { Component, MarkdownRenderer, Modal, Notice, Setting, TFile, getFrontMatterInfo, normalizePath, type App } from 'obsidian';
import type CanvasSrsPlugin from './main.ts';
import { conceptNote, headwordValue, setPronunciation } from '../core/note-text.ts';
import { guessColumns, planImport, readJson, readTable, type ColumnMap, type Field, type Table } from '../core/importers.ts';
import type { Concept, Language } from '../core/vocab.ts';
import { obsidianHttp } from './language.ts';
import { translateMany } from '../core/sentences.ts';
import { plainEnglish } from '../core/new-word.ts';

// ---- basic words -------------------------------------------------------------------------------------

/** Your reference list of basic words, over whatever you are doing. The note is the list: edit it there. */
export class BasicWordsModal extends Modal {
  private readonly plugin: CanvasSrsPlugin;
  private readonly rendered = new Component();
  constructor(app: App, plugin: CanvasSrsPlugin) { super(app); this.plugin = plugin; }

  async onOpen(): Promise<void> {
    this.titleEl.setText('Basic words');
    this.modalEl.addClass('csrs-basic-modal'); this.containerEl.addClass('csrs-over');
    this.rendered.load();
    const paths = this.plugin.languages?.basicPaths() ?? [];
    if (!paths.length) { this.contentEl.createEl('p', { text: 'No list yet. A note with cards: basic-words in its frontmatter, a heading per language and a line per word, is one.' }); return; }
    for (const path of paths) {
      const f = this.app.vault.getAbstractFileByPath(path);
      if (!(f instanceof TFile)) continue;
      const text = await this.app.vault.cachedRead(f);
      await MarkdownRenderer.render(this.app, text.slice(getFrontMatterInfo(text).contentStart), this.contentEl.createDiv({ cls: 'csrs-basic-list' }), path, this.rendered);
      new Setting(this.contentEl).addButton((b) => b.setButtonText('Edit the list').onClick(() => { this.close(); void this.plugin.openNoteAt(path, 1); }));
    }
  }
  onClose(): void { this.rendered.unload(); this.contentEl.empty(); }
}

// ---- import ------------------------------------------------------------------------------------------

const FIELDS: Record<Field, string> = { english: 'English (file name)', headword: 'Word', ipa: 'IPA', sentences: 'Sentences', audio: 'Sound files', pictures: 'Pictures', memory: 'Memory', pos: 'Part of speech', forms: 'Inflected forms', rank: 'Frequency rank', notes: 'Notes for the back', meanings: 'More English meanings', extra: 'Keep as a note', ignore: 'Ignore' };

export class ImportModal extends Modal {
  private readonly plugin: CanvasSrsPlugin;
  private table: Table | null = null;
  private map: ColumnMap[] = [];
  private fileName = '';

  constructor(app: App, plugin: CanvasSrsPlugin) { super(app); this.plugin = plugin; }

  onOpen(): void { this.titleEl.setText('Import vocabulary'); this.modalEl.addClass('csrs-import-modal'); this.containerEl.addClass('csrs-over'); this.draw(); }
  onClose(): void { this.contentEl.empty(); }

  private draw(): void {
    const el = this.contentEl;
    el.empty();
    const s = this.plugin.vocabSettings();
    el.createEl('p', { cls: 'setting-item-description', text: 'CSV or TSV with a header row, JSON (an array of objects), or Anki: File > Export > Notes in Plain Text. Anki packages (.apkg) are not read. One note per row, named by the English column, in ' + s.conceptFolder + '. Existing notes are never changed.' });
    const input = el.createEl('input', { attr: { type: 'file', accept: '.csv,.tsv,.txt,.json' } });
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      try {
        const text = await f.text();
        this.fileName = f.name;
        this.table = /\.json$/i.test(f.name) ? readJson(text) : readTable(text);
        this.map = guessColumns(this.table.headers, s.languages, s.base.code);
      } catch (e) { new Notice(`Could not read ${f.name}: ${(e as Error).message}`); this.table = null; }
      this.draw();
    };
    const t = this.table;
    if (!t) return;
    el.createEl('h4', { text: `${this.fileName}: ${t.rows.length} rows` });
    const langOpts = Object.fromEntries(s.languages.map((l) => [l.code, l.name]));
    t.headers.forEach((h, i) => {
      const sample = t.rows.slice(0, 2).map((r) => (r[i] ?? '').replace(/<[^>]+>/g, ' ').slice(0, 40)).join(' | ');
      const row = new Setting(el).setName(h || `Column ${i + 1}`).setDesc(sample);
      row.addDropdown((d) => d.addOptions(FIELDS).setValue(this.map[i].field).onChange((v) => { this.map[i] = { field: v as Field, lang: this.map[i].lang ?? s.languages[0]?.code }; this.draw(); }));
      if (['headword', 'ipa', 'sentences', 'audio', 'forms', 'rank', 'notes'].includes(this.map[i].field) && s.languages.length) {
        row.addDropdown((d) => d.addOptions(langOpts).setValue(this.map[i].lang ?? s.languages[0].code).onChange((v) => { this.map[i] = { ...this.map[i], lang: v }; this.draw(); }));
      }
    });
    const existing = new Set(this.app.vault.getMarkdownFiles().filter((f) => f.parent?.path === normalizePath(s.conceptFolder)).map((f) => f.name.toLowerCase()));
    const plan = planImport(t, this.map, existing, this.plugin.vocabSettings().filePrefix);
    const sum = el.createDiv({ cls: 'csrs-import-sum' });
    sum.createEl('p', { text: `Will create ${plan.notes.length} note${plan.notes.length === 1 ? '' : 's'}${plan.skipped.length ? `; ${plan.skipped.length} rows skipped` : ''}.` });
    if (plan.notes.length) sum.createEl('p', { cls: 'setting-item-description', text: `First: ${plan.notes.slice(0, 6).map((n) => n.file).join(', ')}${plan.notes.length > 6 ? ', …' : ''}` });
    if (plan.skipped.length) sum.createEl('p', { cls: 'setting-item-description', text: `Skipped: ${plan.skipped.slice(0, 8).map((x) => `row ${x.row} (${x.reason})`).join(', ')}${plan.skipped.length > 8 ? ', …' : ''}` });
    const missing = plan.media.filter((m) => !this.app.metadataCache.getFirstLinkpathDest(m, ''));
    if (missing.length) sum.createEl('p', { cls: 'mod-warning', text: `${missing.length} picture or sound file${missing.length > 1 ? 's are' : ' is'} not in the vault yet (e.g. ${missing.slice(0, 3).join(', ')}). From Anki, copy them from its collection.media folder into the vault.` });
    new Setting(el).addButton((b) => b.setButtonText(`Create ${plan.notes.length} notes`).setCta().setDisabled(!plan.notes.length).onClick(async () => {
      if (b.disabled) return;
      b.setDisabled(true);
      const lc = this.plugin.languages!;
      const prop = this.plugin.noteCardSettings().property;
      const done = new Set<number>();
      let made = 0;
      try {
        await lc.ensureFolder(s.conceptFolder);
        for (const n of plan.notes) {
          const path = normalizePath(`${s.conceptFolder}/${n.file}`);
          if (!this.app.vault.getAbstractFileByPath(path)) {
            lc.mine.add(path);
            await this.app.vault.create(path, conceptNote(n.draft, s.languages, prop, s.base.code, s.memoryHeading));
            made++;
            if (made % 100 === 0) b.setButtonText(`${made} of ${plan.notes.length}…`);
          }
          done.add(n.row);
        }
      } catch (e) {
        // The rows already made leave the table, so pressing Create again makes the rest and no second copies.
        t.rows = t.rows.filter((_, i) => !done.has(i + 1));
        new Notice(`Stopped after ${made} note${made === 1 ? '' : 's'}: ${(e as Error).message}. Press Create again for the rest.`, 0);
        this.draw();
        return;
      }
      new Notice(`Created ${made} concept note${made === 1 ? '' : 's'} in ${s.conceptFolder}. Each is met in Learn, a few a day.`);
      this.close();
    }));
  }
}

// ---- Add a language to the notes ---------------------------------------------------------------------

/**
 * A language added later (German after Greek): every vocabulary note without a word in it is listed with its
 * English word. A proposal can be asked for (DeepL, else the local model: "the apple" -> "der Apfel"); you
 * corrects and confirms. Writes the headword into the frontmatter and an empty section before Memory.
 * Never changes a word already there; an empty field is skipped.
 */
/** The most frequent words first, whichever language ranks them; words without a rank before those. */
const rankOf = (c: Concept) => Math.min(...Object.values(c.rank), Infinity) === Infinity ? 0 : Math.min(...Object.values(c.rank));
/** Shown and proposed at a time: a list of thousands cannot be checked in one go. */
const PAGE = 100;

export class AddLanguageModal extends Modal {
  private readonly plugin: CanvasSrsPlugin;
  private lang: Language | null = null;
  private words = new Map<string, string>();
  private busy = false;

  constructor(app: App, plugin: CanvasSrsPlugin) { super(app); this.plugin = plugin; }

  onOpen(): void {
    const s = this.plugin.vocabSettings();
    this.lang = s.languages.find((l) => l.now && this.missing(l).length) ?? s.languages.find((l) => this.missing(l).length) ?? s.languages[0] ?? null;
    this.titleEl.setText('Add a language to your vocabulary notes');
    this.draw();
  }

  private missing(l: Language): Concept[] {
    return this.plugin.languages!.allConcepts().filter((c) => !c.headwords[l.code]?.length && !(c.own && Object.keys(c.headwords).length === 1)) // a word you study in the base language itself is not one to translate
      .sort((a, b) => rankOf(a) - rankOf(b) || (a.base < b.base ? -1 : 1));
  }

  private draw(): void {
    const s = this.plugin.vocabSettings();
    const el = this.contentEl;
    el.empty();
    el.addClass('csrs-modal', 'csrs-addlang-modal');
    if (!s.languages.length) { el.createEl('p', { text: 'Add the language first: Settings > Custom SRS > Languages.' }); return; }
    new Setting(el).setName('Language').setDesc('Languages are added in Settings > Custom SRS > Languages.').addDropdown((d) => {
      for (const l of s.languages) d.addOption(l.code, `${l.name} (${this.missing(l).length} notes without it)`);
      d.setValue(this.lang?.code ?? '').onChange((v) => { this.lang = s.languages.find((l) => l.code === v) ?? null; this.words.clear(); this.draw(); });
    });
    const l = this.lang;
    if (!l) return;
    const all = this.missing(l);
    const list = all.slice(0, PAGE);
    if (!list.length) { el.createEl('p', { cls: 'setting-item-description', text: `Every vocabulary note has a ${l.name} word.` }); return; }
    new Setting(el).setName(`Propose ${l.name} words`).setDesc('Sends only the English words, with "the" before things so the article comes back. DeepL first, else the local model. Check each one.' + (all.length > PAGE ? ` The first ${PAGE} of ${all.length}, most frequent first; the next come once these are added.` : ''))
      .addButton((b) => b.setButtonText(this.busy ? 'Asking…' : 'Propose').setDisabled(this.busy).onClick(() => void this.propose(list, l)));
    let count = () => {}; // the button below follows what is typed
    const box = el.createDiv({ cls: 'csrs-addlang-list' });
    for (const c of list) {
      const row = box.createDiv({ cls: 'csrs-addlang-row' });
      row.createSpan({ cls: 'csrs-addlang-en', text: c.base.split('\n')[0] || c.path.split('/').pop()!, attr: { title: c.path } });
      const inp = row.createEl('input', { type: 'text', attr: { lang: l.code, dir: l.dir, placeholder: l.code === 'de' ? 'der Apfel' : '' } });
      inp.value = this.words.get(c.path) ?? '';
      inp.oninput = () => { this.words.set(c.path, inp.value); count(); };
    }
    new Setting(el).setDesc(`Writes ${l.code}: into the frontmatter and a ## ${l.code} section before ${s.memoryHeading}. Empty rows are left alone.`)
      .addButton((b) => {
        b.setCta().onClick(() => this.write(l));
        count = () => { const n = [...this.words.values()].filter((v) => v.trim()).length; b.setButtonText(`Add to ${n} note${n === 1 ? '' : 's'}`).setDisabled(!n || this.busy); };
        count();
      });
  }

  private async propose(list: Concept[], l: Language): Promise<void> {
    const s = this.plugin.vocabSettings();
    const lc = this.plugin.languages!;
    this.busy = true; this.draw();
    let note = '';
    const ask = list.map((c) => ({ c, en: plainEnglish(c.base) })).filter((x) => x.en && !this.words.get(x.c.path)?.trim());
    try {
      const got = await translateMany(obsidianHttp, { deeplKey: lc.deeplKey, stopAt: s.deeplStopAt, llm: { endpoint: s.llm.endpoint, model: s.llm.translateModel || s.llm.model } },
        ask.map(({ c, en }) => (s.base.code === 'en' && (c.pos === 'noun' || (!c.pos && !/^to /i.test(en) && !c.isFunction)) ? `the ${en}` : en)), s.base, l);
      got.forEach((r, i) => { this.words.set(ask[i].c.path, r.text.replace(/[.!]$/, '').trim()); if (r.note) note = r.note; });
    } catch (e) { note = (e as Error).message; }
    if (!this.alive) return;
    this.busy = false;
    if (note) new Notice(`Proposals: ${note}`);
    this.draw();
  }

  private async write(l: Language): Promise<void> {
    const s = this.plugin.vocabSettings();
    const lc = this.plugin.languages!;
    if (this.busy) return;
    this.busy = true;
    let done = 0;
    const failed: string[] = [];
    for (const c of this.missing(l)) {
      const w = this.words.get(c.path)?.trim();
      if (!w) continue;
      const f = this.app.vault.getAbstractFileByPath(c.path);
      if (!(f instanceof TFile)) continue;
      try {
        await this.app.fileManager.processFrontMatter(f, (fm: Record<string, unknown>) => { if (!fm[l.code]) fm[l.code] = w.includes('|') ? headwordValue(w) : w; });
        await lc.editNote(c.path, (t) => setPronunciation(t, l, null, [], s.base.code, s.memoryHeading));
        this.words.delete(c.path);
        done++;
      } catch (e) { failed.push(`${f.name} (${(e as Error).message})`); }
    }
    this.busy = false;
    new Notice(`${l.name} added to ${done} note${done === 1 ? '' : 's'}.${failed.length ? ` Not written: ${failed.slice(0, 5).join(', ')}${failed.length > 5 ? `, and ${failed.length - 5} more` : ''}. Their words are kept here.` : ''}`, failed.length ? 0 : undefined);
    if (this.alive) this.draw();
  }

  private alive = true;
  onClose(): void { this.alive = false; this.contentEl.empty(); }
}
