/**
 * Learning a poem by heart, one sentence at a time. A new sentence is met whole, with its voice and its
 * meaning, then with only its first letters, then said; after that the sentence before is the cue. A line you know is
 * also asked by the moment for it, and a poem you know by what people say today.
 * Keys: Space goes on, then rates Good; 1 to 4 rate; H first letters; L listen; O the note; Z undoes; Esc closes.
 */
import { ItemView, Notice, Platform, Scope, setIcon, type WorkspaceLeaf } from 'obsidian';
import type CanvasSrsPlugin from './main.ts';
import { glossOf, meaningLines, setWhen, wordsOf, type Poem } from '../core/poems.ts';
import { stepsOf, type PoemCard, type PoemItem } from '../core/poem-learn.ts';
import { previewRatings, recallOf, scheduleCard, type Elsewhere, type Grade, without } from '../core/language.ts';
import { gapLabels, kbd, letterOf, ratingRow, strip } from './parts.ts';
import { gaps, languageName, written } from './poem-view.ts';
import { PoemVoice } from './poem-voice.ts';
import type { Keys, Row } from '../core/keys.ts';
import { Reminder } from '../shared/reminder.ts';

export const POEM_LEARN_VIEW = 'csrs-poem-learn';
const WORD: Record<string, string> = { new: 'New', learning: 'Learning', due: 'Due' };
/** meet: all of it is there. letters: the first of each word. asked: nothing is. shown: said, and to be rated. */
type Stage = 'meet' | 'letters' | 'asked' | 'shown';
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export class PoemLearnView extends ItemView {
  private readonly plugin: CanvasSrsPlugin;
  private readonly voice: PoemVoice;
  private queue: PoemItem[] = [];
  private i = 0;
  private stage: Stage = 'asked';
  private only: string | null = null;
  private begun = false;
  private busy = false;
  private shownAt = Date.now();
  private answers = 0;
  private speaking = false;
  private history: { i: number; events: string[]; added: PoemItem | null }[] = [];
  /** At the end: the line you may give a moment to, and what you have written so far. */
  private moment: { card: PoemCard; text: string } | null = null;
  private readonly reminder = new Reminder({ prefix: 'csrs', home: () => this.containerEl, keys: () => this.keys() });

  constructor(leaf: WorkspaceLeaf, plugin: CanvasSrsPlugin) { super(leaf); this.plugin = plugin; this.voice = new PoemVoice(this.app ?? plugin.app); }
  getViewType(): string { return POEM_LEARN_VIEW; }
  getDisplayText(): string { return 'Learn: poems'; }
  getIcon(): string { return 'feather'; }
  private get lessons() { return this.plugin.lessons!; }

  async onOpen(): Promise<void> {
    this.contentEl.addClass('csrs-vocab', 'csrs-poem', 'csrs-poem-learn');
    this.scope = new Scope(this.app.scope);
    this.scope.register(null, null, (e) => { this.onKey(e); return e.defaultPrevented ? false : undefined; });
    this.contentEl.tabIndex = 0;
    if (Platform.isPhone) this.addAction('x', 'Back to Today: your place is kept', () => void this.plugin.openView());
    this.draw();
  }
  async onClose(): Promise<void> { this.reminder.close(); this.hush(); this.queue = []; window.setTimeout(() => this.plugin.refreshPanel(), 0); }

  /** `only`: one poem. `extra`: new sentences beyond the day's. */
  begin(only: string | null, extra = 0): void {
    this.hush();
    this.begun = true; this.only = only; this.queue = this.lessons.today({ only, extra }).queue;
    this.i = 0; this.history = []; this.answers = 0; this.moment = null;
    this.enter();
  }
  progress(): { title: string; detail: string; part: number } | null {
    return this.begun && this.i < this.queue.length ? { title: 'Learning a poem', detail: `${this.i + 1} of ${this.queue.length}`, part: this.i / this.queue.length } : null;
  }
  elsewhere(there: Elsewhere): void {
    const now = this.queue[this.i]; // the line before you stays: you may be saying it
    this.queue = without(this.queue, this.i, !!now, (x) => there.cards.has(x.id));
  }
  /** The notes were read again: a corrected word is on the card at once, but never while you write. */
  poemsChanged(): void { if (this.contentEl.ownerDocument.activeElement?.tagName !== 'TEXTAREA' && !this.busy) this.draw(); }

  /** The item as its note has it now; one whose note or line is gone stays as it was asked. */
  private poem(q: PoemItem): Poem | null { return this.lessons.poem(q.lesson.path); }
  private enter(): void {
    const q = this.queue[this.i];
    this.hush(); this.shownAt = Date.now();
    this.stage = q?.bucket === 'new' && q.card.kind === 'line' ? 'meet' : 'asked';
    this.draw(true);
    if (this.stage === 'meet') this.hear();
  }

  // ---- drawing --------------------------------------------------------------------------------------------

  private draw(fresh = false): void {
    this.drawPage(fresh);
    this.reminder.draw(() => this.contentEl.querySelector<HTMLElement>('.csrs-poem-learn-top'), 'csrs-poem-icon');
    this.plugin.bottomBar.update();
  }
  private drawPage(fresh: boolean): void {
    const el = this.contentEl;
    el.empty();
    window.setTimeout(() => { const a = el.ownerDocument.activeElement; if (!a || !el.contains(a)) el.focus({ preventScroll: true }); }, 0);
    if (!this.plugin.lessons || !this.plugin.engine) { el.createDiv({ cls: 'csrs-v-empty', text: 'Custom SRS is starting…' }); return; }
    const page = el.createDiv({ cls: 'csrs-poem-page' }), q = this.queue[this.i];
    if (!this.begun) { this.closing(page, 'Learn a poem by heart', 'Open a poem and press By heart.'); return; }
    if (!q) { this.finished(page); return; }
    const top = el.createDiv({ cls: 'csrs-poem-learn-top' });
    el.insertBefore(top, page);
    const left = { new: 0, learning: 0, due: 0 };
    for (const x of this.queue.slice(this.i)) left[x.bucket]++;
    strip(top, left, this.i);
    // What you are asked for is not said above it: a quote may come from any poem.
    top.createSpan({ cls: 'csrs-poem-learn-where', text: q.card.kind === 'line' || this.stage === 'shown' ? q.lesson.title : '' });
    top.createSpan({ cls: `csrs-state is-${q.bucket}`, text: WORD[q.bucket] });
    if (Platform.isMobile && this.history.length) this.small(top, 'undo-2', 'Undo', () => void this.undo());
    this.small(top, 'file-text', 'Open the note (O)', () => void this.plugin.openNoteAt(q.lesson.path, 1, true));
    const p = this.poem(q), body = page.createDiv({ cls: `csrs-poem-body${fresh ? ' is-new' : ''}` });
    if (q.card.kind === 'line') this.drawLine(body, q, p); else this.drawTalk(body, q, p);
    this.drawFoot(el.createDiv({ cls: 'csrs-poem-foot' }), q, p);
  }
  private small(el: HTMLElement, id: string, label: string, act: () => void): void { const b = el.createEl('button', { cls: 'csrs-poem-icon', attr: { 'aria-label': label } }); setIcon(b, id); b.onclick = act; }

  private drawLine(el: HTMLElement, q: PoemItem, p: Poem | null): void {
    const { card } = q, lang = p?.lang ?? '', n = Math.max(...`${card.front}\n${card.cue}`.split('\n').map((l) => [...l].length));
    const verse = el.createDiv({ cls: 'csrs-poem-verse', attr: { lang, dir: 'auto', style: `--csrs-poem-n:${n};--csrs-poem-rows:9` } });
    if (card.step) { const cue = verse.createDiv({ cls: 'csrs-poem-cue' }); for (const l of card.cue.split('\n')) cue.createDiv({ cls: 'csrs-poem-line', text: l }); }
    else verse.createDiv({ cls: 'csrs-poem-cue is-words', text: this.stage === 'asked' ? `How does ${q.lesson.title} begin?` : `How ${q.lesson.title} begins` });
    // What is covered keeps its room, so that nothing moves when it is shown.
    const box = verse.createDiv({ cls: 'csrs-poem-now' }), open = this.stage === 'meet' || this.stage === 'shown', means = p ? this.meansOf(p, card.step) : null;
    card.front.split('\n').forEach((l, i) => {
      const line = box.createDiv({ cls: `csrs-poem-line${open ? '' : ' is-covered'}` });
      if (open) line.setText(l); else if (this.stage === 'letters') gaps(line, l, true); else if (i === 0 && card.step) line.createSpan({ cls: 'csrs-poem-ask', text: 'What comes next?', attr: { lang: 'en' } }); else line.setText('\u00a0');
      if (means) written(box.createDiv({ cls: `csrs-poem-mean${open ? '' : ' is-covered'}` }), means[i] ?? '');
    });
    if (q.bucket !== 'new' || !p) return;
    const known = [...new Set(wordsOf(card.front.replace(/\n/gu, ' ')).flatMap((w) => (w.word ? glossOf(p, w.text) ?? [] : [])))];
    if (!known.length) return;
    const g = verse.createDiv({ cls: `csrs-poem-glosses${this.stage === 'meet' ? '' : ' is-covered'}` });
    for (const k of known) { const r = g.createDiv(); r.createSpan({ cls: 'csrs-poem-word-name', text: k.word, attr: { lang } }); written(r.createSpan(), k.means); }
  }
  /** The meaning under each line, if it is laid out as the poem is. */
  private meansOf(p: Poem, step: number): string[] | null { const m = meaningLines(p), s = stepsOf(p.stanzas)[step]; return m && s ? m[s.stanza].slice(s.line, s.line + s.lines.length) : null; }

  private drawTalk(el: HTMLElement, q: PoemItem, p: Poem | null): void {
    const { card } = q, box = el.createDiv({ cls: 'csrs-poem-talk' }), lang = p?.lang ?? '';
    written(box.createDiv({ cls: 'csrs-poem-when' }), card.cue);
    box.createDiv({ cls: 'csrs-sub', text: card.kind === 'quote' ? 'Which words of a poem belong here?' : `Say it in ${languageName(this.plugin, lang)}.` });
    if (this.stage === 'asked') return;
    const says = box.createDiv({ cls: 'csrs-poem-says-it', attr: { lang, dir: 'auto' } });
    for (const l of card.front.split(/\n|\s+\/\s+/u)) { const line = says.createDiv({ cls: `csrs-poem-line${this.stage === 'letters' ? ' is-covered' : ''}` }); if (this.stage === 'letters') gaps(line, l, true); else line.setText(l); }
    if (this.stage === 'shown' && card.kind === 'quote') box.createDiv({ cls: 'csrs-sub', text: [p?.author, q.lesson.title].filter(Boolean).join(', ') });
  }

  private key(k: string): string { return Platform.isMobile ? '' : k; }
  private button(el: HTMLElement, main: boolean, label: string, key: string, act: () => void): HTMLButtonElement {
    const b = el.createEl('button', { cls: main ? 'csrs-poem-main' : 'csrs-poem-quiet' });
    b.createSpan({ text: label });
    if (this.key(key)) kbd(b, key);
    b.onclick = act;
    return b;
  }
  private drawFoot(el: HTMLElement, q: PoemItem, p: Poem | null): void {
    const listen = () => { if (p && this.voice.can(p)) this.button(el, false, this.speaking ? 'Stop' : 'Listen', 'L', () => this.listen()); };
    if (this.stage === 'meet') { listen(); this.button(el, true, 'Cover it', 'Space', () => this.go('letters')); return; }
    if (this.stage !== 'shown') {
      if (this.stage === 'asked') this.button(el, false, 'First letters', 'H', () => this.go('letters'));
      else if (q.bucket === 'new' && q.card.kind === 'line') this.button(el, false, 'Look again', 'H', () => this.go('meet'));
      this.button(el, true, 'Show', 'Space', () => this.go('shown'));
      return;
    }
    listen();
    const eng = this.plugin.engine!, fsrs = this.lessons.settings.fsrs, prev = previewRatings(q.schedule, eng.nowIso(), fsrs, this.lessons.reviewsOf(q.card));
    ratingRow(el, gapLabels(prev), (g) => void this.rate(g), { keys: !!this.key('1') });
  }

  // ---- the end --------------------------------------------------------------------------------------------

  private closing(el: HTMLElement, title: string, ...lines: string[]): HTMLElement {
    const box = el.createDiv({ cls: 'csrs-poem-none' });
    box.createDiv({ cls: 'csrs-poem-none-head', text: title });
    for (const l of lines) box.createDiv({ cls: 'csrs-sub', text: l });
    return box;
  }
  private finished(el: HTMLElement): void {
    const w = this.lessons.today({ only: this.only }), path = this.only ?? this.queue.at(-1)?.lesson.path ?? null, far = path ? this.lessons.progress(path) : null, p = path ? this.lessons.poem(path) : null;
    const known = !!far && far.known === far.all, lines: string[] = [];
    if (far && p) lines.push(known ? `You know all of ${p.title}.` : `${far.known} of ${count(far.all, 'sentence')} of ${p.title} by heart.`);
    if (w.later.length) lines.push(`${count(w.later.length, 'sentence')} ${w.later.length === 1 ? 'comes' : 'come'} back from ${w.later[0].at.slice(11, 16)}.`);
    else if (w.next) lines.push(`The next one comes back on ${new Date(`${w.next}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}.`);
    const box = this.closing(el, this.answers ? 'Enough for today' : 'Nothing to say today', ...lines);
    this.drawMoment(box);
    const row = box.createDiv({ cls: 'csrs-poem-ends' });
    if (w.unmet) this.button(row, false, 'One more sentence', '', () => this.begin(this.only, 1));
    if (path && far?.met === far?.all) this.button(row, false, 'Say the whole poem', '', () => void this.plugin.openPoems(path, true));
    if (Platform.isMobile && this.history.length) this.button(row, false, 'Undo', '', () => void this.undo());
    this.button(row, true, 'Done', 'Esc', () => this.leaf.detach());
  }
  /** A line you know by now and has no moment for: your own is the best cue there is. One is asked for, and only here. */
  private drawMoment(el: HTMLElement): void {
    if (!this.moment) {
      const st = this.lessons.state();
      const free = this.queue.map((q) => q.card).find((c) => c.kind === 'line' && scheduleCard('1970-01-01', st.reviews[st.keys[c.id]] ?? [], this.lessons.settings.fsrs).state === 'review' && !this.lessons.hasMoment(c));
      if (free) this.moment = { card: free, text: '' };
    }
    const m = this.moment;
    if (!m) return;
    const id = 'csrs-poem-moment', part = el.createDiv({ cls: 'csrs-poem-part csrs-poem-moment' });
    const says = part.createDiv({ cls: 'csrs-poem-says-it', attr: { lang: this.lessons.poem(m.card.path)?.lang ?? '' } });
    for (const l of m.card.front.split('\n')) says.createDiv({ text: l });
    part.createEl('h2', { text: 'When would you say this?', attr: { id } });
    const ta = part.createEl('textarea', { attr: { rows: '2', 'aria-labelledby': id, placeholder: 'On a night shift, when the ward is quiet at last' } });
    ta.value = m.text;
    const save = this.button(part, false, 'Save', '↩', () => void this.saveMoment()), mark = () => save.toggleClass('is-hidden', !ta.value.trim());
    ta.oninput = () => { m.text = ta.value; mark(); };
    ta.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); e.stopPropagation(); void this.saveMoment(); } };
    mark();
  }
  private async saveMoment(): Promise<void> {
    const m = this.moment;
    if (!m?.text.trim() || this.busy) return;
    this.busy = true;
    const ok = await this.lessons.safely('Not saved', () => this.plugin.poems.edit(m.card.path, (t) => setWhen(t, m.card.front.split('\n').join(' / '), m.text)));
    if (ok) { await this.lessons.noteChanged({ path: m.card.path }); this.moment = null; new Notice('Saved in the note. You will be asked for these words by their moment.'); }
    this.busy = false;
    this.draw();
  }

  // ---- hearing --------------------------------------------------------------------------------------------

  private listen(): void { if (this.speaking) { this.hush(); this.draw(); } else this.hear(); }
  /** One sentence. Words of a quote are heard only where the recording has them as a sentence of their own. */
  private hear(): void {
    const q = this.queue[this.i], p = q && this.poem(q);
    if (!q || !p || !this.voice.can(p)) return;
    this.speaking = true;
    const over = () => { if (this.queue[this.i] === q && this.speaking) { this.speaking = false; this.draw(); } };
    if (q.card.kind === 'line') void this.voice.play(p, q.card.step, over); else this.voice.say(q.card.front, p.lang, over);
    this.draw();
  }
  private hush(): void { this.speaking = false; this.voice.stop(); }

  // ---- answering ------------------------------------------------------------------------------------------

  private go(to: Stage): void {
    if (!this.queue[this.i] || this.stage === to) return;
    this.hush(); this.stage = to;
    this.draw();
    if (to === 'shown' || to === 'meet') this.hear();
  }
  private async once(what: string, task: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const ok = await this.lessons.safely(what, task);
    this.busy = false;
    if (ok) this.enter(); else this.draw();
    this.plugin.refreshPanel();
  }
  private rate(g: Grade): Promise<void> | void {
    const q = this.queue[this.i];
    if (!q || this.stage !== 'shown') return;
    return this.once('Not saved', async () => {
      const eng = this.plugin.engine!, fsrs = this.lessons.settings.fsrs;
      const evs = await this.lessons.review(q.card, g, Date.now() - this.shownAt, recallOf(q.schedule, eng.today(), fsrs.weights ?? null));
      // Still in its steps and due within the learn-ahead: it comes back now, as words and facts do.
      const sc = scheduleCard(q.schedule.start, this.lessons.reviewsOf(q.card), fsrs), ahead = eng.settings.scheduler.learnAhead * 60_000;
      const again = sc.dueAt !== null && Date.parse(sc.dueAt) <= Date.parse(eng.nowIso()) + ahead && !this.queue.slice(this.i + 1).some((x) => x.card.id === q.card.id);
      const added: PoemItem | null = again ? { ...q, schedule: sc, bucket: 'learning' } : null;
      if (added) this.queue.push(added);
      this.history.push({ i: this.i, events: evs.map((e) => e.id), added });
      this.answers++; this.i++;
    });
  }
  private undo(): Promise<void> | void {
    const h = this.history.at(-1);
    if (!h) return;
    return this.once('Undo failed', async () => {
      await this.lessons.undo(h.events);
      this.history.pop(); this.moment = null;
      if (h.added) { const at = this.queue.lastIndexOf(h.added); if (at >= 0) this.queue.splice(at, 1); }
      this.i = h.i; this.answers--;
      new Notice('Last rating undone.');
    });
  }

  /** The keyboard reminder: what `onKey` does now, and nothing else. */
  private keys(): Keys {
    const q = this.queue[this.i], p = q && this.poem(q), { stage } = this;
    if (!this.begun) return [];
    const last: Row[] = [...(this.history.length ? [['Undo', 'z']] as Row[] : []), ['Close', 'Escape']];
    if (!q) return [last];
    const hear: Row[] = p && this.voice.can(p) ? [[this.speaking ? 'Stop' : 'Listen', 'l']] : [], note: Row = ['Open the note', 'o'];
    if (stage === 'meet') return [[['Cover it', ' '], ...hear], [note], last];
    if (stage === 'shown') return [[['Good', ' '], ['Again, Hard, Good, Easy', '1..4'], ...hear], [note], last];
    return [[['Show', ' '], ...(stage === 'asked' ? [['First letters', 'h']] as Row[] : q.bucket === 'new' && q.card.kind === 'line' ? [['Look again', 'h']] as Row[] : [])], [note], last];
  }

  private onKey(e: KeyboardEvent): void {
    if (this.reminder.key(e)) return;
    const t = e.target as HTMLElement | null, q = this.queue[this.i];
    if (!this.begun || e.metaKey || e.ctrlKey || e.altKey || e.repeat || e.isComposing || t?.closest('textarea, input, .modal')) return;
    const k = letterOf(e);
    if (k === 'escape') this.leaf.detach();
    else if (k === 'z') void this.undo();
    else if (!q) return;
    else if (k === ' ') { if (this.stage === 'shown') void this.rate(3); else this.go(this.stage === 'meet' ? 'letters' : 'shown'); }
    else if (/^[1-4]$/u.test(k) && this.stage === 'shown') void this.rate(Number(k) as Grade);
    else if (k === 'h' && this.stage === 'asked') this.go('letters');
    else if (k === 'h' && this.stage === 'letters' && q.bucket === 'new' && q.card.kind === 'line') this.go('meet');
    else if (k === 'l' && (this.stage === 'shown' || this.stage === 'meet')) this.listen();
    else if (k === 'o') void this.plugin.openNoteAt(q.lesson.path, 1, true);
    else return;
    e.preventDefault();
  }
}
