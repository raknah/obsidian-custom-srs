/**
 * Pictures, sound and IPA for one word, on one sheet. Opening it searches for everything at once: pictures,
 * the thing's own sound, and for each language the IPA and native recordings the note lacks. You tick, or pastes and
 * drops your own files, and one Save writes the lot. Nothing is ticked for you and nothing is written before Save.
 */
import { Modal, Notice, Setting, normalizePath, requestUrl, type App } from 'obsidian';
import type CanvasSrsPlugin from './main.ts';
import { addPictures, setPronunciation } from '../core/note-text.ts';
import { creditLine, downloadProblem, findAudio, findIpa, findSounds, findSoundsFreesound, lookupWord, mediaFileName, ownFileKind, USER_AGENT, type MediaCandidate } from '../core/media.ts';
import { sha1Hex } from '../core/sha1.ts';
import type { Concept, Language } from '../core/vocab.ts';
import { obsidianHttp } from './language.ts';
import { plainEnglish } from '../core/new-word.ts';
import { addCredits, PicturePicker, typeOf, type SavedPicture } from './picture-picker.ts';
import { AS_TYPED, kbd } from './parts.ts';

/** A list of recordings with ticks: the thing's sounds, or one language's recordings. */
interface Sounds { found: MediaCandidate[]; chosen: Set<MediaCandidate>; busy: boolean; message: string; box: HTMLElement | null }
const sounds = (): Sounds => ({ found: [], chosen: new Set(), busy: false, message: '', box: null });
interface LangPart { lang: Language; ipa: string; ipaNow: string; ipaNote: string; rec: Sounds; ipaEl: HTMLInputElement | null; ipaNoteEl: HTMLElement | null }

export class MediaModal extends Modal {
  private readonly plugin: CanvasSrsPlugin;
  private readonly path: string;
  private readonly first: string | null;
  private readonly saved: () => void;
  private readonly pictures: PicturePicker;
  private readonly thing = sounds();
  private soundQuery = '';
  private soundSource: 'wikimedia' | 'freesound' = 'wikimedia';
  private parts: LangPart[] = [];
  /** Files you pasted or dropped, by the address of the candidate they stand for. */
  private readonly own = new Map<string, ArrayBuffer>();
  private player: HTMLAudioElement | null = null;
  private foot: HTMLElement | null = null;
  private busy = false;
  private closed = false;

  /** `first`: the language you are in, shown first. `saved`: called once the note has been written and read again. */
  constructor(app: App, plugin: CanvasSrsPlugin, path: string, first: string | null = null, saved: () => void = () => {}) {
    super(app);
    this.plugin = plugin; this.path = path; this.first = first; this.saved = saved;
    this.pictures = new PicturePicker(app, () => this.drawFoot());
  }

  private get fileName(): string { return this.path.split('/').pop()!.replace(/\.md$/, ''); }
  private get concept(): Concept | null { return this.plugin.languages?.conceptAt(this.path)?.concept ?? null; }

  onOpen(): void {
    this.modalEl.addClass('csrs-media-modal'); this.containerEl.addClass('csrs-over');
    const c = this.concept, el = this.contentEl;
    if (!c) { this.titleEl.setText('Pictures, sound and IPA'); el.createEl('p', { text: 'This note is not a concept note (frontmatter cards: vocab), or Custom SRS has not read it yet.' }); return; }
    const english = (c.base ? plainEnglish(c.base) : this.fileName).replace(/^to /i, '');
    this.pictures.query = english;
    this.soundQuery = english;
    const all = this.plugin.vocabSettings().languages.filter((l) => c.headwords[l.code]?.length);
    const now = all.filter((l) => l.now || l.code === this.first);
    const langs = (now.length ? now : all).sort((a, b) => Number(b.code === this.first) - Number(a.code === this.first));
    this.titleEl.setText(langs.map((l) => c.headwords[l.code][0]).join(', ') || this.fileName);
    this.parts = langs.map((lang) => { const ipa = c.sections[lang.code]?.ipa ?? ''; return { lang, ipa, ipaNow: ipa, ipaNote: '', rec: sounds(), ipaEl: null, ipaNoteEl: null }; });

    const scroll = el.createDiv({ cls: 'csrs-sheet-body' });
    if (!c.isFunction) {
      const pic = this.section(scroll, 'Pictures', c.pictures.length ? `${c.pictures.length} in the note already` : '');
      this.pictures.render(pic.createDiv());
      this.ownRow(pic);
      const snd = this.section(scroll, 'Its own sound', c.sounds.length ? `${c.sounds.length} in the note already` : 'a bark, a crunch: no words');
      const bar = snd.createDiv({ cls: 'csrs-picker-bar' });
      const input = bar.createEl('input', { type: 'text', attr: { 'aria-label': 'Search sounds, in English' } });
      input.value = this.soundQuery;
      input.oninput = () => { this.soundQuery = input.value; };
      input.onkeydown = (e) => { if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); void this.searchThing(); } };
      const src = bar.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Where to search for sounds' } });
      for (const [v, t] of [['wikimedia', 'Wikimedia'], ['freesound', 'Freesound (10 a day)']] as const) src.createEl('option', { value: v, text: t });
      src.onchange = () => { this.soundSource = src.value as 'wikimedia' | 'freesound'; void this.searchThing(); };
      bar.createEl('button', { text: 'Search' }).onclick = () => void this.searchThing();
      this.thing.box = snd.createDiv({ cls: 'csrs-pick-list' });
    }
    for (const p of this.parts) this.drawLanguage(scroll, c, p);
    this.foot = el.createDiv({ cls: 'csrs-sheet-foot' });
    this.drawFoot();

    this.modalEl.addEventListener('paste', (e) => { const fs = [...(e.clipboardData?.files ?? [])]; if (fs.length) { e.preventDefault(); void this.take(fs, null); } });
    this.modalEl.addEventListener('dragover', (e) => { e.preventDefault(); });
    this.modalEl.addEventListener('drop', (e) => this.dropped(e));
    this.scope.register(['Mod'], 'Enter', () => { void this.save(); return false; });

    // Everything at once, so that by the time you look it is there. Only the word goes out.
    if (!c.isFunction) { void this.pictures.search(); void this.searchThing(); }
    for (const p of this.parts) {
      if (!p.ipa) void this.lookUpIpa(p);
      if (!c.sections[p.lang.code]?.audio.length) void this.searchRecordings(c, p);
    }
  }

  onClose(): void {
    this.closed = true;
    this.player?.pause();
    this.pictures.close();
    for (const u of this.own.keys()) URL.revokeObjectURL(u);
    this.contentEl.empty();
  }

  // ---- drawing ------------------------------------------------------------------------------------

  private section(el: HTMLElement, title: string, note: string): HTMLElement {
    const s = el.createDiv({ cls: 'csrs-sheet-part' });
    const h = s.createDiv({ cls: 'csrs-sheet-title' });
    h.createSpan({ text: title });
    if (note) h.createSpan({ cls: 'csrs-muted csrs-small', text: note });
    return s;
  }

  private ownRow(el: HTMLElement): void {
    const row = el.createDiv({ cls: 'csrs-muted csrs-small csrs-sheet-own' });
    row.createSpan({ text: 'Or paste, or drop, a picture or sound here.' });
    const file = row.createEl('input', { type: 'file', attr: { accept: 'image/*,audio/*', multiple: 'true', hidden: 'true' } });
    file.onchange = () => { void this.take([...(file.files ?? [])], null); file.value = ''; };
    row.createEl('button', { cls: 'csrs-link', text: 'Choose a file' }).onclick = () => file.click();
  }

  private drawLanguage(el: HTMLElement, c: Concept, p: LangPart): void {
    const l = p.lang, audio = c.sections[l.code]?.audio ?? [];
    const box = this.section(el, `${l.name}: ${c.headwords[l.code][0]}`, '');
    box.dataset.lang = l.code;
    const row = box.createDiv({ cls: 'csrs-sheet-ipa' });
    row.createSpan({ cls: 'csrs-muted', text: 'IPA' });
    p.ipaEl = row.createEl('input', { type: 'text', cls: 'csrs-ipa', attr: { 'aria-label': `IPA, ${l.name}`, placeholder: 'looking…', ...AS_TYPED } });
    p.ipaEl.value = p.ipa;
    p.ipaEl.oninput = () => { p.ipa = p.ipaEl!.value; this.drawFoot(); };
    p.ipaNoteEl = row.createSpan({ cls: 'csrs-muted csrs-small' });
    if (audio.length) {
      const have = box.createDiv({ cls: 'csrs-pick-row' });
      this.playButton(have, () => this.plugin.languages!.resourceUrl(audio[0], c.path));
      have.createSpan({ text: `${audio.length} recording${audio.length > 1 ? 's' : ''} in the note` });
      const more = have.createEl('button', { cls: 'csrs-link', text: 'Find another' });
      more.onclick = () => { more.remove(); void this.searchRecordings(c, p); };
    }
    p.rec.box = box.createDiv({ cls: 'csrs-pick-list' });
  }

  private playButton(el: HTMLElement, url: () => string | null): void {
    const b = el.createEl('button', { cls: 'csrs-play', attr: { 'aria-label': 'Play' } });
    b.createSpan({ cls: 'csrs-play-icon' });
    b.onclick = (e) => {
      e.stopPropagation();
      const u = url();
      if (!u) { new Notice('Sound not found.'); return; }
      this.player?.pause();
      this.player = new Audio(u);
      void this.player.play().catch(() => new Notice('This recording could not be played.'));
    };
  }

  private drawSounds(s: Sounds): void {
    if (!s.box || this.closed) return;
    s.box.empty();
    const kept = [...s.chosen].filter((f) => !s.found.includes(f));
    for (const f of [...kept, ...s.found]) {
      const row = s.box.createDiv({ cls: 'csrs-pick-row', attr: { tabindex: '0', role: 'checkbox' } });
      const mark = () => { row.toggleClass('is-chosen', s.chosen.has(f)); row.setAttr('aria-checked', String(s.chosen.has(f))); };
      mark();
      this.playButton(row, () => f.url);
      row.createSpan({ cls: 'csrs-sheet-name', text: [f.native ? 'Native speaker' : f.title, f.seconds ? `${Math.max(1, Math.round(f.seconds))} s` : ''].filter(Boolean).join(', ') });
      if (f.source !== 'own') row.createSpan({ cls: 'csrs-muted csrs-small', text: f.licence, attr: { title: f.author } });
      const flip = () => { if (!s.chosen.delete(f)) s.chosen.add(f); mark(); this.drawFoot(); };
      row.onclick = flip;
      row.onkeydown = (e) => { if (e.target === row && (e.key === ' ' || (e.key === 'Enter' && !e.metaKey && !e.ctrlKey))) { e.preventDefault(); e.stopPropagation(); flip(); } };
    }
    if (s.busy) s.box.createDiv({ cls: 'csrs-muted csrs-small', text: 'Searching…' });
    else if (s.message) s.box.createDiv({ cls: 'csrs-muted csrs-small', text: s.message });
  }

  /** The IPA you would be writing for a language, or null when it is empty or the note has it already. */
  private newIpa(p: LangPart): string | null {
    const v = p.ipa.replace(/[/[\]\n]/g, '').trim();
    return v && v !== p.ipaNow ? v : null;
  }

  private drawFoot(): void {
    if (!this.foot || this.closed) return;
    const many = (n: number, w: string) => (n ? [`${n} ${w}${n > 1 ? 's' : ''}`] : []);
    const what = [...many(this.pictures.count, 'picture'), ...many(this.thing.chosen.size, 'sound'),
      ...many(this.parts.reduce((n, p) => n + p.rec.chosen.size, 0), 'recording'), ...(this.parts.some((p) => this.newIpa(p)) ? ['IPA'] : [])];
    this.foot.empty();
    new Setting(this.foot).setName(what.length ? what.join(', ') : 'Nothing chosen yet')
      .addButton((b) => { b.setButtonText(this.busy ? 'Saving…' : 'Save').setCta().setDisabled(!what.length || this.busy).onClick(() => void this.save()); if (!this.busy) kbd(b.buttonEl, '⌘↵'); b.buttonEl.addClass('csrs-has-key'); });
  }

  // ---- finding ------------------------------------------------------------------------------------

  private async fill(s: Sounds, find: () => Promise<MediaCandidate[]>, none: string): Promise<void> {
    if (s.busy) return;
    s.busy = true; s.found = []; s.message = ''; this.drawSounds(s);
    try { s.found = await find(); if (!s.found.length) s.message = none; } catch (e) { s.message = (e as Error).message; }
    s.busy = false; this.drawSounds(s);
  }

  private searchThing(): Promise<void> {
    const q = this.soundQuery.trim();
    return q ? this.fill(this.thing, () => (this.soundSource === 'freesound' ? findSoundsFreesound : findSounds)(obsidianHttp, q, 4),
      this.soundSource === 'wikimedia' ? 'None on Wikimedia. Freesound has more.' : 'None on Freesound.') : Promise.resolve();
  }

  private searchRecordings(c: Concept, p: LangPart): Promise<void> {
    return this.fill(p.rec, () => findAudio(obsidianHttp, c.headwords[p.lang.code][0], p.lang.code, { iso3: p.lang.iso3, q: p.lang.lingualibre }),
      'No native recording on Wikimedia. Drop your own here.');
  }

  private async lookUpIpa(p: LangPart): Promise<void> {
    let note = '', got: string | null = null;
    const word = lookupWord(this.concept?.headwords[p.lang.code]?.[0] ?? '');
    try { got = await findIpa(obsidianHttp, word, p.lang.name); note = got ? `${word}, from Wiktionary` : 'not on Wiktionary'; } catch (e) { note = (e as Error).message; }
    if (this.closed || !p.ipaEl) return;
    p.ipaEl.placeholder = '';
    p.ipaNoteEl?.setText(note);
    // What you typed while it was looking stays.
    if (got && !p.ipa) { p.ipa = got; p.ipaEl.value = got; }
    this.drawFoot();
  }

  // ---- your own files --------------------------------------------------------------------------------

  private dropped(e: DragEvent): void {
    e.preventDefault();
    const code = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-lang]')?.dataset.lang ?? null;
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length) { void this.take(files, code); return; }
    // From a web page a drag may carry only the picture's address.
    const src = /<img[^>]+src="(https?:[^"]+)"/i.exec(e.dataTransfer?.getData('text/html') ?? '')?.[1]?.replace(/&amp;/g, '&')
      ?? e.dataTransfer?.getData('text/uri-list').split('\n').find((u) => /^https?:/i.test(u));
    if (src) void this.fetchOne(src.trim(), code);
  }

  private async fetchOne(url: string, code: string | null): Promise<void> {
    try {
      const r = await requestUrl({ url, method: 'GET', headers: { 'User-Agent': USER_AGENT }, throw: false });
      if (r.status >= 400) throw new Error(`answered ${r.status}`);
      const bad = downloadProblem(typeOf(r), r.arrayBuffer.byteLength);
      if (bad) throw new Error(bad);
      this.add(url.split(/[?#]/)[0].split('/').pop() || 'picture', typeOf(r), r.arrayBuffer, code, url);
    } catch (e) { new Notice(`Not added: ${(e as Error).message}`); }
  }

  private async take(files: File[], code: string | null): Promise<void> {
    for (const f of files) this.add(f.name, f.type, await f.arrayBuffer(), code, '');
  }

  /** A picture goes with the pictures; a sound to the language it was dropped on, else it is the thing's own. */
  private add(name: string, type: string, data: ArrayBuffer, code: string | null, page: string): void {
    if (this.closed) return;
    const k = ownFileKind(name, type);
    if (!k) { new Notice(`${name} is not a picture or a sound.`); return; }
    const url = URL.createObjectURL(new Blob([data], { type }));
    const cand: MediaCandidate = { kind: k.kind, url, preview: url, ext: k.ext, title: name, author: 'unknown', licence: 'see page', page, source: 'own' };
    if (k.kind === 'picture') { this.pictures.addOwn(cand, data); return; }
    this.own.set(url, data);
    const s = this.parts.find((p) => p.lang.code === code)?.rec ?? (this.thing.box ? this.thing : this.parts[0]?.rec);
    if (!s) return;
    s.chosen.add(cand);
    this.drawSounds(s); this.drawFoot();
  }

  // ---- saving ---------------------------------------------------------------------------------------

  private async store(c: MediaCandidate, folder: string): Promise<SavedPicture> {
    const file = mediaFileName(this.fileName, c, sha1Hex), path = normalizePath(`${folder}/${file}`);
    if (!this.app.vault.getAbstractFileByPath(path)) {
      let data = this.own.get(c.url);
      if (!data) {
        const r = await requestUrl({ url: c.url, method: 'GET', headers: { 'User-Agent': USER_AGENT }, throw: false });
        if (r.status >= 400) throw new Error(`${c.title} answered ${r.status}`);
        const bad = downloadProblem(typeOf(r), r.arrayBuffer.byteLength);
        if (bad) throw new Error(`${c.title}: ${bad}`);
        data = r.arrayBuffer;
      }
      await this.app.vault.createBinary(path, data);
    }
    return { file, credit: c.source === 'own' && !c.page ? '' : creditLine(file, c) };
  }

  /** Files first, then one change to the note, then the credits: a failed download leaves the note as it was. */
  private async save(): Promise<void> {
    const lc = this.plugin.languages, s = this.plugin.vocabSettings();
    if (this.busy || !lc || !this.foot?.querySelector('button.mod-cta:not([disabled])')) return;
    this.busy = true; this.drawFoot();
    try {
      await lc.ensureFolder(s.mediaFolder);
      const things: SavedPicture[] = [];
      for (const x of this.thing.chosen) things.push(await this.store(x, s.mediaFolder));
      const langs: { p: LangPart; files: SavedPicture[] }[] = [];
      for (const p of this.parts) { const files: SavedPicture[] = []; for (const x of p.rec.chosen) files.push(await this.store(x, s.mediaFolder)); langs.push({ p, files }); }
      const wanted = this.pictures.count;
      const pics = wanted ? await this.pictures.save(s.mediaFolder, this.fileName) : [];
      if (pics.length < wanted) throw new Error(`${wanted - pics.length} of ${wanted} pictures could not be saved: untick or try again`);
      await lc.editNote(this.path, (t) => {
        let out = addPictures(t, [...pics, ...things].map((x) => x.file));
        for (const { p, files } of langs) {
          const ipa = this.newIpa(p);
          if (ipa || files.length) out = setPronunciation(out, p.lang, ipa, files.map((x) => x.file), s.base.code, s.memoryHeading);
        }
        return out;
      });
      await addCredits(this.app, this.path, [...pics, ...things, ...langs.flatMap((x) => x.files)]);
      await lc.reread(this.path);
      this.close();
      this.saved();
    } catch (e) {
      new Notice(`Not saved: ${(e as Error).message}`, 8000);
      this.busy = false; this.drawFoot();
    }
  }
}
