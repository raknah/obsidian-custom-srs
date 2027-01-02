/**
 * Settings tab: a wrapping grid of section cards; each opens its section alone, with a way back.
 * From Obsidian 1.13 on, Obsidian draws it from getSettingDefinitions and its own settings search finds every row; the grid
 * is its list of pages, dressed in styles.css. An older one is drawn by display(). Both from the same rows (settings-rows.ts).
 * Values that shape canvas scheduling are `setting.set` events in the log, so every device sees
 * them and a replay knows which were in force. The log folder, the review display and the subject
 * set-up live in this device's data.json (the queue joins a subject change causes are logged).
 */
import { HIDDEN_FOLDER } from './main.ts';
import type { Source, SourceId } from '../core/look-up.ts';
import { hasMacDictionary } from './words-api.ts';
import { deeplUsage, isThisComputer, listModels } from '../core/sentences.ts';
import { makeTemplate } from './new-word-modal.ts';
import { obsidianHttp } from './language.ts';
import { App, Notice, Platform, PluginSettingTab, requireApiVersion, setIcon, type Setting, type SettingDefinitionItem, type TextComponent } from 'obsidian';
import { Rows, type Row } from './settings-rows.ts';
import { DEFAULT_WEIGHTS, formatSteps, fsrsParamsOf, parseSteps, parseWeights, type FsrsParams } from '../core/steps.ts';
import { FLAGS } from '../core/replay.ts';
import { realDay } from '../core/schedule.ts';
import { slotClass } from './ui.ts';
import type CanvasSrsPlugin from './main.ts';
import { normCurriculum } from '../core/meta.ts';
import { DEFAULT_NOTECARDS, type CardTemplate, type NoteCardSettings } from '../core/notecards.ts';
import { asideOf, DEFAULT_VOCAB, putAside, type Aside, type Direction, type Language, type VocabSettings } from '../core/vocab.ts';
import { AUTHOR_SUBJECTS, parseTagRules, subjectLabel, tagRuleText, type GateRule, type SubjectConfig } from '../core/subjects.ts';

const list = (v: string) => v.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);

interface Section {
  id: string; name: string; icon: string; desc: string;
  /** One live line under the description: what is set now. */
  now?: () => string;
  fill: (r: Rows) => void;
  /** Drawn only once the log is loaded. */
  engine?: boolean;
}

/** What you typed as a number; an emptied field is none, though JavaScript reads it as 0. */
const numberIn = (text: string): number | null => { const n = Number(text); return text.trim() && Number.isFinite(n) ? n : null; };

/** Made once for all who ask in the same moment, and anew after it: a search asks for every section at each letter. */
const brief = <T>(make: () => T): (() => T) => {
  let kept: { is: T } | null = null;
  return () => { if (!kept) { kept = { is: make() }; window.setTimeout(() => { kept = null; }, 0); } return kept.is; };
};

type FsrsTab = 'canvas' | 'vocab' | 'sentence' | 'fact';

/** Several lines of text get more of the width. */
const wide = (t: { inputEl: HTMLElement }): void => { t.inputEl.parentElement?.addClass('csrs-wide'); };

export class SrsSettingTab extends PluginSettingTab {
  readonly plugin: CanvasSrsPlugin;
  constructor(app: App, plugin: CanvasSrsPlugin) { super(app, plugin); this.plugin = plugin; }

  /** The open section; null shows the grid of sections. */
  private section: string | null = null;
  private fsrsTab: FsrsTab = 'canvas';

  hide(): void { this.section = null; this.fsrsTab = 'canvas'; super.hide(); }

  /** After a change that alters what is shown. */
  private redraw(): void { if (requireApiVersion('1.13.0')) this.update(); else this.display(); }

  /** The rows of a section as things are now. */
  private rows(x: Section): Rows {
    const r = new Rows();
    r.intro(x.desc);
    if (x.engine && !this.plugin.engine) r.note(this.plugin.loadError ?? 'Loading the log…'); else x.fill(r);
    return r;
  }

  /** For Obsidian 1.13 and later. It keeps this list while the tab is open, so the rows of a page are made when they are asked for. */
  getSettingDefinitions(): SettingDefinitionItem[] {
    const front = new Rows();
    front.free((el) => { this.plugin.paintWindow(el.ownerDocument); this.welcome(el); });
    return [...front.definitions(), { type: 'group', id: 'sections', cls: 'csrs-settings csrs-settings-cards', items: this.sections().map((x) => {
      const rows = brief(() => this.rows(x).definitions());
      return {
        type: 'page' as const, id: x.id, name: x.name,
        desc: createFragment((f) => { setIcon(f.createSpan({ cls: 'csrs-settings-card-icon' }), x.icon); f.appendText(x.desc); }),
        displayValue: () => this.inForce(x.id),
        get items() { return rows(); },
      };
    }) }];
  }

  /** What is set now in a section, in one line. */
  private inForce(id: string): string { try { return this.sections().find((x) => x.id === id)?.now?.() ?? ''; } catch { return ''; } }

  private welcome(el: HTMLElement): void {
    el.createEl('p', { cls: 'csrs-settings-intro', text: 'Spaced repetition inside your vault. Your history is an append-only log (Storage), so any setting can be changed later without losing it.' });
    if (this.plugin.loadError) el.createDiv({ cls: 'csrs-alert', text: this.plugin.loadError });
  }

  private sections(): Section[] {
    const p = this.plugin;
    const eng = p.engine;
    const s = eng?.settings;
    const v = p.vocabSettings();
    const pct = (x: number) => `${Math.round(x * 100)} %`;
    const cfg = { ...AUTHOR_SUBJECTS, ...p.data.subjects };
    return [
      { id: 'learn', name: 'Learn', icon: 'play', desc: 'How a Learn session runs: what you see before Show, the rating buttons, daily time, when a canvas becomes a card.',
        now: () => (s ? `${s.daily.capMinutes} min a day, learn ahead ${s.scheduler.learnAhead} min, ${s.scheduler.buttons === 'two' ? 'two' : 'four'} buttons` : ''),
        fill: (r) => this.learnSection(r) },
      { id: 'fsrs', name: 'Card types and FSRS', icon: 'gauge', desc: 'The memory model for each kind of card: target recall, learning steps, longest interval, FSRS weights.',
        now: () => (s ? `canvases ${s.scheduler.algorithm === 'ladder' ? 'ladder' : pct(s.scheduler.retention)}, words ${pct(v.fsrs.vocab.retention)}, sentences ${pct(v.fsrs.sentence.retention)}` : ''),
        fill: (r) => this.fsrsSection(r), engine: true },
      { id: 'seen', name: 'What it sees', icon: 'eye', desc: 'Which canvases are tracked: folders, tags, folders to leave out, and how edits synced from elsewhere count.',
        now: () => (eng ? `${eng.visibleCount(cfg)} canvases seen` : ''), fill: (r) => this.seenSection(r), engine: true },
      { id: 'curricula', name: 'Curricula', icon: 'graduation-cap', desc: 'What you study for (a year, an exam, a course) and which of them you are studying now.',
        now: () => { const n = (cfg.curricula ?? []).length; return n ? `${n} listed` : 'none listed'; }, fill: (r) => this.curriculaSection(r), engine: true },
      { id: 'subjects', name: 'Subjects', icon: 'folder-tree', desc: 'How canvases form subjects and groups, their names and colours. You tick them in the panel, under the title of Canvases.',
        now: () => (eng ? `${eng.detectSubjects(cfg).filter((x) => !cfg.off.includes(x.id)).length} subjects, from ${cfg.source === 'tag' ? 'tags' : 'folders'}` : ''), fill: (r) => this.subjectsSection(r), engine: true },
      { id: 'languages', name: 'Languages', icon: 'languages', desc: 'Vocabulary notes, card directions, sentences and translation, native recordings.',
        now: () => v.languages.map((l) => l.name || l.code).filter(Boolean).join(', ') || 'none yet', fill: (r) => this.languages(r) },
      { id: 'notes', name: 'Flashcards in notes', icon: 'sticky-note', desc: 'Facts: how a card is written in a note, where to look, how many a day.',
        now: () => { const n = p.noteCardSettings(); return n.tag ? `#${n.tag}` : `${n.separator} separator`; }, fill: (r) => this.noteCards(r) },
      { id: 'flags', name: 'Flags', icon: 'flag', desc: 'Seven flags for any card, with names and colours you choose. Cmd+1 to 7 while learning.',
        now: () => { const n = Object.values(p.data.flagNames ?? {}).filter((x) => x?.trim()).length; return n ? `${n} named` : 'colour names'; }, fill: (r) => this.flagsSection(r) },
      { id: 'storage', name: 'Storage', icon: 'hard-drive', desc: 'Where the log lives, this device\'s name, and every setting in force.',
        now: () => p.data.folder, fill: (r) => this.storage(r) },
    ];
  }

  /** For an Obsidian before 1.13. */
  display(): void {
    const el = this.containerEl;
    // A redraw while the tab is open keeps the reader where they were (opening the tab starts at the top: hide() empties it).
    let scroller: HTMLElement | null = el;
    while (scroller && scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement;
    const keep = el.childElementCount && scroller ? scroller.scrollTop : 0;
    el.empty();
    el.addClass('csrs-settings');
    this.plugin.paintWindow(el.ownerDocument);
    if (keep && scroller) { const sc = scroller; window.requestAnimationFrame(() => { sc.scrollTop = keep; }); }
    const all = this.sections();
    const open = all.find((x) => x.id === this.section);
    if (!open) { this.drawGrid(el, all); return; }

    // One section: a way back, its name, what it is for, then its settings.
    const head = el.createDiv({ cls: 'csrs-settings-head' });
    const back = head.createEl('button', { cls: 'csrs-settings-back', attr: { 'aria-label': 'All sections' } });
    setIcon(back.createSpan(), 'chevron-left');
    back.createSpan({ text: 'All sections' });
    back.onclick = () => this.go(null);
    const title = head.createDiv({ cls: 'csrs-settings-title' });
    setIcon(title.createSpan({ cls: 'csrs-settings-title-icon' }), open.icon);
    title.createSpan({ text: open.name });
    const body = el.createDiv({ cls: 'csrs-settings-body' });
    this.rows(open).draw(body);
  }

  /** Show one section, or the grid of all. */
  go(id: string | null): void {
    this.section = id;
    this.display();
    let sc: HTMLElement | null = this.containerEl;
    while (sc && sc.scrollHeight <= sc.clientHeight) sc = sc.parentElement;
    if (sc) sc.scrollTop = 0;
  }

  /** The front page: a wrapping grid of cards, one per section, each with its icon, name, purpose and what is set now. */
  private drawGrid(el: HTMLElement, all: Section[]): void {
    this.welcome(el);
    const grid = el.createDiv({ cls: 'csrs-settings-grid' });
    for (const x of all) {
      const card = grid.createDiv({ cls: 'csrs-settings-card', attr: { role: 'button', tabindex: '0', 'aria-label': x.name } });
      const top = card.createDiv({ cls: 'csrs-settings-card-top' });
      setIcon(top.createSpan({ cls: 'csrs-settings-card-icon' }), x.icon);
      top.createSpan({ cls: 'csrs-settings-card-name', text: x.name });
      card.createDiv({ cls: 'csrs-settings-card-desc', text: x.desc });
      const now = this.inForce(x.id);
      if (now) card.createDiv({ cls: 'csrs-settings-card-now', text: now });
      card.onclick = () => this.go(x.id);
      card.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.go(x.id); } };
    }
  }

  // ---- Learn -------------------------------------------------------------------------------------

  private learnSection(r: Rows): void {
    const p = this.plugin;
    const d = p.data;
    r.heading('Pages of the panel', 'Today is always there. A page switched off only leaves the tabs: its cards stay in Learn.');
    for (const [id, name] of [['canvases', 'Canvases'], ['languages', 'Languages'], ['facts', 'Facts']] as const) {
      const hide = d.panel?.hide ?? [];
      r.row().setName(name).addToggle((t) => t.setValue(!hide.includes(id)).onChange(async (v) => {
        const now = d.panel?.hide ?? [];
        d.panel = { ...d.panel, hide: v ? now.filter((x) => x !== id) : [...now, id] };
        await p.saveSettings(); p.refresh();
      }));
    }
    r.heading('On the canvas');
    r.row().setName('Hide text until Show').setDesc('Before you press Show, cards keep their headings and layout but hide their text; click a card to peek. Off shows the whole canvas at once.')
      .addToggle((t) => t.setValue(d.recallView !== 'off').onChange(async (v) => { d.recallView = v ? 'hidden-text' : 'off'; await p.saveSettings(); }));
    r.row().setName('Fold the right sidebar while learning').setDesc('Gives the canvas the whole width; it comes back when the session ends.')
      .addToggle((t) => t.setValue(d.foldSidebar !== false).onChange(async (v) => { d.foldSidebar = v; await p.saveSettings(); }));
    const eng = p.engine;
    if (!eng) return;
    const s = eng.settings;
    r.row().setName('Rating buttons').setDesc('Four (Again, Hard, Good, Easy) or two (Fail, Pass). Default four.')
      .addDropdown((x) => x.addOptions({ four: 'Four', two: 'Two' }).setValue(s.scheduler.buttons)
        .onChange((v) => p.run(() => eng.setSetting('scheduler.buttons', v))));

    r.heading('Each day', 'Logged, so every device and any later replay uses the same values.');
    this.logged(r, 'daily.capMinutes', 'Minutes for due canvases', 'Due canvases beyond this wait for the next day, most overdue first; what you have reviewed today counts. Keep going gives you more. A study plan sets its own. Learning and New canvases are not capped by it. Default 60.', 1);
    this.logged(r, 'scheduler.learnAhead', 'Learn ahead (minutes)', 'A learning card due within this many minutes is shown now rather than leaving you waiting, as in Anki. Default 20.', 0);
    r.row().setName('Newest first').setDesc('New canvases and facts start with the ones you signed off or added last; older ones follow. Facts added on one day go by the created date of their note. What is due, how many come a day, and words and sentences stay as they are. Off: canvases in the order you signed them off, facts from your decks in turn. Default off.')
      .addToggle((t) => t.setValue(s.scheduler.newestFirst).onChange((v) => p.run(() => eng.setSetting('scheduler.newestFirst', v))));
    r.row().setName('Exam date').setDesc('Intervals leave room for 4 reviews before this date. Empty: no exam cap.')
      .addText((t) => {
        t.setValue(s.scheduler.examDate ?? '').setPlaceholder('YYYY-MM-DD'); t.inputEl.addClass('csrs-num-field');
        t.inputEl.addEventListener('change', () => {
          const v = t.getValue().trim();
          if (v !== '' && !realDay(v)) { new Notice(`${v} is not a date (YYYY-MM-DD): not saved.`); t.setValue(eng.settings.scheduler.examDate ?? ''); return; }
          p.run(async () => { if ((v || null) !== eng.settings.scheduler.examDate) await eng.setSetting('scheduler.examDate', v || null); });
        });
      });

    r.heading('Becoming a card');
    const cfg: SubjectConfig = structuredClone({ ...AUTHOR_SUBJECTS, ...p.data.subjects });
    r.row().setName('Wait for the whole group').setDesc('Off: a canvas becomes a New card in Learn as soon as you sign it off. On: canvases in a group wait until every canvas of the group is signed off, then join together (the older behaviour). Default off.')
      .addToggle((t) => t.setValue(!!cfg.waitForGroup).onChange(async (v) => {
        const next = { ...cfg, waitForGroup: v };
        p.data.subjects = structuredClone(next);
        await p.saveSettings();
        p.run(() => eng.setSubjects(next));
      }));
  }

  /**
   * A number kept in the log (`setting.set`), written once on Enter or leaving the field. Compared with the value in
   * force when its turn to be written comes, not with the one drawn: you may change it and change it back.
   */
  private logged(r: Rows, key: string, name: string, desc: string, min: number, max = Infinity): Row {
    const eng = this.plugin.engine!, [group, field] = key.split('.');
    const now = () => (eng.settings as unknown as Record<string, Record<string, number>>)[group][field];
    return r.row().setName(name).setDesc(desc).addText((t) => {
      t.setValue(String(now()));
      t.inputEl.addClass('csrs-num-field');
      t.inputEl.addEventListener('change', () => {
        const n = numberIn(t.getValue());
        if (n === null || n < min || n > max) { new Notice(`${name}: ${max === Infinity ? `a number, ${min} or more` : `between ${min} and ${max}`}.`); t.setValue(String(now())); return; }
        this.plugin.run(async () => { if (n !== now()) await eng.setSetting(key, n); });
      });
    });
  }

  // ---- Card types and FSRS -----------------------------------------------------------

  private fsrsSection(r: Rows): void {
    const p = this.plugin;
    const eng = p.engine!;
    const hasLang = p.vocabSettings().languages.length > 0;
    r.free((el) => {
      const tabs = el.createDiv({ cls: 'csrs-seg', attr: { role: 'tablist' } });
      for (const [k, label] of [['canvas', 'Canvases'], ['vocab', 'Words'], ['sentence', 'Sentences'], ['fact', 'Facts']] as [FsrsTab, string][]) {
        const b = tabs.createEl('button', { cls: `csrs-seg-btn${this.fsrsTab === k ? ' is-active' : ''}`, text: label, attr: { role: 'tab', 'aria-selected': String(this.fsrsTab === k) } });
        b.onclick = () => { this.fsrsTab = k; this.redraw(); };
      }
    });
    if (this.fsrsTab === 'canvas') {
      const s = eng.settings.scheduler;
      r.intro('Kept in the log, so every device schedules canvases alike. A change replays your whole history with the new values; nothing is lost.');
      r.row().setName('Scheduler').setDesc('FSRS-6 models how memory fades and brings a canvas back when predicted recall falls to the target. Ladder: fixed steps of 1, 3, 7, 14, 30 days. Default FSRS-6.')
        .addDropdown((d) => d.addOptions({ 'fsrs-6': 'FSRS-6', ladder: 'Ladder' }).setValue(s.algorithm)
          .onChange((v) => p.run(async () => { await eng.setSetting('scheduler.algorithm', v); this.redraw(); })));
      if (s.algorithm !== 'fsrs-6') return;
      this.fsrsFields(r, s, async (patch) => { for (const [k, v] of Object.entries(patch)) await eng.setSetting(`scheduler.${k}`, v); },
        { learning: '10m', relearning: '10m' });
      r.heading('Canvases only');
      this.logged(r, 'scheduler.newPerDay', 'New canvases a day', 'At most this many New canvases start in Learn each day; the rest wait, in the order you signed them off, or newest first if you chose that under Learn. 0: no limit. Default 0.', 0);
      this.logged(r, 'scheduler.sizeWeight', 'Big-canvas handicap', `At its first rating a canvas's difficulty rises by this per doubling of cards above ${s.sizeRef}, so large canvases come back sooner. 0 turns it off. Default 1.5 (a heuristic, not fitted to data).`, 0, 5);
      return;
    }
    if (this.fsrsTab === 'fact') {
      r.intro('Flashcards in notes: kept in the log, so every device uses the same.');
      this.fsrsFields(r, fsrsParamsOf(p.factSettings().fsrs), async (patch) => { await eng.setSetting('fsrs.fact', fsrsParamsOf({ ...p.factSettings().fsrs, ...patch })); p.refresh(); }, { learning: '1m 10m', relearning: '10m' });
      return;
    }
    if (!hasLang) { r.intro('Add a language under Languages first.'); return; }
    const kind = this.fsrsTab;
    const cur = p.vocabSettings().fsrs[kind];
    r.intro(`${kind === 'vocab' ? 'Word cards (Say it, Hear it, Read it)' : 'Saved sentences'}: kept in the log, so every device uses the same.`);
    this.fsrsFields(r, cur, async (patch) => {
      // The whole set is logged at once and checked first: a log never holds half a change or a value FSRS would refuse.
      await eng.setSetting(`fsrs.${kind}`, fsrsParamsOf({ ...p.vocabSettings().fsrs[kind], ...patch }));
      p.refresh();
    }, { learning: '1m 10m', relearning: '10m' });
  }

  /** The FSRS fields every card type has: target recall, steps, longest interval, weights. */
  private fsrsFields(r: Rows, cur: FsrsParams, save: (patch: Partial<FsrsParams>) => Promise<void>, defaults: { learning: string; relearning: string }): void {
    const run = (patch: Partial<FsrsParams>) => void save(patch).then(() => this.redraw(), (e: Error) => new Notice(`Not saved: ${e.message}`));
    r.row().setName('Target recall').setDesc('A card falls due when the chance you would recall it drops to this. Higher means more reviews: 0.90 is the usual choice, 0.80 to 0.95 sensible. Default 0.90.')
      .addText((t) => {
        t.setValue(cur.retention.toFixed(2)); t.inputEl.addClass('csrs-num-field');
        t.inputEl.addEventListener('change', () => {
          const n = Number(t.getValue());
          if (Number.isFinite(n) && n >= 0.7 && n <= 0.97) { if (n !== cur.retention) run({ retention: n }); }
          else { new Notice('Target recall: between 0.70 and 0.97.'); t.setValue(cur.retention.toFixed(2)); }
        });
      });
    const steps = (name: string, desc: string, key: 'learningSteps' | 'relearningSteps') => r.row().setName(name).setDesc(desc).addText((t) => {
      t.setValue(formatSteps(cur[key])).setPlaceholder('none'); t.inputEl.addClass('csrs-num-field');
      t.inputEl.addEventListener('change', () => {
        const xs = parseSteps(t.getValue());
        if (!xs) { new Notice(`${name}: times such as 1m 10m 1h 1d.`); t.setValue(formatSteps(cur[key])); return; }
        if (formatSteps(xs) !== formatSteps(cur[key])) run({ [key]: xs });
      });
    });
    steps('Learning steps', `Before a New card graduates: Again goes back to the first step, Good to the next, Easy graduates at once (as in Anki). Times such as 1m 10m 1h; empty graduates on the first Good. Default ${defaults.learning}.`, 'learningSteps');
    steps('Relearning steps', `After Again on a graduated card. Empty: it is rescheduled by FSRS straight away. Default ${defaults.relearning}.`, 'relearningSteps');
    r.row().setName('Longest interval (days)').setDesc('No card waits longer than this. Default 36500 (no practical limit).')
      .addText((t) => {
        t.setValue(String(cur.maxInterval)); t.inputEl.addClass('csrs-num-field');
        t.inputEl.addEventListener('change', () => {
          const n = Math.round(Number(t.getValue()));
          if (Number.isFinite(n) && n >= 1) { if (n !== cur.maxInterval) run({ maxInterval: n }); }
          else { new Notice('Longest interval: a whole number of days, 1 or more.'); t.setValue(String(cur.maxInterval)); }
        });
      });
    let err: HTMLElement;
    const w = r.row().setName('FSRS weights').setClass('csrs-weights').live((s) => { err = s.descEl.createDiv({ cls: 'csrs-weights-error' }); });
    const using = cur.weights ? 'Your own weights are in use.' : 'The FSRS-6 defaults are in use.';
    w.setDesc(`${using} Paste 21 numbers (from the FSRS optimizer, or Anki's FSRS options) to fit the model to your memory; checked before saving.`);
    w.addTextArea((t) => {
      t.setValue((cur.weights ?? DEFAULT_WEIGHTS).map((x) => String(Math.round(x * 10000) / 10000)).join(', '));
      t.inputEl.rows = 3; t.inputEl.addClass('csrs-weights-input');
      t.inputEl.addEventListener('change', () => {
        const r = parseWeights(t.getValue());
        if (typeof r === 'string') { err.setText(r); return; }
        err.setText('');
        const same = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) < 1e-9);
        if (same(r, cur.weights ?? DEFAULT_WEIGHTS)) return;
        run({ weights: same(r, DEFAULT_WEIGHTS) ? null : r });
      });
    });
    w.addExtraButton((b) => b.setIcon('rotate-ccw').setTooltip('Back to the FSRS-6 defaults').setDisabled(!cur.weights).onClick(() => { if (cur.weights) run({ weights: null }); }));
  }

  // ---- Flags -------------------------------------------------------------------------

  /**
   * Your own colour for a flag or a subject, and a way back to the theme's. These are the only colours the plugin lets
   * anyone set: everything else follows the theme.
   */
  private colorPick(row: Setting, current: string | undefined, variable: string, cls: string, set: (hex: string | null) => Promise<void>): void {
    // Obsidian 1.13 and later draws a row before it is on the page, where no colour can be read: ask on the page itself.
    const place = row.settingEl.ownerDocument.body.createDiv({ cls: 'csrs-settings' }), probe = place.createSpan({ cls });
    const own = getComputedStyle(probe).getPropertyValue(variable).trim();
    probe.style.color = own || 'gray';
    const m = /^rgba?\((\d+), (\d+), (\d+)/.exec(getComputedStyle(probe).color);
    place.remove();
    const hex = current ?? (m ? `#${[m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, '0')).join('')}` : null);
    row.addColorPicker((c) => { if (hex) c.setValue(hex); c.onChange((v) => void set(v)); });
    row.addExtraButton((b) => b.setIcon('rotate-ccw').setTooltip('Back to the theme’s colour').setDisabled(!current).onClick(() => { if (current) void set(null); }));
  }

  private flagsSection(r: Rows): void {
    const p = this.plugin;
    r.intro('Give each colour a meaning, such as "check the source" or "make a sub-canvas". Search the browser with flag:red, or drill flag:any. Flags are kept in the log; names on this device.');
    FLAGS.forEach((c, i) => {
      const name = `${c[0].toUpperCase()}${c.slice(1)}`;
      const row = r.row().setName(name).setDesc(`Cmd+${i + 1}`).setClass('csrs-flag-row').live((s) => s.setName(createFragment((f) => {
        setIcon(f.createSpan({ cls: `csrs-flag-swatch csrs-flag-${c}` }), 'flag');
        f.appendText(` ${name}`);
      })));
      row.addText((t) => {
        t.setValue(p.data.flagNames?.[c] ?? '').setPlaceholder(c[0].toUpperCase() + c.slice(1));
        t.inputEl.addClass('csrs-input-word');
        t.inputEl.addEventListener('change', () => {
          p.data.flagNames = { ...p.data.flagNames, [c]: t.getValue().trim() };
          void p.saveSettings().then(() => p.refresh()).catch((e: Error) => console.error(e));
        });
      });
      row.live((s) => this.colorPick(s, p.data.flagColors?.[c], `--csrs-flag`, `csrs-flag-${c}`, async (x) => {
        const next = { ...p.data.flagColors }; if (x) next[c] = x; else delete next[c];
        p.data.flagColors = next;
        await p.saveSettings();
        p.paintCustomColors(); p.refresh(); this.redraw();
      }));
    });
  }

  /**
   * Languages: which languages vocabulary notes are read for, the base language
   * that review hides, and the card directions. Kept in this device's data.json. Concept notes are
   * read and counted (Scan, below); nothing is scheduled yet.
   */
  /** Where a meaning is looked up: each source with its switch, and an arrow that lets it be asked earlier. */
  private sources(r: Rows, all: Source[], save: (all: Source[]) => void): void {
    r.row().setName('Meanings').setDesc(`${all.some((s) => s.on) ? 'Asked from the top; the first that has the word answers. If none has it, the word it is made from is looked up: subitism for subitist.' : 'All are off: no meaning is looked up, and you write it yourself.'} Only the word is sent, never its sentence. Also used by Literature Reader.`);
    const about: Record<SourceId, [string, string]> = {
      mac: ['The Mac’s dictionary', hasMacDictionary() ? 'Stays on this Mac.' : 'Only on a Mac. Here it is passed over.'],
      wiktionary: ['Wiktionary', 'Online. A dictionary with many rare words.'],
      wikipedia: ['Wikipedia', 'Online. The beginning of the article. It knows the most terms of a field.'],
    };
    all.forEach((s, i) => {
      const [name, desc] = about[s.id];
      r.row().setName(name).setDesc(desc)
        .addExtraButton((b) => b.setIcon('arrow-up').setTooltip(i ? `Ask ${name} earlier` : 'Is asked first').setDisabled(!i).onClick(() => { if (i) save(all.map((x, n) => (n === i - 1 ? s : n === i ? all[i - 1] : x))); }))
        .addToggle((t) => t.setValue(s.on).onChange((on) => save(all.map((x) => (x === s ? { ...s, on } : x)))));
    });
  }

  private languages(r: Rows): void {
    const p = this.plugin;
    const v: VocabSettings = p.vocabSettings();
    const save = async (patch: Partial<VocabSettings>, redraw = false) => {
      p.data.vocab = { ...p.data.vocab, ...patch };
      await p.saveSettings();
      // These decide what a note's cards are: read the notes again, or a language added here waits for a restart.
      if (patch.languages || patch.base || patch.directions || patch.memoryHeading || (patch.study && patch.study.on !== v.study.on)) p.languages?.readAgainSoon();
      p.refresh();
      if (redraw) this.redraw();
    };
    const onLeave = (input: HTMLInputElement, f: (v: string) => void) => input.addEventListener('change', () => f(input.value));
    /** A number field: one out of range is brought into it, and the field shows what was saved; what is no number changes nothing. */
    const num = (t: TextComponent, name: string, now: () => number, lo: number, hi: number, set: (n: number) => void, whole = true) => {
      t.setValue(String(now())); t.inputEl.addClass('csrs-input-short');
      onLeave(t.inputEl, (x) => {
        const n = numberIn(x);
        if (n === null) { new Notice(`${name}: a number, ${lo} to ${hi}.`); t.setValue(String(now())); return; }
        const k = Math.min(hi, Math.max(lo, whole ? Math.round(n) : n));
        t.setValue(String(k)); set(k);
      });
    };
    r.intro('One note per concept, named by its English word, with pictures, sound, sentences and your own memory. English stays hidden until you ask. A word you come across: the book with a plus in the ribbon. Commands: Languages: add a word, learn new words only, practise sentences, find pictures, sound and IPA, import.');
    r.dress('csrs-notecards csrs-languages');
    r.heading('Languages you learn');
    const langs = v.languages.map((l) => ({ ...l }));
    const setLang = (i: number, patch: Partial<Language>, redraw = false) => { langs[i] = { ...langs[i], ...patch }; void save({ languages: langs }, redraw); };
    if (!langs.length) r.note('No languages yet. Add the ones you are learning.');
    langs.forEach((l, i) => {
      let shown: Setting | null = null;
      const row = r.row().setKey(`language-${i}`).setName(l.name || l.code || 'New language').setDesc(!l.now ? 'Paused: keeps its schedule, leaves Today' : l.aside?.on ? 'On the side: only what you are about to forget, after the others' : 'Learning now');
      // Typing updates the row's title in place: a redraw here would take the cursor out of the next field.
      const retitle = () => shown?.setName(langs[i].name || langs[i].code || 'New language');
      row.setClass('csrs-lang-row').live((s) => { shown = s; })
        .addText((t) => { t.setValue(l.name).setPlaceholder('Greek'); t.inputEl.addClass('csrs-input-word'); t.inputEl.setAttr('aria-label', 'Name'); onLeave(t.inputEl, (x) => { setLang(i, { name: x.trim() }); retitle(); }); })
        .addText((t) => { t.setValue(l.code).setPlaceholder('el'); t.inputEl.addClass('csrs-input-short'); t.inputEl.setAttr('aria-label', 'Code (the frontmatter key)'); onLeave(t.inputEl, (x) => { setLang(i, { code: x.trim().toLowerCase() }); retitle(); }); })
        .addDropdown((d) => d.addOptions({ ltr: 'Left to right', rtl: 'Right to left' }).setValue(l.dir).onChange((x) => setLang(i, { dir: x as Language['dir'] })))
        .addDropdown((d) => { d.addOptions({ now: 'Learning now', aside: 'On the side', paused: 'Paused' }).setValue(!l.now ? 'paused' : l.aside?.on ? 'aside' : 'now')
          .onChange((x) => setLang(i, x === 'paused' ? { now: false } : { ...putAside(langs[i], x === 'aside', p.engine?.today() ?? new Date().toISOString().slice(0, 10)), now: true }, true)); d.selectEl.setAttr('aria-label', 'How you learn it'); })
        .addExtraButton((b) => b.setIcon('trash-2').setTooltip('Remove (your notes are not touched)').onClick(() => { langs.splice(i, 1); void save({ languages: langs }, true); }));
      const a = l.now ? asideOf({ languages: [l] }, l.code) : null;
      if (!a) return;
      const put = (x: Partial<Aside>) => setLang(i, { aside: { ...(asideOf({ languages: [langs[i]] }, langs[i].code) ?? a), ...x, on: true } }), nowOf = () => asideOf({ languages: [langs[i]] }, langs[i].code) ?? a;
      r.row().setKey(`language-${i}-below`).setName(`${l.name || l.code}: due below`).setDesc('A card is due when you are likely to know it less well than this, 0.70 to 0.97. Default 0.80. It never makes the language stricter than the target recall for words.')
        .addText((t) => num(t, 'Due below', () => nowOf().recall, 0.7, 0.97, (n) => put({ recall: n }), false));
      r.row().setKey(`language-${i}-minutes`).setName(`${l.name || l.code}: minutes a day`).setDesc('Its own share, after the other languages. New words come only if you add them. The rest is under More on its page. Default 5.')
        .addText((t) => num(t, 'Minutes a day', () => nowOf().minutes, 1, 600, (n) => put({ minutes: n }), false));
    });
    r.row().setName('Add a language').setDesc('Name and code: the code (ISO 639-1, such as el, de, es, ja) is the frontmatter key for the word and a section heading; the name works as a heading too.')
      .addButton((b) => b.setButtonText('Add language').onClick(() => { langs.push({ code: '', name: '', dir: 'ltr', now: true }); void save({ languages: langs }, true); }));
    r.row().setName('Base language').setDesc('Never on the front of a card; its section is shown only when you press Show English (or its name).')
      .addText((t) => { t.setValue(v.base.name).setPlaceholder('English'); t.inputEl.addClass('csrs-input-word'); onLeave(t.inputEl, (x) => void save({ base: { ...p.vocabSettings().base, name: x.trim() || DEFAULT_VOCAB.base.name } })); })
      .addText((t) => { t.setValue(v.base.code).setPlaceholder('en'); t.inputEl.addClass('csrs-input-short'); onLeave(t.inputEl, (x) => void save({ base: { ...p.vocabSettings().base, code: x.trim().toLowerCase() || DEFAULT_VOCAB.base.code } })); });
    const dirs: [Direction, string, string][] = [
      ['say', 'Say it', 'Front: a picture (or, for a word with no picture, a sentence with the word blanked). You say the word aloud.'],
      ['hear', 'Hear it', 'Front: the sound only. You picture the thing.'],
      ['read', 'Read it', 'Front: the written word. You picture it and say it.'],
    ];
    for (const [k, name, desc] of dirs) {
      r.row().setName(name).setDesc(desc)
        .addToggle((t) => t.setValue(v.directions[k]).onChange((x) => void save({ directions: { ...p.vocabSettings().directions, [k]: x } })));
    }
    r.row().setName('English under a blank').setDesc('A fill-in-the-blank front also shows that sentence in English, so that only one word fits. Sentences with no English written are shown alone.')
      .addToggle((t) => t.setValue(v.gapEnglish).onChange((x) => void save({ gapEnglish: x })));
    r.row().setName('Often forgotten').setDesc('A word or fact forgotten three times after it was learned says so when it comes back, and offers a memory, a picture or its note. Again after three more. The schedule does not change.')
      .addToggle((t) => t.setValue(v.oftenMissed).onChange((x) => void save({ oftenMissed: x })));
    r.row().setName('Memory heading').setDesc('The section holding your own memory of the thing; shown on the back of a card only.')
      .addText((t) => { t.setValue(v.memoryHeading).setPlaceholder('Memory'); t.inputEl.addClass('csrs-input-word'); onLeave(t.inputEl, (x) => void save({ memoryHeading: x.trim() || DEFAULT_VOCAB.memoryHeading })); });
    r.heading('Each day');
    r.row().setName('New words a day').setDesc('Per language. Learn shows each one whole first, then asks it a few cards later.')
      .addText((t) => num(t, 'New words a day', () => p.vocabSettings().newPerDay, 0, 200, (n) => void save({ newPerDay: n })));
    r.row().setName('Minutes a day').setDesc(`All languages together, but for one on the side, costed at ${v.secondsPerCard} s a card. Due cards beyond it wait for the next day, most overdue first; those answered today count. Keep going gives you more.`)
      .addText((t) => num(t, 'Minutes', () => p.vocabSettings().dailyMinutes, 1, 600, (n) => void save({ dailyMinutes: n }), false))
      .addText((t) => { num(t, 'Seconds per card', () => p.vocabSettings().secondsPerCard, 3, 120, (n) => void save({ secondsPerCard: n }, true), false); t.setPlaceholder('s/card'); t.inputEl.setAttr('aria-label', 'Seconds per card'); });
    r.row().setName('One card per word a day').setDesc('Once one direction of a word is shown, its other directions wait for another day, so one answer does not give away the next.')
      .addToggle((t) => t.setValue(v.siblings).onChange((x) => void save({ siblings: x })));
    r.row().setName('Several pictures').setDesc('A collage of up to four, shuffled at every showing so you learn the thing, not one arrangement; or one picture at a time, at random.')
      .addDropdown((d) => d.addOptions({ collage: 'Collage, shuffled', one: 'One at a time' }).setValue(v.pictures).onChange((x) => void save({ pictures: x as VocabSettings['pictures'] })));

    // The server's own names, offered while typing (nothing is asked until a field is clicked).
    let asked = false; const lists: HTMLElement[] = [], names: string[] = [];
    const offer = (input: HTMLInputElement) => {
      const list = input.parentElement!.createEl('datalist', { attr: { id: `csrs-models-${lists.length}` } });
      for (const m of names) list.createEl('option', { value: m });
      input.setAttr('list', `csrs-models-${lists.push(list) - 1}`);
      input.addEventListener('focus', () => {
        if (asked) return;
        asked = true;
        void listModels(obsidianHttp, p.vocabSettings().llm.endpoint).then((all) => { names.push(...all); for (const l of lists) for (const m of all) l.createEl('option', { value: m }); }, () => { asked = false; });
      });
    };
    // The base language itself.
    r.heading(`More words in ${v.base.name}`);
    const study = (patch: Partial<VocabSettings['study']>, redraw = false) => save({ study: { ...p.vocabSettings().study, ...patch } }, redraw);
    r.row().setName(`Learn ${v.base.name} words`).setDesc(`Precise words, a few a day. One from the word list counts once you have written a sentence of your own with it; one you kept counts from the start. Find a word goes the other way: from a feeling to the word. What you write stays on this computer.`)
      .addToggle((t) => t.setValue(v.study.on).onChange((x) => { v.study = { ...v.study, on: !x }; void study({ on: x }, true); }));
    this.sources(r, v.sources, (sources) => void save({ sources }, true));
    if (v.study.on) {
      const short = (name: string, desc: string, key: 'newPerDay' | 'firstPerDay' | 'minutes' | 'rewriteAfter' | 'spacing', lo: number, hi: number) =>
        r.row().setName(name).setDesc(desc).addText((t) => num(t, name, () => p.vocabSettings().study[key], lo, hi, (n) => void study({ [key]: n })));
      short('New words a day', 'Learn starts with them.', 'newPerDay', 0, 50);
      r.row().setName('New words from the word list').setDesc('Off: Learn asks only for words you kept while reading or added. Find a word searches the list either way.')
        .addToggle((t) => t.setValue(v.study.list !== false).onChange((x) => void study({ list: x })));
      r.row().setName('Ask for a kept word the same day').setDesc('On: a word you keep in the morning can be learned in the evening. Off: it comes the next day.')
        .addToggle((t) => t.setValue(v.study.sameDay !== false).onChange((x) => void study({ sameDay: x })));
      short('New words from reading a day', 'Words you kept are asked for the oldest first, at most this many for the first time in one day.', 'firstPerDay', 0, 100);
      short('Minutes a day', 'For cards that come back. Your other languages keep their own.', 'minutes', 1, 600);
      short('New sentence after', 'Days. Once a word is known this long, its card asks for a new sentence instead of a gap.', 'rewriteAfter', 1, 3650);
      short('Keep near words apart', 'Days. Two words that are easily confused are not both new within this time.', 'spacing', 0, 365);
      r.row().setName('Interests').setDesc('Separated by commas. An example written for a word that has none is set in one of these. Only this list is given to the model, never your notes.')
        .addText((t) => { t.setValue(v.study.interests.join(', ')).setPlaceholder('philosophy, sailing'); t.inputEl.addClass('csrs-input-wide'); onLeave(t.inputEl, (x) => void study({ interests: x.split(',').map((y) => y.trim()).filter(Boolean) })); });
      r.row().setName('Model').setDesc('Finds words and comments on your sentences, on this computer. Empty: a Gemma if your server lists one (the best of two tested), else the model for new words.')
        .addText((t) => { t.setValue(v.study.model).setPlaceholder('chosen for you'); t.inputEl.addClass('csrs-input-word'); offer(t.inputEl); onLeave(t.inputEl, (x) => void study({ model: x.trim() })); });
    }

    r.heading('Notes and files');
    r.row().setName('Vocabulary notes folder').setDesc('Where Add a word and Import put notes. Notes anywhere else are read too.')
      .addText((t) => { t.setValue(v.conceptFolder); onLeave(t.inputEl, (x) => void save({ conceptFolder: x.trim().replace(/\/+$/, '') || DEFAULT_VOCAB.conceptFolder })); });
    r.row().setName('File names start with').setDesc(`Then the ${v.base.name} word: ${v.filePrefix || ''}apple.md. Only new notes; existing names are never changed.`)
      .addText((t) => { t.setValue(v.filePrefix); onLeave(t.inputEl, (x) => void save({ filePrefix: x })); });
    r.row().setName('Pictures and sounds folder').setDesc('Where pictures you pick are saved, so review works offline.')
      .addText((t) => { t.setValue(v.mediaFolder); onLeave(t.inputEl, (x) => void save({ mediaFolder: x.trim().replace(/\/+$/, '') || DEFAULT_VOCAB.mediaFolder })); });
    r.row().setName('Poems folder').setDesc('Where a poem you find or paste becomes a note. Poems anywhere else are read too.')
      .addText((t) => { t.setValue(v.poemFolder); onLeave(t.inputEl, (x) => void save({ poemFolder: x.trim().replace(/\/+$/, '') || DEFAULT_VOCAB.poemFolder })); });
    r.row().setName('New lines of poems a day').setDesc('For the poems you learn by heart, all together. More whenever you ask for one. Default 2.')
      .addText((t) => num(t, 'New lines of poems a day', () => p.data.poems?.newPerDay ?? 2, 0, 50, (n) => void (async () => { p.data.poems = { ...p.data.poems, newPerDay: n }; await p.saveSettings(); p.refresh(); })()));
    r.row().setName('Template for new cards').setDesc('A note laid out as you like, with {{frontmatter}}, {{pictures}}, {{languages}} and {{english}} where the card\'s parts go. Its Templater commands are run on each new card. Empty: the built-in layout.')
      .addText((t) => { t.setValue(v.template).setPlaceholder('built-in'); onLeave(t.inputEl, (x) => void save({ template: x.trim() })); })
      .addButton((b) => b.setButtonText(v.template ? 'Open it' : 'Make one').onClick(async () => {
        try {
          const path = v.template || await makeTemplate(this.app, (f) => p.languages!.ensureFolder(f), 'languages');
          if (!v.template) await save({ template: path }, true);
          await p.openNoteAt(/\.md$/i.test(path) ? path : `${path}.md`, 1);
          new Notice(v.template ? 'Opened behind Settings.' : `Made ${path} and opened it behind Settings.`);
        } catch (e) { new Notice((e as Error).message); }
      }));
    r.row().setName('Saved sentences').setDesc('One note per language; {language} is its name in lower case, {name} as written. Each saved sentence is a line tagged #sentence and becomes a card.')
      .addText((t) => { t.setValue(v.sentenceNote); onLeave(t.inputEl, (x) => void save({ sentenceNote: x.trim() || DEFAULT_VOCAB.sentenceNote, sentenceNotes: {} })); });

    r.heading('Sentences and translation');
    let note: HTMLElement;
    const where = (url: string) => {
      const here = isThisComputer(url);
      note.className = here ? 'csrs-muted' : 'csrs-alert';
      note.setText(here ? 'That address is this computer: nothing leaves it.' : 'That address is not this computer: your words, sentences and descriptions are sent to it.');
    };
    r.row().setName('Local model server').setDesc('An OpenAI-compatible server on this computer (LM Studio: Developer > Start server). Model names as the server lists them; empty uses the loaded one.')
      .live((s) => { note = s.descEl.createDiv(); where(p.vocabSettings().llm.endpoint); })
      .addText((t) => { t.setValue(v.llm.endpoint); onLeave(t.inputEl, (x) => { where(x.trim() || DEFAULT_VOCAB.llm.endpoint); void save({ llm: { ...p.vocabSettings().llm, endpoint: x.trim() || DEFAULT_VOCAB.llm.endpoint } }); }); })
      .addText((t) => { t.setValue(v.llm.model).setPlaceholder('sentence model'); t.inputEl.addClass('csrs-input-word'); offer(t.inputEl); onLeave(t.inputEl, (x) => void save({ llm: { ...p.vocabSettings().llm, model: x.trim() } })); })
      .addText((t) => { t.setValue(v.llm.translateModel).setPlaceholder('translation model'); t.inputEl.addClass('csrs-input-word'); offer(t.inputEl); onLeave(t.inputEl, (x) => void save({ llm: { ...p.vocabSettings().llm, translateModel: x.trim() } })); });
    r.row().setName('Model for new words').setDesc('Names a new card in English and suggests pictures. A small one is enough (a 9B answers in about 2 s once loaded). Empty: the sentence model, else the first the server lists.')
      .addText((t) => { t.setValue(v.llm.wordModel).setPlaceholder('model name'); t.inputEl.addClass('csrs-input-word'); offer(t.inputEl); onLeave(t.inputEl, (x) => void save({ llm: { ...p.vocabSettings().llm, wordModel: x.trim() } })); });
    r.row().setName('Sentences per round').addText((t) => num(t, 'Sentences per round', () => p.vocabSettings().sentencesPerRound, 1, 50, (n) => void save({ sentencesPerRound: n })));
    r.row().setName('Words not met yet').setDesc('A generated sentence that uses a word you have not met: show it with the word marked, or drop it.')
      .addDropdown((d) => d.addOptions({ mark: 'Show, marked', drop: 'Drop the sentence' }).setValue(v.unknownWords).onChange((x) => void save({ unknownWords: x as VocabSettings['unknownWords'] })));
    const lc = p.languages;
    let usage: HTMLElement;
    r.row().setName('DeepL key').setDesc('Translation is DeepL first, the local model if DeepL is off, fails or nears its limit. The key stays on this device (not in data.json, not synced), and each vault has its own. Only the sentence or word is sent, a word with its dictionary meaning.')
      .live((s) => { usage = s.descEl.createDiv({ cls: 'csrs-muted' }); })
      .addText((t) => { t.inputEl.type = 'password'; t.setPlaceholder(lc?.deeplKey ? 'saved' : 'key:fx'); onLeave(t.inputEl, (x) => { if (lc) { lc.deeplKey = x; t.setValue(''); t.setPlaceholder(x.trim() ? 'saved' : 'key:fx'); } }); })
      .addButton((b) => b.setButtonText('Check usage').onClick(async () => {
        if (!lc?.deeplKey) { usage.setText('No key saved.'); return; }
        try { const u = await deeplUsage(obsidianHttp, lc.deeplKey); usage.setText(u ? `This month: ${u.used.toLocaleString('en')} of ${u.limit.toLocaleString('en')} characters (${(100 * u.used / u.limit).toFixed(1)} %).` : 'DeepL did not answer with usage: check the key.'); }
        catch (e) { usage.setText(`DeepL unreachable: ${(e as Error).message}`); }
      }));
    r.row().setName('Stop DeepL at').setDesc('Share of the month\'s characters after which the local model is used instead.')
      .addDropdown((d) => d.addOptions({ '0.8': '80 %', '0.9': '90 %', '0.95': '95 %', '1': '100 %' }).setValue(String(v.deeplStopAt)).onChange((x) => void save({ deeplStopAt: Number(x) })));

    r.heading('Native recordings');
    for (const [i, l] of langs.entries()) {
      if (!l.code) continue;
      r.row().setKey(`recordings-${i}`).setName(`${l.name || l.code}: Lingua Libre language`).setDesc('Its Wikidata id and ISO 639-3 code, e.g. Q9129 ell for Greek. Common languages are filled in already; leave empty for those.')
        .addText((t) => { t.setValue([l.lingualibre, l.iso3].filter(Boolean).join(' ')).setPlaceholder('Q… iso'); t.inputEl.addClass('csrs-input-word'); onLeave(t.inputEl, (x) => { const [q, iso] = x.trim().split(/\s+/); setLang(i, { lingualibre: /^Q\d+$/.test(q ?? '') ? q : undefined, iso3: /^[a-z]{3}$/.test(iso ?? '') ? iso : undefined }); }); });
    }
  }

  /**
   * Flashcards in notes, asked as Facts: the templates they follow, where to look, how many a day.
   * Reading them never writes a note. Kept in data.json; the FSRS settings are in the log.
   */
  private noteCards(r: Rows): void {
    const p = this.plugin;
    const s: NoteCardSettings = p.noteCardSettings();
    const save = async (patch: Partial<NoteCardSettings>, redraw = false) => {
      p.data.notecards = { ...p.data.notecards, ...patch };
      await p.saveSettings();
      p.facts?.readAgainSoon();
      if (redraw) this.redraw();
    };
    const onLeave = (input: HTMLInputElement | HTMLTextAreaElement, f: (v: string) => void) => input.addEventListener('change', () => f(input.value));
    r.intro('Cards written in your notes. They are asked once you add them, on the Facts page of the panel. Your notes are only read, never changed.');
    r.dress('csrs-notecards');
    const f = p.factSettings();
    const saveFact = async (patch: Partial<typeof f>) => { p.data.facts = { ...p.data.facts, ...patch }; await p.saveSettings(); p.refresh(); };
    const count = (t: TextComponent, what: string, key: 'newPerDay' | 'dailyMinutes' | 'secondsPerCard', lo: number, hi: number) => {
      t.setValue(String(f[key])); t.inputEl.addClass('csrs-num-field'); t.inputEl.setAttr('aria-label', what);
      onLeave(t.inputEl, (v) => {
        const n = Math.round(Number(v));
        if (!v.trim() || !Number.isFinite(n) || n < lo || n > hi) { new Notice(`${what}: a whole number from ${lo} to ${hi}.`); t.setValue(String(p.factSettings()[key])); return; }
        t.setValue(String(n)); void saveFact({ [key]: n });
      });
    };
    r.row().setName('New facts a day').setDesc('Taken from your decks in turn, or newest first if you chose that under Learn. Default 10.').addText((t) => count(t, 'New facts a day', 'newPerDay', 0, 200));
    r.row().setName('Minutes a day').setDesc(`Due facts beyond it wait for the next day, most overdue first, costed at ${f.secondsPerCard} s a card. Keep going gives you more. Default 15.`)
      .addText((t) => count(t, 'Minutes a day', 'dailyMinutes', 1, 600)).addText((t) => count(t, 'Seconds per card', 'secondsPerCard', 1, 120));
    r.row().setName('Card tag').setDesc('A line carrying this tag is a card; a note with it in its frontmatter tags makes every separator line a card. Empty: any line with the separator is a card (Dataview\'s key:: value excepted).')
      .addText((t) => { t.setValue(s.tag ? `#${s.tag}` : '').setPlaceholder('#flashcard'); t.inputEl.addClass('csrs-input-word'); onLeave(t.inputEl, (v) => void save({ tag: v.trim().replace(/^#/, '') })); });
    r.row().setName('Question and answer on one line').setDesc(`Question ${s.separator} Answer makes one card; Question ${s.reverseSeparator} Answer makes one each way (useful for words).`)
      .addText((t) => { t.setValue(s.separator).setPlaceholder('::'); t.inputEl.addClass('csrs-input-short'); onLeave(t.inputEl, (v) => void save({ separator: v.trim() || DEFAULT_NOTECARDS.separator }, true)); })
      .addText((t) => { t.setValue(s.reverseSeparator).setPlaceholder(':::'); t.inputEl.addClass('csrs-input-short'); onLeave(t.inputEl, (v) => void save({ reverseSeparator: v.trim() }, true)); });
    r.row().setName('Answer on the lines below').setDesc('A tagged line with no separator is the question; the answer is the block below it, up to a horizontal rule (---), a heading or the next card.')
      .addToggle((t) => t.setValue(s.multiline).onChange((v) => void save({ multiline: v })));
    r.row().setName('Cloze deletions').setDesc('On a tagged line, each marked part is hidden in turn, one card per part. Off by default, because highlights often just mean emphasis.')
      .addDropdown((d) => d.addOptions({ off: 'Off', highlight: '==highlight==', braces: '{{braces}}' }).setValue(s.cloze).onChange((v) => void save({ cloze: v as NoteCardSettings['cloze'] })));
    const whole = createFragment((f) => {
      const code = (t: string) => f.createEl('code', { text: t });
      f.appendText('A note\'s frontmatter turns these on. ');
      code(`${s.property}: headings`); f.appendText(' makes each heading ask for the text under it. ');
      code(`${s.property}: table`); f.appendText(' with '); code('ask:'); f.appendText(' and '); code('answer:');
      f.appendText(' naming columns makes each table row one card per answer column, so a vocabulary table with one column per language gives one card per language.');
    });
    r.row().setName('Whole-note templates').setDesc(whole)
      .addText((t) => { t.setValue(s.property).setPlaceholder('cards'); t.inputEl.addClass('csrs-input-word'); onLeave(t.inputEl, (v) => void save({ property: v.trim() || DEFAULT_NOTECARDS.property }, true)); });
    r.row().setName('Folders to read').setDesc('One per line. Empty: the whole vault. Folders starting with _ are never read.')
      .addTextArea((t) => { wide(t); t.setValue(s.folders.join('\n')); onLeave(t.inputEl, (v) => void save({ folders: list(v) })); });
    r.row().setName('Folders to leave out')
      .addTextArea((t) => { wide(t); t.setValue(s.exclude.join('\n')); onLeave(t.inputEl, (v) => void save({ exclude: list(v) })); });
    let out: HTMLElement;
    r.row().setName('Scan the vault').setDesc('Counts the cards these settings find, and lists repeated questions and anything that looks meant as a card but is not one.')
      .live((s) => { out = s.descEl.createDiv({ cls: 'csrs-scan' }); })
      .addButton((b) => b.setButtonText('Scan now').setCta().onClick(async () => {
        b.setDisabled(true).setButtonText('Scanning…');
        try { this.showScan(out, await p.scanNoteCards()); }
        catch (e) { out.empty(); out.createDiv({ cls: 'csrs-muted', text: `Scan failed: ${(e as Error).message}` }); }
        b.setDisabled(false).setButtonText('Scan again');
      }));
  }

  private showScan(out: HTMLElement, r: Awaited<ReturnType<CanvasSrsPlugin['scanNoteCards']>>): void {
    out.empty();
    const names: Record<CardTemplate, string> = { inline: 'one line', reversed: 'both ways', multiline: 'answer below', cloze: 'cloze', heading: 'headings', table: 'table rows' };
    const parts = (Object.entries(r.byTemplate) as [CardTemplate, number][]).map(([k, n]) => `${n} ${names[k]}`);
    const head = out.createDiv({ cls: 'csrs-scan-head' });
    setIcon(head.createSpan({ cls: 'csrs-scan-icon' }), 'scan-text');
    head.createSpan({ text: `${r.cards} card${r.cards === 1 ? '' : 's'} in ${r.notes} note${r.notes === 1 ? '' : 's'} (${r.read} read)${parts.length ? `: ${parts.join(', ')}` : ''}.` });
    if (r.withMedia) out.createDiv({ cls: 'csrs-muted csrs-small', text: `${r.withMedia} with an image or other embedded file.` });
    const listOf = (title: string, rows: { text: string; path: string; line: number }[]) => {
      if (!rows.length) return;
      const det = out.createEl('details', { cls: 'csrs-scan-list' });
      det.createEl('summary', { text: `${title} (${rows.length})` });
      for (const row of rows.slice(0, 50)) {
        const a = det.createDiv({ cls: 'csrs-link csrs-small', text: `${row.path}:${row.line}  ${row.text}` });
        a.onclick = () => void this.plugin.openNoteAt(row.path, row.line);
      }
      if (rows.length > 50) det.createDiv({ cls: 'csrs-muted csrs-small', text: `and ${rows.length - 50} more` });
    };
    listOf('Same question in more than one place', r.duplicates.flatMap((d) => d.at.map((a) => ({ text: d.front.slice(0, 80), ...a }))));
    listOf('Looks like a card but is not one', r.problems.map((q) => ({ text: q.reason, path: q.path, line: q.line })));
    if (!r.duplicates.length && !r.problems.length) out.createDiv({ cls: 'csrs-muted csrs-small', text: 'No repeated questions, nothing malformed.' });
    const v = r.vocab;
    const langName = (code: string) => this.plugin.vocabSettings().languages.find((l) => l.code === code)?.name || code;
    if (v.concepts || v.problems.length) {
      const vh = out.createDiv({ cls: 'csrs-scan-head' });
      setIcon(vh.createSpan({ cls: 'csrs-scan-icon' }), 'languages');
      vh.createSpan({ text: `${v.concepts} vocabulary concept${v.concepts === 1 ? '' : 's'}.` });
      for (const [code, n] of Object.entries(v.perLanguage)) {
        const parts = [`${n.say} Say it${n.gaps ? ` (${n.gaps} from a sentence gap)` : ''}`, `${n.hear} Hear it`];
        if (n.read) parts.push(`${n.read} Read it`);
        out.createDiv({ cls: 'csrs-small', text: `${langName(code)}: ${n.concepts} concept${n.concepts === 1 ? '' : 's'}, ${parts.join(', ')}${n.missing ? `; ${n.missing} card${n.missing === 1 ? '' : 's'} cannot be made yet` : ''}.` });
      }
      listOf('Concepts missing something', v.incomplete.flatMap((c) => c.missing.map((m) => ({ text: `${langName(m.lang)}, ${m.direction === 'say' ? 'Say it' : m.direction === 'hear' ? 'Hear it' : 'Read it'}: ${m.reason}`, path: c.path, line: 1 }))));
      listOf('Vocabulary notes that cannot be read', v.problems.map((q) => ({ text: q.reason, path: q.path, line: q.line })));
    }
  }

  private storage(r: Rows): void {
    const p = this.plugin;
    const hidden = p.data.folder.split('/').pop()!.startsWith('.');
    r.row().setName('Folder for the log').setDesc(`Vault folder holding log.<device>.jsonl, state.json, status.json and backup/. A folder whose name starts with a dot is hidden from Obsidian's file list but still synced with the vault. Typing a new path here does not move anything: restart after changing it.`)
      .addText((t) => { t.setValue(p.data.folder); t.inputEl.addEventListener('change', () => { p.data.folder = t.inputEl.value.trim() || HIDDEN_FOLDER; void p.saveSettings(); }); });
    if (p.logChoice) {
      const choose = (label: string, folder: string, fresh: boolean) => async () => {
        await p.chooseLog(folder, fresh);
        new Notice(`${label}: saved. ${Platform.isMobile ? 'Restart Obsidian' : 'Reload Obsidian (Cmd+R)'} to start.`, 0);
        this.redraw();
      };
      for (const f of p.logChoice) {
        r.row().setName(`Use the log in ${f || 'the vault root'}`).setDesc('Your history is there. If the settings file was lost, subjects, languages and the other settings kept in it start at their defaults.')
          .addButton((b) => b.setButtonText('Use this log').setCta().onClick(choose(`Log in ${f || 'the vault root'}`, f, false)));
      }
      if (!p.logChoice.includes(HIDDEN_FOLDER)) {
        r.row().setName('Start a new log').setDesc(`An empty one in ${HIDDEN_FOLDER}. The log found stays where it is, unread.`)
          .addButton((b) => b.setButtonText('Start new').onClick(choose(`New log in ${HIDDEN_FOLDER}`, HIDDEN_FOLDER, true)));
      }
    }
    if (!hidden && !Platform.isMobile) {
      r.row().setName(`Move to the hidden folder ${HIDDEN_FOLDER}`).setDesc(`Moves ${p.data.folder} as it is, every device's log with it, by one rename (nothing copied or rewritten), then checks every file arrived. Other devices follow once the vault has synced.`)
        .addButton((b) => b.setButtonText('Move').onClick(async () => {
          b.setDisabled(true).setButtonText('Moving…');
          try { new Notice(await p.moveStorage(HIDDEN_FOLDER), 8000); } catch (e) { new Notice(`Not moved: ${(e as Error).message}`, 0); }
          this.redraw();
        }));
    }
    r.row().setName('This device').setDesc(`Its log file is log.${this.plugin.device || '…'}.jsonl. Kept on this device only.`);
    const eng = p.engine;
    if (!eng) return;
    r.heading('Every setting in force', 'Read only: what the scheduler and the subject set-up use now.');
    r.free((el) => {
      const adv = el.createEl('details', { cls: 'csrs-settings-advanced' });
      adv.createEl('summary', { text: 'Subjects (this device)' });
      adv.createEl('pre', { cls: 'canvas-srs-settings', text: JSON.stringify(p.data.subjects ?? AUTHOR_SUBJECTS, null, 2) });
      const adv2 = el.createEl('details', { cls: 'csrs-settings-advanced' });
      adv2.createEl('summary', { text: 'Scheduling (from the log)' });
      adv2.createEl('pre', { cls: 'canvas-srs-settings', text: JSON.stringify(eng.settings, null, 2) });
    });
  }

  /** What the plugin sees and how it forms subjects. Kept in this device's data.json; queue joins it causes are logged. */
  private seenSection(r: Rows): void { this.subjectSettings(r, 'seen'); }
  private curriculaSection(r: Rows): void { this.subjectSettings(r, 'curricula'); }
  private subjectsSection(r: Rows): void { this.subjectSettings(r, 'subjects'); }

  private subjectSettings(r: Rows, part: 'seen' | 'curricula' | 'subjects'): void {
    const eng = this.plugin.engine!;
    const cfg: SubjectConfig = structuredClone({ ...AUTHOR_SUBJECTS, ...this.plugin.data.subjects });
    const apply = async (next: SubjectConfig, redraw = true) => {
      // Keep cfg current: a change that does not redraw (the gate) must not be undone by the next one.
      Object.assign(cfg, next);
      this.plugin.data.subjects = structuredClone(cfg);
      await this.plugin.saveSettings();
      this.plugin.run(() => eng.setSubjects(next));
      if (redraw) this.redraw();
    };
    const onLeave = (input: HTMLInputElement | HTMLTextAreaElement, f: (v: string) => void) => input.addEventListener('change', () => f(input.value));

    if (part === 'seen') {
    r.row().setName('Folders to include').setDesc(`One per line or comma-separated. With no folders and no tags below: the whole vault. It sees ${eng.visibleCount(cfg)} canvases now.`)
      .addTextArea((t) => { wide(t); t.setValue(cfg.include.join('\n')).setPlaceholder('biology\nhistory'); onLeave(t.inputEl, (v) => void apply({ ...cfg, include: list(v) })); });
    r.row().setName('Also include canvases tagged').setDesc('Wherever they sit. One rule per line; join tags with + to need all of them: "haematology" or "immunology + neurology". In folder subjects, such a canvas outside the subject folders goes under the rule as its subject, so "haematology" joins Haematology.')
      .addTextArea((t) => { wide(t); t.setValue(tagRuleText(cfg.includeTags ?? [])).setPlaceholder('genetics\nimmunology + neurology'); onLeave(t.inputEl, (v) => void apply({ ...cfg, includeTags: parseTagRules(v) })); });
    r.row().setName('Folders to leave out').setDesc('Never seen, even inside an included folder. Folders starting with _ are always left out.')
      .addTextArea((t) => { wide(t); t.setValue(cfg.exclude.join('\n')); onLeave(t.inputEl, (v) => void apply({ ...cfg, exclude: list(v) })); });

    const s = eng.settings;
    r.row().setName('Unstamped change while closed here').setDesc('An edit that carries no writer stamp (the claude_write key a tool adds), made while this device did not have the canvas open, e.g. synced from another device. Default: yours, listed as Changed elsewhere.')
      .addDropdown((d) => d.addOptions({ his: 'Mine (listed as Changed elsewhere)', inbox: 'Hold in Check until I sign off' }).setValue(s.origin.unstampedClosed)
        .onChange((v) => this.plugin.run(() => eng.setSetting('origin.unstampedClosed', v))));
    return;
    }

    // Curricula: any named body of material, so it works outside a university too.
    if (part === 'curricula') {
    r.row().setName('Curricula').setDesc('What you study for, one per line: a year, an exam, a course, a module ("year-3", "Step 1", "Spanish B2"). Put a canvas in one with the cap in its title bar, the right-click menu, Subjects (cap button), or the frontmatter property curriculum: [year-4].')
      .addTextArea((t) => { wide(t); t.setValue((cfg.curricula ?? []).join('\n')).setPlaceholder('year-3\nyear-4'); onLeave(t.inputEl, (v) => void apply({ ...cfg, curricula: list(v) })); });
    const now = new Set((Array.isArray(cfg.current) ? cfg.current : cfg.current ? [cfg.current] : []).map(normCurriculum));
    const known = eng.knownCurricula();
    const n = eng.unlabelled().length;
    r.row().setName('Studying now').setDesc(now.size
      ? `Canvases in none of the ticked curricula leave Today, first-pass counts and group gates; a plan with "Include other curricula" still reaches them. Canvases in no curriculum count as current (${n} now).`
      : 'Nothing ticked: every canvas counts as current.');
    for (const c of known) {
      r.row().setKey(`curriculum-${c.id}`).setName(c.label).setDesc(c.label === c.id ? '' : c.id)
        .addToggle((t) => t.setValue(now.has(c.id)).onChange((v) => {
          const next = known.filter((k) => (k.id === c.id ? v : now.has(k.id))).map((k) => k.id);
          void apply({ ...cfg, current: next });
        }));
    }
    if (!known.length) r.note('List a curriculum above to choose it here.');
    return;
    }

    r.row().setName('Subjects come from').setDesc('Folders: a canvas belongs to the subject folder it sits in (keeps study to a syllabus). Tags: a canvas belongs to every subject tag it carries, wherever it sits.')
      .addDropdown((d) => d.addOptions({ folder: 'Folders', tag: 'Tags' }).setValue(cfg.source).onChange((v) => void apply({ ...cfg, source: v as SubjectConfig['source'] })));
    if (cfg.source === 'folder') {
      r.row().setName('Subject folders live under').setDesc('Each folder directly inside this one is a subject. Empty: the top-level folders.')
        .addText((t) => { t.setValue(cfg.root); onLeave(t.inputEl, (v) => void apply({ ...cfg, root: v.trim().replace(/\/+$/, '') })); });
      const merged = Object.entries(cfg.merge).reduce<Record<string, string[]>>((m, [f, id]) => ({ ...m, [id]: [...(m[id] ?? []), f] }), {});
      r.row().setName('Combine folders').setDesc('One subject per line: "icp: clinical, communications".')
        .addTextArea((t) => {
          wide(t);
          t.setValue(Object.entries(merged).map(([id, fs]) => `${id}: ${fs.join(', ')}`).join('\n'));
          onLeave(t.inputEl, (v) => {
            const merge: Record<string, string> = {};
            for (const line of v.split('\n')) {
              const [id, rest] = line.split(':');
              if (id?.trim() && rest) for (const f of list(rest)) merge[f] = id.trim();
            }
            void apply({ ...cfg, merge });
          });
        });
    } else {
      r.row().setName('Subject tags').setDesc('Comma-separated. Empty: every tag is a subject.')
        .addTextArea((t) => { wide(t); t.setValue(cfg.tags.join(', ')).setPlaceholder('haematology, pharmacology'); onLeave(t.inputEl, (v) => void apply({ ...cfg, tags: list(v).map((x) => x.replace(/^#/, '').toLowerCase()) })); });
    }
    r.heading('With "Wait for the whole group" on (Settings > Learn)', 'Off, the default: every canvas becomes a New card on its own sign-off and these do nothing.');
    r.row().setName('Canvases no parent links').setDesc('In a Group subject. Join when signed off: such a canvas has no group to wait for, so it joins on its own sign-off. Wait for a parent: it stays out until a parent links it.')
      .addDropdown((d) => d.addOptions({ signoff: 'Join when signed off', wait: 'Wait for a parent' }).setValue(cfg.orphans ?? 'signoff')
        .onChange((v) => void apply({ ...cfg, orphans: v as 'signoff' | 'wait' }, false)));
    r.heading('Subjects found', 'Name each, show or hide it. Group or Sign-off matters only with Wait for the whole group on: Group makes canvases in no group wait; Sign-off lets them join on their own.');
    for (const { id, n } of eng.detectSubjects(cfg)) {
      const on = !cfg.off.includes(id);
      const sub = r.row().setKey(`subject-${id}`).setName(subjectLabel(id, cfg)).setDesc(`${id}, ${n} canvases`)
        .addText((t) => { t.setValue(cfg.labels[id] ?? '').setPlaceholder(subjectLabel(id, { ...cfg, labels: {} })); onLeave(t.inputEl, (v) => {
          const labels = { ...cfg.labels }; if (v.trim()) labels[id] = v.trim(); else delete labels[id];
          void apply({ ...cfg, labels });
        }); })
        .addDropdown((d) => d.addOptions({ group: 'Group', signoff: 'Sign-off' }).setValue(cfg.gate[id] ?? cfg.defaultGate)
          .onChange((v) => void apply({ ...cfg, gate: { ...cfg.gate, [id]: v as GateRule } }, false)))
        .addToggle((t) => t.setTooltip('Show this subject').setValue(on)
          .onChange((v) => void apply({ ...cfg, off: v ? cfg.off.filter((x) => x !== id) : [...cfg.off, id] })));
      sub.live((s) => this.colorPick(s, this.plugin.data.subjectColors?.[id], '--csrs-dot-now', slotClass(eng.slotOf(id)), async (x) => {
        const next = { ...this.plugin.data.subjectColors }; if (x) next[id] = x; else delete next[id];
        this.plugin.data.subjectColors = next;
        await this.plugin.saveSettings();
        this.plugin.refresh(); this.redraw();
      }));
    }
  }
}
