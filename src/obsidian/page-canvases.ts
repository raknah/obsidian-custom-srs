/** The Canvases page and what lies under it: a subject, Claude's work to check, the vault check. */
import type { SrsView } from './view.ts';
import { Menu } from 'obsidian';
import { counts, countsLine, group, groupNote, icon, keepGoing, meter, pressable, primary, row, rowAction, searchBox, secondary } from './parts.ts';
import { minutes, name } from './ui.ts';
import { summarise, unreadIn, type ReadNext } from '../core/overview.ts';
import type { ClaudeWork } from '../core/engine.ts';
import type { Lifecycle } from '../core/replay.ts';

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The page's title and the line under it: the plan or what is ticked, then the curricula and subjects it takes in. */
function scopeWords(v: SrsView): { title: string; sub: string } {
  const eng = v.plugin.engine!, plan = eng.activePlan(), sc = v.plugin.scope();
  const all = eng.subjectViews().filter((s) => s.total);
  const on = plan ? all.filter((s) => !plan.subjects.length || plan.subjects.includes(s.id)) : all.filter((s) => !sc.off.has(`s:${s.id}`));
  const tags = plan ? plan.tags : sc.tags;
  const known = eng.knownCurricula();
  const cur = plan?.earlier ? [] : known.filter((c) => c.now).map((c) => c.label);
  const subjects = on.length === all.length ? `all ${plural(all.length, 'subject')}` : on.length === 1 ? on[0].label : `${on.length} of ${plural(all.length, 'subject')}`;
  const out = [...sc.off].filter((x) => x.startsWith('g:')).length;
  const parts = [cur.join(', '), subjects, out ? `${plural(out, 'group')} left out` : '', tags.map((t) => `#${t}`).join(' ')].filter(Boolean);
  const sub = parts.join(', ');
  return { title: plan ? plan.name : on.length === all.length && !tags.length && !out ? 'All canvases' : 'Chosen canvases', sub: sub[0] ? sub[0].toUpperCase() + sub.slice(1) : '' };
}

const summaries = (v: SrsView) => {
  const eng = v.plugin.engine!;
  return summarise(eng.subjectViews(), (p) => v.plugin.inScope(p) && planHas(v, p), (p) => eng.itemOf(p) !== null);
};
const planHas = (v: SrsView, path: string) => { const eng = v.plugin.engine!, plan = eng.activePlan(); return !plan || eng.inPlan(path, plan); };

export function readNextRow(v: SrsView, list: HTMLElement, n: ReadNext): void {
  row(list, { title: `Read ${n.label}`, sub: `${n.left} left${n.kind === 'group' ? ` in ${v.plugin.engine!.subjectLabel(n.subject)}` : ''}`, lead: 'book-open', end: 'out', key: 'read next',
    on: () => void v.plugin.startSession(n.cids, n.label, 'learn') });
}

export function canvasesPage(v: SrsView, el: HTMLElement): void {
  const p = v.plugin, eng = p.engine!;
  if (!eng.browseCanvases().length) {
    v.head(el, { title: 'Canvases', sub: 'Choose the folders that hold them. Each folder becomes a subject.' });
    primary(el, 'Choose folders', '', null, () => p.openSettings('seen'));
    return;
  }
  const words = scopeWords(v), plan = eng.activePlan();
  v.head(el, { ...words, sheet: 'scope', browse: { tab: 'canvases' }, more: (m) => {
    v.undoItem(m);
    if (plan) m.addItem((i) => i.setTitle(`Edit ${plan.name}`).setIcon('calendar').onClick(() => { v.planDraft = structuredClone(plan); v.openSheet('plan'); }));
    m.addItem((i) => i.setTitle('New drill').setIcon('zap').onClick(() => v.openSheet('drill')));
    m.addItem((i) => i.setTitle('Canvas settings').setIcon('settings-2').onClick(() => p.openSettings('subjects')));
  } });

  const q = p.canvasQueue()!;
  const n = q.queue.length;
  const subjects = summaries(v);
  const next = subjects.find((s) => s.next)?.next ?? null;
  const hero = el.createDiv({ cls: 'csrs-hero' });
  counts(hero, q.counts);
  const quiet: string[] = [];
  if (!n) quiet.push(q.later.length ? `More at ${q.later[0].at.slice(11, 16)} today.` : nextDue(v));
  else if (q.later.length) quiet.push(`${q.later.length} more later today.`);
  if (q.carried && (n || q.carried > q.over)) quiet.push(`${n ? q.carried : q.carried - q.over} wait for tomorrow.`);
  const outside = eng.todayPlan().outside;
  if (outside) quiet.push(`${outside} due outside this plan.`);
  if (quiet.length) hero.createDiv({ cls: 'csrs-quiet-line', text: quiet.join(' ') });
  if (!p.running()) {
    if (n) primary(hero, 'Learn canvases', minutes(p.canvasMinutes(q.queue.map((x) => x.path))), null, () => p.startCanvases());
    else if (next) primary(hero, `Read ${next.label}`, `${next.left} left`, null, () => void p.startSession(next.cids, next.label, 'learn'));
    if (!n) keepGoing(hero, q.over, 'canvas', () => void p.keepGoing({ canvases: true }).then(() => p.startCanvases()));
  }

  // Reading: the plan's arithmetic, what to read next, and Claude's work to check.
  const total = subjects.reduce((k, s) => k + s.total, 0), read = subjects.reduce((k, s) => k + s.read, 0);
  const pr = eng.planProgress();
  const check = eng.claudeWork().length + eng.changedElsewhere().length;
  if (total > read || check) {
    const g = group(el, 'Reading');
    if (total > read) {
      const box = g.createDiv({ cls: 'csrs-r-box' });
      const line = box.createDiv({ cls: 'csrs-split' });
      const pace = pr?.daysLeft === null || !pr ? '' : !pr.daysLeft ? 'The finish date has passed' : `${plural(pr.daysLeft, 'day')} left, read ${pr.perDay} a day`;
      line.createSpan({ text: pace || `${total - read} to read` });
      line.createSpan({ cls: 'csrs-muted', text: `${read} of ${total}` });
      meter(box, total ? read / total : 0, `${read} of ${total} read`);
    }
    if (next && n) readNextRow(v, g, next);
    if (check) row(g, { title: 'Check', hint: 'Written or changed by Claude, or elsewhere', trail: String(check), lead: 'inbox', on: () => v.push('check') });
  }

  if (subjects.length) {
    const g = group(el, 'Subjects');
    for (const s of subjects) {
      const c = { new: 0, learning: 0, due: 0 };
      for (const x of q.queue) if (eng.subjectsOf(x.path).includes(s.id)) c[x.bucket]++;
      const left = s.total - s.read;
      const r = row(g, { title: s.label, trail: countsLine(c) || (left ? `${left} to read` : 'All read'), key: `subject ${s.id}`, on: () => v.push('subject', s.id),
        lead: (l) => { p.paintSubject(l.createSpan({ cls: 'csrs-dot' }), s.id); } });
      const text = r.querySelector<HTMLElement>('.csrs-r-text')!, m = text.createDiv({ cls: 'csrs-r-meter' });
      text.addClass('has-meter');
      p.paintSubject(meter(m, s.total ? s.read / s.total : 0, `${s.read} of ${s.total} read`), s.id);
      m.createSpan({ text: `${s.read} of ${s.total}` });
    }
  }

  const tools = group(el);
  const d = p.currentDrill();
  if (d && !p.session?.drill) {
    const r = row(tools, { title: 'Continue drill', sub: d.label, trail: `${d.cids.length} left`, lead: 'zap', end: 'out', on: () => void p.startDrill(d.cids, d.label, d.query).catch((e: Error) => console.error(e)) });
    rowAction(r, 'Discard this drill', 'x', () => p.discardDrill());
  } else row(tools, { title: 'New drill', lead: 'zap', on: () => v.openSheet('drill') });
  const asked = p.languages?.check();
  const found = eng.vaultCheck(p.scope().tags).findings.length + (asked ? asked.questions.length + (asked.unreadable.length ? 1 : 0) + (asked.copies.length ? 1 : 0) : 0);
  if (found) row(tools, { title: 'Vault check', sub: `${plural(found, 'thing')} to look at`, lead: 'triangle-alert', on: () => v.push('vault') });
}

function nextDue(v: SrsView): string {
  const fc = v.plugin.engine!.forecast(30, (x) => v.plugin.inScope(x));
  const i = fc.findIndex((d, k) => k > 0 && d.count > 0);
  return i < 0 ? 'Nothing is due in the next 30 days.' : `Next: ${plural(fc[i].count, 'canvas', 'canvases')} ${i === 1 ? 'tomorrow' : `in ${i} days`}.`;
}

// ---- a subject ---------------------------------------------------------------------------------------

export function subjectPage(v: SrsView, el: HTMLElement, id: string): void {
  const p = v.plugin, eng = p.engine!;
  const view = eng.subjectViews().find((x) => x.id === id);
  const s = summaries(v).find((x) => x.id === id);
  v.head(el, { title: view?.label ?? eng.subjectLabel(id), back: 'Canvases', browse: { tab: 'canvases', query: `subject:${id}` } });
  if (!view || !s) { el.createDiv({ cls: 'csrs-empty', text: 'None of its canvases count now. Browse shows them all.' }); return; }
  const include = (path: string) => p.inScope(path) && planHas(v, path);
  const nums = el.createDiv({ cls: 'csrs-nums' });
  for (const [n, label, tip] of [[s.inReview, 'in review', 'Signed off: cards in Learn'], [s.total, 'selected', 'Counted now: see What counts'], [s.all, 'in total', 'Every canvas of this subject']] as const) {
    const c = nums.createDiv({ attr: { title: tip } });
    c.createDiv({ cls: 'csrs-nums-n', text: String(n) });
    c.createDiv({ cls: 'csrs-nums-l', text: label });
  }
  const mine = (path: string) => eng.subjectsOf(path).includes(id);
  const q = p.canvasQueue(mine)!;
  if (!p.running()) {
    const read = () => void p.startSession(s.unread, s.label, 'learn');
    if (q.queue.length) {
      primary(el, `Learn ${countsLine(q.counts)}`, minutes(p.canvasMinutes(q.queue.map((x) => x.path))), null, () => p.startCanvases(s.label, mine));
      if (s.unread.length) secondary(el.createDiv({ cls: 'csrs-pair' }), `Read all ${s.unread.length} unread`, 'book-open', read);
    } else if (s.unread.length) primary(el, `Read ${plural(s.unread.length, 'canvas', 'canvases')}`, '', 'book-open', read);
  }

  const bucket = new Map(q.queue.map((x) => [x.path, x.bucket]));
  const bar = el.createDiv({ cls: 'csrs-find-row' });
  const list = el.createDiv({ cls: 'csrs-page-part' });
  const draw = () => {
    list.empty();
    const find = v.query.trim().toLowerCase();
    const hit = (n: string) => !find || n.toLowerCase().includes(find);
    const open = (st: string) => !v.hideRead || st === 'draft' || st === 'changed' || st === 'missing';
    const g = group(list);
    for (const gr of view.groups) {
      const members = gr.members.filter((m) => !m.path || include(m.path));
      const shown = members.filter((m) => (hit(m.name) || hit(gr.parent)) && open(m.state));
      if (!shown.length) continue;
      const unread = unreadIn(gr, include), key = `${id}/${gr.parent}`;
      const isOpen = !!find || v.openGroups.has(key);
      const r = g.createDiv({ cls: 'csrs-r' });
      const h = r.createDiv({ cls: 'csrs-r-main is-pressable' });
      icon(h.createSpan({ cls: `csrs-fold-chev${isOpen ? ' is-open' : ''}` }), 'chevron-right');
      h.createDiv({ cls: 'csrs-r-text' }).createDiv({ cls: 'csrs-r-title', text: gr.parent });
      const missing = members.filter((m) => m.state === 'missing').length;
      h.createSpan({ cls: 'csrs-r-trail', text: unread.length ? `${members.length - unread.length - missing} of ${members.length} read` : missing ? `${missing} missing` : 'All read' });
      pressable(h, `group ${key}`, () => { if (isOpen) v.openGroups.delete(key); else v.openGroups.add(key); draw(); });
      h.setAttr('aria-expanded', String(isOpen));
      if (unread.length) rowAction(r, `Read ${gr.parent}`, 'book-open', () => void p.startSession(unread, gr.parent, 'learn'));
      // A plan has no groups to leave out: it takes in whole subjects.
      if (!eng.activePlan()) rowAction(r, `More for ${gr.parent}`, 'more-horizontal', (e) => {
        const menu = new Menu();
        menu.addItem((i) => i.setTitle('Leave this group out').setIcon('eye-off').onClick(() => {
          void p.setScope({ off: [...p.scope().off, `g:${gr.parent}`] });
          p.notice(`${gr.parent} left out. What counts brings it back.`);
        }));
        menu.showAtMouseEvent(e);
      });
      if (isOpen) for (const m of shown) canvasRow(v, g, m, bucket);
    }
    const loose = view.loose.filter((m) => include(m.path) && hit(name(m.path)) && open(m.state));
    if (!g.childElementCount) g.parentElement!.remove();
    if (loose.length) { const l = group(list, view.groups.length ? 'In no group' : ''); for (const m of loose) canvasRow(v, l, { name: name(m.path), path: m.path, state: m.state }, bucket); }
    if (!list.childElementCount) list.createDiv({ cls: 'csrs-empty', text: find ? 'Nothing matches.' : 'All read.' });
  };
  searchBox(bar, 'Find a canvas', v.query, (x) => { v.query = x; draw(); });
  const only = bar.createEl('button', { cls: `csrs-chip${v.hideRead ? ' is-active' : ''}`, text: 'Unread', attr: { 'aria-pressed': String(v.hideRead), 'data-k': 'unread only' } });
  only.onclick = () => { v.hideRead = !v.hideRead; v.render(); };
  draw();
}

/** A canvas: opens in the main window; its other actions are in one menu. */
function canvasRow(v: SrsView, list: HTMLElement, m: { name: string; path: string | null; state: Lifecycle | 'missing' }, bucket: Map<string, 'new' | 'learning' | 'due'>): void {
  const p = v.plugin, eng = p.engine!, path = m.path;
  if (!path) { row(list, { title: m.name, trail: 'Missing', end: 'none' }).addClass('is-child'); return; }
  const it = eng.itemOf(path);
  const card = bucket.get(path);
  const word = m.state === 'draft' ? 'Unread' : m.state === 'changed' ? 'Changed' : card === 'new' ? 'New' : card === 'learning' ? 'Learning' : card === 'due' ? 'Due' : it?.reviews ? shortDue(it.due, eng.today()) : 'Read';
  const r = row(list, { title: m.name, trail: word, tone: m.state === 'draft' || m.state === 'changed' ? undefined : card, end: 'act', key: path, tooltip: path, on: () => v.openPath(path) });
  r.addClass('is-child');
  const flag = eng.flagOf(path);
  if (flag) { const main = r.querySelector('.csrs-r-main')!; main.insertBefore(createSpan({ cls: `csrs-flag-dot csrs-flag-${flag}`, attr: { 'aria-label': `Flag: ${p.flagName(flag)}` } }), main.querySelector('.csrs-r-trail')); }
  rowAction(r, `More for ${m.name}`, 'more-horizontal', (e) => {
    const c = eng.canvasOf(path), cid = c?.cid;
    const menu = new Menu();
    menu.addItem((i) => i.setTitle('Open').setIcon('arrow-up-right').onClick(() => v.openPath(path)));
    if (cid && (m.state === 'draft' || m.state === 'changed')) menu.addItem((i) => i.setTitle('Read').setIcon('book-open').onClick(() => void p.startSession([cid], m.name, 'learn')));
    if (m.state === 'draft' || m.state === 'changed') menu.addItem((i) => i.setTitle('Sign off').setIcon('check').onClick(() => p.markReviewed(path)));
    if (cid && c?.signoff) menu.addItem((i) => i.setTitle(card ? 'Learn it now' : 'Learn it early').setIcon('play').onClick(() => void p.startSession([cid], m.name)));
    if (cid) menu.addItem((i) => i.setTitle('Flag').setIcon('flag').onClick(() => p.flagMenu(e, flag, (f) => p.run(async () => { await eng.setFlag([path], f); }))));
    menu.showAtMouseEvent(e);
  });
}

function shortDue(due: string, today: string): string {
  const d = Math.round((Date.parse(due) - Date.parse(today)) / 86_400_000);
  return d <= 0 ? 'Due' : d < 60 ? `in ${d} d` : `in ${Math.round(d / 30)} mo`;
}

// ---- Check: Claude's work, and edits made elsewhere ------------------------------------------------------

export function checkPage(v: SrsView, el: HTMLElement): void {
  const p = v.plugin, eng = p.engine!;
  const items = eng.claudeWork(), elsewhere = eng.changedElsewhere();
  v.head(el, { title: 'Check', sub: items.length ? 'Claude wrote or changed these. They stay here until you sign them off.' : undefined, back: 'Canvases' });
  if (!items.length && !elsewhere.length) { el.createDiv({ cls: 'csrs-empty', text: 'Nothing to check. A canvas Claude writes or changes appears here.' }); return; }
  if (items.length && !p.running()) primary(el, items.length === 1 ? 'Read it' : `Read all ${items.length}`, '', 'book-open', () => void p.startSession(items.map((x) => x.cid), 'Claude’s work', 'learn'));
  const kinds: [ClaudeWork['kind'], string, string][] = [
    ['changed', 'Changed since you signed off', 'What changed is shown first.'],
    ['new', 'New', ''],
    ['held', 'Changed outside Obsidian', 'Nothing says who wrote these, so they wait for you.'],
  ];
  for (const [kind, title, note] of kinds) {
    const rows = items.filter((x) => x.kind === kind);
    if (!rows.length) continue;
    const g = group(el, title);
    for (const x of rows) {
      const meta = [x.nodes ? cardCounts(x.nodes) : x.subject ? eng.subjectLabel(x.subject) : '', when(x.at, eng.today())].filter(Boolean).join(', ');
      const r = row(g, { title: name(x.path), sub: meta, end: 'act', key: x.path, tooltip: x.path, on: () => void p.startSession([x.cid], name(x.path), 'learn') });
      rowAction(r, `Sign off ${name(x.path)}`, 'check', () => p.markReviewed(x.path)).addClass('is-boxed');
    }
    if (note) groupNote(g, note);
  }
  if (elsewhere.length) {
    const g = group(el, 'Changed elsewhere');
    for (const x of elsewhere) {
      const r = row(g, { title: name(x.path), sub: when(x.at, eng.today()), end: 'act', key: x.event, tooltip: x.path, on: () => v.openPath(x.path) });
      rowAction(r, `Seen: ${name(x.path)}`, 'check', () => p.run(() => eng.dismiss([x.event]))).addClass('is-boxed');
    }
    groupNote(g, 'Your own edits from another device. The tick only takes them off this list.');
  }
}

export function vaultPage(v: SrsView, el: HTMLElement): void {
  const p = v.plugin, eng = p.engine!;
  const findings = eng.vaultCheck(p.scope().tags).findings;
  v.head(el, { title: 'Vault check', sub: 'Nothing here stops you learning.', back: 'Canvases' });
  const asked = wordChecks(v, el);
  if (!findings.length) { if (!asked) el.createDiv({ cls: 'csrs-empty', text: 'Nothing to look at.' }); return; }
  findings.forEach((f, k) => {
    const g = group(el);
    g.createDiv({ cls: 'csrs-r-box', text: f.message });
    const key = `finding ${k} ${f.kind}`, few = f.paths.length <= 4, open = few || v.openGroups.has(key);
    if (!few) row(g, { title: open ? 'Hide them' : `Show all ${f.paths.length}`, end: 'act', key, on: () => { if (open) v.openGroups.delete(key); else v.openGroups.add(key); v.render(); } });
    if (open) for (const path of f.paths) {
      const gone = f.kind === 'history-missing';
      const r = row(g, { title: name(path), sub: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '', ...(gone ? {} : { end: 'out' as const, on: () => v.openPath(path) }), key: `${key} ${path}` });
      if (gone && f.cid) rowAction(r, `${name(path)} is meant to be gone: take it off this list`, 'check', () => p.run(() => eng.letGo(f.cid!), 'Off the list')).addClass('is-boxed');
      if (f.kind === 'move-ambiguous' && f.cid) rowAction(r, `Same canvas: move the history to ${name(path)}`, 'link', () => p.run(() => eng.adopt(f.cid!, path), 'History moved')).addClass('is-boxed');
    }
    if (f.kind === 'history-missing') groupNote(g, 'Deleted or merged on purpose? Press the tick. Its history stays in the log. If the file comes back it is hidden; right-click it to show it.');
    if (f.kind === 'move-ambiguous') groupNote(g, 'It was moved and edited at once, or copied. Press the link if it is the same canvas: its sign-off and reviews move there.');
  });
}

/** Word notes only you can match with their history. Returns how many things it showed. */
function wordChecks(v: SrsView, el: HTMLElement): number {
  const p = v.plugin, lc = p.languages;
  if (!lc) return 0;
  const { questions, unreadable, copies } = lc.check();
  const folder = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
  for (const q of questions) {
    const g = group(el), was = Object.values(q.was).map((w) => w[0]).join(', ');
    if (q.kind === 'replaced') {
      const at = q.paths[0], c = lc.conceptAt(at), now = c ? Object.values(c.concept.headwords).map((w) => w[0]).join(', ') : '';
      g.createDiv({ cls: 'csrs-r-box', text: `This note was ${was} and now says ${now}. Is it the same word, corrected?` });
      row(g, { title: name(at), sub: folder(at), end: 'out', on: () => v.openPath(at), key: `word ${q.id}` });
      const b = g.createDiv({ cls: 'csrs-r-box' }).createDiv({ cls: 'csrs-pair' });
      secondary(b, 'Same word', null, () => p.run(() => lc.answer(q, at), 'History kept'));
      secondary(b, 'Different word', null, () => p.run(() => lc.answer(q, null), 'It starts as a new word'));
      groupNote(g, `It stays out of Learn until you say. If it is a different word, the history of ${was} is kept and comes back with that word.`);
    } else {
      g.createDiv({ cls: 'csrs-r-box', text: `The note of ${was} is gone. Is it one of these now?` });
      for (const path of q.paths) {
        const r = row(g, { title: name(path), sub: folder(path), end: 'out', on: () => v.openPath(path), key: `word ${q.id} ${path}` });
        rowAction(r, `Same word: move the history to ${name(path)}`, 'link', () => p.run(() => lc.answer(q, path), 'History moved')).addClass('is-boxed');
      }
      secondary(g.createDiv({ cls: 'csrs-r-box' }).createDiv({ cls: 'csrs-pair' }), 'None of these', null, () => p.run(() => lc.answer(q, null)));
      groupNote(g, 'It was moved and edited at once. Press the link if it is the same word: its reviews move there.');
    }
  }
  if (unreadable.length) {
    const g = group(el);
    g.createDiv({ cls: 'csrs-r-box', text: `${plural(unreadable.length, 'studied word note')} no longer ${unreadable.length === 1 ? 'reads as one' : 'read as such'}. Check the properties at the top. The history is kept.` });
    for (const path of unreadable) row(g, { title: name(path), sub: folder(path), end: 'out', on: () => v.openPath(path), key: `unread ${path}` });
  }
  if (copies.length) {
    const g = group(el);
    g.createDiv({ cls: 'csrs-r-box', text: `${plural(copies.length, 'word note')} ${copies.length === 1 ? 'is' : 'are'} there twice: iCloud keeps both when one note was changed on two devices at once.` });
    for (const path of copies) row(g, { title: name(path), sub: folder(path), end: 'out', on: () => v.openPath(path), key: `copy ${path}` });
    groupNote(g, 'The one without a number is used. Take over what you want from the copy, then delete it.');
  }
  return questions.length + unreadable.length + copies.length;
}

/** "today 14:02", "yesterday 09:10", "3 Dec": when it was written. */
function when(at: string, today: string): string {
  if (!at) return '';
  const day = at.slice(0, 10), time = at.slice(11, 16);
  const y = new Date(`${today}T00:00:00Z`); y.setUTCDate(y.getUTCDate() - 1);
  if (day === today) return `today ${time}`;
  if (day === y.toISOString().slice(0, 10)) return `yesterday ${time}`;
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
}
/** "2 cards added, 1 edited": what a change did. */
function cardCounts(n: { added: number; removed: number; edited: number }): string {
  const parts = [n.added && `${n.added} added`, n.edited && `${n.edited} edited`, n.removed && `${n.removed} removed`].filter(Boolean);
  return parts.length ? `Cards: ${parts.join(', ')}` : 'Layout only';
}
