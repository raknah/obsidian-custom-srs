/**
 * What a kept word's note says, to look over and correct: its meaning, your reading,
 * and what it is in the languages you learn. It is asked for, never in the way. What is found is only offered: nothing
 * goes into the note before you take it and saves.
 */
import { Modal, Notice, Setting, type App } from 'obsidian';
import type CanvasSrsPlugin from './main.ts';
import { headwordValue } from '../core/note-text.ts';
import { KINDS, plainEnglish, proposeWord, translationsPage, type HeadwordProposal } from '../core/new-word.ts';
import { lookupWord } from '../core/media.ts';
import type { Language } from '../core/vocab.ts';
import type { WordChange } from './words-api.ts';
import { obsidianHttp, within, wordModel } from './language.ts';

interface Row { word: string; was: string; example: string; found: HeadwordProposal | null; /** Why a service did not help. */ notes: string[]; state: 'asking' | 'done' | 'failed' }
const FROM: Record<HeadwordProposal['source'], string> = { typed: '', '': '', wiktionary: 'From Wiktionary.', deepl: 'From DeepL.', local: 'From the model on this computer: check it.' };
const same = (a: string, b: string): boolean => lookupWord(a.normalize('NFC')).trim().toLowerCase() === lookupWord(b.normalize('NFC')).trim().toLowerCase();
const text = (h: readonly string[] | undefined): string => (h ?? []).join(' | ');

export class WordDetailsModal extends Modal {
  private readonly plugin: CanvasSrsPlugin;
  private readonly path: string;
  private rows = new Map<string, Row>();
  private alive = true;
  private saving = false;
  /** What stood in the note when the window opened: only what you changed is written. */
  private was = { meaning: '', reading: '', pos: '', set: '' };
  private now = { meaning: '', reading: '', pos: '', set: '' };

  constructor(app: App, plugin: CanvasSrsPlugin, path: string) { super(app); this.plugin = plugin; this.path = path; }

  private get concept() { return this.plugin.languages?.allConcepts().find((c) => c.path === this.path) ?? null; }
  private get languages(): Language[] { return this.plugin.vocabSettings().languages.filter((l) => l.code); }

  onOpen(): void {
    const c = this.concept, s = this.plugin.vocabSettings();
    this.modalEl.addClass('csrs-ownword-modal'); this.containerEl.addClass('csrs-over');
    if (!c?.own) { this.titleEl.setText('Word details'); this.contentEl.createEl('p', { text: 'The note of this word is no longer there.' }); return; }
    const word = c.headwords[s.base.code]?.[0] ?? '';
    this.titleEl.setText(word);
    this.now = { meaning: c.own.meaning, reading: c.own.reading, pos: c.pos ?? '', set: c.own.set };
    this.was = { ...this.now };
    for (const l of this.languages) { const w = text(c.headwords[l.code]); this.rows.set(l.code, { word: w, was: w, example: '', found: null, notes: [], state: w ? 'done' : 'asking' }); }
    this.draw();
    void this.find(word, c.pos ?? '');
  }
  onClose(): void { this.alive = false; this.contentEl.empty(); }

  /** What a dictionary says of the word, never what you wrote yourself: DeepL chooses by it. '' if none can be asked. */
  private async sense(word: string): Promise<string> {
    const m = await within(this.plugin.words.look(word), 20).catch(() => null), flat = (x: string) => x.replace(/\s+/g, ' ').trim(), mine = flat(this.was.meaning);
    const kept = m?.senses.find((x) => mine.includes(flat(x)));
    return m ? `${word}: ${kept ?? m.senses.join('; ')}`.slice(0, 600) : '';
  }
  /** What the word is in the languages the note lacks. */
  private async find(word: string, pos: string): Promise<void> {
    const p = this.plugin, s = p.vocabSettings(), lack = this.languages.filter((l) => this.rows.get(l.code)?.state === 'asking');
    if (!lack.length) return;
    const deeplKey = p.languages!.deeplKey.trim();
    const [page, model, context] = await Promise.all([within(translationsPage(obsidianHttp, word), 15).catch(() => null), s.llm.translateModel || wordModel(s.llm).catch(() => ''), deeplKey ? this.sense(word) : '']);
    const translate = { deeplKey, context, stopAt: s.deeplStopAt, llm: { endpoint: s.llm.endpoint, model } };
    await Promise.all(lack.map(async (l) => {
      const r = this.rows.get(l.code)!;
      try { r.found = await within(proposeWord(obsidianHttp, { base: s.base, translate }, { english: word, kind: KINDS.find((k) => k === pos) ?? 'other', page, typed: null }, l, r.notes), 40); r.state = 'done'; } catch { r.state = 'failed'; }
      if (this.alive) this.draw();
    }));
  }

  private draw(): void {
    const el = this.contentEl, s = this.plugin.vocabSettings();
    // An answer may come while you type: the box you are in keeps the cursor.
    const boxes = (): HTMLTextAreaElement[] => Array.from(el.querySelectorAll<HTMLTextAreaElement>('input, textarea'));
    const old = boxes().find((b) => b === activeDocument.activeElement), name = old?.getAttribute('aria-label') ?? '', sel = old ? [old.selectionStart, old.selectionEnd] : [];
    el.empty();
    const area = (title: string, desc: string, key: 'meaning' | 'reading', rows: number): void => {
      const f = new Setting(el).setName(title).setDesc(desc).addTextArea((t) => { t.setValue(this.now[key]).onChange((x) => { this.now[key] = x; }); t.inputEl.rows = rows; t.inputEl.setAttr('aria-label', title); });
      f.settingEl.addClass('csrs-ownword-meaning');
    };
    area('Meaning', 'What the card asks for. Shorten it until it says what the word means to you.', 'meaning', 5);
    area('My reading', 'How you understand it.', 'reading', 2);
    if (this.languages.length) new Setting(el).setName('In your other languages').setHeading().setDesc('Kept with the word. With an example it gets a card of its own in that language.');
    if (!this.plugin.languages!.deeplKey.trim() && this.languages.some((l) => !this.rows.get(l.code)!.was)) el.createEl('p', { cls: 'setting-item-description', text: 'No DeepL key is saved in this vault. With one, rare words are found too: Settings > Custom SRS > Languages > DeepL key.' });
    for (const l of this.languages) this.language(el, l, this.rows.get(l.code)!);
    new Setting(el).setName('Kind').addText((t) => { t.setValue(this.now.pos).setPlaceholder('adjective').onChange((x) => { this.now.pos = x.trim(); }); t.inputEl.setAttr('aria-label', 'Kind'); });
    new Setting(el).setName('Field').setDesc('Jargon of one field is a set of its own.').addText((t) => { t.setValue(this.now.set).setPlaceholder('neuroscience').onChange((x) => { this.now.set = x.trim(); }); t.inputEl.setAttr('aria-label', 'Field'); });
    new Setting(el).setDesc(this.plugin.languages?.wasRead(this.plugin.languages.state().paths[this.path] ?? '') && s.study.on ? `Learn asks for it ${s.study.sameDay === false ? 'from the day after you kept it' : 'from the day you kept it'}.` : '')
      .addButton((b) => b.setButtonText('Open its note').onClick(() => { this.close(); void this.plugin.openNoteAt(this.path, 1); }))
      .addButton((b) => b.setButtonText('Save').setCta().onClick(() => void this.save()));
    const back = name ? boxes().find((b) => b.getAttribute('aria-label') === name) : null;
    if (back) { back.focus(); back.setSelectionRange(sel[0], sel[1]); }
  }

  /** With a key, why DeepL gave nothing. */
  private why(l: Language, r: Row): string { const n = r.notes.find((x) => x.includes('DeepL')); return n && this.plugin.languages!.deeplKey.trim() ? ` ${n.replace(`${l.name}: `, '').split(';')[0]}.` : ''; }

  private language(el: HTMLElement, l: Language, r: Row): void {
    const f = r.found, offers = f ? [f.word, ...f.options].filter((x, i, all) => x && all.indexOf(x) === i) : [];
    const says = r.was ? '' : r.state === 'asking' ? 'Looking it up…' : r.state === 'failed' ? 'It could not be looked up. Write it if you know it.' : offers.length ? `${f!.source === 'deepl' && same(f!.word, this.titleEl.textContent ?? '') ? 'DeepL gives it back unchanged, so it may not know it.' : FROM[f!.source]} Press a word to take it.`.trim() : `Nothing found. Write it if you know it.${this.why(l, r)}`;
    new Setting(el).setName(l.name).setDesc(says).addText((t) => {
      t.setValue(r.word).setPlaceholder('with its article').onChange((x) => { r.word = x; });
      t.inputEl.setAttr('aria-label', l.name); t.inputEl.setAttr('lang', l.code); t.inputEl.setAttr('dir', l.dir);
    });
    const chips = (all: string[], take: (x: string) => void): void => {
      const box = el.createDiv({ cls: 'csrs-chips' });
      for (const x of all) box.createEl('button', { cls: 'csrs-chip', text: x, attr: { lang: l.code } }).onclick = () => { take(x); this.draw(); };
    };
    if (!r.word.trim() && offers.length) chips(offers, (x) => { r.word = x; });
    if (!r.word.trim() || r.was) return;
    new Setting(el).setName(`${l.name} example`).addText((t) => {
      t.setValue(r.example).setPlaceholder('A sentence with the word').onChange((x) => { r.example = x; });
      t.inputEl.setAttr('aria-label', `${l.name} example`); t.inputEl.setAttr('lang', l.code); t.inputEl.setAttr('dir', l.dir); t.inputEl.addClass('csrs-input-wide');
    });
    if (!r.example.trim() && f?.examples.length && same(r.word, f.word)) chips(f.examples.slice(0, 2).map((x) => x.text), (x) => { r.example = x; });
  }

  private async save(): Promise<void> {
    if (this.saving) return;
    const c: WordChange = { words: {} }, { was, now } = this;
    for (const k of ['meaning', 'reading', 'pos', 'set'] as const) if (now[k].trim() !== was[k].trim()) c[k] = now[k].trim();
    if (c.meaning === '') { new Notice('Without a meaning there is nothing to ask for. Write one, or take the word back.', 8000); return; }
    for (const l of this.languages) {
      const r = this.rows.get(l.code)!, w = r.word.replace(/\s+/g, ' ').trim(), first = w.split('|')[0].trim(), ex = r.example.replace(/\s+/g, ' ').trim();
      if (w === r.was.trim()) continue;
      const other = first && this.plugin.languages!.allConcepts().find((x) => x.path !== this.path && (x.headwords[l.code] ?? []).some((h) => same(h, first)));
      // The same word in two notes would be asked twice.
      if (other) { new Notice(`You have ${first} already, in the note for ${plainEnglish(other.base) || other.path}. Write another word, or leave ${l.name} empty.`, 10000); return; }
      const found = r.found && first && same(first, r.found.word) ? r.found : null, x = found?.examples.find((e) => e.text === ex);
      c.words[l.code] = { value: w ? headwordValue(w) : null, ipa: found?.ipa ?? '', ...(w && ex ? { example: { text: ex, english: x?.english ?? '', credit: x?.credit ?? '' } } : {}) };
    }
    this.saving = true;
    try { await this.plugin.words.change(this.path, c); this.close(); } catch (e) { console.error('Custom SRS', e); new Notice(`Not saved: ${(e as Error).message}`, 8000); } finally { this.saving = false; }
  }
}
