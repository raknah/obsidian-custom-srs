/**
 * The picture grid used by the new-word dialog and the pictures helper: search, look, tick any number. What is
 * ticked stays ticked through further searches. Nothing is saved until `save` is called.
 */
import { Notice, TFile, normalizePath, requestUrl, type App } from 'obsidian';
import { creditLine, downloadProblem, findPictures, findPicturesOpenverse, mediaFileName, USER_AGENT, type MediaCandidate } from '../core/media.ts';
import { sha1Hex } from '../core/sha1.ts';
import { obsidianHttp } from './language.ts';

/** The type a server gave with a file, '' when it gave none. Header names come in either case. */
export const typeOf = (r: { headers: Record<string, string> }): string => Object.entries(r.headers ?? {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '';

export interface SavedPicture { file: string; credit: string }

/** Where each file came from, kept in the note's frontmatter (`media-credits`). */
export async function addCredits(app: App, path: string, saved: readonly SavedPicture[]): Promise<void> {
  const f = app.vault.getAbstractFileByPath(path);
  const credits = saved.map((x) => x.credit).filter(Boolean); // your own files need none
  if (!(f instanceof TFile) || !credits.length) return;
  await app.fileManager.processFrontMatter(f, (fm: Record<string, unknown>) => {
    const list = Array.isArray(fm['media-credits']) ? (fm['media-credits'] as unknown[]).map(String) : [];
    for (const x of credits) if (!list.includes(x)) list.push(x);
    fm['media-credits'] = list;
  });
}

export class PicturePicker {
  query = '';
  /** Searches offered as buttons (the local model's ideas). */
  ideas: string[] = [];
  private source: 'wikimedia' | 'openverse' = 'wikimedia';
  private found: MediaCandidate[] = [];
  private chosen = new Map<string, MediaCandidate>();
  private previews = new Map<string, string>();
  /** Pictures you pasted or dropped, by address. */
  private own = new Map<string, ArrayBuffer>();
  private searching = 0;
  private message = '';
  private el: HTMLElement | null = null;
  private closed = false;
  private readonly app: App;
  private readonly onChange: () => void;

  constructor(app: App, onChange: () => void = () => {}) { this.app = app; this.onChange = onChange; }

  get count(): number { return this.chosen.size; }

  render(el: HTMLElement): void {
    this.el = el;
    el.empty();
    el.addClass('csrs-picker');
    const bar = el.createDiv({ cls: 'csrs-picker-bar' });
    const input = bar.createEl('input', { type: 'text', attr: { placeholder: 'Search pictures, in English', 'aria-label': 'Search pictures' } });
    input.value = this.query;
    input.oninput = () => { this.query = input.value; };
    input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); void this.search(); } };
    const src = bar.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Where to search' } });
    for (const [v, t] of [['wikimedia', 'Wikimedia'], ['openverse', 'Openverse']] as const) src.createEl('option', { value: v, text: t }).selected = v === this.source;
    src.onchange = () => { this.source = src.value as 'wikimedia' | 'openverse'; void this.search(); };
    bar.createEl('button', { text: this.searching ? 'Searching…' : 'Search' }).onclick = () => void this.search();
    if (this.ideas.length) {
      const row = el.createDiv({ cls: 'csrs-chips' });
      for (const q of this.ideas) row.createEl('button', { cls: `csrs-chip${q === this.query ? ' is-active' : ''}`, text: q }).onclick = () => { this.query = q; void this.search(); };
    }
    if (this.message) el.createDiv({ cls: 'csrs-muted csrs-small', text: this.message });
    // What is ticked but not in this search comes first, so it can be unticked.
    const kept = [...this.chosen.values()].filter((c) => !this.found.some((f) => f.url === c.url));
    const grid = el.createDiv({ cls: 'csrs-pick-grid' });
    for (const f of [...kept, ...this.found]) {
      const cell = grid.createDiv({ cls: 'csrs-pick', attr: { tabindex: '0', role: 'checkbox', title: f.title } });
      const mark = () => { const on = this.chosen.has(f.url); cell.toggleClass('is-chosen', on); cell.setAttr('aria-checked', String(on)); };
      mark();
      const img = cell.createEl('img', { attr: { alt: f.title } });
      void this.preview(f).then((u) => { if (u) img.src = u; else cell.addClass('is-broken'); });
      cell.createDiv({ cls: 'csrs-pick-credit', text: f.source === 'own' ? 'yours' : f.licence, attr: { title: f.author } });
      const flip = () => { if (!this.chosen.delete(f.url)) this.chosen.set(f.url, f); mark(); this.onChange(); };
      cell.onclick = flip;
      cell.onkeydown = (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); flip(); } };
    }
  }

  /** A picture of your own: shown first, already ticked. */
  addOwn(c: MediaCandidate, data: ArrayBuffer): void {
    this.own.set(c.url, data);
    this.previews.set(c.preview, c.url);
    this.chosen.set(c.url, c);
    this.redraw(); this.onChange();
  }

  /** Searches that came later. Not while you are typing or choosing here: they show at the next drawing. */
  suggest(ideas: readonly string[]): void {
    const more = ideas.filter((x) => !this.ideas.includes(x));
    if (!more.length) return;
    this.ideas = [...this.ideas, ...more];
    if (!this.el?.contains(this.el.ownerDocument.activeElement)) this.redraw();
  }

  private redraw(): void { if (this.el && !this.closed) this.render(this.el); }

  async search(): Promise<void> {
    const q = this.query.trim();
    if (!q) return;
    const n = ++this.searching;
    this.message = ''; this.redraw();
    let found: MediaCandidate[] = [], message = '';
    try {
      if (this.source === 'openverse') found = await findPicturesOpenverse(obsidianHttp, q, 18);
      else {
        let why: Error | null = null;
        try { found = await findPictures(obsidianHttp, q, 18); } catch (e) { why = e as Error; }
        // Wikimedia busy or without one: ask Openverse before giving up.
        if (!found.length) {
          try { found = await findPicturesOpenverse(obsidianHttp, q, 18); } catch (e) { throw why ?? e; }
          if (found.length) message = why ? 'Wikimedia did not answer; these are from Openverse.' : 'Nothing on Wikimedia; these are from Openverse.';
        }
      }
      if (!found.length) message = 'Nothing found: try fewer or other words.';
    } catch (e) { message = (e as Error).message; }
    if (n !== this.searching || this.closed) return; // a newer search is running
    this.found = found; this.message = message; this.searching = 0;
    this.redraw();
  }

  /**
   * Openverse's thumbnail server refuses a browser's own image request but serves a plain
   * client: fetch through Obsidian's requestUrl and show from memory. Falls back to the full picture, then to nothing.
   */
  private async preview(f: MediaCandidate): Promise<string | null> {
    const hit = this.previews.get(f.preview);
    if (hit) return hit;
    for (const url of new Set([f.preview, f.url])) {
      try {
        const r = await requestUrl({ url, method: 'GET', headers: { 'User-Agent': USER_AGENT }, throw: false });
        const type = r.headers['content-type'] ?? r.headers['Content-Type'] ?? '';
        if (r.status !== 200 || !type.startsWith('image/')) continue;
        if (this.closed) return null;
        const u = URL.createObjectURL(new Blob([r.arrayBuffer], { type }));
        this.previews.set(f.preview, u);
        return u;
      } catch { /* try the next */ }
    }
    return null;
  }

  /** Download what is ticked into the media folder. A picture that fails is reported and left out. */
  async save(folder: string, name: string): Promise<SavedPicture[]> {
    const out: SavedPicture[] = [];
    for (const c of this.chosen.values()) {
      try {
        const file = mediaFileName(name, c, sha1Hex);
        const path = normalizePath(`${folder}/${file}`);
        if (!this.app.vault.getAbstractFileByPath(path)) {
          const mine = this.own.get(c.url);
          if (mine) await this.app.vault.createBinary(path, mine);
          else {
          const url = c.medium ?? c.url;
          let r = await requestUrl({ url, method: 'GET', headers: { 'User-Agent': USER_AGENT }, throw: false });
          if (r.status >= 400 && url !== c.url) r = await requestUrl({ url: c.url, method: 'GET', headers: { 'User-Agent': USER_AGENT }, throw: false });
          if (r.status >= 400) throw new Error(`answered ${r.status}`);
          const bad = downloadProblem(typeOf(r), r.arrayBuffer.byteLength);
          if (bad) throw new Error(bad);
          await this.app.vault.createBinary(path, r.arrayBuffer);
          }
        }
        out.push({ file, credit: c.source === 'own' && !c.page ? '' : creditLine(file, c) });
      } catch (e) { new Notice(`Picture not saved (${c.title}): ${(e as Error).message}`, 8000); }
    }
    return out;
  }

  close(): void {
    this.closed = true;
    for (const u of this.previews.values()) URL.revokeObjectURL(u);
    this.previews.clear();
  }
}
