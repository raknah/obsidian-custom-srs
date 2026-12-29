/**
 * Words of the base language in Learn: the screen where you meet a word by writing your own sentence
 * with it, and the two cards, Use and Understand. The model on this computer only comments: its answer never decides
 * whether anything is saved, and nothing waits for it.
 */
import { Notice, Platform } from 'obsidian';
import { modelHere, type LanguageCards } from './language.ts';
import type { QueueCard } from '../core/language.ts';
import { asksForSentence, checkExample, examplePrompt, judgePrompt, parseJudge, type ListEntry } from '../core/own-words.ts';
import { keepInView, kbd } from './parts.ts';
import { gapOwn, type Concept, type NearWord, type OwnWord } from '../core/vocab.ts';

/** What a word's screen shows, from its note or, before there is one, from the list. */
interface WordInfo { word: string; pos: string; ipa: string; meaning: string; meant: string; reading: string; clinical: boolean; goesWith: string[]; near: NearWord[]; sentences: OwnWord['sentences']; group: string; path: string }
interface Comment { of: string; state: 'asking' | 'done' | 'off'; fits: boolean | null; why: string }

export interface OwnHost {
  lc: LanguageCards;
  redraw(): void;
  /** The word on screen is met: its identity and what was logged. */
  met(id: string, events: string[]): void;
  /** Put off or known already: on to the next. `back` takes it back when you undo. */
  skipped(events: string[], back: (() => Promise<void>) | null, replace: boolean): void;
  run(task: () => Promise<void>): Promise<void>;
}

/** Seconds you wait at most for a comment. The first one loads the model. */
const COMMENT_S = 90;

const READING = 'My reading: ';
/** The sentences you read somewhere. */
const book = (w: WordInfo) => w.sentences.filter((s) => s.at !== undefined);

export class OwnCards {
  private readonly h: OwnHost;
  private text = '';
  private textOf = '';
  private comment: Comment | null = null;
  /** The sentence on the front of Understand, kept while it is on screen. */
  private shown = '';
  /** What the model wrote for a word with no sentence, by word: one that arrives after you moved on must not land on the
   *  next word's card, nor in its note. */
  private readonly examples = new Map<string, string>();
  private exampleFor(word: string): string { return this.examples.get(word) ?? ''; }
  /** Draws the comment and the button again without touching the text box you are typing in. */
  private update: (() => void) | null = null;
  act: (() => void) | null = null;
  /** What `act` does now, as its button says. */
  get does(): string { return this.comment?.of === this.text.trim() && this.text.trim() ? 'Keep it' : 'Check it'; }

  constructor(h: OwnHost) { this.h = h; }

  reset(): void { this.text = ''; this.textOf = ''; this.comment = null; this.shown = ''; this.update = null; this.act = null; }

  private info(c: Concept | null, e: ListEntry | null): WordInfo {
    const o = c?.own, code = this.h.lc.settings.base.code, word = o ? c.headwords[code][0] : e?.word ?? '';
    const l = e ?? this.h.lc.entryOf(word);
    return {
      word, pos: c?.pos ?? l?.pos ?? '', ipa: (o ? c.sections[code]?.ipa : null) ?? l?.ipa ?? '', meaning: o?.meaning || l?.meaning || '', meant: o?.meant ?? '', reading: o?.reading ?? '',
      clinical: l?.clinical ?? false, goesWith: l?.goesWith ?? [], near: o?.near.length ? o.near : l?.near ?? [],
      sentences: o ? o.sentences : l?.sentence ? [{ text: l.sentence, mine: false }] : [], group: o?.set ?? l?.group ?? '', path: c?.path ?? '',
    };
  }

  // ---- a new word -----------------------------------------------------------------------------------

  drawNew(body: HTMLElement, foot: HTMLElement, c: Concept | null, listed: string): void {
    const lc = this.h.lc, e = c ? null : lc.entryOf(listed), w = this.info(c, e);
    body.addClass('is-left', 'csrs-own');
    this.headline(body, w);
    this.words(body, w);
    if (w.goesWith.length) body.createDiv({ cls: 'csrs-own-with', text: w.goesWith.join(', ') });
    const ex = w.sentences.filter((s) => !s.mine)[0]?.text ?? this.exampleFor(w.word);
    if (ex) this.sentence(body, ex, w.word);
    else {
      const b = body.createEl('button', { cls: 'csrs-link is-accent csrs-own-ask', text: 'Show me an example' });
      b.onclick = () => { b.disabled = true; b.setText('Writing one…'); void this.writeExample(w); };
    }
    this.near(body, w.near);

    if (this.textOf !== w.word) { this.textOf = w.word; this.comment = null; this.text = w.sentences.filter((s) => s.mine).at(-1)?.text ?? ''; } // a sentence kept before a stop or an undo
    const { line } = this.box(body, c?.own && !lc.entryOf(w.word) ? 'Use it in a sentence of your own.' : 'When have you felt or seen this? Use the word in a sentence of your own.', () => this.act?.());
    foot.addClass('csrs-own-foot');
    foot.createEl('button', { cls: 'csrs-quiet', text: 'I know this' }).onclick = () => void this.know(w);
    foot.createEl('button', { cls: 'csrs-quiet', text: 'Not today' }).onclick = () => void this.later(w);
    const go = foot.createEl('button', { cls: 'mod-cta csrs-primary' });
    const paint = () => {
      const t = this.text.trim(), k = this.comment?.of === t ? this.comment : null;
      go.disabled = !t;
      go.empty();
      go.createSpan({ text: this.does });
      kbd(go, '↵');
      this.say(line, k, w);
    };
    this.update = paint;
    this.act = () => {
      const t = this.text.trim();
      if (!t) return;
      if (!lc.uses(t, [w.word])) { line.setText(`Your sentence needs the word ${w.word} in it.`); return; }
      if (this.comment?.of === t) void this.keep(w, c, e, t); else this.judge(w, t);
    };
    go.onclick = () => this.act?.();
    paint();
  }

  private async keep(w: WordInfo, c: Concept | null, e: ListEntry | null, text: string): Promise<void> {
    await this.h.run(async () => {
      const lc = this.h.lc;
      const path = c?.path ?? lc.ownOf(w.word)?.concept.path ?? await lc.makeOwnNote({ word: w.word, set: e?.group ?? '', pos: w.pos, ipa: w.ipa, meaning: w.meaning, near: w.near, meant: '',
        sentences: [...w.sentences.filter((s) => !s.mine)] });
      const r = await lc.wroteSentence(path, text, true, this.exampleFor(w.word));
      this.h.met(r.id, r.events.map((x) => x.id));
    });
  }
  private async know(w: WordInfo): Promise<void> { await this.h.run(async () => { this.h.skipped((await this.h.lc.setKnown(w.word, true)).map((x) => x.id), null, true); }); }
  private async later(w: WordInfo): Promise<void> { await this.h.run(async () => { await this.h.lc.putOff(w.word); this.h.skipped([], () => this.h.lc.putOff(w.word, false), false); }); }

  private async writeExample(w: WordInfo): Promise<void> {
    const lc = this.h.lc, s = lc.settings, about = s.study.interests;
    try {
      let got = '';
      for (let k = 0; k < 2 && !got; k++) got = checkExample(await lc.ask(examplePrompt(s.base.name, w.word, w.meaning, about[Math.floor(Math.random() * about.length)] ?? ''), COMMENT_S, 80), w.word, s.base.code) ?? '';
      if (got) this.examples.set(w.word, got);
      else if (this.textOf === w.word) new Notice('The model left the word out twice. Nothing is shown.');
    } catch (e) { new Notice(`No example: ${(e as Error).message}`); }
    if (this.textOf === w.word) this.h.redraw();
  }

  // ---- the model's comment --------------------------------------------------------------------------

  private judge(w: WordInfo, text: string): void {
    const k: Comment = this.comment = { of: text, state: 'asking', fits: null, why: '' };
    this.update?.();
    const lc = this.h.lc;
    void lc.ask(judgePrompt(lc.settings.base.name, w.word, w.meaning, text), COMMENT_S, 80).then((r) => { Object.assign(k, parseJudge(r), { state: 'done' }); }, () => { k.state = 'off'; })
      .then(() => { if (this.comment === k) this.update?.(); });
  }

  /** The line under your sentence. Only "Fits" when the model said so; an unclear answer is not approval. */
  private say(line: HTMLElement, k: Comment | null, w: WordInfo): void {
    line.empty();
    if (!k) return;
    if (k.state === 'asking') { line.addClass('is-waiting'); line.setText('Reading your sentence… You can keep it without waiting.'); return; }
    line.removeClass('is-waiting');
    if (k.state === 'off') { line.setText(modelHere(this.h.lc.settings.llm.endpoint) ? 'The model on this computer is not answering, so there is no comment. You can keep the sentence.' : 'No comment on the phone: the model is on your computer. You can keep the sentence.'); return; }
    if (k.fits === null) { line.setText(`The model gave no clear answer. Compare your sentence with the meaning of ${w.word}.`); return; }
    line.createEl('b', { text: k.fits ? 'Fits. ' : 'Look again. ' });
    line.appendText(k.fits ? 'Meaning, idiom and grammar work. ' : `${k.why.replace(/[.\s]*$/, '')}. `);
    line.createSpan({ cls: 'csrs-muted', text: 'From the model on this computer. It can be wrong.' });
  }

  private box(body: HTMLElement, label: string, enter: () => void): { line: HTMLElement } {
    const wrap = body.createEl('label', { cls: 'csrs-own-field' });
    wrap.createSpan({ text: label });
    const ta = wrap.createEl('textarea', { cls: 'csrs-textarea', attr: { rows: '2', spellcheck: 'true' } });
    ta.value = this.text;
    ta.oninput = () => { this.text = ta.value; this.update?.(); };
    ta.onkeydown = (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); enter(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); ta.blur(); body.closest<HTMLElement>('.csrs-vocab')?.focus(); }
    };
    if (!Platform.isMobile) window.setTimeout(() => { if (ta.isConnected) { ta.focus({ preventScroll: true }); ta.setSelectionRange(ta.value.length, ta.value.length); } }, 20);
    keepInView(ta, wrap);
    return { line: body.createDiv({ cls: 'csrs-own-line', attr: { role: 'status' } }) };
  }

  // ---- the two cards --------------------------------------------------------------------------------

  /** Use: your description (or the meaning) and your sentence gapped, or a new sentence to write. Understand: the word in a sentence. */
  drawFront(body: HTMLElement, q: QueueCard, c: Concept, show: () => void): void {
    const lc = this.h.lc, w = this.info(c, null);
    body.addClass('csrs-own');
    if (q.plan!.front === 'cue') {
      body.createDiv({ cls: 'csrs-own-small', text: w.meant ? 'You described this as' : 'The word for' });
      body.createDiv({ cls: 'csrs-own-cue', text: q.plan!.cue ?? '' });
      if (q.plan!.reading) this.said(body, READING, q.plan!.reading);
      // Only a word you read begins without a sentence of your; every other is asked for one as it always was.
      const his = w.sentences.some((s) => s.mine) || !q.concept || !lc.wasRead(q.concept);
      if (asksForSentence(q, lc.settings.study.rewriteAfter, his)) {
        if (this.textOf !== q.card) { this.textOf = q.card; this.text = ''; this.comment = null; }
        this.box(body, his ? 'You know this one. Use the word in a new sentence.' : 'Use the word in a sentence of your own, or go on without one.', show);
      } else if (q.plan!.gap) this.gap(body, q.plan!.gap);
      return;
    }
    if (q.plan!.front === 'word') { body.createDiv({ cls: 'csrs-head', text: w.word }); return; }
    const from = book(w).length ? book(w) : w.sentences; // where you met it, before any other
    if (!from.some((s) => s.text === this.shown)) this.shown = from[Math.floor(Math.random() * from.length)]?.text ?? '';
    body.createDiv({ cls: 'csrs-own-small', text: `What does ${w.word} say here?` });
    this.sentence(body, this.shown, w.word, 'csrs-own-context');
  }

  drawBack(body: HTMLElement, q: QueueCard, c: Concept): void {
    const lc = this.h.lc, w = this.info(c, null);
    body.addClass('is-left', 'csrs-own');
    this.headline(body, w);
    this.words(body, w);
    const t = this.textOf === q.card ? this.text.trim() : '';
    if (t) {
      const box = body.createDiv({ cls: 'csrs-own-yours' });
      this.sentence(box, t, w.word);
      const line = box.createDiv({ cls: 'csrs-own-line', attr: { role: 'status' } });
      if (!lc.uses(t, [w.word])) line.setText(`This does not use ${w.word}, so it will not be kept.`);
      else { this.update = () => this.say(line, this.comment, w); if (this.comment?.of !== t) this.judge(w, t); else this.update(); }
    }
    const rest = w.sentences.filter((s) => s.text !== t);
    // The one of the book first, so that the way back to its page is always there.
    const page = book(w).find((s) => s.text === this.shown) ?? book(w)[0], others = rest.filter((s) => s !== page);
    const list = [...(page && rest.includes(page) ? [page] : []), ...others.filter((x) => x.mine).reverse(), ...others.filter((x) => !x.mine)].slice(0, 3);
    if (list.length) { const box = body.createDiv({ cls: 'csrs-sentences' }); for (const s of list) this.sentence(box, s.text, w.word, '', s.at ? { link: s.at, from: w.path } : null); }
    this.near(body, w.near);
  }

  /** After a rating: the new sentence, if you wrote one with the word, goes into the note. Its failure never loses the rating. */
  async rated(q: QueueCard, c: Concept): Promise<void> {
    const t = this.textOf === q.card ? this.text.trim() : '';
    if (!t || !this.h.lc.uses(t, [c.headwords[this.h.lc.settings.base.code][0]])) return;
    try { await this.h.lc.wroteSentence(c.path, t, false); } catch (e) { new Notice(`Your rating is saved, your sentence is not: ${(e as Error).message}`, 8000); }
  }

  // ---- pieces ---------------------------------------------------------------------------------------

  private headline(body: HTMLElement, w: WordInfo): void {
    const h = body.createDiv({ cls: 'csrs-own-top' });
    const l = h.createDiv({ cls: 'csrs-own-word' });
    l.createEl('h2', { text: w.word });
    for (const t of [w.ipa ? `/${w.ipa}/` : '', w.pos, w.clinical ? 'clinical' : '']) if (t) l.createSpan({ cls: 'csrs-muted', text: t });
    if (w.meaning) h.createDiv({ cls: 'csrs-own-meaning', text: w.meaning.charAt(0).toLocaleUpperCase() + w.meaning.slice(1) });
  }
  /** What you said of the word yourself: how you understand it, and what you were looking for when you found it. */
  private words(body: HTMLElement, w: WordInfo): void { if (w.reading) this.said(body, READING, w.reading); if (w.meant) this.said(body, 'You described this as ', w.meant); }
  private said(body: HTMLElement, label: string, text: string): void { const m = body.createDiv({ cls: 'csrs-own-meant' }); m.createSpan({ cls: 'csrs-muted', text: label }); m.appendText(text); }
  private near(body: HTMLElement, near: readonly NearWord[]): void {
    if (!near.length) return;
    const box = body.createDiv({ cls: 'csrs-own-near' });
    for (const n of near) { const r = box.createDiv(); r.createEl('b', { text: n.word }); if (n.note) r.createSpan({ cls: 'csrs-muted', text: ` ${n.note}` }); }
  }
  /** A sentence with the word in it, as you would read it, the word marked, and the page it stands on after it. */
  private sentence(el: HTMLElement, text: string, word: string, cls = '', page: { link: string; from: string } | null = null): void {
    const p = el.createEl('p', { cls: `csrs-own-sentence ${cls}`.trim() });
    const g = gapOwn(text, [word], [], this.h.lc.settings.base.code), t = text.normalize('NFC'), i = g?.indexOf('[…]') ?? -1;
    if (!g || i < 0) p.setText(text);
    else {
      p.appendText(t.slice(0, i));
      p.createEl('b', { text: t.slice(i, t.length - (g.length - i - 3)) });
      p.appendText(g.slice(i + 3));
    }
    if (!page) return;
    const [to, label] = page.link.replace(/^\[\[|\]\]$/g, '').split('|');
    p.appendText(' ');
    p.createEl('a', { cls: 'internal-link', text: label?.trim() || to, attr: { href: to } }).onclick = (e) => { e.preventDefault(); this.h.lc.openLink(to, page.from); };
  }
  private gap(el: HTMLElement, gap: string): void {
    const [a, ...b] = gap.split('[…]'), p = el.createDiv({ cls: 'csrs-own-sentence csrs-own-context' });
    p.appendText(a);
    p.createSpan({ cls: 'csrs-own-blank', attr: { 'aria-label': 'missing word' } });
    p.appendText(b.join('…'));
  }
}
