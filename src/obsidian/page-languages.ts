/** The Languages page and what lies under it: Words with their sets, Sentences, choosing pictures. */
import { EAR_PAGE, earThere, earWanted } from './ear.ts';
import { Notice, Platform } from 'obsidian';
import type { SrsView } from './view.ts';
import { counts, countsLine, group, icon, keepGoing, primary, row, rowAction, secondary, stepper, tick, tomorrowLine } from './parts.ts';
import { minutes } from './ui.ts';
import { addCredits, PicturePicker } from './picture-picker.ts';
import { addPictures } from '../core/note-text.ts';
import { plainEnglish } from '../core/new-word.ts';
import { courseCard } from '../core/course.ts';
import { languageForecast, makesNow, MORE, SEEN_A_DAY } from '../core/language.ts';
import { modelHere } from './language.ts';
import { ownPage } from './page-own.ts';
import { asideOf, asksFirst, inWordSet, putAside, wordSetsOf, type Language, type VocabSettings, type WordSet } from '../core/vocab.ts';

/** The language shown: the one you last chose while it is being learnt, otherwise the first. */
export function shownLanguage(v: SrsView): Language | null {
  const all = v.plugin.languages?.learning ?? [];
  return all.find((l) => l.code === v.plugin.data.panel?.lang) ?? all[0] ?? null;
}

/** Save part of the languages settings and redraw. */
export async function saveVocab(v: SrsView, patch: Partial<VocabSettings>): Promise<void> {
  const p = v.plugin, was = p.vocabSettings().study.on;
  p.data.vocab = { ...p.data.vocab, ...patch };
  await p.saveSettings();
  if (patch.languages) p.languages?.readAgainSoon(); // the words of a language not read before
  if (patch.study && patch.study.on !== was) p.languages?.readAgainSoon();
  p.refresh();
}

/** How many words of a language you have met. */
const met = (v: SrsView, code: string): number => v.plugin.wordsNow()?.perLanguage[code]?.met ?? 0;
const num = (n: number) => n.toLocaleString('en-US');

export function languagesPage(v: SrsView, el: HTMLElement): void {
  const p = v.plugin, lc = p.languages, l = shownLanguage(v);
  if (!lc) { el.createDiv({ cls: 'csrs-empty', text: 'Reading your vocabulary notes…' }); return; }
  if (!l) { emptyLanguages(v, el); return; }
  if (lc.isOwn(l.code)) { ownPage(v, el, l); return; }
  const w = p.wordsNow();
  const side = !!asideOf(p.vocabSettings(), l.code), rest = side && !!w?.more[l.code]?.length;
  v.head(el, { title: l.name || l.code, sub: side ? 'On the side' : undefined, sheet: 'language', browse: { tab: 'words', query: `lang:${l.code}` }, more: (m) => {
    m.addItem((i) => i.setTitle('New word').setIcon('plus').onClick(() => p.newWord()));
    m.addItem((i) => i.setTitle('Choose pictures').setIcon('image').onClick(() => openPictures(v, l)));
    m.addItem((i) => i.setTitle(side ? 'Learn as usual' : 'Put on the side').setIcon(side ? 'arrow-up-to-line' : 'panel-right').onClick(() => setAside(v, l.code, !side)));
    m.addItem((i) => i.setTitle('Language settings').setIcon('settings-2').onClick(() => p.openSettings('languages')));
  } });
  if (!w) { el.createDiv({ cls: 'csrs-alert' }).createDiv({ text: 'The words could not be read. Open the developer console for the reason.' }); return; }
  const x = w.perLanguage[l.code], next = w.next[l.code] ?? [];
  const c = { new: x.new + next.length + (w.meet[l.code]?.length ?? 0), learning: x.learning, due: x.due + makesNow(w, l.code) };
  const n = c.new + c.learning + c.due;
  const state = lc.state();
  const saved = Object.values(state.sentences).filter((s) => s.lang === l.code && s.source !== 'course').length;
  const course = courseNow(v, l);

  const hero = el.createDiv({ cls: 'csrs-hero' });
  counts(hero, c);
  if (!n) {
    const later = w.later.find((q) => q.card.includes(`:${l.code}:`));
    const fc = languageForecast(state, lc.known(), { ...lc.settings, languages: [l] }, lc.today(), 30, lc.memo, lc.since);
    const i = fc.findIndex((k) => k > 0);
    hero.createDiv({ cls: 'csrs-quiet-line', text: later ? `More at ${later.at.slice(11, 16)} today.` : x.newTomorrow ? tomorrowLine(fc[1] ?? 0, x.newTomorrow) : i > 0 ? `Next: ${fc[i]} card${fc[i] === 1 ? '' : 's'} ${i === 1 ? 'tomorrow' : `in ${i} days`}.` : x.met ? 'Nothing is due in the next 30 days.' : 'No words yet.' });
  }
  if (!p.running()) {
    if (!n) keepGoing(hero, p.heldBack(w, l.code).words, 'card', () => void p.keepGoing({ words: true, lang: l.code }).then(() => p.openVocab('review', l.code)));
    const more = lc.ahead(l.code, w), further = more.sentences || more.words;
    if (n) primary(hero, `Learn ${l.name}`, minutes(p.languageMinutes(w, l.code)), null, () => void p.openVocab('review', l.code));
    else if (rest) primary(hero, `More ${l.name}`, '', null, () => void p.openVocab('review', l.code, { extra: true }));
    else if (further) primary(hero, moreLabel(more), '', null, () => void lc.more(l.code).then(() => p.openVocab('review', l.code)));
    else if (x.met) primary(hero, 'Practise sentences', '', null, () => void p.openVocab('practice', l.code));
    else primary(hero, 'New word', '', 'plus', () => p.newWord());
  }

  // Sentences lead: they are what the language is learnt by, and the words are those they hold.
  const g = group(el);
  if (rest && n && !p.running()) row(g, { title: `More ${l.name} to review`, hint: 'After what is due, if you feel like it', lead: 'history', trail: 'Review', end: 'act', on: () => void p.openVocab('review', l.code, { extra: true }) });
  const waiting = w.queue.filter((q) => q.kind === 'sentence' && q.lang === l.code).length;
  if (x.met || saved || course) row(g, { title: 'Sentences', sub: course?.line || howFar(v, l) || [saved ? `${saved} saved` : (modelHere(v.plugin.vocabSettings().llm.endpoint) ? 'Built from words you’ve met' : 'Write your own'), waiting ? `${waiting} in Learn now` : ''].filter(Boolean).join(', '), lead: 'message-square', on: () => v.push('sentences') });
  row(g, { title: 'Words', sub: [`${num(x.met)} met`, next.length ? `${next.length} new` : ''].filter(Boolean).join(', '), lead: 'image', on: () => v.push('words') });
  if (next.length) tiles(v, g, l, next);
  const own = makeLine(v, l);
  if (own) row(g, { title: 'Your own sentences', sub: own, lead: 'pen-line', on: () => (makesNow(w, l.code) ? void p.openVocab('review', l.code, { make: true }) : v.push('sentences')) });
  if (n) row(g, { title: 'New word', hint: 'One you came across', lead: 'plus', end: 'act', on: () => p.newWord() });
  poemsRow(v, el);
}

/** Where you stand with sentences of your own: what waits, or what they wait for. Null without a course, or when they are off. */
function makeLine(v: SrsView, l: Language): string | null {
  const lc = v.plugin.languages!, w = v.plugin.wordsNow()?.make[l.code], per = v.plugin.vocabSettings().makeSentences;
  if (!w || !per) return null;
  const today = lc.state().madeOn[l.code]?.[lc.today()] ?? 0;
  if (w.items.length) return `${w.items.length} to make${w.owed ? ', first in Learn' : ', last in Learn'}`;
  return today ? `${today} made today` : w.his ? 'None today' : 'They begin once you know a word and a sentence with it';
}

/** The way to the poems. A number stands there only for one you are learning by heart. */
export function poemsRow(v: SrsView, el: HTMLElement): void {
  const g = group(el);
  row(g, { title: 'Poems', hint: 'One at a time, for their own sake', lead: 'feather', end: 'out', on: () => void v.plugin.openPoems() });
  byHeartRow(v, g);
}
/** What waits of the poems you learn, and nothing when none does. They are apart from Learn (DEFAULT). */
export function byHeartRow(v: SrsView, g: HTMLElement): void {
  const w = v.plugin.lessons?.today();
  if (w?.queue.length) row(g, { title: 'By heart', sub: `${w.queue.length} ${w.queue.length === 1 ? 'line' : 'lines'} to say`, lead: 'heart', end: 'out', on: () => void v.plugin.openPoemLearn(null) });
}

/** The next new words, as Learn will show them: picture first. A word with no picture yet shows itself. */
function tiles(v: SrsView, list: HTMLElement, l: Language, next: readonly { concept: string; word?: string }[]): void {
  const lc = v.plugin.languages!;
  const box = list.createDiv({ cls: 'csrs-r-box' });
  const grid = box.createDiv({ cls: 'csrs-tiles' });
  for (const x of next.slice(0, 4)) {
    const c = x.word ? lc.courseConcept(l.code, x.word) : lc.conceptById(x.concept)?.concept;
    if (!c) continue;
    const word = c.headwords[l.code]?.[0] ?? '';
    const pic = c.isFunction ? null : c.pictures.map((y) => lc.resourceUrl(y, c.path)).find((u) => u) ?? null;
    const t = grid.createDiv({ cls: 'csrs-tile' });
    if (pic) { t.createEl('img', { attr: { src: pic, alt: '', draggable: 'false' } }); t.createDiv({ cls: 'csrs-tile-word', text: word, attr: { lang: l.code, dir: l.dir } }); }
    else t.createDiv({ cls: `csrs-tile-blank${word.length > 14 ? ' is-long' : ''}`, text: word, attr: { lang: l.code, dir: l.dir } });
  }
  const some = next.some((x) => lc.sentencesWith(l.code, (x.word ? lc.courseConcept(l.code, x.word) : lc.conceptById(x.concept)?.concept)?.headwords[l.code] ?? []).length);
  box.createDiv({ cls: 'csrs-r-sub', text: some ? 'From sentences you’ve seen. Each is shown whole first.' : 'Each is shown whole first.' });
}

function emptyLanguages(v: SrsView, el: HTMLElement): void {
  const p = v.plugin, paused = p.vocabSettings().languages.filter((l) => l.code && !l.now);
  v.head(el, { title: 'Languages', sub: 'You learn words from pictures and sound. English stays hidden until you ask.' });
  if (paused.length) {
    const g = group(el, 'Paused');
    for (const l of paused) row(g, { title: l.name || l.code, trail: 'Resume', end: 'act', on: () => resume(v, l.code) });
  }
  primary(el, 'Add a language', '', 'plus', () => p.openSettings('languages'));
  const b = p.vocabSettings().base;
  if (b.code) row(group(el), { title: `More words in ${b.name}`, hint: 'Precise words, each used in a sentence of your own', lead: 'quote', end: 'act', on: () => setNow(v, b.code, true) });
  poemsRow(v, el);
}

/** On the side: less of it is due, it has a small share of the day, and the rest is there for the asking. */
export function setAside(v: SrsView, code: string, on: boolean): void {
  const s = v.plugin.vocabSettings(), today = v.plugin.languages!.today();
  void saveVocab(v, { languages: s.languages.map((l) => (l.code === code ? putAside(l, on, today) : l)) });
}
export function resume(v: SrsView, code: string): void { setNow(v, code, true); }
/** Pausing keeps every word's schedule; the language only leaves Today and Learn. */
export function setNow(v: SrsView, code: string, now: boolean): void {
  const p = v.plugin;
  if (now) p.data.panel = { ...p.data.panel, lang: code };
  const s = p.vocabSettings();
  if (code === s.base.code) { void saveVocab(v, { study: { ...s.study, on: now } }); return; }
  void saveVocab(v, { languages: s.languages.map((l) => (l.code === code ? { ...l, now } : l)) });
}

// ---- Words -------------------------------------------------------------------------------------------

export function wordsPage(v: SrsView, el: HTMLElement): void {
  const p = v.plugin, lc = p.languages!, l = shownLanguage(v);
  v.head(el, { title: 'Words', back: l?.name ?? 'Languages', browse: { tab: 'words', query: l ? `lang:${l.code}` : '' } });
  if (!l) return;
  const s = p.vocabSettings(), t = met(v, l.code), state = lc.state();
  const top = el.createDiv({ cls: 'csrs-pad' });
  top.createDiv({ text: `${num(t)} met` });

  const mine = lc.known().filter((k) => k.concept.headwords[l.code]);
  const sets = wordSetsOf(s, l.code);
  const save = (next: WordSet[]) => void saveVocab(v, { sets: { ...s.sets, [l.code]: next } });
  const g = group(el, 'New words come from');
  for (const x of sets) {
    const inIt = mine.filter((k) => inWordSet(k.concept, x, l.code)), done = inIt.filter((k) => state.exposed[k.id]?.[l.code]).length;
    if (x.kind === 'sentences' && !lc.courseOf(l.code)) continue;
    const r = row(g, { title: x.name, sub: x.kind === 'folder' ? `Folder ${x.value}` : x.kind === 'tag' ? `Tag #${x.value}` : '', hint: x.kind === 'sentences' ? 'First, in the order you met them' : 'With New word, or while reading',
      trail: x.kind === 'sentences' ? '' : `${num(done)} of ${num(inIt.length)}`, lead: tick(x.on), role: 'checkbox', checked: x.on, end: 'act', key: `set ${x.id}`, on: () => save(sets.map((y) => (y.id === x.id ? { ...y, on: !y.on } : y))) });
    if (x.kind === 'folder' || x.kind === 'tag') rowAction(r, `Edit ${x.name}`, 'pencil', () => { v.setDraft = { ...x }; v.openSheet('set'); });
  }
  row(g, { title: 'New set', hint: 'From a folder or a tag', lead: 'plus', end: 'act', on: () => { v.setDraft = { id: '', name: '', kind: 'folder', value: '', on: true }; v.openSheet('set'); } });

  const more = group(el);
  const further = lc.ahead(l.code);
  if (further.words && !p.wordsNow()?.next[l.code]?.length && !p.running()) row(more, { title: moreLabel({ sentences: 0, words: further.words }), hint: 'Today’s are done; go on if you like', lead: 'chevrons-right', end: 'act', on: () => void lc.more(l.code, 'words').then(() => p.openVocab('learn', l.code)) });
  const perDay = row(more, { title: 'New words a day', hint: 'Recommended: you can always take more', end: 'none' });
  stepper(perDay, 'New words a day', s.newPerDay, 0, 5, (n) => void saveVocab(v, { newPerDay: n }));
  row(more, { title: 'New word', hint: 'One you came across', lead: 'plus', end: 'act', on: () => p.newWord() });
  const bare = withoutPictures(v, l).length;
  if (bare) row(more, { title: 'Choose pictures', hint: 'The next new words first', trail: num(bare), lead: 'image', on: () => openPictures(v, l) });
  const hard = lc.browse().words.filter((k) => k.langs.some((c) => c.code === l.code && c.cards.some((d) => d.lapses >= 3))).length;
  if (hard) row(more, { title: 'Not sticking', hint: 'Forgotten three times or more', trail: String(hard), lead: 'repeat', end: 'out', on: () => void p.openBrowser('words', `lang:${l.code} lapses>=3`) });
}

// ---- Sentences ---------------------------------------------------------------------------------------

const moreLabel = (x: { sentences: number; words: number }): string => { const k = Math.min(MORE, x.sentences || x.words), one = x.sentences ? 'sentence' : 'word'; return `${k} more ${one}${k === 1 ? '' : 's'}`; };

/** How much of the course you have met. Empty without a course. What you passed over is not among those to meet. */
function howFar(v: SrsView, l: Language): string {
  const lc = v.plugin.languages!, all = lc.courseOf(l.code)?.items ?? [], st = lc.state().sentences, from = lc.passed(l.code);
  const met = all.filter((x) => st[courseCard(l.code, x.id)]).length, over = all.slice(0, from).filter((x) => !st[courseCard(l.code, x.id)]).length;
  return all.length ? `${num(met)} of ${num(all.length - over)} met${over ? `, ${num(over)} passed over` : ''}` : '';
}
/** What a sentence session holds now; null when the language has no course and you have met none of its sentences. `line` is empty when nothing waits. */
function courseNow(v: SrsView, l: Language): { held: number; line: string } | null {
  const lc = v.plugin.languages!, w = v.plugin.wordsNow();
  if (!w || (!lc.courseOf(l.code) && !lc.courseMet(l.code))) return null;
  const all = lc.courseAsks(l.code, w), asks = all.filter((q) => !q.show).length, seen = all.length - asks, fresh = lc.courseItems(l.code, w).length;
  return { held: lc.courseHeld(l.code, w), line: [fresh ? `${fresh} new` : '', seen ? `${seen} to see again` : '', asks ? `${asks} from memory` : ''].filter(Boolean).join(', ') };
}

/** Written practice as it exists. Listening, speaking and dictation get their rows here when they are built. */
export function sentencesPage(v: SrsView, el: HTMLElement): void {
  const p = v.plugin, lc = p.languages!, l = shownLanguage(v);
  v.head(el, { title: 'Sentences', back: l?.name ?? 'Languages', browse: { tab: 'sentences', query: l ? `lang:${l.code}` : '' } });
  if (!l) return;
  const s = p.vocabSettings(), t = met(v, l.code);
  const hero = el.createDiv({ cls: 'csrs-hero' });
  const big = hero.createDiv(), course = courseNow(v, l);
  const file = lc.courseOf(l.code);
  if (course) {
    const problems = file?.problems ?? [], any = file?.items.length;
    big.createDiv({ cls: 'csrs-big is-words', text: course.line || 'No sentences now' });
    if (!Platform.isPhone || !Object.values(lc.state().sentences).some((x) => x.lang === l.code)) big.createDiv({ cls: 'csrs-big-sub', text: 'You hear and repeat each one a few times, then say it from the English. The more of its words you know, the sooner.' });
    const far = howFar(v, l);
    if (far) big.createDiv({ cls: 'csrs-big-sub', text: `${far}.` });
    if (!p.running()) {
      if (course.line) primary(hero, 'Start', minutes(p.wordMinutes(lc.courseSteps(l.code) / 2)), null, () => void p.openVocab('sentences', l.code));
      else {
        keepGoing(hero, course.held, 'sentence', () => void p.keepGoing({ words: true, lang: l.code }).then(() => p.openVocab('sentences', l.code)));
        const { sentences } = lc.ahead(l.code);
        if (sentences) (course.held ? (label: string, act: () => void) => secondary(hero, label, null, act) : (label: string, act: () => void) => primary(hero, label, '', null, act))(moreLabel({ sentences, words: 0 }), () => void lc.more(l.code, 'sentences').then(() => p.openVocab('sentences', l.code)));
      }
    }
    if (!file) el.createDiv({ cls: 'csrs-alert' }).createDiv({ text: `${lc.coursePath(l)} was not found, so there are no new sentences. Those you’ve met still return.` });
    if (problems.length) el.createDiv({ cls: 'csrs-alert' }).createDiv({ text: any ? `${problems.length} of the course’s sentences ${problems.length === 1 ? 'is' : 'are'} left out. The first: ${problems[0]}.` : `${lc.coursePath(l)} could not be read: ${problems[0]}.` });
  } else {
    const model = modelHere(s.llm.endpoint);
    big.createDiv({ cls: 'csrs-big is-words', text: model ? `${s.sentencesPerRound} sentences` : 'Your own sentences' });
    big.createDiv({ cls: 'csrs-big-sub', text: !model ? 'Write one with words you’ve met and keep it as a card.' : t ? `Built from the ${num(t)} word${t === 1 ? '' : 's'} you’ve met. Read one, or write your own and have it checked.` : 'They are built from words you’ve met. Learn a few first.' });
    if (t && !p.running()) primary(hero, 'Practise', '', null, () => void p.openVocab('practice', l.code));
  }

  const g = group(el);
  if (course) {
    if (file) {
      const first = asksFirst(l), from = lc.passed(l.code);
      row(g, { title: 'Where you begin', sub: from ? `At sentence ${num(from + 1)}: ${file.items[from]?.text ?? ''}` : 'At the beginning of the course', hint: 'Further on, if you know some already', lead: 'flag', end: 'act', on: () => v.openSheet('begin') });
      row(g, { title: 'Ask me first', sub: 'A new sentence comes in English before you have seen it', lead: tick(first), role: 'checkbox', checked: first, end: 'act', on: () => void saveVocab(v, { languages: s.languages.map((x) => (x.code === l.code ? { ...x, askFirst: !first } : x)) }) });
    }
    stepper(row(g, { title: 'New sentences a day', hint: 'Recommended: you can always take more', end: 'none' }), 'New sentences a day', s.newSentences, 0, 5, (n) => void saveVocab(v, { newSentences: n }));
    if (lc.courseOf(l.code)) stepper(row(g, { title: 'Your own sentences a day', hint: 'Learn ends with them, or begins with them if you left them', end: 'none' }), 'Your own sentences a day', s.makeSentences, 0, 1, (n) => void saveVocab(v, { makeSentences: Math.min(10, n) }));
    stepper(row(g, { title: 'Seen before you’re asked', sub: `At most, when much of it is new. ${SEEN_A_DAY} times in a day`, end: 'none' }), 'Seen before you’re asked', s.seenFirst, 1, 1, (n) => void saveVocab(v, { seenFirst: Math.min(10, n) }));
    if (lc.courseOf(l.code)?.items.some((x) => x.swaps)) row(g, { title: 'Change the words', sub: 'A sentence you know returns with another word in it', lead: tick(s.swaps), role: 'checkbox', checked: s.swaps, end: 'act', on: () => void saveVocab(v, { swaps: !s.swaps }) });
    if (lc.courseOf(l.code)?.items.some((x) => x.gloss)) row(g, { title: 'Word by word', hint: 'What each word means, under the sentence', lead: tick(s.wordByWord), role: 'checkbox', checked: s.wordByWord, end: 'act', on: () => void saveVocab(v, { wordByWord: !s.wordByWord }) });
    if (lc.courseOf(l.code)?.items.some((x) => x.ipa)) row(g, { title: 'Pronunciation', hint: 'How each word sounds, in IPA', lead: tick(s.wordSounds), role: 'checkbox', checked: s.wordSounds, end: 'act', on: () => void saveVocab(v, { wordSounds: !s.wordSounds }) });
    if (earThere()) row(g, { title: 'Show it when said right', hint: 'With the microphone on, a returning sentence shows itself', lead: tick(s.saidShows), role: 'checkbox', checked: s.saidShows, end: 'act', on: () => void saveVocab(v, { saidShows: !s.saidShows }) });
    else if (earWanted()) row(g, { title: 'Speak instead of typing', sub: 'How to add the microphone, on GitHub', lead: 'mic', end: 'out', on: () => { window.open(EAR_PAGE); } });
    if (t) row(g, { title: 'Practise', sub: modelHere(lc.settings.llm.endpoint) ? 'Sentences written from the words you’ve met' : 'Write a sentence of your own', lead: 'message-square', end: 'out', on: () => void p.openVocab('practice', l.code) });
  }
  const r = row(g, { title: 'Sentences a round', end: 'none' });
  stepper(r, 'Sentences a round', s.sentencesPerRound, 1, 1, (n) => void saveVocab(v, { sentencesPerRound: n }));
  const one = s.unknownWords === 'mark';
  row(g, { title: 'Allow words you haven’t met', hint: 'They are marked', lead: tick(one), role: 'checkbox', checked: one, end: 'act', on: () => void saveVocab(v, { unknownWords: one ? 'drop' : 'mark' }) });

  const saved = lc.browse().sentences.filter((x) => x.lang === l.code && x.source !== 'course');
  if (saved.length) {
    const k = group(el);
    const c = { new: 0, learning: 0, due: 0 };
    for (const q of p.wordsNow()?.queue ?? []) if (q.kind === 'sentence' && q.lang === l.code && q.sentence?.source !== 'course') c[q.bucket]++;
    row(k, { title: 'Saved sentences', sub: countsLine(c) ? `${countsLine(c)} in Learn` : 'They return in Learn', trail: String(saved.length), lead: 'bookmark', end: 'out', on: () => void p.openBrowser('sentences', `lang:${l.code}`) });
  }
  if (Platform.isMobile) return; // the model runs on the computer
  const m = group(el, 'On this Mac');
  row(m, { title: 'Sentence writer', hint: 'The local model that writes and corrects', trail: s.llm.model || 'First one loaded', lead: 'cpu', end: 'out', on: () => p.openSettings('languages') });
}

// ---- Choose pictures ------------------------------------------------------------------------------------

/** Words of a language with no picture, the ones Learn offers next first. Function words need none. */
function withoutPictures(v: SrsView, l: Language): string[] {
  const p = v.plugin, lc = p.languages!, s = p.vocabSettings(), sets = wordSetsOf(s, l.code), state = lc.state();
  const order = (k: ReturnType<typeof lc.known>[number]) => (state.exposed[k.id]?.[l.code] ? 0 : sets.some((x) => x.on && inWordSet(k.concept, x, l.code)) ? 1 : 2);
  return lc.known().filter((k) => k.concept.headwords[l.code] && !k.concept.pictures.length && !k.concept.isFunction)
    .map((k) => ({ path: k.concept.path, o: order(k), r: k.concept.rank?.[l.code] ?? 0 }))
    .sort((a, b) => a.o - b.o || a.r - b.r || (a.path < b.path ? -1 : 1)).map((x) => x.path);
}

function openPictures(v: SrsView, l: Language): void {
  const queue = withoutPictures(v, l);
  if (!queue.length) { new Notice('Every word has a picture.'); return; }
  v.pictures?.picker.close();
  v.pictures = { queue, i: 0, picker: newPicker(v, queue[0]) };
  v.push('pictures');
}

function newPicker(v: SrsView, path: string): PicturePicker {
  const c = v.plugin.languages?.conceptAt(path)?.concept;
  const picker = new PicturePicker(v.app, () => v.picked?.());
  picker.query = plainEnglish(c?.base ?? '').replace(/^to /i, '');
  void picker.search();
  return picker;
}

export function picturesPage(v: SrsView, el: HTMLElement): void {
  const p = v.plugin, lc = p.languages!, l = shownLanguage(v), st = v.pictures;
  const path = st?.queue[st.i], c = path ? lc.conceptAt(path)?.concept : null;
  v.head(el, { title: 'Choose pictures', sub: st && path ? `${num(st.queue.length - st.i)} words without one` : undefined, back: v.below === 'words' ? 'Words' : l?.name ?? 'Languages' });
  if (!st || !path || !c || !l) { el.createDiv({ cls: 'csrs-empty', text: 'Every word here has a picture, or was skipped.' }); return; }
  el.createDiv({ cls: 'csrs-pic-word', text: c.headwords[l.code]?.[0] ?? '', attr: { lang: l.code, dir: l.dir } });
  const step = () => { st.picker.close(); st.i++; const n = st.queue[st.i]; if (n) st.picker = newPicker(v, n); v.render(); };
  const pair = el.createDiv({ cls: 'csrs-pair' });
  secondary(pair, 'Skip', null, step);
  const use = primary(pair, 'Pick one or more', '', null, () => {
    use.disabled = true; use.setText('Saving…');
    void (async () => {
      const s = p.vocabSettings();
      await lc.ensureFolder(s.mediaFolder);
      const saved = await st.picker.save(s.mediaFolder, path.split('/').pop()!.replace(/\.md$/, ''));
      if (!saved.length) throw new Error('no picture could be saved');
      await lc.editNote(path, (t) => addPictures(t, saved.map((x) => x.file)));
      await addCredits(v.app, path, saved);
      step();
    })().catch((e: Error) => { new Notice(`Not saved: ${e.message}`, 8000); v.render(); });
  });
  // Ticking a picture changes only the button: a redraw would load every picture again.
  v.picked = () => { const n = st.picker.count; use.disabled = !n; use.setText(!n ? 'Pick one or more' : n === 1 ? 'Use it' : `Use these ${n}`); };
  v.picked();
  st.picker.render(el.createDiv());
  const foot = el.createDiv({ cls: 'csrs-quiet-line' });
  icon(foot.createSpan(), 'info');
  foot.createSpan({ text: `Saved in ${p.vocabSettings().mediaFolder}, with the author credited in the note.` });
}
