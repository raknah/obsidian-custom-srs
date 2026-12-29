/**
 * The page of the base language you study from within, and what lies under it: Find a word, Still looking,
 * Words you know. No page names a language: the base language's own name is used.
 */
import { Notice, Platform } from 'obsidian';
import type { SrsView } from './view.ts';
import { counts, group, groupNote, icon, keepGoing, primary, row, rowAction, secondary, stepper, tick, tomorrowLine } from './parts.ts';
import { minutes } from './ui.ts';
import { languageForecast } from '../core/language.ts';
import { modelHere } from './language.ts';
import { findPrompt, parseFound, searchWords, wordKey, type Found } from '../core/own-words.ts';
import type { Language, StudySettings, WordSet } from '../core/vocab.ts';
import { poemsRow, saveVocab } from './page-languages.ts';

/** One search, kept while the panel is open: leaving the page and coming back finds it. */
export interface Finding { text: string; asked: string; state: 'idle' | 'asking' | 'done'; from: 'model' | 'search'; items: Found[]; done: Record<string, string>; kept: boolean; wait: string }
export const emptyFinding = (text = ''): Finding => ({ text, asked: '', state: 'idle', from: 'model', items: [], done: {}, kept: false, wait: '' });
/** The first question also loads the model. */
const FIND_S = 150;

function saveStudy(v: SrsView, patch: Partial<StudySettings>): void { void saveVocab(v, { study: { ...v.plugin.vocabSettings().study, ...patch } }); }

/** Do something of your and say if it failed. Not `plugin.run`: that holds the write queue, which logging needs itself. */
const act = (v: SrsView, task: () => Promise<void>): void => { void task().catch((e: Error) => { new Notice(`Not saved: ${e.message}`, 8000); v.render(); }); };

export function ownPage(v: SrsView, el: HTMLElement, l: Language): void {
  const p = v.plugin, lc = p.languages!, s = p.vocabSettings(), w = p.wordsNow();
  v.head(el, { title: l.name, sheet: 'language', browse: { tab: 'words', query: `lang:${l.code}` }, more: (m) => {
    m.addItem((i) => i.setTitle('New word').setIcon('plus').onClick(() => p.ownWord()));
    for (const path of lc.listPaths()) m.addItem((i) => i.setTitle(`Open ${path.split('/').pop()!.replace(/\.md$/, '')}`).setIcon('file-text').onClick(() => void p.openNoteAt(path, 1)));
    m.addItem((i) => i.setTitle('Words you know').setIcon('check').onClick(() => v.push('known-words')));
    m.addItem((i) => i.setTitle('Settings').setIcon('settings-2').onClick(() => p.openSettings('languages')));
  } });
  if (!w) { el.createDiv({ cls: 'csrs-alert' }).createDiv({ text: 'The words could not be read. Open the developer console for the reason.' }); return; }
  const x = w.perLanguage[l.code], next = w.next[l.code] ?? [], n = x.new + next.length + x.learning + x.due;
  const state = lc.state(), g = lc.ownProgress(), any = g.sets.some((y) => y.all) || x.met > 0;

  const hero = el.createDiv({ cls: 'csrs-hero' });
  if (any) {
    counts(hero, { new: x.new + next.length, learning: x.learning, due: x.due });
    if (!n) {
      const later = w.later.find((q) => q.card.includes(`:${l.code}:`));
      const fc = languageForecast(state, lc.known().filter((k) => k.concept.own), { ...lc.settings, languages: [] }, lc.today(), 30, lc.memo, lc.since);
      const i = fc.findIndex((k) => k > 0);
      hero.createDiv({ cls: 'csrs-quiet-line', text: later ? `More at ${later.at.slice(11, 16)} today.` : x.newTomorrow ? tomorrowLine(fc[1] ?? 0, x.newTomorrow) : i > 0 ? `Next: ${fc[i]} card${fc[i] === 1 ? '' : 's'} ${i === 1 ? 'tomorrow' : `in ${i} days`}.` : 'Nothing is due in the next 30 days.' });
      if (!p.running()) keepGoing(hero, p.heldBack(w, l.code).words, 'card', () => void p.keepGoing({ words: true, lang: l.code }).then(() => p.openVocab('review', l.code)));
    } else if (!p.running()) primary(hero, `Learn ${l.name}`, minutes(p.wordMinutes(n, next.length)), null, () => void p.openVocab('review', l.code));
  } else {
    const t = hero.createDiv();
    t.createDiv({ cls: 'csrs-done-title', text: 'No words yet' });
    t.createDiv({ cls: 'csrs-big-sub', text: 'New words come from a word list, a note of yours with one word a line, or one by one.' });
    primary(hero, 'Make a word list', '', 'plus', () => act(v, async () => { await p.openNoteAt(await p.makeWordList(), 1); }));
  }

  if (any) {
    const f = group(el, 'Find the word');
    const box = f.createDiv({ cls: 'csrs-r-box' });
    box.createDiv({ cls: 'csrs-r-sub', text: 'Describe a feeling or a state in rough words. Get the words that fit, and how they differ.' });
    secondary(box, 'Find a word', 'search', () => { v.finding = emptyFinding(); v.push('find'); });
    const open = state.looking[l.code] ?? [];
    if (open.length) row(f, { title: 'Still looking', hint: 'No word fitted yet', trail: String(open.length), lead: 'repeat', on: () => v.push('looking') });
  }

  const c = group(el, 'New words come from');
  const save = (sets: WordSet[]) => void saveVocab(v, { sets: { ...s.sets, [l.code]: sets.map(({ id, name, kind, value, on }) => ({ id, name, kind, value, on })) } });
  let left = 0;
  for (const y of g.sets) {
    if (!y.all) continue;
    if (y.on) left += y.all - y.met;
    row(c, { title: y.name, sub: y.kind === 'own' ? 'Always first' : '', trail: `${y.met} of ${y.all}`, lead: tick(y.on), role: 'checkbox', checked: y.on, end: 'act', key: `set ${y.id}`, on: () => save(g.sets.map((z) => (z.id === y.id ? { ...z, on: !z.on } : z))) });
  }
  row(c, { title: 'New word', hint: 'One you came across, or jargon', lead: 'plus', end: 'act', on: () => p.ownWord() });
  const notes = [any && !left ? 'Every word in the ticked sets is met.' : '', g.skipped ? `${g.skipped} more ${g.skipped === 1 ? 'is' : 'are'} in your notes already, so Learn leaves ${g.skipped === 1 ? 'it' : 'them'} out. Find a word still offers ${g.skipped === 1 ? 'it' : 'them'}.` : ''].filter(Boolean);
  if (notes.length) groupNote(c, notes.join(' '));

  const bad = lc.listProblems();
  if (bad.length) {
    const b = group(el);
    row(b, { title: `${bad.length} line${bad.length === 1 ? '' : 's'} of the word list could not be read`, sub: `Line ${bad[0].line}: ${bad[0].reason}`, lead: 'alert-triangle', end: 'out', on: () => void p.openNoteAt(bad[0].path, bad[0].line) });
  }

  const m = group(el);
  stepper(row(m, { title: 'New words a day', end: 'none' }), 'New words a day', s.study.newPerDay, 0, 1, (k) => saveStudy(v, { newPerDay: k }));
  stepper(row(m, { title: 'Minutes a day', hint: 'For cards that come back', end: 'none' }), 'Minutes a day', s.study.minutes, 1, 5, (k) => saveStudy(v, { minutes: k }));
  poemsRow(v, el);
}

// ---- Find a word -----------------------------------------------------------------------------------------

export function findPage(v: SrsView, el: HTMLElement): void {
  const p = v.plugin, lc = p.languages!, s = p.vocabSettings(), f = (v.finding ??= emptyFinding());
  v.head(el, { title: 'Find a word', back: v.below === 'looking' ? 'Still looking' : v.below === 'languages' ? s.base.name : 'Back' });
  const lab = el.createEl('label', { cls: 'csrs-own-field' });
  lab.createSpan({ text: 'What is it like?' });
  const ta = lab.createEl('textarea', { cls: 'csrs-textarea', attr: { rows: '3', 'data-k': 'what is it like', placeholder: 'As roughly as you like' } });
  ta.value = f.text;
  const go = primary(el, f.state === 'asking' ? 'Looking…' : 'Find words', '', null, () => void find(v));
  const free = () => { go.disabled = f.state === 'asking' || !f.text.trim(); };
  ta.oninput = () => { f.text = ta.value; free(); };
  ta.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); e.stopPropagation(); if (!go.disabled) go.click(); } };
  free();
  if (f.state === 'idle') { if (!f.text && !Platform.isMobile) window.setTimeout(() => { if (ta.isConnected && !ta.ownerDocument.activeElement?.closest('.csrs-own-field')) ta.focus({ preventScroll: true }); }, 30); return; }
  if (f.state === 'asking') { el.createDiv({ cls: 'csrs-quiet-line', text: 'The model on this computer is reading your description. Usually under 10 seconds, up to a minute the first time. You can go on with something else.' }); return; }

  if (f.wait) { const a = el.createDiv({ cls: 'csrs-quiet-line' }); icon(a.createSpan(), 'info'); a.createSpan({ text: f.wait }); }
  if (f.items.length) {
    const g = group(el, 'Words that may fit');
    for (const x of f.items) {
      const box = g.createDiv({ cls: 'csrs-r-box csrs-found' });
      const top = box.createDiv({ cls: 'csrs-found-top' });
      top.createSpan({ cls: 'csrs-found-word', text: x.word });
      if (x.clinical) top.createSpan({ cls: 'csrs-found-tag', text: 'clinical' });
      const has = lc.ownOf(x.word), met = !!has && !!lc.state().exposed[has.id]?.[s.base.code];
      if (f.done[wordKey(x.word)]) top.createSpan({ cls: 'csrs-found-done', text: f.done[wordKey(x.word)] });
      else {
        const b = top.createEl('button', { attr: { 'data-k': `learn ${x.word}`, 'aria-label': has ? `Keep your description with ${x.word}` : `Learn ${x.word}` } });
        icon(b.createSpan(), has ? 'bookmark' : 'plus');
        b.createSpan({ text: has ? 'Keep with it' : 'Learn' });
        b.onclick = () => { b.disabled = true; void learn(v, x, met); };
      }
      box.createDiv({ cls: 'csrs-found-mean', text: x.meaning.charAt(0).toLocaleUpperCase() + x.meaning.slice(1) });
      if (x.differs) box.createDiv({ cls: 'csrs-r-sub', text: x.differs.charAt(0).toLocaleUpperCase() + x.differs.slice(1) });
      if (has) box.createDiv({ cls: 'csrs-r-sub', text: met ? 'You have met this word.' : 'It is waiting among your new words.' });
    }
    groupNote(g, f.from === 'model' ? 'Meanings come from your word list. The grey lines are from the model on this computer and can be wrong.' : 'Found by comparing your words with the meanings in the list.');
  } else el.createDiv({ cls: 'csrs-empty', text: 'No word in your list fits this. Some states have no single word.' });

  const pair = el.createDiv({ cls: 'csrs-pair' });
  if (f.kept) pair.createDiv({ cls: 'csrs-quiet-line', text: 'Kept under Still looking.' });
  else secondary(pair, f.items.length ? 'None of these' : 'Keep looking', 'bookmark', () => act(v, async () => { await lc.setLooking(f.asked, true); f.kept = true; v.render(); }));
}

async function find(v: SrsView): Promise<void> {
  const p = v.plugin, lc = p.languages!, s = p.vocabSettings(), f = v.finding;
  const text = f?.text.trim();
  if (!f || !text || f.state === 'asking') return;
  Object.assign(f, { asked: text, state: 'asking', items: [], done: {}, kept: false, wait: '' });
  v.render();
  const list = lc.findable();
  let got: Partial<Finding>;
  try {
    const reply = await lc.ask(findPrompt(s.base.name, list, text), FIND_S, 260);
    const items = parseFound(reply, list);
    got = items.length || /^\W*none\b/i.test(reply) ? { items, from: 'model' } : { items: searchWords(list, text, s.base.code), from: 'search', wait: 'The model answered with no word from your list, so this is a plain search.' };
  } catch (e) {
    console.warn('Custom SRS: find a word', e);
    got = { items: searchWords(list, text, s.base.code), from: 'search', wait: modelHere(s.llm.endpoint) ? 'The model on this computer is not answering, so this is a plain search: it finds shared words, not meaning. Start the model server (LM Studio) and try again for more.' : 'The model is on your computer, so this is a plain search: it finds shared words, not meaning.' };
  }
  if (v.finding !== f) return; // a new search took its place
  Object.assign(f, got, { state: 'done' });
  v.render();
}

async function learn(v: SrsView, x: Found, met: boolean): Promise<void> {
  const p = v.plugin, lc = p.languages!, f = v.finding!;
  try {
    const how = await lc.learnFound(x.word, f.asked);
    f.done[wordKey(x.word)] = how === 'new' ? 'First in Learn' : met ? 'Kept with it' : 'First in Learn';
    if ((lc.state().looking[p.vocabSettings().base.code] ?? []).some((y) => y.text === f.asked)) await lc.setLooking(f.asked, false);
  } catch (e) { new Notice(`Not saved: ${(e as Error).message}`, 8000); }
  v.render();
}

// ---- Still looking, Words you know -------------------------------------------------------------------------

export function lookingPage(v: SrsView, el: HTMLElement): void {
  const p = v.plugin, lc = p.languages!, s = p.vocabSettings(), open = [...(lc.state().looking[s.base.code] ?? [])].reverse();
  v.head(el, { title: 'Still looking', sub: open.length ? 'Descriptions no word fitted yet. Press one to try it again.' : undefined, back: s.base.name });
  if (!open.length) { el.createDiv({ cls: 'csrs-empty', text: 'Nothing here. A description you mark None of these waits here for a word.' }); return; }
  const now = lc.findable().length, g = group(el);
  for (const x of open) {
    const more = now - x.words;
    const r = row(g, { title: x.text, sub: `${new Date(x.at).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}${more > 0 ? `, ${more} new word${more === 1 ? '' : 's'} to try since` : ''}`, key: `look ${x.at}`,
      on: () => { v.finding = emptyFinding(x.text); v.push('find'); void find(v); } });
    r.addClass('is-wrap');
    rowAction(r, 'Stop looking', 'x', () => act(v, async () => { await lc.setLooking(x.text, false); v.render(); }));
  }
}

export function knownPage(v: SrsView, el: HTMLElement): void {
  const p = v.plugin, lc = p.languages!, s = p.vocabSettings();
  const words = Object.values(lc.state().known[s.base.code] ?? {}).sort((a, b) => (a.day < b.day ? 1 : -1));
  v.head(el, { title: 'Words you know', sub: words.length ? 'Learn leaves these out.' : undefined, back: s.base.name });
  if (!words.length) { el.createDiv({ cls: 'csrs-empty', text: 'Nothing here. A new word you mark I know this is kept here.' }); return; }
  const g = group(el);
  for (const x of words) row(g, { title: x.word, sub: lc.entryOf(x.word)?.meaning, trail: 'Learn it after all', end: 'act', key: `known ${x.word}`, on: () => act(v, async () => { await lc.setKnown(x.word, false); v.render(); }) });
}
