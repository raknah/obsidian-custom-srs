/**
 * Make a sentence: the last step of Learn in a language with a course. A word that is
 * your by now, later with a second one, and a line to write or say your own sentence on. There is no rating and no skip,
 * only another word. What you wrote is put into the language's spelling, then shown with what it says in English and, if
 * it differs, how DeepL would say that English; you decide. Nothing is kept before you press Keep it. Without a
 * translator you read it against a sentence you know. The rules are in core/make-sentence.ts.
 */
import { Platform } from 'obsidian';
import type { Keys, Row } from '../core/keys.ts';
import { checkSentence, exposedForms, type KnownConcept } from '../core/language.ts';
import { asSentence, differs, lacks, spell, type ToMake } from '../core/make-sentence.ts';
import { translate } from '../core/sentences.ts';
import type { Language } from '../core/vocab.ts';
import type { EarParts } from './ear.ts';
import { obsidianHttp, within, type LanguageCards } from './language.ts';
import { icon, keyButton, letterOf } from './parts.ts';
import { SaidLine } from './said-line.ts';
import { box, knownSentence } from './sentence-session.ts';

export interface MakeHost {
  lc: LanguageCards;
  redraw(): void;
  run(task: () => Promise<void>): Promise<void>;
  /** It is kept: what was logged, and how its line is taken out of the note again. */
  made(events: string[], back: () => Promise<void>): void;
  /** You want another word: false when there is none. */
  another(): boolean;
  /** The step before this one, if there is one. */
  undo: { able(): boolean; run(): void };
  close(): void;
  play(file: string): void;
  mic?: { on(): boolean; set(on: boolean): void; parts?: EarParts };
  /** The translator, replaced in tests. */
  say?: (text: string, from: Pick<Language, 'code' | 'name'>, to: Pick<Language, 'code' | 'name'>) => Promise<{ text: string; service: 'deepl' | 'local' }>;
}
/** Seconds you wait at most for what your sentence says. */
const WAIT_S = 12;
interface Read { of: string; state: 'asking' | 'done' | 'off'; english: string; service: 'deepl' | 'local'; /** How DeepL would say it, if not as you did. */ would: string }

export class MakeCards {
  private readonly h: MakeHost;
  private item: ToMake | null = null;
  private lang: Language | null = null;
  private readonly said: SaidLine;
  /** Your sentence once it answers the task; null while you write. */
  private kept: string | null = null;
  private read: Read | null = null;
  private help = false;
  private line = '';
  /** You say the word is in there, in a form not known here. */
  private insists = '';
  private field: HTMLTextAreaElement | null = null;
  private say: HTMLElement | null = null;

  constructor(h: MakeHost) {
    this.h = h;
    this.said = new SaidLine({ mic: h.mic, lang: () => (this.item ? this.lang?.code ?? null : null), asks: () => this.kept === null, takes: () => !!this.item && this.kept === null && !!this.field, changed: () => this.tell('') });
  }

  /** Another word or card is on screen. */
  reset(): void { this.item = null; this.said.next(); this.kept = null; this.read = null; this.help = false; this.line = ''; this.insists = ''; this.field = null; }
  /** What is on screen is no longer this. */
  leave(): void { this.said.close(); this.said.draw(null); }

  // ---- drawing --------------------------------------------------------------------------------------

  /** False when a word is no longer there: the view goes on. */
  draw(card: HTMLElement, item: ToMake, lang: Language): boolean {
    const { lc } = this.h, k = lc.conceptById(item.concept), l = item.beside ? lc.conceptById(item.beside) : null;
    if (!k || !lc.courseOf(lang.code)) return false;
    const starts = this.item !== item;
    this.item = item; this.lang = lang;
    card.addClass('is-sentence', 'is-make');
    this.tools(card);
    const body = card.createDiv({ cls: 'csrs-vbody csrs-session' }), foot = card.createDiv({ cls: 'csrs-vfoot' });
    this.field = null; this.say = null;
    if (this.kept === null) this.drawAsk(body, foot, k, l); else this.drawRead(body, foot, k);
    this.said.attach(this.field);
    if (starts) this.said.open();
    this.said.listen(this.kept === null);
    return true;
  }

  private drawAsk(body: HTMLElement, foot: HTMLElement, k: KnownConcept, l: KnownConcept | null): void {
    const { lc } = this.h, lang = this.lang!, base = lc.settings.base.code;
    body.createDiv({ cls: 'csrs-say-en', text: l ? 'Make a sentence with both' : 'Make a sentence with' });
    const words = body.createDiv({ cls: `csrs-make-words${l ? ' is-two' : ''}` });
    for (const x of l ? [k, l] : [k]) {
      const w = words.createDiv({ cls: 'csrs-make-word' });
      w.createDiv({ cls: 'csrs-say is-middle', text: x.concept.headwords[lang.code]?.[0] ?? '', attr: { lang: lang.code, dir: lang.dir } });
      w.createDiv({ cls: 'csrs-say-en', text: lc.meaningOf(x.concept, lang.code), attr: { lang: base, dir: 'auto' } });
    }
    this.field = box(body, { lang, typed: this.said.text, onType: (t) => this.said.typed(t) }, `Write or say it in ${lang.name}`);
    this.say = body.createDiv({ cls: 'csrs-make-line', attr: { role: 'status' } });
    this.tell(this.line);
    if (this.help) this.known(body, l ? [k, l] : [k]);
    this.said.drawKeyboard(foot);
    if (!this.help) keyButton(foot, 'csrs-quiet csrs-make-help', 'Remind me', Platform.isMobile ? '' : '⇥', () => this.remind());
    keyButton(foot, 'csrs-quiet csrs-later', 'Another word', Platform.isMobile ? '' : '⇧⇥', () => this.other());
    keyButton(foot, 'mod-cta csrs-primary', 'Check', '↵', () => this.check());
  }

  /** Sentences you know with these words: how they stand in one, not what to write. */
  private known(body: HTMLElement, of: readonly KnownConcept[]): void {
    const { lc } = this.h, lang = this.lang!, list = of.flatMap((k) => lc.sentencesWith(lang.code, k.concept.headwords[lang.code] ?? []).slice(0, of.length > 1 ? 1 : 2));
    if (!list.length) { if (this.kept === null) body.createDiv({ cls: 'csrs-make-line', text: 'You have met it in no sentence yet.' }); return; }
    const el = body.createDiv({ cls: 'csrs-knowns csrs-make-knowns' });
    for (const s of list) knownSentence(el, s, lang, lc.settings.base.code, s.x.audio ? () => this.h.play(s.x.audio!) : null);
  }

  private drawRead(body: HTMLElement, foot: HTMLElement, k: KnownConcept): void {
    const { lc } = this.h, lang = this.lang!, base = lc.settings.base, r = this.read!, text = this.kept!, st = lc.state();
    body.createDiv({ cls: `csrs-say-en${r.state === 'asking' ? ' is-waiting' : ''}`, text: r.state === 'asking' ? 'Reading it…' : r.english, attr: { lang: base.code, dir: 'auto' } });
    const long = [...text].length;
    body.createDiv({ cls: `csrs-say${long > 32 ? ' is-long' : long > 16 ? ' is-middle' : ''}`, text, attr: { lang: lang.code, dir: lang.dir } });
    const not = checkSentence(text, lang.code, exposedForms(st, lc.known(), lang.code, lc.basicForms(lang.code))).unknown;
    if (not.length) body.createDiv({ cls: 'csrs-make-line', text: `New to you: ${not.join(', ')}. Look at how ${not.length === 1 ? 'it is' : 'they are'} written.` });
    if (r.state === 'done') {
      const who = r.service === 'deepl' ? 'DeepL' : 'The model on this computer';
      body.createDiv({ cls: 'csrs-make-line', text: `${who} reads it as above. ${r.service === 'deepl' && !r.would ? 'It would write it the same way.' : 'Is that what you meant?'}` });
      if (r.would) {
        const box = body.createDiv({ cls: 'csrs-make-would' });
        box.createDiv({ cls: 'csrs-known-en', text: 'DeepL would write' });
        box.createDiv({ cls: 'csrs-known-text', text: r.would, attr: { lang: lang.code, dir: lang.dir } });
        box.createEl('button', { cls: 'csrs-link is-accent', text: 'Use this one' }).onclick = () => { this.kept = r.would; this.said.put(r.would); r.of = r.would; r.would = ''; this.h.redraw(); };
      }
    } else if (r.state === 'off') {
      body.createDiv({ cls: 'csrs-make-line', text: 'No translator is answering. Read it against a sentence you know.' });
      this.known(body, [k]);
    }
    keyButton(foot, 'csrs-quiet csrs-later', 'Change it', Platform.isMobile ? '' : '⇧↵', () => this.change());
    keyButton(foot, 'mod-cta csrs-primary', 'Keep it', '↵', () => void this.keep());
  }

  private tell(t: string): void { this.line = t; this.say?.setText(t); }

  private tools(card: HTMLElement): void {
    const top = card.querySelector<HTMLElement>('.csrs-vtools') ?? card.querySelector<HTMLElement>('.csrs-vtop')?.createSpan({ cls: 'csrs-vtools' });
    if (!top) return;
    if (this.h.undo.able()) {
      const b = top.createEl('button', { cls: 'csrs-vundo clickable-icon', attr: { 'aria-label': `Undo${Platform.isMobile ? '' : ' (⌘Z)'}` } });
      icon(b, 'undo-2'); b.onclick = () => this.h.undo.run();
    }
    this.said.draw(top);
  }
  /** The tab is no longer on screen, or is again. */
  away(hidden: boolean): void { this.said.away(hidden); }

  // ---- what you do ---------------------------------------------------------------------------------

  private remind(): void { if (this.kept !== null || this.help) return; this.help = true; this.h.redraw(); }
  private other(): void { if (this.kept === null && !this.h.another()) this.tell('There is no other word today.'); }
  private change(): void { this.kept = null; this.read = null; this.said.turn(); this.h.redraw(); }

  private check(): void {
    const { lc } = this.h, lang = this.lang!, course = lc.courseOf(lang.code), item = this.item;
    if (!course || !item || this.kept !== null) return;
    const word = lc.conceptById(item.concept), beside = item.beside ? lc.conceptById(item.beside) : null;
    if (!word) return;
    if (!this.said.text.trim()) { this.tell(''); this.field?.focus(); return; }
    const text = spell(this.said.text, course, beside ? [word, beside] : [word]), not = lacks(text, { word, beside }, course, lc.state());
    this.said.respell(text);
    if (not && !(not.what === 'word' && this.insists === text)) {
      const of = not.what === 'word' ? (not.concept === item.concept ? word : beside!).concept.headwords[lang.code]?.[0] ?? '' : '';
      this.insists = not.what === 'word' ? text : '';
      this.tell(not.what === 'short' ? 'A little more: at least three words.' : not.what === 'met' ? 'You have met this sentence. Change something in it.' : `I do not see ${of} in it. If it is there in another form, press Check again.`);
      return;
    }
    const kept = this.kept = asSentence(text); this.line = '';
    this.said.respell(kept);
    this.readIt(kept);
    this.h.redraw();
  }

  /** What it says, and how DeepL would say that. Both only for you to look at. */
  private readIt(text: string): void {
    const { lc } = this.h, s = lc.settings, lang = this.lang!, r: Read = this.read = { of: text, state: 'asking', english: '', service: 'local', would: '' };
    const tr = this.h.say ?? ((t, from, to) => translate(obsidianHttp, { deeplKey: lc.deeplKey, stopAt: s.deeplStopAt, llm: { endpoint: s.llm.endpoint, model: s.llm.translateModel || s.llm.model } }, t, from, to));
    const show = () => { if (this.read === r) this.h.redraw(); };
    void within(tr(text, lang, s.base), WAIT_S).then(async (en) => {
      if (!en.text.trim()) throw new Error('no answer');
      r.english = en.text.trim(); r.service = en.service; r.state = 'done';
      if (en.service !== 'deepl') return;
      const back = await within(tr(r.english, s.base, lang), WAIT_S).catch(() => null), course = lc.courseOf(lang.code);
      if (back?.service === 'deepl' && back.text.trim() && course && differs(text, back.text, course)) r.would = back.text.trim();
    }).catch(() => { if (r.state === 'asking') r.state = 'off'; }).then(show);
  }

  private async keep(): Promise<void> {
    const { lc } = this.h, item = this.item, lang = this.lang, text = this.kept, r = this.read;
    if (!item || !lang || text === null || r?.state === 'asking') return;
    await this.h.run(async () => { const x = await lc.makeSentence(lang, item, text, r?.state === 'done' ? r.english : ''); this.h.made(x.events, x.back); });
  }

  // ---- keys -----------------------------------------------------------------------------------------

  /** For the keyboard reminder: what `key` does now. */
  keys(): Keys {
    const last: Row[] = [...(this.h.undo.able() || this.said.undoes ? [['Undo', 'Mod+z']] as Row[] : []), ['Close', 'Escape']];
    if (this.kept !== null) return [[...(this.read?.state === 'asking' ? [] : [['Keep it', 'Enter']] as Row[]), ['Change it', 'Shift+Enter']], this.said.keys(), last];
    return [[['Check', 'Enter'], ...(this.help ? [] : [['Remind me', 'Tab']] as Row[]), ['Another word', 'Shift+Tab']], this.said.keys(), last];
  }

  key(e: KeyboardEvent): void {
    if (e.isComposing || e.altKey) return;
    const t = e.target as HTMLElement | null, writing = t?.tagName === 'TEXTAREA', cmd = e.metaKey || e.ctrlKey;
    if (this.said.key(e)) { /* its own */ }
    else if (cmd && letterOf(e) === 'z' && !e.shiftKey) { if (!this.h.undo.able() || (writing && this.said.text)) return; this.h.undo.run(); }
    else if (cmd) return;
    else if (e.key === 'Enter') {
      if (t?.tagName === 'BUTTON' && !e.shiftKey) return;
      if (!e.repeat) { if (this.kept === null) this.check(); else if (e.shiftKey) this.change(); else void this.keep(); }
    }
    else if (e.key === 'Tab' && this.kept === null && t?.tagName !== 'BUTTON') { if (!e.repeat) { if (e.shiftKey) this.other(); else this.remind(); } }
    else if (e.key === 'Escape') this.h.close();
    else return;
    e.preventDefault();
  }
}
