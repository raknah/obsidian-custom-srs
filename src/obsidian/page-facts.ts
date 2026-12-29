/** The Facts page and what lies under it: found in your notes, decks, left out, no longer in the notes. */
import { Menu } from 'obsidian';
import type { SrsView } from './view.ts';
import type { SheetParts } from './sheets.ts';
import { counts, group, groupNote, keepGoing, primary, radio, row, rowAction, secondary, stepper, tick, tomorrowLine } from './parts.ts';
import { minutes } from './ui.ts';
import { plural } from './page-canvases.ts';
import { deckOf, decksBy, oneLine, type AsideReason, type FactSettings, type FactsToday } from '../core/facts.ts';
import type { NoteCard } from '../core/notecards.ts';

const num = (n: number) => n.toLocaleString('en');
const noteOf = (path: string) => path.split('/').pop()!.replace(/\.md$/u, '');
/** A deck's name as you read it: a tag without its dashes. */
export const deckName = (id: string, by: 'folders' | 'tags'): string => (id ? (by === 'tags' ? id.replace(/-/g, ' ').replace(/^./u, (c) => c.toUpperCase()) : id) : by === 'tags' ? 'No tag' : 'In no folder');
/** Rows drawn at once; the rest on request, so a deck of a thousand opens at once. */
const PAGE = 60;
const ASIDE: [AsideReason, string, string][] = [['basic', 'Too basic for you now', 'You would answer these without thinking'], ['check', 'The answer may be wrong', 'Correct the note, then ask again'], ['mine', 'Set aside by you', '']];

export async function saveFacts(v: SrsView, patch: Partial<FactSettings>): Promise<void> {
  const p = v.plugin;
  p.data.facts = { ...p.data.facts, ...patch };
  await p.saveSettings();
  if (patch.auto) p.run(() => p.facts!.followNow());
  p.refresh();
}

function byDeck(v: SrsView, cards: readonly NoteCard[]): { by: 'folders' | 'tags'; decks: [string, NoteCard[]][] } {
  const fc = v.plugin.facts!, by = decksBy(fc.cards().byId.values(), fc.settings), m = new Map<string, NoteCard[]>();
  for (const c of cards) { const d = deckOf(c, by), l = m.get(d); if (l) l.push(c); else m.set(d, [c]); }
  return { by, decks: [...m].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1)) };
}

export function factsPage(v: SrsView, el: HTMLElement): void {
  const p = v.plugin, fc = p.facts;
  if (!fc?.ready) { v.head(el, { title: 'Facts' }); el.createDiv({ cls: 'csrs-empty', text: 'Reading your notes…' }); return; }
  const all = fc.cards().byId.size, w = p.factsNow()!, s = fc.settings, found = fc.found(), aside = fc.aside(), lost = fc.lost();
  if (!all && !lost.length) { howTo(v, el); return; }
  const off = w.decks.filter((d) => s.off.includes(d.id)).length;
  v.head(el, { title: off ? `${w.decks.length - off} of ${w.decks.length} decks` : 'All decks', sub: `${plural(all, 'card')} in your notes`, sheet: 'facts', browse: { tab: 'facts' }, more: (m) => {
    const last = fc.lastAdd;
    if (last) m.addItem((i) => i.setTitle(last.added ? `Undo adding ${plural(last.added, 'fact')}` : 'Undo leaving out').setIcon('undo-2').onClick(() => p.run(async () => { fc.lastAdd = null; await p.engine!.logOther([{ type: 'fact.undone', unit: null, data: { events: last.events } }]); })));
    m.addItem((i) => i.setTitle('Read the notes again').setIcon('refresh-cw').onClick(() => fc.readAgainSoon()));
    m.addItem((i) => i.setTitle('Settings for facts').setIcon('settings-2').onClick(() => p.openSettings('notes')));
  } });
  const c = w.counts, n = c.new + c.learning + c.due, added = w.decks.length > 0;
  if (added) {
    const hero = el.createDiv({ cls: 'csrs-hero' });
    counts(hero, c);
    if (!n) hero.createDiv({ cls: 'csrs-quiet-line', text: nextLine(w, fc.forecast(30)) });
    if (!p.running()) { if (n) primary(hero, 'Learn facts', minutes(p.factMinutes(n)), null, () => void p.openFacts()); else keepGoing(hero, w.over, 'card', () => void p.keepGoing({ facts: true }).then(() => p.openFacts())); }
  }

  const g = group(el);
  if (found.length) row(g, { title: 'Found in your notes', hint: 'Not asked until you add them', trail: num(found.length), lead: 'search', on: () => { v.unticked = null; v.push('found'); } });
  if (aside.length) row(g, { title: 'Left out', hint: 'Never asked, until you bring them back', trail: num(aside.length), lead: 'archive', on: () => v.push('left-out') });
  if (lost.length) row(g, { title: 'Not in your notes any more', hint: 'Their history is kept', trail: num(lost.length), lead: 'unlink', on: () => v.push('lost') });
  if (!g.childElementCount) g.parentElement!.remove();

  if (added) {
    const by = decksBy(fc.cards().byId.values(), s), list = group(el, 'Decks', by === 'tags' ? 'from your tags' : 'from your folders');
    for (const d of w.decks) {
      const no = s.off.includes(d.id), now = d.due + d.learning, t = [now && `${now} due`, d.new && `${d.new} new`].filter(Boolean).join(', ');
      row(list, { title: deckName(d.id, by), sub: plural(d.cards, 'card'), trail: no ? 'Off' : t || (d.next ? inDays(v, d.next) : 'Not started'), key: `deck ${d.id}`, on: () => v.push('deck', d.id) });
    }
  } else groupNote(group(el), 'Nothing is asked yet. Open Found in your notes and add what you want to keep.');
}

function nextLine(w: FactsToday, fc: number[]): string {
  if (w.later.length) return `More at ${w.later[0].at.slice(11, 16)} today.`;
  if (w.newTomorrow) return tomorrowLine(fc[1] ?? 0, w.newTomorrow);
  const i = fc.findIndex((k, d) => d > 0 && k > 0);
  return i < 0 ? 'Nothing is due in the next 30 days.' : `Next: ${plural(fc[i], 'card')} ${i === 1 ? 'tomorrow' : `in ${i} days`}.`;
}
function inDays(v: SrsView, day: string): string {
  const n = Math.round((Date.parse(day) - Date.parse(v.plugin.engine!.today())) / 86_400_000);
  return n <= 0 ? 'Now' : n === 1 ? 'Tomorrow' : `In ${n} days`;
}

/** No card in any note yet. */
function howTo(v: SrsView, el: HTMLElement): void {
  const p = v.plugin, s = p.noteCardSettings();
  v.head(el, { title: 'Facts', sub: 'For what doesn’t need a canvas. The card stays in your note, beside its context.' });
  const box = group(el).createDiv({ cls: 'csrs-r-box' });
  box.createDiv({ cls: 'csrs-r-title', text: 'Write this on its own line in any note' });
  box.createEl('code', { cls: 'csrs-fact-how', text: `Question ${s.separator} Answer${s.tag ? ` #${s.tag}` : ''}` });
  const g = group(el);
  row(g, { title: 'Read the notes again', lead: 'refresh-cw', end: 'act', on: () => p.facts!.readAgainSoon() });
  row(g, { title: 'Other ways to write one', lead: 'settings-2', end: 'out', on: () => p.openSettings('notes') });
}

// ---- found in your notes -----------------------------------------------------------------------------

/** What is not ticked: at first, what the proposal beside the log would leave out. */
function untickedIn(v: SrsView): Set<string> { return (v.unticked ??= new Set(v.plugin.facts!.suggested.map((x) => x.id))); }
const flip = (v: SrsView, cards: readonly NoteCard[], on: boolean) => { const u = untickedIn(v); for (const c of cards) if (on) u.delete(c.id); else u.add(c.id); v.render(); };

export function foundPage(v: SrsView, el: HTMLElement): void {
  const p = v.plugin, fc = p.facts!, found = fc.found(), off = untickedIn(v);
  v.head(el, { title: 'Found in your notes', sub: 'Untick what you don’t want to be asked. Your notes are never changed.', back: 'Facts' });
  if (!found.length) { el.createDiv({ cls: 'csrs-empty', text: 'Every card in your notes is added or left out.' }); return; }
  const why = new Map(fc.suggested.map((x) => [x.id, x])), on = found.filter((c) => !off.has(c.id)), rest = found.filter((c) => off.has(c.id));
  const hero = el.createDiv({ cls: 'csrs-hero' });
  primary(hero, on.length ? `Add ${plural(on.length, 'fact')}` : `Leave out ${plural(rest.length, 'fact')}`, '', null, () => p.run(async () => {
    await fc.takeNow(on, rest.map((card) => ({ card, reason: why.get(card.id)?.reason ?? 'mine', note: why.get(card.id)?.note })));
    v.unticked = null; v.back();
    p.notice(`${on.length ? `${plural(on.length, 'fact')} added, ${fc.settings.newPerDay} new a day. ` : ''}${rest.length ? `${num(rest.length)} left out.` : ''}`.trim());
  }));
  const days = fc.settings.newPerDay ? Math.ceil(on.length / fc.settings.newPerDay) : 0;
  if (on.length) hero.createDiv({ cls: 'csrs-quiet-line', text: `${days > 1 ? `${fc.settings.newPerDay} new a day: all met in ${days} days. ` : ''}${rest.length ? `${num(rest.length)} unticked go to Left out.` : ''}`.trim() });
  const proposed = ASIDE.map(([r, title, sub]) => ({ r, title, sub, cards: found.filter((c) => why.get(c.id)?.reason === r) })).filter((x) => x.cards.length);
  if (proposed.length) {
    const g = group(el, 'Proposed to leave out');
    for (const x of proposed) deckRow(v, g, x.title, x.cards, x.r === 'mine' ? '' : x.sub, `why:${x.r}`);
  }
  const { by, decks } = byDeck(v, found.filter((c) => !why.has(c.id)));
  if (decks.length) { const g = group(el, proposed.length ? 'The rest, by deck' : 'By deck'); for (const [d, cards] of decks) deckRow(v, g, deckName(d, by), cards, '', `deck:${d}`); }
  const auto = group(el);
  row(auto, { title: 'Add new ones by themselves', sub: 'A card you write tomorrow then needs no visit here', lead: tick(fc.settings.auto), role: 'checkbox', checked: fc.settings.auto, end: 'act', on: () => {
    if (fc.settings.auto || !found.length) { void saveFacts(v, { auto: !fc.settings.auto }); return; }
    p.notice('Add or leave out what is here first: otherwise all of it would be added at once.');
  } });
}

/** A deck of found cards: the tick takes all of it, the arrow shows them. */
function deckRow(v: SrsView, g: HTMLElement, title: string, cards: NoteCard[], sub: string, key: string): void {
  const off = untickedIn(v), n = cards.filter((c) => !off.has(c.id)).length;
  const r = row(g, { title, sub, trail: n && n < cards.length ? `${n} of ${cards.length}` : num(cards.length), lead: tick(n === cards.length), role: 'checkbox', checked: n === cards.length, end: 'act', key, on: () => flip(v, cards, n < cards.length) });
  rowAction(r, `Show ${title}`, 'chevron-right', () => v.push('found-in', key));
}

export function foundInPage(v: SrsView, el: HTMLElement, key: string): void {
  const fc = v.plugin.facts!, why = new Map(fc.suggested.map((x) => [x.id, x])), [kind, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  const by = decksBy(fc.cards().byId.values(), fc.settings), off = untickedIn(v);
  const cards = fc.found().filter((c) => (kind === 'why' ? why.get(c.id)?.reason === id : !why.has(c.id) && deckOf(c, by) === id));
  v.head(el, { title: kind === 'why' ? ASIDE.find(([r]) => r === id)?.[1] ?? '' : deckName(id, by), sub: plural(cards.length, 'card'), back: 'Found in your notes' });
  const all = cards.every((c) => !off.has(c.id));
  secondary(el.createDiv({ cls: 'csrs-hero' }), all ? 'Untick all' : 'Tick all', null, () => flip(v, cards, !all));
  many(v, group(el), cards, (g, c) => {
    const on = !off.has(c.id), r = row(g, { title: oneLine(c.front), sub: why.get(c.id)?.note ?? oneLine(c.back).slice(0, 140), lead: tick(on), role: 'checkbox', checked: on, end: 'act', key: `card ${c.id}`, on: () => flip(v, [c], !on) });
    rowAction(r, 'Open the note', 'arrow-up-right', () => void v.plugin.openNoteAt(c.path, c.line));
  });
}

function many<T>(v: SrsView, list: HTMLElement, xs: readonly T[], draw: (list: HTMLElement, x: T) => void): void {
  for (const x of xs.slice(0, v.shownRows)) draw(list, x);
  if (xs.length > v.shownRows) secondary(list.parentElement!.createDiv({ cls: 'csrs-more' }), `Show ${num(Math.min(PAGE * 4, xs.length - v.shownRows))} more`, null, () => { v.shownRows += PAGE * 4; v.render(); });
}
export const FIRST_ROWS = PAGE;

// ---- a deck, left out, lost ----------------------------------------------------------------------------

export function deckPage(v: SrsView, el: HTMLElement, id: string): void {
  const p = v.plugin, fc = p.facts!, by = decksBy(fc.cards().byId.values(), fc.settings), w = fc.todayWork(id), n = w.queue.length;
  const cards = [...fc.cards().byId.values()].filter((c) => deckOf(c, by) === id).map((c) => ({ c, s: fc.standingOf(c) })).filter((x) => x.s.is !== 'found' && x.s.is !== 'aside');
  const off = fc.settings.off.includes(id);
  v.head(el, { title: deckName(id, by), sub: `${plural(cards.length, 'card')} from ${plural(new Set(cards.map((x) => x.c.path)).size, 'note')}`, back: 'Facts', browse: { tab: 'facts', query: by === 'tags' && id ? `tag:${id}` : '' } });
  const hero = el.createDiv({ cls: 'csrs-hero' });
  if (n && !p.running()) primary(hero, `Learn ${plural(n, 'card')}`, minutes(p.factMinutes(n)), null, () => void p.openFacts(id));
  if (off) hero.createDiv({ cls: 'csrs-quiet-line', text: 'This deck is off: Learn on Today leaves it out.' });
  if (!hero.childElementCount) hero.remove();
  const order = { due: 0, learning: 1, new: 2, later: 3, found: 4, aside: 5 };
  cards.sort((a, b) => order[a.s.is] - order[b.s.is] || (a.s.schedule!.due < b.s.schedule!.due ? -1 : a.s.schedule!.due > b.s.schedule!.due ? 1 : 0) || (a.c.path < b.c.path ? -1 : 1));
  many(v, group(el), cards, (g, { c, s }) => {
    const r = row(g, { title: oneLine(c.front), sub: noteOf(c.path), trail: s.is === 'later' ? inDays(v, s.schedule!.due) : { due: 'Due', learning: 'Learning', new: 'New', found: '', aside: '' }[s.is], tone: s.is === 'due' || s.is === 'learning' || s.is === 'new' ? s.is : undefined,
      end: 'none', key: `card ${c.id}`, on: () => void p.openNoteAt(c.path, c.line) });
    rowAction(r, 'Set aside: do not ask this', 'archive', () => void fc.setAside([c]));
  });
}

export function leftOutPage(v: SrsView, el: HTMLElement): void {
  const p = v.plugin, fc = p.facts!, all = fc.aside();
  v.head(el, { title: 'Left out', sub: 'Never asked. Your notes still have them.', back: 'Facts' });
  if (!all.length) { el.createDiv({ cls: 'csrs-empty', text: 'Nothing is left out.' }); return; }
  for (const [r, title, sub] of [...ASIDE].sort((a, b) => Number(b[0] === 'check') - Number(a[0] === 'check'))) {
    const xs = all.filter((x) => x.fact.aside!.reason === r);
    if (!xs.length) continue;
    const g = group(el, title, num(xs.length));
    many(v, g, xs, (list, { fact, card }) => {
      const w = row(list, { title: oneLine(card.front), sub: fact.aside!.note ?? oneLine(card.back).slice(0, 140), end: 'none', key: `card ${card.id}`, tooltip: 'Open the note', on: () => void p.openNoteAt(card.path, card.line) });
      rowAction(w, 'Ask again', 'rotate-ccw', () => void fc.askAgain([fact.id]));
    });
    if (sub) groupNote(g, `${sub}.`);
  }
}

export function lostPage(v: SrsView, el: HTMLElement): void {
  const p = v.plugin, fc = p.facts!, all = fc.lost();
  v.head(el, { title: 'Not in your notes any more', sub: 'Not asked. Put the line back and it goes on where it was.', back: 'Facts' });
  const g = group(el);
  many(v, g, all, (list, f) => {
    const n = fc.state().reviews[f.id]?.length ?? 0;
    const w = row(list, { title: oneLine(f.front), sub: `${plural(n, 'answer')}, was in ${noteOf(f.path)}`, end: 'none', key: `lost ${f.id}` });
    // Reworded too much to be sure of: you say which card it is now.
    const fresh = fc.found(), near = fresh.filter((c) => c.path === f.path), from = near.length ? near : fresh.filter((c) => noteOf(c.path) === noteOf(f.path));
    if (from.length) rowAction(w, 'It is another question now', 'link', (e) => { const m = new Menu(); for (const c of from.slice(0, 20)) m.addItem((i) => i.setTitle(`It is now: ${oneLine(c.front).slice(0, 80)}`).onClick(() => void fc.becomes(f.id, c))); m.showAtMouseEvent(e); });
  });
  if (!all.length) el.createDiv({ cls: 'csrs-empty', text: 'Every card you have answered is in a note.' });
}

// ---- the sheet ---------------------------------------------------------------------------------------------

export function factsSheet(v: SrsView, s: SheetParts): void {
  const p = v.plugin, fc = p.facts!, set = fc.settings, w = fc.todayWork(), by = decksBy(fc.cards().byId.values(), set), on = w.decks.filter((d) => !set.off.includes(d.id));
  s.top('What counts', set.off.length ? { label: 'Reset', act: () => void saveFacts(v, { off: [] }) } : null, { label: 'Done', act: () => v.closeSheet() });
  const from = group(s.body, 'Decks come from');
  for (const [k, t, sub] of [['folders', 'Folders', 'The top folder of the note'], ['tags', 'Tags', 'The first tag of the note']] as const)
    row(from, { title: t, sub, lead: radio(by === k), role: 'radio', checked: by === k, end: 'act', on: () => void saveFacts(v, { decks: k, off: [] }) });
  if (w.decks.length) {
    const g = group(s.body, 'Decks', on.length === w.decks.length ? 'All on' : `${on.length} of ${w.decks.length}`);
    for (const d of w.decks) {
      const ticked = !set.off.includes(d.id);
      row(g, { title: deckName(d.id, by), trail: num(d.cards), lead: tick(ticked), role: 'checkbox', checked: ticked, end: 'act', key: `count ${d.id}`,
        on: () => { if (ticked && on.length === 1) { p.notice('At least one deck has to count.'); return; } void saveFacts(v, { off: ticked ? [...set.off, d.id] : set.off.filter((x) => x !== d.id) }); } });
    }
  }
  const more = group(s.body);
  stepper(row(more, { title: 'New facts a day', end: 'none' }), 'New facts a day', set.newPerDay, 0, 5, (n) => void saveFacts(v, { newPerDay: n }));
  const foot = s.foot.createDiv({ cls: 'csrs-sheet-sum' });
  foot.createDiv({ cls: 'is-strong', text: `${plural(w.queue.length, 'card')} now, from ${num(on.reduce((n, d) => n + d.cards, 0))}.` });
}
