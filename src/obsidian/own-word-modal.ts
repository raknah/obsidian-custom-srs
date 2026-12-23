/**
 * A word of the base language you came across, jargon included: its meaning is proposed from your own note,
 * then Wiktionary and Wikipedia, and you confirm or writes it. Only the word itself is sent.
 */
import { Modal, Notice, Setting, type App } from 'obsidian';
import type CanvasSrsPlugin from './main.ts';
import { definitionIn, firstParagraph, ownFields, wordKey } from '../core/own-words.ts';
import { dictionaryEntry } from '../core/new-word.ts';
import { ipaFromHtml, USER_AGENT, wiktionaryPage } from '../core/media.ts';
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
    this.modalEl.addClass('csrs-ownword-modal');
    this.titleEl.setText('New word');
    this.draw();
    if (this.word) void this.look();
  }
  onClose(): void { this.alive = false; this.contentEl.empty(); }

  private draw(): void {
    const el = this.contentEl, p = this.plugin, lc = p.languages!, s = p.vocabSettings();
    el.empty();
    new Setting(el).setName('Word').addText((t) => {
      t.setValue(this.word).setPlaceholder('spike sorting').onChange((x) => { this.word = x.trim(); });
      t.inputEl.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); void this.look(); } };
      if (!this.word) window.setTimeout(() => t.inputEl.focus(), 30);
    }).addButton((b) => b.setButtonText(this.busy ? 'Looking up…' : 'Look up').setDisabled(this.busy).onClick(() => void this.look()));

    const has = this.word ? lc.ownOf(this.word) : null;
    if (has) {
      el.createEl('p', { cls: 'setting-item-description', text: `You already have ${this.word}.` });
      new Setting(el).addButton((b) => b.setButtonText('Open its note').setCta().onClick(() => { this.close(); void p.openNoteAt(has.concept.path, 1); }));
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
    const m = new Setting(el).setName('Meaning').setDesc(this.sources.length ? 'Correct it until it says what the word means to you.' : this.looked && !this.busy ? 'Nothing found. Write it in your own words.' : 'From your own note if you have one, else Wiktionary or Wikipedia. Only the word is sent.');
    m.settingEl.addClass('csrs-ownword-meaning');
    m.addTextArea((t) => { t.setValue(this.meaning).onChange((x) => { this.meaning = x; this.written = !!x.trim(); add.setDisabled(!x.trim()); }); t.inputEl.rows = 4; });
    let add!: { setDisabled(d: boolean): unknown };
    new Setting(el).setDesc('Learn shows it next, and it counts once you have written a sentence with it.')
      .addButton((b) => { add = b.setButtonText('Add').setCta().setDisabled(!this.word || !this.meaning.trim()).onClick(() => void this.save()); });
    if (s.study.on === false) el.createEl('p', { cls: 'mod-warning', text: `${s.base.name} is not switched on in Languages.` });
  }

  private async look(): Promise<void> {
    const w = this.word.trim();
    if (!w || this.busy) return;
    this.busy = true; this.looked = w; this.sources = []; this.pos = this.ipa = '';
    if (!this.written) this.meaning = '';
    this.draw();
    const p = this.plugin, code = p.vocabSettings().base.code, name = p.vocabSettings().base.name;
    const listed = p.languages!.entryOf(w);
    const own = await this.ownNote(w).catch(() => []);
    const [dict, page, wiki] = await Promise.allSettled([
      within(dictionaryEntry(obsidianHttp, w, code), 12), within(wiktionaryPage(obsidianHttp, w), 12),
      within(obsidianHttp({ url: `https://${code}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(w.replace(/ /g, '_'))}`, method: 'GET', headers: { 'Api-User-Agent': USER_AGENT } }), 12),
    ]);
    if (!this.alive || this.word.trim() !== w) { this.busy = false; if (this.alive) this.draw(); return; }
    const d = dict.status === 'fulfilled' ? dict.value : null;
    this.pos = listed?.pos || (d?.kinds.find((k) => k !== 'other' && k !== 'function') ?? '');
    this.ipa = listed?.ipa || (page.status === 'fulfilled' && page.value ? ipaFromHtml(page.value, name) ?? '' : '');
    const j = wiki.status === 'fulfilled' && wiki.value.status < 400 ? wiki.value.json as { type?: string; extract?: string } | null : null;
    const about = j?.type === 'standard' ? (j.extract ?? '').split(/(?<=[.!?])\s+(?=\p{Lu})/u).slice(0, 2).join(' ').slice(0, 400) : '';
    this.sources = [...own.filter((x) => !x.last), ...(listed ? [{ from: 'Word list', text: listed.meaning }] : []), ...(d?.meanings[0] ? [{ from: 'Wiktionary', text: d.meanings[0] }] : []), ...(about ? [{ from: 'Wikipedia', text: about }] : []), ...own.filter((x) => x.last)];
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
    const card = (await this.plugin.listNoteCards()).find((c) => wordKey(c.front.replace(/[*=`[\]]/g, '')) === k && c.back.trim());
    if (card) out.push({ from: 'Your flashcard', text: firstParagraph(card.back) || card.back.trim().slice(0, 400) });
    return out;
  }

  private async save(): Promise<void> {
    const w = this.word.trim(), lc = this.plugin.languages!;
    if (!w || !this.meaning.trim() || this.busy) return;
    this.busy = true;
    try {
      const e = lc.entryOf(w);
      await lc.makeOwnNote({ word: w, set: this.field || e?.group || '', pos: this.pos, ipa: this.ipa, meaning: this.meaning.trim(), near: e?.near ?? [], sentences: e?.sentence ? [{ text: e.sentence, mine: false }] : [], meant: '' });
      if (wordKey(w) in (lc.state().known[lc.settings.base.code] ?? {})) await lc.setKnown(w, false);
      this.app.saveLocalStorage(LAST_FIELD, this.field || null);
      await lc.sync();
      this.plugin.refresh();
      new Notice(`${w} is among your next new words.`);
      this.close();
    } catch (err) { this.busy = false; new Notice(`Not saved: ${(err as Error).message}`, 8000); }
  }
}
