/**
 * A word of the base language you came across, jargon included: its meaning is proposed from your own note,
 * then the dictionary (`plugin.words`) and Wikipedia, and you confirm or writes it. Only the word itself is sent.
 */
import { Modal, Notice, Setting, type App } from 'obsidian';
import type CanvasSrsPlugin from './main.ts';
import { definitionIn, firstParagraph, ownFields, wordKey } from '../core/own-words.ts';
import { wikipedia } from '../core/look-up.ts';
import type { Meaning } from '../core/words.ts';
import { obsidianHttp, within } from './language.ts';

const LAST_FIELD = 'csrs-own-field';
/** `last`: the note has no defining sentence, so its opening is offered after the dictionaries. */
interface Source { from: string; text: string; last?: boolean }

export class OwnWordModal extends Modal {
  private readonly plugin: CanvasSrsPlugin;
  private word: string;
  private field: string;
  private meaning = '';
  /** What you typed yourself is never replaced by something found later. */
  private written = false;
  /** How you understand it. */
  private reading = '';
  /** What the dictionary said of the word last looked up. */
  private found: Meaning | null = null;
  /** The plain form the word field was changed to, to be said. */
  private plain = '';
  private pos = '';
  private ipa = '';
  private sources: Source[] = [];
  private looked = '';
  private busy = false;
  private alive = true;

  constructor(app: App, plugin: CanvasSrsPlugin, word = '') {
    super(app);
    this.plugin = plugin;
    this.word = word;
    this.field = (app.loadLocalStorage(LAST_FIELD) as string | null) ?? '';
  }

  onOpen(): void {
    this.modalEl.addClass('csrs-ownword-modal'); this.containerEl.addClass('csrs-over');
    this.titleEl.setText('New word');
    this.draw();
    if (this.word) void this.look();
  }
  onClose(): void { this.alive = false; this.contentEl.empty(); }

  private draw(): void {
    const el = this.contentEl, p = this.plugin, lc = p.languages!;
    // An answer may come while you type: the box you are in keeps the cursor.
    const at = el.querySelectorAll('input, textarea') as unknown as ArrayLike<HTMLTextAreaElement>;
    const n = Array.from(at).indexOf(activeDocument.activeElement as HTMLTextAreaElement), sel = n < 0 ? null : [at[n].selectionStart, at[n].selectionEnd];
    el.empty();
    new Setting(el).setName('Word').addText((t) => {
      t.setValue(this.word).setPlaceholder('spike sorting').onChange((x) => { this.word = x.trim(); });
      t.inputEl.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); void this.look(); } };
      if (!this.word) window.setTimeout(() => t.inputEl.focus(), 30);
    }).addButton((b) => b.setButtonText(this.busy ? 'Looking up…' : 'Look up').setDisabled(this.busy).onClick(() => void this.look()));
    if (this.plain && this.word === this.plain) el.createEl('p', { cls: 'setting-item-description', text: `Kept under ${this.plain}.` });

    const has = this.word ? lc.ownOf(this.word) : null;
    if (has) {
      el.createEl('p', { cls: 'setting-item-description', text: `You already have ${this.word}.` });
      new Setting(el).addButton((b) => b.setButtonText('Details').onClick(() => { this.close(); p.words.details(has.concept.path); }))
        .addButton((b) => b.setButtonText('Open its note').setCta().onClick(() => { this.close(); void p.openNoteAt(has.concept.path, 1); }));
      return;
    }
    const fields = ownFields(lc.known().filter((k) => k.concept.own));
    new Setting(el).setName('Field').setDesc('Jargon of one field is a set of its own. Empty: it joins your own words.').addText((t) => {
      t.setValue(this.field).setPlaceholder('neuroscience').onChange((x) => { this.field = x.trim(); });
      const dl = el.createEl('datalist', { attr: { id: 'csrs-own-fields' } });
      for (const f of fields) dl.createEl('option', { value: f });
      t.inputEl.setAttr('list', 'csrs-own-fields');
    });
    if (this.sources.length > 1) {
      const row = new Setting(el).setName('Meaning from');
      for (const x of this.sources) row.addButton((b) => { b.setButtonText(x.from).onClick(() => { this.meaning = x.text; this.written = false; this.draw(); }); if (this.meaning === x.text) b.buttonEl.addClass('is-active'); });
    }
    const m = new Setting(el).setName('Meaning').setDesc(this.sources.length ? 'Correct it until it says what the word means to you.' : this.looked && !this.busy ? 'Nothing found. Write it in your own words.' : 'From your own note if you have one, else the dictionary or Wikipedia. Only the word is sent.');
    m.settingEl.addClass('csrs-ownword-meaning');
    m.addTextArea((t) => { t.setValue(this.meaning).onChange((x) => { this.meaning = x; this.written = !!x.trim(); add.setDisabled(!x.trim()); }); t.inputEl.rows = 4; });
    let add!: { setDisabled(d: boolean): unknown };
    const r = new Setting(el).setName('My reading').setDesc('How you understand it. You can leave it empty.');
    r.settingEl.addClass('csrs-ownword-meaning');
    r.addTextArea((t) => { t.setValue(this.reading).onChange((x) => { this.reading = x; }); t.inputEl.rows = 2; });
    new Setting(el).setDesc(`Learn asks for it from ${p.vocabSettings().study.sameDay === false ? 'tomorrow' : 'today'}.`)
      .addButton((b) => { add = b.setButtonText('Add').setCta().setDisabled(!this.word || !this.meaning.trim()).onClick(() => void this.save()); });
    if (sel) {
      const now = (el.querySelectorAll('input, textarea') as unknown as ArrayLike<HTMLTextAreaElement>)[n];
      now?.focus(); now?.setSelectionRange(sel[0], sel[1]);
    }
  }

  private async look(): Promise<void> {
    const typed = this.word.trim();
    if (!typed || this.busy) return;
    this.busy = true; this.looked = typed; this.sources = []; this.found = null; this.plain = this.pos = this.ipa = '';
    if (!this.written) this.meaning = '';
    this.draw();
    const p = this.plugin, { base: { code }, sources: asks } = p.vocabSettings();
    /** You changed the word, or closed the window: this answer is of no use. */
    const stale = () => {
      if (this.alive && this.word.trim() === typed) return false;
      this.busy = false; if (this.alive) this.draw();
      return true;
    };
    // The dictionary first: it says under which form the word is kept, and the rest is asked for that one.
    const m = await within(p.words.look(typed), 25).catch(() => null);
    if (stale()) return;
    const w = m?.word && wordKey(m.word) !== wordKey(typed) ? m.word : typed;
    const listed = p.languages!.entryOf(w);
    const [own, wiki] = await Promise.all([
      this.ownNote(w).catch(() => []),
      // What a term is may stand there even if a dictionary has it.
      m?.source !== 'wikipedia' && asks.some((s) => s.id === 'wikipedia' && s.on) ? within(wikipedia(obsidianHttp, w, code), 12).catch(() => null) : null,
    ]);
    if (stale()) return;
    if (w !== typed) this.word = this.looked = this.plain = w;
    this.found = m;
    this.pos = listed?.pos || m?.pos || '';
    this.ipa = listed?.ipa || m?.ipa || '';
    const about = wiki?.senses[0] ?? '';
    const name = { mac: 'Dictionary', wiktionary: 'Wiktionary', wikipedia: 'Wikipedia' }[m?.source ?? 'mac'], senses = (m?.senses ?? []).slice(0, 3);
    const said = senses.map((x, i) => ({ from: senses.length > 1 ? `${name} ${i + 1}` : name, text: m!.from ? `(from ${m!.from}) ${x}` : x }));
    this.sources = [...own.filter((x) => !x.last), ...(listed ? [{ from: 'Word list', text: listed.meaning }] : []), ...said, ...(about ? [{ from: 'Wikipedia', text: about }] : []), ...own.filter((x) => x.last)];
    if (!this.written) this.meaning = this.sources[0]?.text ?? '';
    this.busy = false;
    this.draw();
  }

  /** A note named like the word (or with it as an alias), or a term :: definition you wrote. */
  private async ownNote(w: string): Promise<Source[]> {
    const k = wordKey(w), out: Source[] = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
      const alias = [fm?.aliases ?? []].flat().map(String);
      if (wordKey(f.basename.replace(/[-_]+/g, ' ')) !== wordKey(w.replace(/[-_]+/g, ' ')) && !alias.some((a) => wordKey(a) === k)) continue;
      const text = await this.app.vault.cachedRead(f), said = definitionIn(text, [w, f.basename, ...alias]), t = said || firstParagraph(text);
      if (t) { out.push({ from: 'Your note', text: t, last: !said }); break; }
    }
    const card = [...(this.plugin.facts?.cards().byId.values() ?? [])].find((c) => wordKey(c.front.replace(/[*=`[\]]/g, '')) === k && c.back.trim());
    if (card) out.push({ from: 'Your flashcard', text: firstParagraph(card.back) || card.back.trim().slice(0, 400) });
    return out;
  }

  private async save(): Promise<void> {
    const w = this.word.trim(), text = this.meaning.trim(), lc = this.plugin.languages!;
    if (!w || !text || this.busy) return;
    this.busy = true;
    try {
      // Kind and sound are of the word looked up: another typed over it since takes neither.
      const same = wordKey(w) === wordKey(this.looked), set = this.field || lc.entryOf(w)?.group;
      // `from` is left out: it stands in the text already. A meaning you wrote with no dictionary behind it counts as from the open one.
      const meaning: Meaning = { word: w, pos: same ? this.pos : '', ipa: same ? this.ipa : '', senses: [text], source: (same && this.found?.source) || 'wiktionary' };
      const { isNew } = await this.plugin.words.keep({ meaning, sense: 0, reading: this.reading.trim() || undefined, set: set || undefined });
      this.app.saveLocalStorage(LAST_FIELD, this.field || null);
      new Notice(isNew ? `${w}: Learn asks for it from ${this.plugin.vocabSettings().study.sameDay === false ? 'tomorrow' : 'today'}.` : `${w}: added to its note.`);
      this.close();
    } catch (err) { this.busy = false; new Notice(`Not saved: ${(err as Error).message}`, 8000); }
  }
}
