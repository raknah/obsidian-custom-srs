// A drill: a temporary deck chosen by a search, worked through once and discarded.
// Ratings of cards that are due count as reviews; the rest is practice: misses kept, schedule unchanged.

import { Modal, Setting, type App } from 'obsidian';
import type CanvasSrsPlugin from './main.ts';
import { matches, parseQuery } from '../core/browse-query.ts';
import { canvasSearchRows } from './browser.ts';

/** The presets offered as chips: one search each. */
export const PRESETS: { label: string; q: string }[] = [
  { label: 'Signed off today', q: 'is:today' },
  { label: 'Missed last time', q: 'is:missed' },
  { label: 'Often missed', q: 'lapses>2' },
  { label: 'Flagged', q: 'flag:any' },
  { label: 'Due', q: 'is:due' },
  { label: 'Still learning', q: 'is:learning' },
  { label: 'Everything signed off', q: '' },
];

export type Order = 'random' | 'lapses' | 'listed';

export interface DrillPick { cids: string[]; matched: number; unread: number }

/**
 * Signed-off canvases for a drill, in the chosen order (unread ones cannot be drilled: nothing to recall yet). From the
 * dashboard a drill follows What counts, like every number there; from the browser it takes exactly what was chosen.
 */
export function pickDrill(plugin: CanvasSrsPlugin, o: { query: string; paths: string[] | null; order: Order; limit: number }, all = canvasSearchRows(plugin.engine!)): DrillPick {
  const eng = plugin.engine!;
  let rows = all.filter((x) => !x.r.hidden);
  if (o.paths) { const want = new Set(o.paths); rows = rows.filter((x) => want.has(x.r.path)); }
  else {
    const counting = new Set(eng.countingPaths());
    const terms = parseQuery(o.query);
    rows = rows.filter((x) => counting.has(x.r.path) && plugin.inScope(x.r.path) && matches(x.s, terms));
  }
  const ok = rows.filter((x) => x.r.cid && x.r.signedOff);
  if (o.order === 'random') {
    for (let i = ok.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ok[i], ok[j]] = [ok[j], ok[i]]; }
  } else if (o.order === 'lapses') ok.sort((a, b) => b.r.lapses - a.r.lapses || (a.r.name < b.r.name ? -1 : 1));
  else ok.sort((a, b) => (a.r.name < b.r.name ? -1 : 1));
  return { cids: ok.slice(0, o.limit).map((x) => x.r.cid!), matched: ok.length, unread: rows.length - ok.length };
}

export class DrillModal extends Modal {
  private readonly plugin: CanvasSrsPlugin;
  private limit = 50;
  private order: Order = 'random';
  private countEl: HTMLElement | null = null;
  private startBtn: HTMLButtonElement | null = null;

  /** The canvases chosen in the browser. (A drill by search is a sheet on the Canvases page.) */
  private readonly paths: string[];

  constructor(app: App, plugin: CanvasSrsPlugin, paths: string[]) {
    super(app);
    this.plugin = plugin;
    this.paths = paths;
  }

  onOpen(): void {
    const eng = this.plugin.engine;
    this.modalEl.addClass('csrs-drill-modal'); this.containerEl.addClass('csrs-over');
    this.setTitle('New drill');
    const el = this.contentEl;
    if (!eng) { el.setText('Custom SRS is still loading.'); return; }
    el.createEl('p', { cls: 'csrs-muted csrs-small', text: 'A temporary deck: go through it once and it is gone. Cards that are due count as reviews; the rest is practice, which keeps your misses and leaves the schedule alone.' });

    new Setting(el).setName('At most').setDesc('Canvases in this drill.').addText((t) => {
      t.inputEl.type = 'number'; t.inputEl.min = '1'; t.inputEl.addClass('csrs-num-input');
      t.setValue(String(this.limit)).onChange((v) => { const n = Math.floor(Number(v)); if (n > 0) { this.limit = n; this.recount(); } });
    });
    new Setting(el).setName('Order').addDropdown((d) => d
      .addOptions({ random: 'Shuffled', lapses: 'Most missed first', listed: 'As listed (by name)' })
      .setValue(this.order).onChange((v) => { this.order = v as Order; }));

    const foot = el.createDiv({ cls: 'csrs-modal-foot' });
    this.countEl = foot.createDiv({ cls: 'csrs-muted csrs-small' });
    const btns = foot.createDiv({ cls: 'csrs-modal-buttons' });
    btns.createEl('button', { text: 'Cancel' }).onclick = () => this.close();
    this.startBtn = btns.createEl('button', { cls: 'mod-cta', text: 'Start drill' });
    this.startBtn.onclick = () => this.start();
    this.recount();
  }

  private found() { return pickDrill(this.plugin, { query: '', paths: this.paths, order: this.order, limit: this.limit }); }

  private recount(): void {
    if (!this.countEl) return;
    const f = this.found();
    const parts = [`${f.matched} signed-off canvas${f.matched === 1 ? '' : 'es'} match`];
    if (f.matched > this.limit) parts.push(`the first ${this.limit} go in`);
    if (f.unread) parts.push(`${f.unread} unread left out`);
    this.countEl.setText(`${parts.join(', ')}.`);
    if (this.startBtn) {
      this.startBtn.disabled = !f.cids.length;
      this.startBtn.setText(f.cids.length ? `Drill ${f.cids.length}` : 'Start drill');
    }
  }

  private start(): void {
    const f = this.found();
    if (!f.cids.length) return;
    this.close();
    void this.plugin.startDrill(f.cids, 'Chosen in the browser', '(chosen in the browser)').catch((e: Error) => console.error(e));
  }
}
