/**
 * The engine: the one place that turns what happened (a canvas changed, you signed off, you rated)
 * into log events, and the log into what the views show. Pure apart from the Store behind SrsFiles,
 * so every rule runs under Node in tests. The Obsidian adapter only feeds it and draws its answers.
 *
 * Judging an edit: Obsidian saves an open canvas every few seconds, so judging each save would split
 * one rewrite into many quiet ones. A canvas open here is judged when it is closed (or when the
 * plugin unloads); a canvas changed while closed here is judged at once.
 */
import { inPlan, validPlan, type StudyPlan } from './plans.ts';
import { GENERAL_SUBJECTS, gateRule, sortSubjects, subjectLabel, subjectOf as folderSubjectOf, subjectsOf, visible, type GateRule, type SubjectConfig } from './subjects.ts';
import { changeAction, changeOrigin, diffFingerprints, scheduleEffect, DEFAULT_NOVELTY, DEFAULT_ORIGIN,
  type DiffResult, type NoveltySettings, type OriginSettings } from './diff.ts';
import { claudeWriteId, fingerprint, isSourceLine, lineBody, type FpNode, type Fingerprint } from './fingerprint.ts';
import { computeGroups, type CanvasRow, type GroupResult, type Scope } from './groups.ts';
import { localIso, mergeLogs, ulidFactory, type SrsEvent } from './log.ts';
import { fsrsParamsOf } from './steps.ts';
import { FLAGS, hasHistory, lifecycle, replay, stableStringify, type CanvasState, type Lifecycle, type SrsState } from './replay.ts';
import { rowFromCanvas } from './rows.ts';
import { findMoved } from './moved.ts';
import { addDays, algorithmFor, daysBetween, normaliseRating, scheduleAll, DEFAULT_SCHEDULER, type ItemSchedule, type ScheduleResult, type SchedulerSettings } from './schedule.ts';
import { planDay, planDays, reviewPace, DEFAULT_DAILY, type DailySettings, type DayPlan } from './daily.ts';
import { gate, groupMembers, isTracked, startupCheck, statusExport, type Finding, type VaultCanvas } from './integrity.ts';
import { canvasCurricula, canvasTags, hasAllTags, hiddenByFrontmatter, normCurriculum, normTag } from './meta.ts';
import type { Loaded, SrsFiles } from './files.ts';

/** One Inbox row: Claude's work (or an unstamped outside change) waiting for your review. */
export interface ClaudeWork {
  path: string;
  cid: string;
  kind: 'changed' | 'new' | 'held';
  /** When: the change was detected, or the stamp's time for a new canvas ('' if the stamp has none). */
  at: string;
  queued: boolean;
  subject: string | null;
  nodes: { added: number; removed: number; edited: number } | null;
}

export interface EngineDeps {
  files: SrsFiles;
  scope: Scope;
  now?: () => number;
  /** Event ids. Default: ULIDs from the system clock. */
  ids?: () => string;
  newCid?: () => string;
  /** Minutes east of UTC for timestamps. Default: this machine's offset. */
  offset?: () => number;
  /** Subjects and their gate rules. Default: one subject per top folder, nothing outside a group joins. */
  subjects?: SubjectConfig;
  /** Every year 4 subject-root canvas is a parent, not only the listed ones. */
  allParents?: boolean;
  /** Scheduler defaults beneath whatever the log sets (tests pin the ladder with this). */
  scheduler?: Partial<SchedulerSettings>;
  /**
   * Whether a link target written in the canvas at `from` resolves to an existing file (Obsidian's link
   * resolution in the plugin). Used to tell a link Obsidian rewrote after a rename from your edit.
   * Default: only canvases the engine knows, by path or by name.
   */
  linkResolves?: (target: string, from: string) => boolean;
}

export interface Settings {
  novelty: NoveltySettings;
  origin: OriginSettings;
  scheduler: SchedulerSettings;
  daily: DailySettings;
}

/** Settings in force: defaults, overridden by `setting.set` events (`novelty.fuzzyThreshold`, ...). */
export function settingsFrom(state: SrsState, scheduler: Partial<SchedulerSettings> = {}): Settings {
  const pick = <T extends object>(prefix: string, base: T): T => {
    const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
    for (const [k, v] of Object.entries(state.settings)) if (k.startsWith(prefix + '.') && k.slice(prefix.length + 1) in base) out[k.slice(prefix.length + 1)] = v;
    return out as T;
  };
  return {
    novelty: pick('novelty', DEFAULT_NOVELTY), origin: pick('origin', DEFAULT_ORIGIN),
    scheduler: checkedScheduler(pick('scheduler', { ...DEFAULT_SCHEDULER, ...scheduler })), daily: pick('daily', DEFAULT_DAILY),
  };
}

/**
 * Scheduler settings from the log, each checked: a value that cannot work (weights of the wrong
 * length, a step that is not a positive number) falls back to its default, so one bad event never stops
 * scheduling. FSRS fields go through the same check as the word and sentence settings.
 */
function checkedScheduler(s: SchedulerSettings): SchedulerSettings {
  const f = fsrsParamsOf(s, { weights: null, retention: DEFAULT_SCHEDULER.retention, learningSteps: DEFAULT_SCHEDULER.learningSteps,
    relearningSteps: DEFAULT_SCHEDULER.relearningSteps, maxInterval: DEFAULT_SCHEDULER.maxInterval });
  const nonNeg = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d);
  return { ...s, ...f, newPerDay: Math.floor(nonNeg(s.newPerDay, DEFAULT_SCHEDULER.newPerDay)), learnAhead: nonNeg(s.learnAhead, DEFAULT_SCHEDULER.learnAhead) };
}

/** The cards a canvas is scheduled by (step 13): its text and file nodes, by node id. */
export const cardIdsOf = (fp: { nodes: { id: string; kind: string }[] }): string[] =>
  fp.nodes.filter((n) => n.kind === 'text' || n.kind === 'file').map((n) => n.id);

export interface ChangedNode { change: 'added' | 'removed' | 'edited'; before: string | null; after: string | null; share: number }
export interface WhatChanged { nodes: ChangedNode[]; edges: DiffResult['edges']; sinceSignoff: string | null }

export interface GroupView {
  parent: string; cleared: boolean;
  members: { name: string; path: string | null; cid: string | null; state: Lifecycle | 'missing' }[];
  /** Members hidden from SRS: not listed, not blocking. */
  hidden: number;
}

/** One canvas in the browser: everything the plugin knows about it, read only. */
export interface BrowseCanvas {
  cid: string | null; path: string; name: string;
  state: Lifecycle | 'draft';
  subjects: string[]; groups: string[];
  curricula: string[]; curriculum: 'current' | 'other' | 'unlabelled' | null;
  hidden: 'frontmatter' | 'button' | 'scope' | 'curriculum' | null;
  /** First pass: when and how. */
  signedOff: string | null; signoffSource: string | null;
  queuedAt: string | null; queueGroup: string | null;
  due: string | null; interval: number | null; reviews: number; lapses: number; lastReview: string | null; lastRating: string | null;
  drills: number; missedLast: number; nodes: number;
  tags: string[]; addedTags: string[]; note: string | null;
  changedSince: boolean;
  /** SPEC 16: the card's state (null before sign-off) and its flag. */
  card: 'new' | 'learning' | 'relearning' | 'review' | null;
  flag: string | null;
}

export interface SubjectView {
  id: string; label: string; gate: GateRule;
  /** Groups whose parent canvas sits in this subject. */
  groups: GroupView[];
  /** Canvases of this subject in no group. */
  loose: { path: string; cid: string | null; state: Lifecycle; joins: boolean }[];
  /** Canvases in this subject (not hidden), and how many are signed off or queued. */
  total: number; done: number;
  /** Every canvas of the subject whatever its curriculum (hidden by its file, the visibility settings or Hide left out),
   *  and how many of `total` are in Learn (signed off: New, learning or in review). */
  all: number; inReview: number;
}

/** SPEC 16: which count a card belongs to. */
export type Bucket = 'learning' | 'due' | 'new';
export interface QueueEntry { cid: string; path: string; bucket: Bucket; /** A learning card's due time. */ at: string | null }
export interface CanvasQueue {
  /** In session order: learning cards due (or within the learn-ahead), then due cards within the daily minutes, then New. */
  queue: QueueEntry[];
  counts: { new: number; learning: number; due: number };
  /** Learning canvases due later today, beyond the learn-ahead. */
  later: { cid: string; path: string; at: string }[];
  /** Due canvases beyond today's minutes, and New ones beyond the New-a-day limit. */
  carried: number;
  /** Of those, the due canvases held back by the daily minutes: what *Keep going* brings. */
  over: number;
}
/** One deck in the Learn panel's tree: a subject, its groups as subdecks. */
export interface DeckNode { id: string; label: string; counts: CanvasQueue['counts']; total: number; children: DeckNode[] }

export interface FirstPass {
  subject: string; label: string; gate: GateRule; members: number; done: number; groups: number; cleared: number;
  next: { kind: 'group' | 'subject'; key: string; label: string; left: number } | null;
}

export class Engine {
  readonly files: SrsFiles;
  readonly scope: Scope;
  private readonly allParents: boolean;
  subjects: SubjectConfig;
  private readonly schedulerDefaults: Partial<SchedulerSettings>;
  private readonly now: () => number;
  private readonly ids: () => string;
  private readonly newCid: () => string;
  private readonly offset: () => number;
  private readonly linkResolves: (target: string, from: string) => boolean;

  loaded!: Loaded;
  events: SrsEvent[] = [];
  state!: SrsState;
  settings!: Settings;
  schedule!: ScheduleResult;
  findings: Finding[] = [];
  groups!: GroupResult;
  private rows = new Map<string, CanvasRow>();
  private live = new Map<string, Fingerprint>();
  private json = new Map<string, Record<string, unknown>>();
  private pathOfName = new Map<string, string>();
  /** Canvases open here that changed: judged when closed. */
  private dirty = new Set<string>();
  /** Frontmatter `srs: hide`, and frontmatter tags, per path. */
  private hiddenFm = new Set<string>();
  private tags = new Map<string, string[]>();
  /** Frontmatter `curriculum` labels per path (empty = unlabelled). */
  private curricula = new Map<string, string[]>();

  constructor(d: EngineDeps) {
    this.files = d.files;
    this.scope = d.scope;
    this.allParents = d.allParents ?? true;
    this.now = d.now ?? (() => Date.now());
    this.ids = d.ids ?? ulidFactory({ now: this.now, random: (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)) });
    this.newCid = d.newCid ?? (() => 'c_' + this.ids().toLowerCase());
    this.offset = d.offset ?? (() => -new Date(this.now()).getTimezoneOffset());
    this.subjects = d.subjects ?? { ...GENERAL_SUBJECTS, defaultGate: 'group' };
    this.schedulerDefaults = d.scheduler ?? {};
    this.linkResolves = d.linkResolves ?? ((target) => {
      const t = target.split('#')[0].trim();
      if (this.json.has(t) || this.json.has(`${t}.canvas`)) return true;
      const name = t.replace(/\.canvas$/, '').split('/').pop()!;
      return [...this.json.keys()].some((p) => p.slice(p.lastIndexOf('/') + 1).replace(/\.canvas$/, '') === name);
    });
  }

  get readOnly(): string | null { return this.loaded?.readOnly ?? this.files.stopped ?? null; }
  today(): string { return localIso(this.now(), this.offset()).slice(0, 10); }
  /** Your pace, kept while the event list is the same array (every append makes a new one) and the daily settings are unchanged. */
  private paceMemo: { ev: readonly SrsEvent[]; key: string; pace: ReturnType<typeof reviewPace> } | null = null;
  private pace(): ReturnType<typeof reviewPace> {
    const key = JSON.stringify(this.settings.daily);
    if (this.paceMemo && this.paceMemo.ev === this.events && this.paceMemo.key === key) return this.paceMemo.pace;
    const pace = reviewPace(this.events, this.settings.daily);
    this.paceMemo = { ev: this.events, key, pace };
    return pace;
  }

  /** A value set by a `setting.set` event, as logged (undefined when never set). The caller checks it. */
  loggedValue(key: string): unknown { return this.state.settings[key]; }

  /** Cards (nodes) on a canvas now, for costing time. */
  nodesOf(path: string): number { return this.live.get(path)?.nodes.length ?? 0; }
  /** Now as a local ISO time, as events are stamped (learning steps compare against it). */
  nowIso(): string { return localIso(this.now(), this.offset()); }

  // ---- start-up --------------------------------------------------------------------------------

  async open(vault: readonly VaultCanvas[]): Promise<void> {
    this.loaded = await this.files.load();
    this.events = this.loaded.events;
    this.recompute();
    for (const c of vault) if (c.json) { this.json.set(c.path, c.json); this.indexMeta(c.path, c.json); }
    const r = startupCheck(this.state, vault, this.scope, this.newCid, undefined, { allParents: this.allParents });
    this.findings = r.findings;
    this.live = r.live;
    this.pathOfName = r.pathOfName;
    for (const c of vault) if (c.json) { const row = rowFromCanvas(c.path, c.json); if (row) this.rows.set(c.path, row); }
    this.groups = r.groups;
    if (this.readOnly) return;
    await this.log(r.identity.map((x) => this.ev(x.type, x.cid, x.data)));
    for (const ch of r.changed) await this.judge(ch.path, false);
    await this.gateAndExport();
  }

  // ---- vault events ----------------------------------------------------------------------------

  /** A canvas was created or modified. `openHere`: a canvas view on this device shows it. */
  async canvasChanged(path: string, json: Record<string, unknown> | null, openHere: boolean): Promise<void> {
    if (!isTracked(path) && !path.startsWith('01 library/')) return;
    this.updateVault(path, json);
    if (!isTracked(path) || !json || this.readOnly) return;
    if (!this.state.paths[path]) {
      // A canvas moved on disk while Obsidian is open arrives as a create (and a delete, in either order):
      // an exact, unique content match with a signed-off canvas whose file is gone keeps its history.
      const m = this.matchMoves(null, [path])[0];
      if (m) await this.log([this.ev('canvas.moved', m.cid, { from: this.state.canvases[m.cid].path, to: path, how: 'fingerprint' })]);
      else await this.log([this.ev('canvas.seen', this.newCid(), { path })]);
      await this.gateAndExport();
      return;
    }
    if (openHere) { this.dirty.add(path); return; }
    await this.judge(path, false);
    await this.gateAndExport();
  }

  /** The canvas is no longer open here (leaf closed, another file shown, plugin unloading). */
  async canvasClosed(path: string): Promise<void> {
    if (!this.dirty.delete(path) || this.readOnly) return;
    await this.judge(path, true);
    await this.gateAndExport();
  }

  dirtyPaths(): string[] { return [...this.dirty]; }

  async renamed(oldPath: string, newPath: string): Promise<void> {
    const json = this.json.get(oldPath) ?? null;
    this.updateVault(oldPath, null);
    this.updateVault(newPath, json);
    if (this.dirty.delete(oldPath)) this.dirty.add(newPath);
    const cid = this.state.paths[oldPath];
    if (!cid || this.readOnly) return;
    if (isTracked(newPath)) await this.log([this.ev('canvas.moved', cid, { from: oldPath, to: newPath, how: 'obsidian' })]);
    else await this.log([this.ev('canvas.moved', cid, { from: oldPath, to: newPath, how: 'obsidian', untracked: true })]);
    await this.gateAndExport();
  }

  async deleted(path: string): Promise<void> {
    const cid = this.state.paths[path];
    this.updateVault(path, null);
    this.dirty.delete(path);
    // The create came first and was seen under a fresh cid: take that path back.
    if (cid && !this.readOnly && this.state.canvases[cid]?.signoff?.fingerprint) {
      const fresh = [...this.live.keys()].filter((p) => {
        const o = this.state.paths[p];
        return o !== undefined && o !== cid && this.state.canvases[o] !== undefined && !hasHistory(this.state.canvases[o]);
      });
      const m = this.matchMoves([cid], fresh)[0];
      if (m) await this.log([this.ev('canvas.moved', cid, { from: path, to: m.path, how: 'fingerprint' })]);
    }
    if (!this.readOnly) await this.gateAndExport(); // history stays; integrity reports it at start-up
  }

  // ---- your actions -----------------------------------------------------------------------------

  /** Mark reviewed. Returns advisory warnings (source lines still present). */
  async markReviewed(path: string): Promise<{ warnings: string[] }> {
    const { cid, json, c } = this.need(path);
    const fp = this.fp(path, json);
    const data: Record<string, unknown> = { fingerprint: fp, claude_write_id: claudeWriteId(json) };
    // A held unstamped change, accepted now: its effect reaches the schedule at this sign-off.
    if (c.queued && c.pending?.origin === 'outside-unstamped' && c.signoff?.fingerprint) {
      const eff = scheduleEffect(diffFingerprints(c.signoff.fingerprint, fp, this.settings.novelty));
      if (eff) data.effect = eff;
    }
    this.dirty.delete(path);
    await this.log([this.ev('signoff', cid, data)]);
    await this.gateAndExport();
    const src = fp.nodes.filter((n) => n.kind === 'text' && n.raw.split('\n').some((l) => isSourceLine(lineBody(l)))).length;
    return { warnings: src ? [src === 1 ? '1 node still carries a source line' : `${src} nodes still carry a source line`] : [] };
  }

  async unsign(path: string): Promise<void> {
    const { cid } = this.need(path);
    await this.log([this.ev('unsignoff', cid, {})]);
    await this.gateAndExport();
  }

  async setExcluded(path: string, excluded: boolean): Promise<void> {
    const { cid } = this.need(path);
    await this.log([this.ev(excluded ? 'canvas.excluded' : 'canvas.included', cid, {})]);
    await this.gateAndExport();
  }

  /**
   * One rating for one canvas. If Claude changed it while queued, this is also the re-sign-off
   *: one button, two events.
   */
  async rate(path: string, rating: string, ms: number, missed: readonly string[] = []): Promise<void> {
    if (this.dirty.delete(path)) await this.judge(path, true); // your edits made during the review count, as on close
    if (!normaliseRating(rating, this.settings.scheduler)) throw new Error(`"${rating}" is not a rating with ${this.settings.scheduler.buttons} buttons`);
    const { cid, json, c } = this.need(path);
    if (!c.queued) throw new Error(`${path} is not in the queue`);
    const fp = this.fp(path, json);
    // The recall the scheduler predicted for today, logged so calibration can be checked later.
    const it = this.schedule.items.get(cid);
    const predicted = it ? algorithmFor(this.settings.scheduler).recall?.(it, this.today()) ?? null : null;
    // The cards on the canvas now and those you marked missed: each card keeps its own memory.
    const evs = [this.ev('review', cid, { rating, ms: Math.round(ms), nodes: fp.nodes.length, algorithm: this.schedule.algorithm, settings: this.settings.scheduler,
      ...(predicted !== null ? { predicted: Math.round(predicted * 1000) / 1000 } : {}), ...this.planStamp(path),
      ...this.cardStamp(path, missed) })];
    if (this.needsResignoff(c)) evs.push(this.ev('signoff', cid, { fingerprint: fp, claude_write_id: claudeWriteId(json), with_review: true }));
    await this.log(evs);
    await this.gateAndExport();
  }

  needsResignoff(c: CanvasState): boolean { return c.pending !== null; }

  /**
   * Drill: practise a signed-off canvas that the gate has not queued yet, or one
   * already rated in this session. Logged with its misses, which the next review highlights; it does not
   * change the schedule (DEFAULT: the schedule counts one rating per canvas per session).
   */
  async drill(path: string, rating: string, ms: number, missed: readonly string[] = []): Promise<void> {
    if (this.dirty.delete(path)) await this.judge(path, true);
    const { cid, c } = this.need(path);
    if (!c.signoff) throw new Error(`${path} has not had its first pass`);
    await this.log([this.ev('drill', cid, { rating, ms: Math.round(ms), queued: !!c.queued, ...this.cardStamp(path, missed) })]);
  }

  /**
   * Just learned and not yet recalled: signed off today with no rating since, so they come up in
   * today's review like a new card after its first viewing. With `wanted`, only those with all these tags.
   */
  newlyLearned(wanted: readonly string[] = []): string[] {
    const day = this.today();
    const rated = new Set(this.events.filter((e) => (e.type === 'review' || e.type === 'drill') && e.ts.slice(0, 10) === day && e.unit).map((e) => e.unit!.id));
    const undone = new Set(this.events.filter((e) => e.type === 'review.undone').flatMap((e) => (e.data.events as string[]) ?? []));
    for (const e of this.events) if (undone.has(e.id) && e.unit && e.ts.slice(0, 10) === day) {
      // A rating undone today does not count: the canvas is back in today's review.
      if (!this.events.some((x) => (x.type === 'review' || x.type === 'drill') && x.unit?.id === e.unit!.id && x.ts.slice(0, 10) === day && !undone.has(x.id))) rated.delete(e.unit.id);
    }
    return this.learnedOn(day).filter((cid) => !rated.has(cid) && hasAllTags(this.tagsOf(this.pathOf(cid)!), wanted));
  }

  /** Canvases first learned (signed off with the button or an import) on `day`, visible, oldest first. */
  learnedOn(day = this.today()): string[] {
    const out: { cid: string; at: string }[] = [];
    for (const c of Object.values(this.state.canvases)) {
      if (!c.signoff || c.signoff.source === 'review' || !c.path || !this.live.has(c.path) || this.hiddenBy(c.path)) continue;
      if (c.signoff.at.slice(0, 10) === day) out.push({ cid: c.cid, at: c.signoff.at });
    }
    return out.sort((a, b) => (a.at < b.at ? -1 : 1)).map((x) => x.cid);
  }

  /** Card ids on the canvas now, and the misses among them, for a review event. */
  private cardStamp(path: string, missed: readonly string[]): { card_ids?: string[]; missed?: string[] } {
    const json = this.json.get(path);
    if (!json) return {};
    const ids = cardIdsOf(this.fp(path, json));
    return { card_ids: ids, missed: missed.filter((id) => ids.includes(id)) };
  }

  /** Cards you marked missed at this canvas's last review still in force (highlighted at the next one, step 13). */
  lastMissed(path: string): string[] {
    const cid = this.state.paths[path];
    if (!cid) return [];
    const undone = new Set(this.events.filter((e) => e.type === 'review.undone').flatMap((e) => (e.data.events as string[]) ?? []));
    for (let i = this.events.length - 1; i >= 0; i--) {
      const e = this.events[i];
      if ((e.type === 'review' || e.type === 'drill') && e.unit?.id === cid && !undone.has(e.id)) return Array.isArray(e.data.missed) ? (e.data.missed as string[]) : [];
    }
    return [];
  }

  /** The last rating made on this device that is still in force, if any (for Undo). */
  lastReview(): { event: string; path: string | null; rating: string; at: string } | null {
    const undone = new Set(this.events.filter((e) => e.type === 'review.undone').flatMap((e) => (e.data.events as string[]) ?? []));
    for (let i = this.events.length - 1; i >= 0; i--) {
      const e = this.events[i];
      if ((e.type === 'review' || e.type === 'drill') && e.dev === this.files.dev && !undone.has(e.id)) return { event: e.id, path: this.pathOf(e.unit!.id), rating: String(e.data.rating), at: e.ts };
    }
    return null;
  }

  /** Undo the last rating made here (and the sign-off that came with it). Logged, never deleted. */
  async undoLastReview(): Promise<{ path: string | null } | null> {
    const last = this.lastReview();
    if (!last) return null;
    const i = this.events.findIndex((e) => e.id === last.event);
    const r = this.events[i];
    const ids = [r.id];
    for (const e of this.events.slice(i + 1)) if (e.type === 'signoff' && e.data.with_review === true && e.unit?.id === r.unit?.id && e.ts === r.ts) ids.push(e.id);
    await this.log([this.ev('review.undone', r.unit!.id, { events: ids })]);
    await this.gateAndExport();
    return { path: last.path };
  }

  /** Days until the next review for each rating, as the scheduler would set them now (buttons show these). */
  previewDays(path: string, missed: readonly string[] = []): Record<string, number> {
    const cid = this.state.paths[path];
    if (!cid || !this.schedule.items.has(cid)) return {};
    const ratings = this.settings.scheduler.buttons === 'two' ? ['fail', 'pass'] : ['again', 'hard', 'good', 'easy'];
    const ts = localIso(this.now(), this.offset());
    const out: Record<string, number> = {};
    // The scheduler keeps every canvas apart, so this canvas's events (under any alias) and the undo
    // records give the same answer as the whole log, at a fraction of the cost.
    const own = this.eventsOf(cid);
    const stamp = { ...this.planStamp(path), ...this.cardStamp(path, missed) };
    for (const rating of ratings) {
      const fake: SrsEvent = { v: 1, id: '~preview', ts, dev: this.files.dev, type: 'review', unit: { kind: 'canvas', id: cid }, data: { rating, ...stamp } };
      const it = scheduleAll([...own, fake], this.settings.scheduler, this.state.aliases).items.get(cid);
      if (it) out[rating] = daysBetween(this.today(), it.due);
    }
    return out;
  }

  /** The events the scheduler reads for one canvas: those on it under any of its ids, and every undo record. */
  private eventsOf(cid: string): SrsEvent[] {
    const aliases = this.state.aliases;
    const resolve = (c: string) => { for (let i = 0; i < 64 && aliases[c]; i++) c = aliases[c]; return c; };
    return this.events.filter((e) => e.type === 'review.undone' || (e.unit?.kind === 'canvas' && resolve(e.unit.id) === cid));
  }

  /**
   * Canvases on each of the next days, with estimated minutes: learning steps on their day, reviews as the daily
   * minutes let them through, so what does not fit on one day shows on the next.
   */
  forecast(days = 7, include: (path: string) => boolean = () => true): { day: string; count: number; minutes: number }[] {
    const pace = this.pace(), today = this.today(), plan = this.activePlan();
    const out = Array.from({ length: days }, (_, i) => ({ day: addDays(today, i), count: 0, minutes: 0 }));
    const nodes = (cid: string) => this.live.get(this.pathOf(cid) ?? '')?.nodes.length ?? 0;
    const reviews = new Map<string, ItemSchedule>();
    for (const [cid, it] of this.schedule.items) {
      const p = this.pathOf(cid);
      if (!p || this.hiddenBy(p) || (plan && !this.inPlan(p, plan)) || it.state === 'new' || !include(p)) continue;
      if ((it.state ?? 'review') === 'review') { reviews.set(cid, it); continue; }
      const i = Math.max(0, daysBetween(today, it.due));
      if (i >= days) continue;
      out[i].count++;
      out[i].minutes += (nodes(cid) * pace.secondsPerNode) / 60;
    }
    planDays(today, days, reviews, nodes, pace, plan ? plan.minutes : this.settings.daily.capMinutes, this.minutesUsed(pace.secondsPerNode))
      .forEach((d, i) => { out[i].count += d.today.length; out[i].minutes += d.minutes; });
    return out;
  }

  /** When you last pressed *Keep going* for canvases (local ISO): the daily minutes count from then on. It lasts for its day. */
  keepGoingFrom: string | null = null;

  /**
   * Due canvases reviewed today, each with the time of its first rating. New canvases and learning steps are not
   * limited, so they are not among them. Kept until the log or the day changes: every queue asks for it.
   */
  private dueRated: { key: string; list: { cid: string; ts: string }[] } | null = null;
  private dueRatedToday(): { cid: string; ts: string }[] {
    const today = this.today();
    const key = `${today} ${this.events.length} ${this.events[this.events.length - 1]?.id ?? ''}`;
    if (this.dueRated?.key === key) return this.dueRated.list;
    const aliases = this.state.aliases;
    const resolve = (c: string) => { for (let i = 0; i < 64 && aliases[c]; i++) c = aliases[c]; return c; };
    const undone = this.events.filter((e) => e.type === 'review.undone');
    const gone = new Set(undone.flatMap((e) => (e.data.events as string[]) ?? []));
    const first = new Map<string, string>();
    for (const e of this.events) if (e.type === 'review' && e.unit?.kind === 'canvas' && e.ts.slice(0, 10) === today && !gone.has(e.id)) {
      const cid = resolve(e.unit.id);
      if (!first.has(cid)) first.set(cid, e.ts);
    }
    let list: { cid: string; ts: string }[] = [];
    if (first.size) {
      const before = this.events.filter((e) => e.unit?.kind === 'canvas' && e.ts.slice(0, 10) < today && first.has(resolve(e.unit.id)));
      const was = scheduleAll([...before, ...undone], this.settings.scheduler, aliases).items;
      list = [...first].filter(([cid]) => { const it = was.get(cid); return !!it && (it.state ?? 'review') === 'review'; }).map(([cid, ts]) => ({ cid, ts }));
    }
    this.dueRated = { key, list };
    return list;
  }

  /** Minutes of today's limit already used, costed as the limit costs what is left. */
  private minutesUsed(secondsPerNode: number): number {
    const from = this.keepGoingFrom?.slice(0, 10) === this.today() ? Date.parse(this.keepGoingFrom!) : -Infinity;
    return this.dueRatedToday().filter((x) => Date.parse(x.ts) > from)
      .reduce((m, x) => m + ((this.live.get(this.pathOf(x.cid) ?? '')?.nodes.length ?? 0) * secondsPerNode) / 60, 0);
  }

  /** Canvases that count now: read, not hidden, in the ticked curricula and the active plan. */
  countingPaths(): string[] {
    const plan = this.activePlan();
    return [...this.live.keys()].filter((p) => !this.hiddenBy(p) && (!plan || this.inPlan(p, plan)));
  }

  /** Ratings made today and still in force, on canvases. */
  answeredToday(): number {
    const day = this.today();
    const undone = new Set(this.events.filter((e) => e.type === 'review.undone').flatMap((e) => (e.data.events as string[]) ?? []));
    return this.events.filter((e) => (e.type === 'review' || e.type === 'drill') && e.ts.slice(0, 10) === day && !undone.has(e.id)).length;
  }

  // ---- subjects --------------------------------------------------------------------

  /** Join label for a signed-off canvas in no group, when one of its subjects joins on sign-off. */
  private readonly ungrouped = (path: string): string | null => {
    const all = this.subjectsOf(path);
    // Seen only through a tag rule (outside the subject folders): it can never be in one of the folder groups, so it joins on sign-off.
    if (all.length && this.subjects.source === 'folder' && folderSubjectOf(path, this.subjects) === null) return `subject:${all[0]}`;
    const s = all.find((x) => gateRule(x, this.subjects) === 'signoff');
    if (s) return `subject:${s}`;
    // In a group subject but linked by no parent: nothing to wait for, so it joins on its own sign-off (unless you chose 'wait').
    return all.length && this.subjects.orphans !== 'wait' ? `subject:${all[0]}` : null;
  };

  /** Change what the plugin sees and how it forms subjects; canvases that now qualify join the queue. */
  async setSubjects(cfg: SubjectConfig): Promise<void> {
    this.subjects = cfg;
    if (!this.readOnly) await this.gateAndExport();
  }

  subjectsOf(path: string): string[] { return subjectsOf(path, this.tagsOf(path), this.subjects); }

  /** For the settings page: every subject a config would produce (switched-off ones included), with canvas counts. */
  detectSubjects(cfg: SubjectConfig): { id: string; n: number }[] {
    const all = { ...cfg, off: [] };
    const n = new Map<string, number>();
    for (const p of this.live.keys()) for (const s of subjectsOf(p, this.tagsOf(p), all)) n.set(s, (n.get(s) ?? 0) + 1);
    return sortSubjects(n.keys(), cfg).map((id) => ({ id, n: n.get(id)! }));
  }

  /** For the settings page: how many canvases a config lets the plugin see. */
  visibleCount(cfg: SubjectConfig): number { return [...this.live.keys()].filter((p) => visible(p, cfg, this.tagsOf(p))).length; }
  subjectOf(path: string): string | null { return this.subjectsOf(path)[0] ?? null; }

  /** Hidden from the plugin by frontmatter, button, or the visibility settings; for the gate. */
  private hiddenSet(): Set<string> {
    const out = new Set(this.hiddenFm);
    for (const p of this.live.keys()) if (!visible(p, this.subjects, this.tagsOf(p))) out.add(p);
    return out;
  }

  /** A stable colour slot (0 to 7) per subject, by display order. */
  subjectSlot(path: string): number | null {
    const s = this.subjectOf(path);
    return s === null ? null : this.slotOf(s);
  }
  /** One colour per subject everywhere: its place among all subjects, whatever a plan or filter shows. */
  slotOf(subject: string): number {
    const all = sortSubjects([...this.live.keys()].flatMap((p) => this.subjectsOf(p)), this.subjects);
    const i = all.indexOf(subject);
    return i < 0 ? 0 : i % 8;
  }
  subjectLabel(s: string): string { return subjectLabel(s, this.subjects); }

  /**
   * Every subject with its canvases: groups whose parent sits in it, and the canvases in no group.
   * Hidden canvases are left out. Display order from the subject settings.
   */
  subjectViews(earlier?: boolean): SubjectView[] {
    const groups = this.groupViews(earlier);
    const memberPaths = new Set(groups.flatMap((g) => g.members.map((m) => m.path).filter((p): p is string => !!p)));
    const by = new Map<string, SubjectView>();
    const view = (s: string) => {
      let v = by.get(s);
      if (!v) { v = { id: s, label: this.subjectLabel(s), gate: gateRule(s, this.subjects), groups: [], loose: [], total: 0, done: 0, all: 0, inReview: 0 }; by.set(s, v); }
      return v;
    };
    for (const g of groups) {
      const pp = this.pathOfName.get(g.parent);
      for (const s of pp ? this.subjectsOf(pp) : []) view(s).groups.push(g);
    }
    for (const path of [...this.live.keys()].sort()) {
      const why = this.hiddenBy(path, earlier);
      if (why && why !== 'curriculum') continue;
      const c = this.canvasOf(path);
      for (const s of this.subjectsOf(path)) {
        const v = view(s);
        v.all++;
        if (why) continue;
        v.total++;
        if (c && (c.queued || (c.signoff && !c.pending))) v.done++;
        if (c?.signoff && c.queued && this.schedule.items.has(c.cid)) v.inReview++;
        if (!memberPaths.has(path)) v.loose.push({ path, cid: c?.cid ?? null, state: c ? lifecycle(c) : 'draft', joins: this.ungrouped(path) !== null });
      }
    }
    return sortSubjects(by.keys(), this.subjects).map((s) => by.get(s)!);
  }

  /**
   * First pass per subject. A group-gated subject counts group memberships and cleared groups and
   * names the unfinished group closest to clearing; a sign-off subject counts canvases and offers
   * its unreviewed canvases as the next thing to learn.
   */
  firstPass(): FirstPass[] {
    const left = (g: GroupView) => g.members.filter((m) => m.state === 'draft' || m.state === 'missing').length;
    const plan = this.activePlan();
    return this.subjectViews().filter((v) => !plan || !plan.subjects.length || plan.subjects.includes(v.id)).map((v) => {
      if (v.gate === 'group') {
        const open = v.groups.filter((g) => !g.cleared).sort((a, b) => left(a) - left(b));
        // Canvases in no group that still join on sign-off (seen through a tag rule) count here too.
        const joining = v.loose.filter((m) => m.joins);
        const joinTodo = joining.filter((m) => m.state === 'draft' || m.state === 'changed').length;
        return {
          subject: v.id, label: v.label, gate: v.gate, groups: v.groups.length, cleared: v.groups.filter((g) => g.cleared).length,
          members: v.groups.reduce((n, g) => n + g.members.length, 0) + joining.length,
          done: v.groups.reduce((n, g) => n + g.members.length - left(g), 0) + joining.length - joinTodo,
          next: open.length ? { kind: 'group' as const, key: open[0].parent, label: open[0].parent, left: left(open[0]) }
            : joinTodo ? { kind: 'subject' as const, key: v.id, label: v.label, left: joinTodo } : null,
        };
      }
      const todo = v.loose.filter((m) => m.state === 'draft' || m.state === 'changed').length
        + v.groups.reduce((n, g) => n + left(g), 0);
      return {
        subject: v.id, label: v.label, gate: v.gate, groups: v.groups.length, cleared: v.groups.filter((g) => g.cleared).length,
        members: v.total, done: v.done,
        next: todo ? { kind: 'subject' as const, key: v.id, label: v.label, left: todo } : null,
      };
    });
  }

  /** Schedule facts for one canvas: due date, current interval, reviews, lapses. */
  itemOf(path: string): { due: string; interval: number | null; reviews: number; lapses: number; lastReview: string | null } | null {
    const cid = this.state.paths[path];
    const it = cid ? this.schedule.items.get(cid) : undefined;
    if (!it) return null;
    return { due: it.due, interval: it.last_review ? daysBetween(it.last_review.slice(0, 10), it.due) : null, reviews: it.reviews, lapses: it.lapses, lastReview: it.last_review };
  }

  async dismiss(eventIds: string[]): Promise<void> {
    if (eventIds.length) await this.log([this.ev('notice.dismissed', null, { events: eventIds })]);
  }

  async setSetting(key: string, value: unknown): Promise<void> {
    await this.log([this.ev('setting.set', null, { key, value })]);
    await this.gateAndExport();
  }

  // ---- what the views show ---------------------------------------------------------------------

  canvasOf(path: string): CanvasState | null {
    const cid = this.state.paths[path];
    return cid ? this.state.canvases[cid] : null;
  }

  pathOf(cid: string): string | null { return this.state.canvases[cid]?.path ?? null; }

  // ---- hiding and tags ----------------------------------------------------------------

  /**
   * Why a canvas is out of SRS: its frontmatter, the visibility settings, the curriculum, the Hide
   * button, or not at all. A canvas outside the current curriculum is out unless `earlier` (a plan
   * that includes earlier years); by default `earlier` follows the active plan.
   */
  hiddenBy(path: string, earlier = this.activePlan()?.earlier === true): 'frontmatter' | 'button' | 'scope' | 'curriculum' | null {
    if (this.hiddenFm.has(path)) return 'frontmatter';
    if (!visible(path, this.subjects, this.tagsOf(path))) return 'scope';
    if (!earlier && this.outOfCurricula(path)) return 'curriculum';
    return this.canvasOf(path)?.excluded ? 'button' : null;
  }

  // ---- curricula --------------------------------------------------------------------
  //
  // A curriculum is any named body of material you study for: a year, an exam, a course, a module.
  // A canvas belongs to the curricula its frontmatter `curriculum` names, plus those you added in the
  // plugin, minus those you removed there (`canvas.curriculum` {curriculum, member}). The settings name
  // the curricula studied now; a canvas in none of them is not current.

  /** Canvases in no curriculum count with the chosen ones (absent setting: yes). */
  countsUnlabelled(): boolean { return this.subjects.noCurriculum !== false; }

  /** Curricula decide what counts: some are studied now, or the dashboard chips were used (noCurriculum set). */
  curriculaOn(): boolean { return this.studyingNow().length > 0 || typeof this.subjects.noCurriculum === 'boolean'; }

  /** Outside what is studied now: only in other curricula, or in none while those are left out. */
  outOfCurricula(path: string): boolean {
    const k = this.curriculumOf(path);
    return k === 'other' || (k === 'unlabelled' && !this.countsUnlabelled());
  }

  /** The curricula studied now (normalised, in settings order). Empty: none (see curriculaOn). */
  studyingNow(): string[] {
    const c = this.subjects.current;
    const list = Array.isArray(c) ? c : typeof c === 'string' ? [c] : [];
    return [...new Set(list.map(normCurriculum).filter(Boolean))];
  }

  /** The first curriculum studied now, or null: where a single default is needed. */
  currentCurriculum(): string | null { return this.studyingNow()[0] ?? null; }

  /** Every curriculum known: the settings list in its order, then any other found on canvases or in your choices, alphabetically. */
  knownCurricula(): { id: string; label: string; now: boolean }[] {
    const now = new Set(this.studyingNow());
    const out = new Map<string, string>();
    for (const name of this.subjects.curricula ?? []) { const id = normCurriculum(name); if (id && !out.has(id)) out.set(id, name.trim()); }
    for (const id of now) if (!out.has(id)) out.set(id, id);
    const found = new Set<string>();
    for (const labels of this.curricula.values()) for (const id of labels) found.add(id);
    for (const c of Object.values(this.state.canvases)) for (const id of Object.keys(c.curriculum ?? {})) found.add(id);
    for (const id of [...found].sort()) if (!out.has(id)) out.set(id, id);
    return [...out].map(([id, label]) => ({ id, label, now: now.has(id) }));
  }

  curriculumLabel(id: string): string { return this.knownCurricula().find((c) => c.id === id)?.label ?? id; }

  /** The canvas's own frontmatter labels. */
  fileCurricula(path: string): string[] { return this.curricula.get(path) ?? []; }

  /** The curricula the canvas belongs to: its frontmatter labels with your additions and removals applied. */
  curriculaOf(path: string): string[] {
    const o = this.canvasOf(path)?.curriculum ?? {};
    const set = new Set(this.fileCurricula(path));
    for (const [k, v] of Object.entries(o)) if (v) set.add(k); else set.delete(k);
    return [...set].sort();
  }

  /**
   * Whether the canvas is studied now: 'current' if it belongs to a curriculum studied now; 'other' if
   * it belongs only to others, or you took it out of every current one; 'unlabelled' (counts as current)
   * if it has no curriculum at all. Null when the feature is off.
   */
  curriculumOf(path: string): 'current' | 'other' | 'unlabelled' | null {
    if (!this.curriculaOn()) return null;
    const now = this.studyingNow();
    const eff = this.curriculaOf(path);
    if (eff.some((k) => now.includes(k))) return 'current';
    const o = this.canvasOf(path)?.curriculum ?? {};
    if (eff.length || now.some((k) => o[k] === false)) return 'other';
    return 'unlabelled';
  }

  /**
   * Put canvases in a curriculum (true), take them out (false), or drop your choice so the file decides
   * again (null). Logged; the canvas is never written. Canvases already in that state log nothing.
   * Returns how many changed.
   */
  async setCurriculum(paths: readonly string[], curriculum: string, member: boolean | null): Promise<number> {
    const k = normCurriculum(curriculum);
    if (!k) throw new Error('A curriculum needs a name.');
    return this.logCurricula(paths.map((path) => ({ path, k, member })));
  }

  /** Current (true: into the first curriculum studied now), not current (false: out of every one), or back to the file (null). */
  async setCurrent(path: string, member: boolean | null): Promise<void> { await this.setCurrentMany([path], member); }

  async setCurrentMany(paths: readonly string[], member: boolean | null): Promise<number> {
    const now = this.studyingNow();
    if (!now.length) throw new Error('No curriculum is being studied now (Settings, What it sees).');
    const keys = member === true ? [now[0]] : now;
    return this.logCurricula(paths.flatMap((path) => keys.map((k) => ({ path, k, member }))));
  }

  private async logCurricula(changes: { path: string; k: string; member: boolean | null }[]): Promise<number> {
    const evs: SrsEvent[] = [];
    for (const { path, k, member } of changes) {
      const { cid } = this.need(path);
      const had = this.state.canvases[cid]?.curriculum?.[k];
      if (member === null ? had === undefined : had === member) continue;
      evs.push(this.ev('canvas.curriculum', cid, { curriculum: k, member }));
    }
    await this.log(evs);
    if (evs.length) await this.gateAndExport();
    return evs.length;
  }

  /** Visible canvases with no curriculum label and no override, while the feature is on (listed so you can label them). */
  unlabelled(): string[] {
    if (!this.curriculaOn()) return [];
    return [...this.live.keys()].filter((p) => !this.hiddenBy(p, true) && this.curriculumOf(p) === 'unlabelled').sort();
  }

  /** Every canvas in the vault the plugin reads, with all its plugin metadata, for the browser. */
  browseCanvases(): BrowseCanvas[] {
    const groupsOf = new Map<string, string[]>();
    for (const [parent, names] of groupMembers(this.groups)) for (const n of names) {
      const p = this.pathOfName.get(n);
      if (p) groupsOf.set(p, [...(groupsOf.get(p) ?? []), parent]);
    }
    const undone = new Set(this.events.filter((e) => e.type === 'review.undone').flatMap((e) => (e.data.events as string[]) ?? []));
    const drills = new Map<string, number>();
    const missed = new Map<string, number>();
    for (const e of this.events) {
      if ((e.type !== 'drill' && e.type !== 'review') || !e.unit || undone.has(e.id)) continue;
      if (e.type === 'drill') drills.set(e.unit.id, (drills.get(e.unit.id) ?? 0) + 1);
      missed.set(e.unit.id, Array.isArray(e.data.missed) ? e.data.missed.length : 0);
    }
    const out: BrowseCanvas[] = [];
    for (const [path, fp] of this.live) {
      const c = this.canvasOf(path);
      const it = this.itemOf(path);
      const last = c?.reviews.filter((r) => !undone.has(r.event)).at(-1) ?? null;
      out.push({
        cid: c?.cid ?? null, path, name: path.split('/').pop()!.replace(/\.canvas$/, ''),
        state: c ? lifecycle(c) : 'draft',
        subjects: this.subjectsOf(path), groups: groupsOf.get(path) ?? [],
        curricula: this.curriculaOf(path), curriculum: this.curriculumOf(path),
        // The browser shows every canvas whatever its curriculum; `curriculum` says where it stands.
        hidden: this.hiddenBy(path, true),
        signedOff: c?.signoff?.at ?? null, signoffSource: c?.signoff?.source ?? null,
        queuedAt: c?.queued?.at ?? null, queueGroup: c?.queued?.group ?? null,
        due: it?.due ?? null, interval: it?.interval ?? null, reviews: it?.reviews ?? 0, lapses: it?.lapses ?? 0,
        lastReview: it?.lastReview ?? null, lastRating: last?.rating ?? null,
        drills: c ? drills.get(c.cid) ?? 0 : 0, missedLast: c ? missed.get(c.cid) ?? 0 : 0, nodes: fp.nodes.length,
        tags: this.tagsOf(path), addedTags: c?.tags ?? [], note: c?.note ?? null,
        changedSince: !!(c?.novelty.length),
        card: c ? this.schedule.items.get(c.cid)?.state ?? (this.schedule.items.has(c.cid) ? 'review' : null) : null,
        flag: c?.flag ?? null,
      });
    }
    return out.sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  /** Visible canvases outside the current curriculum, for the gate: they never hold a group back. */
  private otherCurriculum(): Set<string> {
    const out = new Set<string>();
    if (!this.curriculaOn()) return out;
    for (const p of this.live.keys()) if (this.outOfCurricula(p)) out.add(p);
    return out;
  }

  /** Tags written in the canvas, plus those you added in the browser (logged, `canvas.tagged`). */
  tagsOf(path: string): string[] {
    const own = this.tags.get(path) ?? [];
    const cid = this.state.paths[path];
    const added = cid ? this.state.canvases[cid]?.tags ?? [] : [];
    return added.length ? [...new Set([...own, ...added])] : own;
  }

  async setTag(paths: readonly string[], tag: string, on: boolean): Promise<number> {
    const t = tag.replace(/^#/, '').trim();
    if (!t) return 0;
    const evs: SrsEvent[] = [];
    for (const p of paths) {
      const { cid, c } = this.need(p);
      if (c.tags.includes(t) === on) continue;
      evs.push(this.ev('canvas.tagged', cid, { tag: t, on }));
    }
    await this.log(evs);
    if (evs.length) await this.gateAndExport();
    return evs.length;
  }

  /** Flag canvases: one colour each, or none. Logged; never written to the canvas. Returns how many changed. */
  async setFlag(paths: readonly string[], color: string | null): Promise<number> {
    if (color !== null && !FLAGS.includes(color)) throw new Error(`"${color}" is not a flag colour`);
    const evs: SrsEvent[] = [];
    for (const p of paths) {
      const c = this.canvasOf(p);
      if (c && c.flag !== color) evs.push(this.ev('flag', c.cid, { color }));
    }
    if (evs.length) await this.log(evs);
    return evs.length;
  }

  flagOf(path: string): string | null { return this.canvasOf(path)?.flag ?? null; }

  /**
   * Whether a rating of this canvas now counts for its schedule: New, learning, and due ones do.
   * A canvas not yet due is practice in a drill: its misses are kept, its schedule is not touched.
   */
  countsNow(path: string): boolean {
    const cid = this.state.paths[path];
    const it = cid ? this.schedule.items.get(cid) : undefined;
    if (!it) return false;
    return (it.state ?? 'review') !== 'review' || it.due <= this.today();
  }

  /** A drill was started: history only. */
  async drillStarted(query: string, n: number): Promise<void> { await this.log([this.ev('drill.started', null, { query, n })]); }

  async setNote(path: string, text: string): Promise<void> {
    const { cid, c } = this.need(path);
    if ((c.note ?? '') === text.trim()) return;
    await this.log([this.ev('canvas.note', cid, { text: text.trim() })]);
  }

  /** Tags on canvases that can be reviewed (queued, not hidden), with counts, most common first. */
  tagCounts(): { tag: string; n: number }[] {
    const n = new Map<string, number>();
    for (const cid of this.schedule.items.keys()) {
      const p = this.pathOf(cid);
      if (!p || this.hiddenBy(p)) continue;
      for (const t of this.tagsOf(p)) n.set(t, (n.get(t) ?? 0) + 1);
    }
    return [...n].map(([tag, k]) => ({ tag, n: k })).sort((a, b) => b.n - a.n || (a.tag < b.tag ? -1 : 1));
  }

  /** Review all matching now: every queued, unhidden canvas with all the tags, most overdue first. */
  matchingNow(wanted: readonly string[]): string[] {
    return [...this.schedule.items].filter(([cid]) => { const p = this.pathOf(cid); return p !== null && !this.hiddenBy(p) && hasAllTags(this.tagsOf(p), wanted); })
      .sort(([a, x], [b, y]) => (x.due < y.due ? -1 : x.due > y.due ? 1 : a < b ? -1 : 1)).map(([cid]) => cid);
  }

  // ---- Learn ----------------------------------------------------------------------------

  /** Deck ids a canvas belongs to: `s:<subject>` for each subject, `g:<parent>` for each group it is in. */
  decksOf(path: string): string[] {
    const out = this.subjectsOf(path).map((s) => `s:${s}`);
    const name = path.split('/').pop()!.replace(/\.canvas$/u, '');
    for (const [parent, members] of groupMembers(this.groups)) if (members.includes(name)) out.push(`g:${parent}`);
    return out;
  }

  /**
   * Whether a canvas is in the decks switched on. `off` lists deck ids switched off: a canvas is in when one of its
   * subjects is on and, if it belongs to groups, one of those groups is on too.
   */
  inDecks(path: string, off: ReadonlySet<string>): boolean {
    if (!off.size) return true;
    const decks = this.decksOf(path);
    const subj = decks.filter((d) => d.startsWith('s:'));
    const grp = decks.filter((d) => d.startsWith('g:'));
    return subj.some((d) => !off.has(d)) && (grp.length === 0 || grp.some((d) => !off.has(d)));
  }

  /**
   * The one queue: New, Learning and Due canvases, in session order. Every count shown anywhere
   * comes from here. `include` narrows it (decks, a drill); the active plan, hidden canvases and the daily
   * minutes apply as before; New canvases a day follow `scheduler.newPerDay` (0 = no limit).
   */
  learnQueue(include: (path: string) => boolean = () => true): CanvasQueue {
    const s = this.settings.scheduler;
    const today = this.today();
    const horizon = this.now() + s.learnAhead * 60_000;
    const plan = this.activePlan();
    const learning: QueueEntry[] = [], fresh: (QueueEntry & { k: string })[] = [], later: CanvasQueue['later'] = [];
    const due = new Map<string, ItemSchedule>();
    let newToday = 0;
    for (const [cid, it] of this.schedule.items) {
      if (it.first === today) newToday++;
      const path = this.pathOf(cid);
      if (path === null || !this.live.has(path) || this.hiddenBy(path)) continue;
      if (plan && !this.inPlan(path, plan)) continue;
      if (!include(path)) continue;
      const st = it.state ?? 'review';
      // A New card whose sign-off you undid stays out of Learn until you sign it off again (nothing in the log changes).
      if (st === 'new' && !this.state.canvases[cid]?.signoff) continue;
      if (st === 'new') fresh.push({ cid, path, bucket: 'new', at: null, k: this.state.canvases[cid]?.signoff?.at ?? '' });
      else if (st === 'learning' || st === 'relearning') {
        if (Date.parse(it.due_at!) <= horizon) learning.push({ cid, path, bucket: 'learning', at: it.due_at! });
        else if (it.due <= today) later.push({ cid, path, at: it.due_at! });
      } else if (it.due <= today) due.set(cid, it);
    }
    learning.sort((a, b) => (a.at! < b.at! ? -1 : a.at! > b.at! ? 1 : a.cid < b.cid ? -1 : 1));
    fresh.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : a.cid < b.cid ? -1 : 1));
    const pace = this.pace();
    const day = planDay(today, due, (cid) => this.live.get(this.pathOf(cid)!)?.nodes.length ?? 0, pace, plan ? plan.minutes : this.settings.daily.capMinutes, this.minutesUsed(pace.secondsPerNode));
    const newLeft = s.newPerDay > 0 ? Math.max(0, s.newPerDay - newToday) : Infinity;
    const newTaken = fresh.slice(0, newLeft === Infinity ? fresh.length : newLeft);
    const queue: QueueEntry[] = [...learning, ...day.today.map((x) => ({ cid: x.cid, path: this.pathOf(x.cid)!, bucket: 'due' as const, at: null })),
      ...newTaken.map(({ k: _k, ...e }) => e)];
    later.sort((a, b) => (a.at < b.at ? -1 : 1));
    return { queue, counts: { new: newTaken.length, learning: learning.length, due: day.today.length }, later, carried: day.carried.length + fresh.length - newTaken.length, over: day.carried.length };
  }

  /** The deck tree with counts per deck (each deck counted as if chosen alone, as Anki does). */
  deckTree(): DeckNode[] {
    const q = this.learnQueue();
    const count = (pred: (path: string) => boolean) => {
      const c = { new: 0, learning: 0, due: 0 };
      for (const e of q.queue) if (pred(e.path)) c[e.bucket]++;
      return c;
    };
    return this.subjectViews().map((v) => ({
      id: `s:${v.id}`, label: v.label, total: v.total,
      counts: count((p) => this.subjectsOf(p).includes(v.id)),
      children: v.groups.map((g) => {
        const paths = new Set(g.members.map((m) => m.path).filter((p): p is string => !!p));
        return { id: `g:${g.parent}`, label: g.parent, total: paths.size, counts: count((p) => paths.has(p)), children: [] };
      }),
    }));
  }

  /** Minutes until the next showing for each rating (a learning step, or whole days), for the rating buttons. */
  previewGaps(path: string, missed: readonly string[] = []): Record<string, number> {
    const cid = this.state.paths[path];
    if (!cid || !this.schedule.items.has(cid)) return {};
    const ratings = this.settings.scheduler.buttons === 'two' ? ['fail', 'pass'] : ['again', 'hard', 'good', 'easy'];
    const ts = this.nowIso();
    const own = this.eventsOf(cid);
    const stamp = { ...this.planStamp(path), ...this.cardStamp(path, missed) };
    const out: Record<string, number> = {};
    for (const rating of ratings) {
      const fake: SrsEvent = { v: 1, id: '~preview', ts, dev: this.files.dev, type: 'review', unit: { kind: 'canvas', id: cid }, data: { rating, ...stamp } };
      const it = scheduleAll([...own, fake], this.settings.scheduler, this.state.aliases).items.get(cid);
      if (it) out[rating] = it.due_at ? Math.max(0, (Date.parse(it.due_at) - this.now()) / 60_000) : daysBetween(this.today(), it.due) * 1440;
    }
    return out;
  }

  /** Today's plan. `wanted`: only canvases carrying all these tags (study by tag). */
  todayPlan(wanted: readonly string[] = []): DayPlan & { paths: Record<string, string>; outside: number } {
    const pace = this.pace();
    const plan = this.activePlan();
    const cap = plan ? plan.minutes : this.settings.daily.capMinutes;
    const want = wanted.map(normTag);
    let outside = 0;
    const items = new Map([...this.schedule.items].filter(([cid, it]) => {
      if ((it.state ?? 'review') !== 'review') return false; // New and learning canvases are counted by learnQueue
      const p = this.pathOf(cid);
      if (p === null || this.hiddenBy(p)) return false;
      if (plan && !this.inPlan(p, plan)) { if (it.due <= this.today()) outside++; return false; }
      return hasAllTags(this.tagsOf(p), want);
    }));
    const p = planDay(this.today(), items, (cid) => this.live.get(this.pathOf(cid)!)?.nodes.length ?? 0, pace, cap, this.minutesUsed(pace.secondsPerNode));
    const paths: Record<string, string> = {};
    for (const x of [...p.today, ...p.carried]) paths[x.cid] = this.pathOf(x.cid)!;
    return { ...p, paths, outside };
  }

  // ---- study plans -----------------------------------------------------------------

  plans(): StudyPlan[] { return Object.values(this.state.plans).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)); }
  activePlan(): StudyPlan | null { return this.state.active_plan ? this.state.plans[this.state.active_plan] ?? null : null; }
  inPlan(path: string, plan: StudyPlan): boolean { return inPlan(plan, this.subjectsOf(path), this.tagsOf(path)); }
  countInPlan(plan: StudyPlan): number { return [...this.live.keys()].filter((p) => !this.hiddenBy(p, plan.earlier === true) && this.inPlan(p, plan)).length; }

  /** A review under the active plan records the plan, and its exam date when it has one, so the interval cap replays the same. */
  private planStamp(path: string): { plan?: string; deadline?: string | null } {
    const plan = this.activePlan();
    if (!plan || !this.inPlan(path, plan)) return {};
    return plan.examCap && plan.deadline ? { plan: plan.id, deadline: plan.deadline } : { plan: plan.id };
  }

  async savePlan(plan: Omit<StudyPlan, 'id'> & { id?: string }, activate = true): Promise<StudyPlan> {
    const p: StudyPlan = { ...plan, id: plan.id || `p_${this.ids().toLowerCase()}`, tags: plan.tags.map(normTag) };
    if (!validPlan(p)) throw new Error('A plan needs a name, daily minutes above 0, and a deadline as YYYY-MM-DD or none.');
    const evs = [this.ev('plan.saved', null, { plan: p })];
    if (activate) evs.push(this.ev('plan.set', null, { active: p.id }));
    await this.log(evs);
    return p;
  }

  async deletePlan(id: string): Promise<void> { await this.log([this.ev('plan.deleted', null, { id })]); }
  async setActivePlan(id: string | null): Promise<void> { await this.log([this.ev('plan.set', null, { active: id })]); }

  /**
   * The active plan's state: days to the deadline (counting today), canvases in it, how many are
   * not yet signed off, and how many a day that leaves.
   */
  planProgress(): { plan: StudyPlan; daysLeft: number | null; total: number; toLearn: number; perDay: number | null } | null {
    const plan = this.activePlan();
    if (!plan) return null;
    let total = 0, toLearn = 0;
    for (const p of this.live.keys()) {
      if (this.hiddenBy(p) || !this.inPlan(p, plan)) continue;
      total++;
      const c = this.canvasOf(p);
      if (!c || !(c.queued || (c.signoff && !c.pending))) toLearn++;
    }
    const daysLeft = plan.deadline ? Math.max(0, daysBetween(this.today(), plan.deadline) + 1) : null;
    return { plan, daysLeft, total, toLearn, perDay: daysLeft ? Math.ceil(toLearn / daysLeft) : null };
  }

  /** Your edits judged while the canvas was closed here, not yet dismissed. */
  changedElsewhere(): { event: string; path: string; at: string; summary: unknown }[] {
    return this.events.filter((e) => e.type === 'change.detected' && e.data.origin === 'his-elsewhere' && !this.state.dismissed[e.id])
      .map((e) => ({ event: e.id, path: this.pathOf(e.unit!.id) ?? '?', at: e.ts, summary: e.data.summary }));
  }

  /** `earlier`: include canvases outside the current curriculum (for marking them); default follows the active plan. */
  groupViews(earlier?: boolean): GroupView[] {
    const { cleared } = gate(this.state, this.groups, this.pathOfName, this.hiddenSet(), this.ungrouped, this.otherCurriculum());
    const out: GroupView[] = [];
    for (const [parent, names] of groupMembers(this.groups)) {
      const all = names.map((name) => {
        const path = this.pathOfName.get(name) ?? null;
        const c = path ? this.canvasOf(path) : null;
        return { name, path, cid: c?.cid ?? null, state: (c ? lifecycle(c) : 'missing') as Lifecycle | 'missing' };
      });
      const members = all.filter((m) => !(m.path && this.hiddenBy(m.path, earlier)));
      out.push({ parent, cleared: cleared.includes(parent), members, hidden: all.length - members.length });
    }
    return out;
  }

  /**
   * The Inbox: canvases Claude changed since your sign-off, canvases Claude wrote that you have
   * never signed off, and changes from outside Obsidian with no stamp that the setting holds.
   * Newest first. Hidden and not-current canvases are left out, like everywhere else.
   */
  claudeWork(): ClaudeWork[] {
    const out: ClaudeWork[] = [];
    for (const c of Object.values(this.state.canvases)) {
      const path = c.path;
      // Every curriculum; hidden by its file, the visibility
      // settings or the Hide button still stays out.
      if (path === null || !this.live.has(path) || this.hiddenBy(path, true)) continue;
      const base = { path, cid: c.cid, queued: c.queued !== null, subject: this.subjectOf(path) };
      if (c.pending && (c.pending.origin === 'claude' || c.pending.origin === 'outside-unstamped')) {
        const s = (c.pending.summary ?? {}) as Record<string, unknown>;
        const n = (k: string) => (typeof s[k] === 'number' ? (s[k] as number) : 0);
        out.push({ ...base, kind: c.pending.origin === 'claude' ? 'changed' : 'held', at: c.pending.at,
          nodes: { added: n('added'), removed: n('removed'), edited: n('edited') } });
      } else if (!c.signoff) {
        const stamp = (this.json.get(path) as { claude_write?: { at?: unknown } } | undefined)?.claude_write;
        if (stamp && typeof stamp === 'object') out.push({ ...base, kind: 'new', at: typeof stamp.at === 'string' ? stamp.at : '', nodes: null });
      }
    }
    return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.path < b.path ? -1 : 1));
  }

  /** Vault check: problems in the log or the vault, shown with Subjects, not in the Inbox. */
  vaultCheck(): { findings: Finding[]; notices: string[] } {
    const notices: string[] = [];
    if (this.readOnly) notices.push(`Read only: ${this.readOnly}`);
    if (this.loaded.incomplete.length) notices.push(`Waiting for sync from: ${this.loaded.incomplete.join(', ')}. Counts may be incomplete.`);
    for (const f of this.loaded.findings) notices.push(`${f.file}: ${f.problem}`);
    for (const f of this.state.findings) notices.push(`log: ${f.problem}`);
    // Hidden canvases leave the Inbox too; a finding about only hidden canvases goes with them.
    const findings = this.findings.map((f) => {
      const paths = f.paths.filter((p) => !this.hiddenBy(p));
      const message = f.kind === 'outside-groups'
        ? `${paths.length} canvases are linked by no parent in their subject: ${this.subjects.orphans === 'wait' ? 'they wait until a parent links them' : 'each joins the queue when you review it'}`
        : f.message;
      return { ...f, paths, message };
    }).filter((f, i) => f.paths.length || !this.findings[i].paths.length);
    return { findings, notices };
  }

  /** What changed since your last sign-off, node by node, before and after. */
  whatChanged(path: string): WhatChanged | null {
    const c = this.canvasOf(path);
    const json = this.json.get(path);
    if (!c?.signoff?.fingerprint || !json) return null;
    const old = c.signoff.fingerprint;
    const d = diffFingerprints(old, this.fp(path, json), this.settings.novelty);
    if (d.verdict === 'none') return { nodes: [], edges: [], sinceSignoff: c.signoff.at };
    const raw = (fp: Fingerprint, key: string | undefined) => {
      const n = key ? fp.nodes.find((x) => x.key === key) : undefined;
      return n ? describe(n) : null;
    };
    const liveFp = this.fp(path, json);
    const nodes: ChangedNode[] = d.nodes.map((n) => ({
      change: n.change, share: n.share,
      before: n.change === 'added' ? null : raw(old, n.key),
      after: n.change === 'removed' ? null : raw(liveFp, n.change === 'added' ? n.key : n.liveKey),
    }));
    return { nodes, edges: d.edges, sinceSignoff: c.signoff.at };
  }

  // ---- internals -------------------------------------------------------------------------------

  /** Log events that are not about canvases (language cards): same log, same safety rules. Returns them as logged. */
  async logOther(items: readonly { type: string; unit: { kind: string; id: string } | null; data: Record<string, unknown> }[]): Promise<SrsEvent[]> {
    const evs = items.map((x) => ({ ...this.ev(x.type, null, x.data), unit: x.unit }));
    await this.log(evs);
    return evs;
  }

  /** A fresh id from the log's id source (ULID by default). */
  newId(): string { return this.ids(); }

  private ev(type: string, cid: string | null, data: Record<string, unknown>): SrsEvent {
    return { v: 1, id: this.ids(), ts: localIso(this.now(), this.offset()), dev: this.files.dev, type, unit: cid ? { kind: 'canvas', id: cid } : null, data };
  }

  private async log(evs: SrsEvent[]): Promise<void> {
    if (!evs.length) return;
    if (this.readOnly) throw new Error(`Read only: ${this.readOnly}`);
    await this.files.append(evs, this.today());
    // New events from this device normally sort after everything held (ids rise with the clock), so
    // appending them is the merge. Only when one does not (a clock set back, or ids from a test) is
    // the full merge run, which re-serialises the whole log and grows with it.
    const last = this.events.length ? this.events[this.events.length - 1].id : '';
    const inOrder = evs.every((e, i) => e.id > (i ? evs[i - 1].id : last));
    this.events = inOrder ? [...this.events, ...evs] : mergeLogs([this.events, evs]).events;
    this.recompute(inOrder ? evs : null);
  }

  /**
   * Replay the log into state, settings and schedule. With `added` (events just appended in order),
   * only the canvases they touch are rescheduled: the scheduler keeps each canvas apart, so the
   * others cannot change. Anything that could reach every canvas (a setting, a new alias) or an
   * out-of-order merge reschedules everything, as a start-up does.
   */
  private recompute(added: readonly SrsEvent[] | null = null): void {
    const aliasesBefore = this.state ? stableStringify(this.state.aliases) : null;
    this.state = replay(this.events);
    this.settings = settingsFrom(this.state, this.schedulerDefaults);
    const sameAliases = aliasesBefore === stableStringify(this.state.aliases);
    if (!added || !this.schedule || !sameAliases || added.some((e) => e.type === 'setting.set')) {
      this.schedule = scheduleAll(this.events, this.settings.scheduler, this.state.aliases);
      return;
    }
    const aliases = this.state.aliases;
    const resolve = (c: string) => { for (let i = 0; i < 64 && aliases[c]; i++) c = aliases[c]; return c; };
    const touched = new Set<string>();
    const byId = new Map<string, SrsEvent>();
    for (const e of added) {
      if (e.unit?.kind === 'canvas') touched.add(resolve(e.unit.id));
      if (e.type === 'review.undone') {
        if (!byId.size) for (const x of this.events) byId.set(x.id, x);
        for (const id of (e.data.events as unknown[]) ?? []) { const u = typeof id === 'string' ? byId.get(id)?.unit : undefined; if (u?.kind === 'canvas') touched.add(resolve(u.id)); }
      }
    }
    if (!touched.size) return;
    const items = new Map(this.schedule.items);
    for (const cid of touched) {
      const it = scheduleAll(this.eventsOf(cid), this.settings.scheduler, aliases).items.get(cid);
      if (it) items.set(cid, it); else items.delete(cid);
    }
    this.schedule = { ...this.schedule, items };
  }

  /** Exact, unique fingerprint matches between signed-off canvases whose file is gone and candidate paths. */
  private matchMoves(only: string[] | null, candidates: string[]): { cid: string; path: string }[] {
    const lost = Object.values(this.state.canvases).filter((c) => c.path !== null && isTracked(c.path) && !this.json.has(c.path)
      && c.signoff?.fingerprint && (only === null || only.includes(c.cid)));
    const found = candidates.filter((p) => this.live.has(p)).map((p) => ({ path: p, fp: this.live.get(p)! }));
    if (!lost.length || !found.length) return [];
    return findMoved(lost.map((c) => ({ cid: c.cid, fp: c.signoff!.fingerprint! })), found).moved;
  }

  private updateVault(path: string, json: Record<string, unknown> | null): void {
    this.indexMeta(path, json);
    if (json) {
      this.json.set(path, json);
      const row = rowFromCanvas(path, json);
      if (row) this.rows.set(path, row); else this.rows.delete(path);
      if (isTracked(path)) this.live.set(path, fingerprint(path, json));
    } else {
      this.json.delete(path);
      this.rows.delete(path);
      this.live.delete(path);
    }
    this.pathOfName = new Map();
    for (const p of [...this.rows.keys()].sort()) {
      const name = p.slice(p.lastIndexOf('/') + 1).replace(/\.canvas$/, '');
      if (p.startsWith('year 4/') && !this.pathOfName.has(name)) this.pathOfName.set(name, p);
    }
    this.groups = computeGroups([...this.rows.values()], this.scope, { allParents: this.allParents });
  }

  private indexMeta(path: string, json: Record<string, unknown> | null): void {
    if (json && hiddenByFrontmatter(json)) this.hiddenFm.add(path); else this.hiddenFm.delete(path);
    if (json) this.tags.set(path, canvasTags(json)); else this.tags.delete(path);
    if (json) this.curricula.set(path, canvasCurricula(json)); else this.curricula.delete(path);
  }

  private fp(path: string, json: Record<string, unknown>): Fingerprint {
    const fp = fingerprint(path, json, this.state.paths[path]);
    this.live.set(path, fp);
    return fp;
  }

  private need(path: string): { cid: string; json: Record<string, unknown>; c: CanvasState } {
    const cid = this.state.paths[path];
    const json = this.json.get(path);
    if (!cid || !json) throw new Error(`${path} is not a tracked canvas`);
    return { cid, json, c: this.state.canvases[cid] };
  }

  /** Judge one canvas against its sign-off and log what it means. */
  private async judge(path: string, wasOpenHere: boolean): Promise<void> {
    const c = this.canvasOf(path);
    const json = this.json.get(path);
    if (!c || !json || !c.signoff?.fingerprint) return; // never signed off: Draft, edits are free
    const live = this.fp(path, json);
    if (live.content_hash === c.last_hash) {
      // Same content, new stamp (e.g. Claude wrote only frontmatter): adopt the stamp, or your next edit would be blamed on Claude.
      if (live.claude_write_id !== c.signoff.claude_write_id) await this.log([this.ev('stamp.seen', c.cid, { claude_write_id: live.claude_write_id, content_hash: live.content_hash })]);
      return;
    }
    // A link that names a file which no longer exists, rewritten to one that does, followed a rename.
    const relinked = (o: string, n: string) => !this.linkResolves(o, path) && this.linkResolves(n, path);
    const d = diffFingerprints(c.signoff.fingerprint, live, this.settings.novelty, relinked);
    const origin = changeOrigin(c.signoff.claude_write_id, live.claude_write_id, wasOpenHere, this.settings.origin);
    const action = changeAction(origin, d);
    const relinks = d.relinks.map((r) => ({ from: r.from, to: r.to }));
    if (action === 'nothing') {
      // Only links that followed a rename: no schedule effect, but logged (nothing silent) and the baseline moves on,
      // unless a change awaits your sign-off (that baseline must stay what you signed).
      if (relinks.length && !c.pending) await this.log([this.ev('change.relinked', c.cid, { content_hash: live.content_hash, relinks, fingerprint: live })]);
      return;
    }
    const summary = {
      verdict: d.verdict, added: d.nodes.filter((n) => n.change === 'added').length, removed: d.nodes.filter((n) => n.change === 'removed').length,
      edited: d.nodes.filter((n) => n.change === 'edited').length, edges: d.edges.length, canvas_share: d.canvasShare,
    };
    const base = { content_hash: live.content_hash, summary, settings: d.settings, ...(relinks.length ? { relinks } : {}) };
    if (action === 'quiet') {
      // Kept against the last counted version, not replaced: small edits add up until they count.
      await this.log([this.ev('change.quiet', c.cid, base)]);
      return;
    }
    // Edited cards (old id -> live id), so the scheduler starts just those again (step 13). Added and removed cards follow the fingerprint.
    const oldId = new Map(c.signoff.fingerprint.nodes.map((n) => [n.key, n.id]));
    const liveId = new Map(live.nodes.map((n) => [n.key, n.id]));
    const cardsReset = d.nodes.filter((n) => n.change === 'edited' && !n.markupOnly && (n.effect !== 'none' || n.strengthCut > 0))
      .map((n) => liveId.get(n.liveKey ?? n.key) ?? oldId.get(n.key)).filter((x): x is string => !!x);
    const data: Record<string, unknown> = { ...base, origin, action, effect: scheduleEffect(d), cards_reset: cardsReset };
    if (action === 'apply') data.fingerprint = live;
    await this.log([this.ev('change.detected', c.cid, data)]);
  }

  /**
   * Hold queue joins while a rename settles. A folder rename reaches the engine as many events
   * (the folder, each file, each link Obsidian rewrites), and the subject settings change with them; in
   * between, paths and settings disagree, and the gate could join canvases to the queue by mistake. While
   * held, nothing joins and status.json waits; releaseGate runs the gate once on the settled state.
   */
  holdGate(): void { this.gateHeld = true; }

  async releaseGate(): Promise<void> {
    if (!this.gateHeld) return;
    this.gateHeld = false;
    if (!this.readOnly) await this.gateAndExport();
  }

  get gateIsHeld(): boolean { return this.gateHeld; }

  private gateHeld = false;

  private async gateAndExport(): Promise<void> {
    if (this.gateHeld) return;
    const g = gate(this.state, this.groups, this.pathOfName, this.hiddenSet(), this.ungrouped, this.otherCurriculum());
    const evs: SrsEvent[] = [];
    for (const parent of g.cleared) if (!(parent in this.state.groups_cleared)) evs.push(this.ev('group.cleared', null, { parent }));
    for (const j of g.joins) evs.push(this.ev('queue.join', j.cid, { group: j.group }));
    if (!this.subjects.waitForGroup) {
      // SPEC 16.2: sign-off makes a New card at once; the group gate is only a setting now.
      const joining = new Set(g.joins.map((j) => j.cid));
      const hidden = this.hiddenSet();
      for (const c of Object.values(this.state.canvases).sort((a, b) => (a.cid < b.cid ? -1 : 1))) {
        if (joining.has(c.cid) || c.path === null || hidden.has(c.path) || lifecycle(c) !== 'reviewed') continue;
        evs.push(this.ev('queue.join', c.cid, { group: 'signoff' }));
      }
    }
    if (evs.length) await this.log(evs);
    const due = (cid: string) => this.schedule.items.get(cid)?.due ?? null;
    await this.files.writeStatus(statusExport(this.state, this.groups, this.pathOfName, localIso(this.now(), this.offset()), due, this.hiddenFm,
      (p) => this.curriculumOf(p)));
  }
}

function describe(n: FpNode): string {
  if (n.kind === 'text') return n.raw;
  if (n.kind === 'file') return `${n.portal ? 'portal' : 'file'}: ${n.file}`;
  return `${n.type}: ${n.data}`;
}
