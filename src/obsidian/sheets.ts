/**
 * The panel's sheets: What counts, a plan (that sheet remembered), a drill, the language, a word set.
 * A tick acts at once and the page behind follows; only a new plan, a set and a drill wait for their button.
 */
import type { SrsView } from './view.ts';
import { chip, group, groupNote, icon, primary, radio, row, rowAction, searchBox, stepper, tick } from './parts.ts';
import { plural } from './page-canvases.ts';
import { resume, saveVocab, setNow, shownLanguage } from './page-languages.ts';
import { pickDrill, PRESETS, type Order } from './drill-modal.ts';
import { canvasSearchRows } from './browser.ts';
import { startingPoints } from '../core/course.ts';
import { makesNow } from '../core/language.ts';
import { asideOf, inWordSet, wordSetsOf } from '../core/vocab.ts';
import type { StudyPlan } from '../core/plans.ts';

export interface SheetParts {
  top: (title: string, left: { label: string; act: () => void } | null, done: { label: string; act: () => void }) => void;
  body: HTMLElement; foot: HTMLElement;
}
export type PlanDraft = Omit<StudyPlan, 'id'> & { id?: string };
export interface DrillDraft { query: string; limit: number; order: Order }

// ---- What counts ------------------------------------------------------------------------------------------

export function scopeSheet(v: SrsView, s: SheetParts): void {
  const p = v.plugin, eng = p.engine!, plan = eng.activePlan(), sc = p.scope();
  const subjects = eng.subjectViews().filter((x) => x.total);
  const isOn = (id: string) => (plan ? !plan.subjects.length || plan.subjects.includes(id) : !sc.off.has(`s:${id}`));
  const tags = plan ? plan.tags : sc.tags;
  const narrowed = plan ? plan.subjects.length > 0 || plan.tags.length > 0 : sc.off.size > 0 || sc.tags.length > 0;
  const setSubjects = (on: string[]) => {
    const all = on.length === subjects.length;
    if (plan) p.run(() => eng.savePlan({ ...plan, subjects: all ? [] : on }));
    else void p.setScope({ off: [...[...sc.off].filter((x) => !x.startsWith('s:')), ...subjects.filter((x) => !on.includes(x.id)).map((x) => `s:${x.id}`)] });
  };
  s.top('What counts', narrowed ? { label: 'Reset', act: () => { if (plan) p.run(() => eng.savePlan({ ...plan, subjects: [], tags: [] })); else void p.setScope({ off: [], tags: [] }); } } : null,
    { label: 'Done', act: () => v.closeSheet() });

  const g = group(s.body, 'Plan');
  row(g, { title: 'No plan', sub: 'What is ticked below', lead: radio(!plan), role: 'radio', checked: !plan, end: 'act', key: 'plan none', on: () => { if (plan) p.choosePlan(null); } });
  for (const x of eng.plans()) {
    const on = x.id === plan?.id;
    const r = row(g, { title: x.name, sub: x.deadline ? `Until ${longDay(x.deadline)}` : `${x.minutes} minutes a day`, lead: radio(on), role: 'radio', checked: on, end: 'act', key: `plan ${x.id}`, on: () => { if (!on) p.choosePlan(x.id); } });
    rowAction(r, `Edit ${x.name}`, 'pencil', () => { v.planDraft = structuredClone(x); v.openSheet('plan'); });
  }
  row(g, { title: 'New plan', lead: 'plus', end: 'act', on: () => { v.planDraft = draftFrom(v, subjects.filter((x) => isOn(x.id)).map((x) => x.id), subjects.length, tags); v.openSheet('plan'); } });
  groupNote(g, 'A plan remembers everything you choose here, with a finish date and minutes a day.');

  const known = eng.knownCurricula();
  if (known.length) {
    const now = new Set(plan?.earlier ? known.map((c) => c.id) : eng.studyingNow()), none = !!plan?.earlier || eng.countsUnlabelled();
    const box = group(s.body, 'Curricula').createDiv({ cls: 'csrs-r-box csrs-chips' });
    for (const c of known) chip(box, c.label, now.has(c.id), () => p.setStudying(known.filter((k) => (k.id === c.id ? !now.has(k.id) : now.has(k.id))).map((k) => k.id), none));
    chip(box, 'No curriculum', none, () => p.setStudying([...now], !none));
    if (!now.size && !none) box.createDiv({ cls: 'csrs-r-sub', text: 'Nothing ticked, so no canvas counts.' });
  }

  if (subjects.length) {
    const on = subjects.filter((x) => isOn(x.id)).map((x) => x.id);
    const list = group(s.body, 'Subjects', on.length === subjects.length ? 'All on' : `${on.length} of ${subjects.length}`);
    for (const x of subjects) {
      const ticked = on.includes(x.id);
      row(list, { title: x.label, trail: String(x.total), lead: tick(ticked), role: 'checkbox', checked: ticked, end: 'act', key: `count ${x.id}`,
        on: () => { if (ticked && on.length === 1) { p.notice('At least one subject has to count.'); return; } setSubjects(ticked ? on.filter((y) => y !== x.id) : [...on, x.id]); } });
    }
    for (const g of [...sc.off].filter((x) => x.startsWith('g:')))
      row(list, { title: g.slice(2), sub: 'Group left out', trail: 'Count again', lead: 'rotate-ccw', end: 'act', key: `again ${g}`, on: () => void p.setScope({ off: [...sc.off].filter((x) => x !== g) }) });
  }
  const t = group(s.body);
  row(t, { title: 'Only with a tag', trail: tags.length ? tags.map((x) => `#${x}`).join(' ') : 'Any', lead: 'tag', on: () => v.openSheet('tag') });

  const q = p.canvasQueue()!, n = eng.countingPaths().filter((x) => p.inScope(x)).length;
  const foot = s.foot.createDiv({ cls: 'csrs-sheet-sum' });
  foot.createDiv({ cls: 'is-strong', text: `${plural(q.queue.length, 'card')} now, from ${plural(n, 'canvas', 'canvases')}.` });
  foot.createDiv({ cls: 'csrs-muted', text: 'Browse and Check always show every canvas.' });
}

const longDay = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });

function draftFrom(v: SrsView, on: string[], all: number, tags: string[]): PlanDraft {
  const eng = v.plugin.engine!;
  const cur = eng.knownCurricula().length ? { curricula: eng.studyingNow(), noCurriculum: eng.countsUnlabelled() } : {};
  return { name: '', subjects: on.length === all ? [] : on, tags: [...tags], deadline: null, minutes: eng.settings.daily.capMinutes, examCap: false, ...cur };
}

export function tagSheet(v: SrsView, s: SheetParts): void {
  const p = v.plugin, eng = p.engine!, plan = eng.activePlan(), tags = plan ? plan.tags : p.scope().tags;
  const set = (next: string[]) => { if (plan) p.run(() => eng.savePlan({ ...plan, tags: next })); else void p.setScope({ tags: next }); };
  s.top('Only with a tag', tags.length ? { label: 'Clear', act: () => set([]) } : null, { label: 'Done', act: () => v.closeSheet() });
  const n = new Map<string, number>();
  for (const x of eng.browseCanvases()) if (!x.hidden) for (const t of x.tags) n.set(t, (n.get(t) ?? 0) + 1);
  for (const t of tags) if (!n.has(t)) n.set(t, 0);
  const all = [...n].sort((a, b) => Number(tags.includes(b[0])) - Number(tags.includes(a[0])) || b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  if (!all.length) { s.body.createDiv({ cls: 'csrs-empty', text: 'No canvas carries a tag yet.' }); return; }
  if (tags.length > 1) s.body.createDiv({ cls: 'csrs-quiet-line', text: 'A canvas needs all of the ticked tags.' });
  const g = group(s.body);
  for (const [t, k] of all) { const on = tags.includes(t); row(g, { title: `#${t}`, trail: String(k), lead: tick(on), role: 'checkbox', checked: on, end: 'act', key: `tag ${t}`, on: () => set(on ? tags.filter((x) => x !== t) : [...tags, t]) }); }
}

// ---- a plan: the sheet remembered ----------------------------------------------------------------------------

/** A labelled field in a row. */
function field(list: HTMLElement, label: string, type: 'text' | 'date', value: string, set: (v: string) => void, placeholder = ''): HTMLInputElement {
  const r = list.createDiv({ cls: 'csrs-r' }).createEl('label', { cls: 'csrs-r-main csrs-field' });
  r.createSpan({ cls: 'csrs-r-title', text: label });
  const i = r.createEl('input', { type, placeholder, attr: { 'data-k': `field ${label}` } });
  i.value = value;
  i.oninput = () => set(i.value);
  return i;
}

export function planSheet(v: SrsView, s: SheetParts): void {
  const p = v.plugin, eng = p.engine!, d = v.planDraft;
  if (!d) { v.closeSheet(); return; }
  const problem = () => (!d.name.trim() ? 'Give it a name.' : !(d.minutes > 0) ? 'Minutes a day must be above 0.' : '');
  s.top(d.id ? 'Edit plan' : 'New plan', { label: 'Cancel', act: () => { v.planDraft = null; v.closeSheet(); } }, { label: d.id ? 'Save' : 'Create', act: () => {
    if (problem()) { say.setText(problem()); return; }
    v.planDraft = null;
    // Saving another plan than the active one must not switch to it; a new one is made to be used.
    const use = !d.id || eng.activePlan()?.id === d.id;
    v.closeSheet();
    p.run(() => eng.savePlan({ ...d, name: d.name.trim() }, use));
  } });
  const g = group(s.body);
  const name = field(g, 'Name', 'text', d.name, (x) => { d.name = x; say.setText(''); }, 'Finals');
  field(g, 'Finish by', 'date', d.deadline ?? '', (x) => { d.deadline = x || null; showExam(); });
  // Shown and hidden in place: drawing the sheet again takes the keyboard from a date that is being typed.
  const exam = row(g, { title: 'This is an exam date', sub: 'Gaps stay short enough to see each canvas again before it', lead: tick(!!d.examCap), role: 'checkbox', checked: !!d.examCap, end: 'act', on: () => { d.examCap = !d.examCap; v.render(); } });
  const showExam = (): void => { if (d.deadline) exam.show(); else exam.hide(); };
  showExam();
  const m = row(g, { title: 'Minutes a day', sub: 'Due canvases beyond this wait for tomorrow', end: 'none' });
  stepper(m, 'Minutes a day', d.minutes, 5, 5, (n) => { d.minutes = n; v.render(); });

  const cur = d.earlier ? 'every curriculum' : d.curricula ? [...d.curricula.map((c) => eng.curriculumLabel(c)), ...(d.noCurriculum !== false ? ['canvases with none'] : [])].join(', ') : '';
  const what = [d.subjects.length ? d.subjects.map((x) => eng.subjectLabel(x)).join(', ') : 'All subjects', cur, d.tags.map((x) => `#${x}`).join(' ')].filter(Boolean).join('. ');
  const w = group(s.body, 'What it takes in');
  w.createDiv({ cls: 'csrs-r-box', text: what });
  groupNote(w, d.id && eng.activePlan()?.id !== d.id ? 'Choose the plan, then change these in What counts.' : 'Change these in What counts, where they are ticked.');
  if (d.id) { const id = d.id; row(group(s.body), { title: 'Delete plan', sub: 'Your canvases and history stay', lead: 'trash-2', end: 'act', on: () => { v.planDraft = null; v.closeSheet(); p.run(() => eng.deletePlan(id), `Deleted ${d.name}`); } }); }
  const say = s.foot.createDiv({ cls: 'csrs-sheet-sum', text: `${plural(eng.countInPlan({ ...d, id: d.id ?? 'draft' }), 'canvas', 'canvases')} in this plan.` });
  if (!d.name && !d.id) window.setTimeout(() => { if (name.isConnected && name.ownerDocument.activeElement?.closest('.csrs-sheet')) name.focus(); }, 0);
}

// ---- a drill ------------------------------------------------------------------------------------------------

export function drillSheet(v: SrsView, s: SheetParts): void {
  const p = v.plugin, d = v.drillDraft;
  s.top('New drill', null, { label: 'Cancel', act: () => v.closeSheet() });
  s.body.createDiv({ cls: 'csrs-quiet-line', text: 'A temporary deck. Go through it once and it’s gone.' });
  const rows = canvasSearchRows(p.engine!); // once: every count below is a search over the same rows
  const pick = (query: string, limit = d.limit) => pickDrill(p, { query, paths: null, order: d.order, limit }, rows);
  const g = group(s.body, 'Which canvases');
  const some = PRESETS.map((x) => ({ ...x, n: pick(x.q).matched })).filter((x) => x.n); // nothing in it, nothing to choose
  // A preset that is empty today is never what you meant: start on the first that has something.
  if (some.length && PRESETS.some((x) => x.q === d.query.trim()) && !some.some((x) => x.q === d.query.trim())) d.query = some[0].q;
  const known = PRESETS.some((x) => x.q === d.query.trim());
  if (!some.length) g.createDiv({ cls: 'csrs-r-box', text: 'No canvas is signed off yet. Read one first.' });
  for (const x of some) {
    const on = d.query.trim() === x.q;
    row(g, { title: x.label, trail: String(x.n), lead: radio(on), role: 'radio', checked: on, end: 'act', key: `preset ${x.q}`, on: () => { d.query = x.q; v.render(); } });
  }
  const own = g.createDiv({ cls: 'csrs-r-box' });
  const box = searchBox(own, 'Or search: tag:renal, flag:red, a name', known ? '' : d.query, (x) => { d.query = x; sum(); });
  box.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); start(); } };
  const o = group(s.body);
  stepper(row(o, { title: 'At most', end: 'none' }), 'At most', d.limit, 1, 5, (n) => { d.limit = n; v.render(); });
  const orders: [Order, string][] = [['random', 'Shuffled'], ['lapses', 'Most missed first'], ['listed', 'By name']];
  row(o, { title: 'Order', trail: orders.find(([k]) => k === d.order)![1], end: 'act', on: () => { d.order = orders[(orders.findIndex(([k]) => k === d.order) + 1) % orders.length][0]; v.render(); } });

  const start = () => {
    const f = pick(d.query);
    if (!f.cids.length) return;
    const q = d.query.trim(), preset = PRESETS.find((x) => x.q === q);
    v.closeSheet(true);
    void p.startDrill(f.cids, preset?.label ?? q, q).catch((e: Error) => console.error(e));
  };
  const go = primary(s.foot, 'Start drill', '', null, start);
  const note = s.foot.createDiv({ cls: 'csrs-quiet-line' });
  const sum = () => {
    const f = pick(d.query);
    go.disabled = !f.cids.length;
    go.empty(); go.createSpan({ text: 'Start drill' });
    if (f.cids.length) go.createSpan({ cls: 'csrs-primary-detail', text: plural(f.cids.length, 'canvas', 'canvases') });
    note.setText(!f.matched ? (f.unread ? `Nothing signed off matches; ${plural(f.unread, 'match', 'matches')} still to read.` : 'Nothing matches.') : 'Due cards count as reviews. The rest is practice and moves no dates.');
  };
  sum();
}

// ---- languages ------------------------------------------------------------------------------------------------

export function languageSheet(v: SrsView, s: SheetParts): void {
  const p = v.plugin, shown = shownLanguage(v), w = p.wordsNow();
  s.top('Language', null, { label: 'Done', act: () => v.closeSheet() });
  const g = group(s.body);
  for (const l of p.vocabSettings().languages.filter((x) => x.code)) {
    const on = l.code === shown?.code, x = w?.perLanguage[l.code];
    const n = x ? x.new + x.learning + x.due + (w.next[l.code]?.length ?? 0) + (w.meet[l.code]?.length ?? 0) + makesNow(w, l.code) : 0;
    const side = asideOf(p.vocabSettings(), l.code) ? 'On the side, ' : '', much = n ? `${plural(n, 'card')} now` : side ? 'nothing due' : 'Nothing waiting';
    const r = row(g, { title: l.name || l.code, sub: l.now ? `${side}${much}` : 'Paused: every word keeps its schedule', lead: radio(on), role: 'radio', checked: on, end: 'act', key: `lang ${l.code}`,
      on: () => { if (!l.now) { resume(v, l.code); return; } p.data.panel = { ...p.data.panel, lang: l.code }; void p.saveSettings(); v.closeSheet(); } });
    rowAction(r, `${l.now ? 'Pause' : 'Resume'} ${l.name}`, l.now ? 'pause' : 'play', () => setNow(v, l.code, !l.now));
  }
  const { base, study } = p.vocabSettings();
  if (base.code) {
    const x = w?.perLanguage[base.code], n = x ? x.new + x.learning + x.due + (w.next[base.code]?.length ?? 0) : 0, on = study.on && shown?.code === base.code;
    const r = row(g, { title: base.name, sub: study.on ? (n ? plural(n, 'card') + ' now' : 'Nothing waiting') : 'Off. More words in it, each used in a sentence of your own', lead: radio(on), role: 'radio', checked: on, end: 'act', key: `lang ${base.code}`,
      on: () => { if (!study.on) { resume(v, base.code); v.closeSheet(); return; } p.data.panel = { ...p.data.panel, lang: base.code }; void p.saveSettings(); v.closeSheet(); } });
    if (study.on) rowAction(r, `Pause ${base.name}`, 'pause', () => setNow(v, base.code, false));
  }
  const m = group(s.body);
  row(m, { title: 'Add a language', hint: 'Your words and pictures carry over', lead: 'plus', end: 'out', on: () => p.openSettings('languages') });
}

/** Where you begin in the course: one sentence of every stretch, to judge by. What you have met keeps its schedule wherever you begin. */
export function beginSheet(v: SrsView, s: SheetParts): void {
  const p = v.plugin, lc = p.languages!, l = shownLanguage(v), course = l && lc.courseOf(l.code);
  if (!l || !course) { v.closeSheet(); return; }
  s.top('Where you begin', null, { label: 'Done', act: () => v.closeSheet() });
  s.body.createDiv({ cls: 'csrs-g-note', text: `Choose the first sentence you could not say at once in ${l.name}. What stands before it is never offered; you can change this at any time.` });
  const points = startingPoints(course), now = lc.passed(l.code), settings = p.vocabSettings(), g = group(s.body);
  const here = Math.max(0, points.filter((x) => x.at <= now).length - 1);
  points.forEach(({ item, at }, i) => row(g, { title: item.english, sub: item.text, trail: i ? (at + 1).toLocaleString('en') : 'Beginning', lead: radio(i === here), role: 'radio', checked: i === here, end: 'act', key: `begin ${at}`,
    on: () => { v.closeSheet(); void saveVocab(v, { languages: settings.languages.map((x) => (x.code === l.code ? { ...x, begin: at ? { id: item.id, at } : undefined } : x)) }); } }));
}

export function setSheet(v: SrsView, s: SheetParts): void {
  const p = v.plugin, d = v.setDraft, l = shownLanguage(v);
  if (!d || !l) { v.closeSheet(); return; }
  const settings = p.vocabSettings(), sets = wordSetsOf(settings, l.code);
  const all = p.languages!.known().filter((k) => k.concept.headwords[l.code]);
  const save = (next: typeof sets) => { v.setDraft = null; v.closeSheet(); void saveVocab(v, { sets: { ...settings.sets, [l.code]: next } }); };
  const count = () => all.filter((k) => inWordSet(k.concept, d, l.code)).length;
  s.top(d.id ? 'Edit set' : 'New set', { label: 'Cancel', act: () => { v.setDraft = null; v.closeSheet(); } }, { label: 'Save', act: () => {
    const value = (d.value ?? '').trim().replace(/^#/, '').replace(/^\/+|\/+$/g, '');
    if (!value) { say.setText(d.kind === 'folder' ? 'Which folder?' : 'Which tag?'); return; }
    const x = { ...d, value, name: d.name.trim() || value.split('/').pop()!, id: d.id || `set-${Date.now().toString(36)}` };
    save(d.id ? sets.map((y) => (y.id === d.id ? x : y)) : [...sets, x]);
  } });
  const g = group(s.body, 'Words from');
  for (const [k, label] of [['folder', 'A folder'], ['tag', 'A tag']] as const) row(g, { title: label, lead: radio(d.kind === k), role: 'radio', checked: d.kind === k, end: 'act', on: () => { d.kind = k; v.render(); } });
  const f = group(s.body);
  const input = field(f, d.kind === 'folder' ? 'Folder' : 'Tag', 'text', d.value ?? '', (x) => { d.value = x; tell(); }, d.kind === 'folder' ? 'languages/vocabulary/medical' : 'medical');
  // The vault's own folders and tags are offered while typing.
  const seen = new Set<string>();
  for (const k of all) if (d.kind === 'folder') { const parts = k.concept.path.split('/').slice(0, -1); parts.forEach((_, i) => seen.add(parts.slice(0, i + 1).join('/'))); } else for (const t of k.concept.tags ?? []) seen.add(t);
  const dl = f.createEl('datalist', { attr: { id: 'csrs-set-values' } });
  for (const x of [...seen].sort()) dl.createEl('option', { value: x });
  input.setAttr('list', 'csrs-set-values');
  field(f, 'Name', 'text', d.name, (x) => { d.name = x; }, 'Optional');
  if (d.id) { const id = d.id; row(group(s.body), { title: 'Remove set', sub: 'Words and schedules stay', lead: 'trash-2', end: 'act', on: () => save(sets.filter((y) => y.id !== id)) }); }
  const say = s.foot.createDiv({ cls: 'csrs-sheet-sum' });
  icon(say.createSpan(), 'info');
  const tell = () => { const n = count(); say.setText((d.value ?? '').trim() ? `${plural(n, 'word')} in ${l.name}.` : 'Type a folder or a tag.'); };
  tell();
}
