/** Today: everything waiting in minutes, one Learn button, what else there is to do, and the week. */
import type { SrsView } from './view.ts';
import { countsLine, group, icon, keepGoing, primary, row, strip, tomorrowLine } from './parts.ts';
import { minutes } from './ui.ts';
import { readNextRow } from './page-canvases.ts';
import { byHeartRow } from './page-languages.ts';
import { languageForecast } from '../core/language.ts';
import { summarise, weekOf } from '../core/overview.ts';

const noon = (day: string) => new Date(`${day}T12:00:00`);

export function todayPage(v: SrsView, el: HTMLElement): void {
  const p = v.plugin, eng = p.engine!;
  const w = p.wordsNow();
  const f = p.factsNow();
  const c = p.learnCounts(w, f);
  const run = p.running();
  const today = noon(eng.today());
  const sum = (x: { new: number; learning: number; due: number }) => x.new + x.learning + x.due;
  const nCanvas = sum(c.canvas), nWords = sum(c.words), nFacts = sum(c.facts), n = nCanvas + nWords + nFacts;
  const hasFacts = !!f?.decks.length, found = p.facts?.ready ? p.facts.found().length : 0;
  const hasCanvases = eng.countingPaths().length > 0 || eng.browseCanvases().length > 0;

  if (!hasCanvases && !w && !hasFacts && !found) { startPage(v, el); return; }

  v.head(el, {
    title: today.toLocaleDateString(undefined, { weekday: 'long' }), sub: today.toLocaleDateString(undefined, { day: 'numeric', month: 'long' }),
    more: (m) => {
      v.undoItem(m);
      if (hasCanvases) m.addItem((i) => i.setTitle('New drill').setIcon('zap').onClick(() => v.show('canvases', 'drill')));
      if (p.languages?.foreign.length) m.addItem((i) => i.setTitle('New word').setIcon('plus').onClick(() => p.newWord()));
      if (p.vocabSettings().study.on) m.addItem((i) => i.setTitle('Find a word').setIcon('search').onClick(() => void p.findWord()));
      m.addItem((i) => i.setTitle('Browse everything').setIcon('arrow-up-right').onClick(() => void p.openBrowser()));
      m.addItem((i) => i.setTitle('Settings').setIcon('settings-2').onClick(() => p.openSettings()));
    },
  });

  const hero = el.createDiv({ cls: 'csrs-hero' });
  if (n) {
    const big = hero.createDiv();
    const [much, unit] = minutes(c.canvasMinutes + c.wordMinutes + c.factMinutes).split(' ');
    const time = big.createDiv({ cls: 'csrs-big' });
    time.createSpan({ text: much });
    time.createSpan({ cls: 'csrs-big-unit', text: unit });
    const cards = `${n} card${n === 1 ? '' : 's'}${run ? ' left' : ''}.`;
    big.createDiv({ cls: 'csrs-big-sub', text: run ? `${cards} You can look around: your place is kept.` : nCanvas && nWords + nFacts ? `${cards} Short ones first, then canvases.` : cards });
    strip(hero, c.total);
    if (!run) primary(hero, 'Learn', '', 'play', () => p.startLearn());
  } else {
    const done = hero.createDiv({ cls: 'csrs-done' });
    icon(done.createDiv({ cls: 'csrs-done-icon' }), 'check');
    const text = done.createDiv();
    text.createDiv({ cls: 'csrs-done-title', text: 'Done for now' });
    text.createDiv({ cls: 'csrs-big-sub', text: nextText(v, [w?.later[0]?.at, f?.later[0]?.at]) });
    const held = p.heldBack(w), all = held.words + held.canvases + held.facts;
    if (!run) keepGoing(hero, all, held.words + held.facts ? 'card' : 'canvas', () => void p.keepGoing({ words: true, canvases: true, facts: true }).then(() => p.startLearn()));
  }

  const kinds = group(el);
  if (hasCanvases && !hidden(v, 'canvases')) {
    const did = eng.answeredToday();
    row(kinds, { title: 'Canvases', sub: countsLine(c.canvas) || (did ? `${did} answered today` : 'Nothing waiting'), trail: nCanvas ? minutes(c.canvasMinutes) : did ? 'Done' : '', lead: 'layout-dashboard', on: () => v.go('canvases') });
  }
  if (w && !hidden(v, 'languages')) {
    const did = p.languages!.answeredToday();
    row(kinds, { title: 'Languages', sub: countsLine(c.words) || (did ? `${did} answered today` : 'Nothing waiting'), trail: nWords ? minutes(c.wordMinutes) : did ? 'Done' : '', lead: 'languages', on: () => v.go('languages') });
  }
  if (hasFacts && !hidden(v, 'facts')) {
    const did = p.facts!.answeredToday();
    row(kinds, { title: 'Facts', sub: countsLine(c.facts) || (did ? `${did} answered today` : 'Nothing waiting'), trail: nFacts ? minutes(c.factMinutes) : did ? 'Done' : '', lead: 'file-text', on: () => v.go('facts') });
  }
  if (!hidden(v, 'languages')) byHeartRow(v, kinds);
  if (!kinds.childElementCount) kinds.parentElement!.remove();

  // What else you could do. Absent rows are the point: nothing here is ever empty.
  const subjects = summarise(eng.subjectViews(), (x) => p.inScope(x), (x) => eng.itemOf(x) !== null);
  const next = subjects.find((s) => s.next)?.next ?? null;
  const check = eng.claudeWork().length + eng.changedElsewhere().length;
  const drill = p.currentDrill();
  const speak = !n && !!p.languages?.foreign.length;
  const offer = found && !hidden(v, 'facts');
  if (next || check || drill || speak || offer) {
    const g = group(el, n ? 'When you’re ready' : 'If you want more');
    if (drill && !p.session?.drill) row(g, { title: 'Continue drill', sub: drill.label, trail: `${drill.cids.length} left`, lead: 'zap', end: 'out', on: () => void p.startDrill(drill.cids, drill.label, drill.query).catch((e: Error) => console.error(e)) });
    if (speak) row(g, { title: 'Practise sentences', sub: 'From the words you’ve met', lead: 'message-square', on: () => { if (!p.languages!.foreign.some((l) => l.code === p.data.panel?.lang)) p.data.panel = { ...p.data.panel, lang: p.languages!.foreign[0].code }; v.push('sentences', undefined, 'languages'); } });
    if (next) readNextRow(v, g, next);
    if (check) row(g, { title: 'Check Claude’s work', trail: String(check), lead: 'inbox', on: () => v.push('check', undefined, 'canvases') });
    if (offer) row(g, { title: 'Found in your notes', sub: 'Flashcards not added yet', trail: found.toLocaleString('en'), lead: 'file-text', on: () => { v.unticked = null; v.push('found', undefined, 'facts'); } });
  }

  week(v, el, c.canvasMinutes, c.wordMinutes, c.factMinutes);
  synced(v, el);
}

/** When each other device last answered, so that you see whether its answers have arrived. Nothing with one device. */
function synced(v: SrsView, el: HTMLElement): void {
  const eng = v.plugin.engine!, days = (at: string): number => Math.round((noon(eng.today()).getTime() - noon(at.slice(0, 10)).getTime()) / 86_400_000);
  const all = eng.others().filter((x) => days(x.at) <= SEEN_LATELY);
  if (!all.length) return;
  const box = el.createDiv({ cls: 'csrs-synced' });
  for (const { name, at } of all) {
    const n = days(at), when = n <= 0 ? at.slice(11, 16) : n === 1 ? `yesterday, ${at.slice(11, 16)}` : noon(at.slice(0, 10)).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });
    box.createDiv({ text: `Last answer on ${name}: ${when}` });
  }
}
/** Days after which a device no longer in use is left out (DEFAULT). */
const SEEN_LATELY = 30;

const hidden = (v: SrsView, page: string) => (v.plugin.data.panel?.hide ?? []).includes(page);

/** When something comes next: later today if a card is still in its steps, otherwise the next day with cards. */
function nextText(v: SrsView, others: (string | undefined)[]): string {
  const p = v.plugin, eng = p.engine!;
  const at = [p.canvasQueue()?.later[0]?.at, ...others].filter((x): x is string => !!x).sort()[0];
  if (at) return `More at ${at.slice(11, 16)} today.`;
  const canvases = eng.forecast(30, (x) => p.inScope(x));
  const lc = p.languages;
  const words = lc?.learning.length ? languageForecast(lc.state(), lc.known(), lc.settings, lc.today(), 30, lc.memo, lc.since) : [];
  const facts = p.facts?.ready ? p.facts.forecast(30) : [], short = (i: number) => (words[i] ?? 0) + (facts[i] ?? 0);
  const fresh = Object.values(p.wordsNow()?.perLanguage ?? {}).reduce((n, x) => n + x.newTomorrow, p.factsNow()?.newTomorrow ?? 0);
  if (fresh) return tomorrowLine((canvases[1]?.count ?? 0) + short(1), fresh);
  const i = canvases.findIndex((d, k) => k > 0 && d.count + short(k) > 0);
  if (i < 0) return 'Nothing is due in the next 30 days.';
  const n = canvases[i].count + short(i);
  return `Next: ${n} card${n === 1 ? '' : 's'} ${i === 1 ? 'tomorrow' : `in ${i} days`}.`;
}

/** Minutes a day for the next week, one colour per kind. Today is the number at the top of the page, not a second estimate. */
function week(v: SrsView, el: HTMLElement, canvasNow: number, wordsNow: number, factsNow: number): void {
  const p = v.plugin, eng = p.engine!, lc = p.languages;
  const fc = eng.forecast(7, (x) => p.inScope(x));
  const speaks = !!lc?.learning.length;
  const words = speaks ? languageForecast(lc!.state(), lc!.known(), lc!.settings, lc!.today(), 7, lc!.memo, lc!.since).map((n) => p.wordMinutes(n)) : [];
  const facts = p.facts?.ready ? p.facts.forecast(7).map((n) => p.factMinutes(n)) : [];
  const days = weekOf(fc.map((d, i) => (i ? d.minutes : canvasNow)), fc.map((_, i) => (i ? words[i] ?? 0 : wordsNow)), fc.map((_, i) => (i ? facts[i] ?? 0 : factsNow)));
  if (!days.some((d) => d.total > 0)) return;
  const list = group(el, 'This week', 'minutes a day');
  const box = list.createDiv({ cls: 'csrs-week-box' });
  const chart = box.createDiv({ cls: 'csrs-week' });
  days.forEach((d, i) => {
    const day = noon(fc[i].day);
    const label = i ? day.toLocaleDateString(undefined, { weekday: 'short' }) : 'Today';
    const parts = [d.canvases >= 0.5 ? `canvases ${minutes(d.canvases)}` : '', d.words >= 0.5 ? `languages ${minutes(d.words)}` : '', d.facts >= 0.5 ? `facts ${minutes(d.facts)}` : ''].filter(Boolean).join(', ');
    const col = chart.createDiv({ cls: `csrs-day${i ? '' : ' is-today'}`, attr: { title: `${day.toLocaleDateString(undefined, { weekday: 'long' })}: ${parts || 'nothing due'}${i ? '. Cards already met, as your daily minutes let them through; new ones and repeats come on top.' : ''}` } });
    col.createDiv({ cls: 'csrs-day-n', text: d.total ? String(Math.max(1, Math.round(d.total))) : '' });
    const bar = col.createDiv({ cls: 'csrs-day-bar', attr: { style: `height:${Math.round(d.height * 72)}px` } });
    if (d.facts) bar.createDiv({ cls: 'is-facts', attr: { style: `flex:${d.facts}` } });
    if (d.words) bar.createDiv({ cls: 'is-words', attr: { style: `flex:${d.words}` } });
    if (d.canvases) bar.createDiv({ cls: 'is-canvases', attr: { style: `flex:${d.canvases}` } });
    col.createDiv({ cls: 'csrs-day-name', text: label });
  });
  const kinds = ([['canvases', 'Canvases'], ['words', 'Languages'], ['facts', 'Facts']] as const).filter(([k]) => days.some((d) => d[k] > 0));
  if (kinds.length > 1) {
    const key = box.createDiv({ cls: 'csrs-week-key' });
    for (const [k, t] of kinds) { const s = key.createSpan(); s.createSpan({ cls: `csrs-key is-${k}` }); s.appendText(t); }
  }
}

/** Nothing set up yet: three ways to begin. */
function startPage(v: SrsView, el: HTMLElement): void {
  v.head(el, { title: 'What do you want to remember?', sub: 'Set up one kind now. The others stay here for later.' });
  const g = group(el);
  row(g, { title: 'Canvases', sub: 'Review a whole canvas at once', lead: 'layout-dashboard', on: () => v.plugin.openSettings('seen'), end: 'out' });
  row(g, { title: 'A language', sub: 'Words with pictures, then sentences', lead: 'languages', on: () => v.plugin.openSettings('languages'), end: 'out' });
  row(g, { title: 'Facts', sub: 'Questions you write inside notes', lead: 'file-text', on: () => v.go('facts') });
}
