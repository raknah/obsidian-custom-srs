/**
 * Change detection between a signed-off fingerprint and the live canvas, and what
 * to do about it given who made the change. Pure.
 *
 * Every number is a setting. The settings in force are returned with each result so the caller can
 * log them with `change.detected` and tune them on real reviews.
 */
import { textOf, withoutOtherSources, type FpEdge, type FpNode, type FpText, type Fingerprint } from './fingerprint.ts';
import { jaccard, levSimilarity, levenshtein, tokens } from './similarity.ts';

export interface NoveltySettings {
  /** SPEC 7.1: fuzzy match at or above this normalised Levenshtein similarity (DEFAULT). */
  fuzzyThreshold: number;
  /** SPEC 7.1: token Jaccard shortlist before Levenshtein is computed (my DEFAULT). */
  jaccardShortlist: number;
  /** SPEC 7.2: quiet when the change is under this share of the canvas's core text (DEFAULT)... */
  quietCanvasShare: number;
  /** ...and, with quietRule 'canvas-and-node' (SETTLED), under this share of every node touched (DEFAULT). */
  quietNodeShare: number;
  quietRule: 'canvas' | 'canvas-and-node';
  /** SPEC 7.3 (DEFAULTs): edit over editBigShare is due in editBigDays, from quietNodeShare up in editSmallDays. */
  editBigShare: number;
  editBigDays: number;
  editSmallDays: number;
  addedDays: number;
  /** SPEC 7.3: edge or link change (OPEN). */
  edgeDays: number;
  /** SPEC 6: a markup-only change weighs this share of the node (DEFAULT). */
  markupWeight: number;
}

/** What NoveltySettings are when you have set nothing. */
export const DEFAULT_NOVELTY: Readonly<NoveltySettings> = Object.freeze({
  fuzzyThreshold: 0.6,
  jaccardShortlist: 0.2,
  quietCanvasShare: 0.03,
  quietNodeShare: 0.03,
  quietRule: 'canvas-and-node',
  editBigShare: 0.15,
  editBigDays: 1,
  editSmallDays: 3,
  addedDays: 1,
  edgeDays: 3,
  markupWeight: 0.01,
});

export interface Match { old: string; live: string; how: 'id' | 'exact' | 'fuzzy'; score: number }

export interface NodeChange {
  change: 'added' | 'removed' | 'edited';
  /** Old fingerprint key (edited, removed) or live key (added). */
  key: string;
  /** Live key of an edited node. */
  liveKey?: string;
  /** Share of the node's core text that changed; 1 for added and removed. */
  share: number;
  changedChars: number;
  markupOnly: boolean;
  linkChanged: boolean;
  /** Schedule effect, set only when the verdict is 'changed': 'new' (asked as new), 'lapse' (a correction). */
  effect: 'new' | 'lapse' | 'none';
  dueWithinDays: number | null;
  /** Strength is cut by this share. */
  strengthCut: number;
}

export interface EdgeChange {
  change: 'added' | 'removed' | 'recoloured' | 'relabelled';
  from: string;
  to: string;
  before?: { color: string | null; label: string | null };
  after?: { color: string | null; label: string | null };
}

export interface DiffResult {
  verdict: 'none' | 'quiet' | 'changed';
  matches: Match[];
  nodes: NodeChange[];
  edges: EdgeChange[];
  changedChars: number;
  nChars: number;
  canvasShare: number;
  /** Earliest due date the change asks for, in days; null when nothing is scheduled. */
  dueWithinDays: number | null;
  settings: NoveltySettings;
  /** Links that only followed a rename (old key, old target, new target): not counted as a change. */
  relinks: { key: string; from: string; to: string }[];
  /** Cards where a source line went or came and nothing else changed: not counted as a change. */
  sourceOnly: string[];
}

/**
 * True when a link target changed only because the file it named was renamed or moved: the old target
 * no longer resolves and the new one does. Obsidian rewrites links in every canvas when a linked note,
 * image or canvas is renamed ("Automatically update internal links"); that rewrite is not your edit.
 */
export type Relinked = (oldTarget: string, newTarget: string) => boolean;

/**
 * Pair each old-only link with the first new-only one that `relinked` accepts; null if any is left unpaired. The lists
 * are in the order written: sorted, two renamed files could be paired crosswise and look like an edit.
 */
function pairRelinks(oldLinks: string[], newLinks: string[], relinked: Relinked): [string, string][] | null {
  const newOnly = [...newLinks];
  const oldOnly: string[] = [];
  for (const o of oldLinks) { const i = newOnly.indexOf(o); if (i >= 0) newOnly.splice(i, 1); else oldOnly.push(o); }
  if (oldOnly.length !== newOnly.length) return null;
  const pairs: [string, string][] = [];
  for (const o of oldOnly) {
    const i = newOnly.findIndex((n) => relinked(o, n));
    if (i < 0) return null;
    pairs.push([o, newOnly.splice(i, 1)[0]]);
  }
  return pairs;
}

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The raw text with each new link target put back to the old one, inside [[ ]] only. */
const swapLinks = (raw: string, pairs: [string, string][]) => pairs.reduce(
  (t, [o, n]) => t.replace(new RegExp(`\\[\\[${escRe(n)}(?=\\.canvas|[|#\\]])`, 'g'), `[[${o}`), raw);

/** SPEC 7.1: same id and kind, then exact content, then fuzzy text, greedy by best score. */
function matchNodes(old: FpNode[], live: FpNode[], s: NoveltySettings = DEFAULT_NOVELTY): Match[] {
  const matches: Match[] = [];
  const freeOld = new Set(old.map((n) => n.key));
  const freeLive = new Set(live.map((n) => n.key));
  const take = (o: string, l: string, how: Match['how'], score: number) => {
    matches.push({ old: o, live: l, how, score });
    freeOld.delete(o);
    freeLive.delete(l);
  };

  const liveById = new Map<string, FpNode>();
  for (const n of live) if (!liveById.has(n.id)) liveById.set(n.id, n);
  for (const o of old) {
    const l = liveById.get(o.id);
    if (l && l.kind === o.kind && freeLive.has(l.key)) take(o.key, l.key, 'id', 1);
  }

  const exactSig = (n: FpNode) =>
    n.kind === 'text' ? `t|${n.text_hash}` : n.kind === 'file' ? `f|${n.file}|${n.portal}` : `o|${n.type}|${n.data}`;
  const pool = new Map<string, string[]>();
  for (const l of live) {
    if (!freeLive.has(l.key)) continue;
    const k = exactSig(l);
    pool.set(k, [...(pool.get(k) ?? []), l.key]);
  }
  for (const o of old) {
    if (!freeOld.has(o.key)) continue;
    const l = pool.get(exactSig(o))?.find((k) => freeLive.has(k));
    if (l) take(o.key, l, 'exact', 1);
  }

  const oldText = old.filter((n): n is FpText => n.kind === 'text' && freeOld.has(n.key));
  const liveText = live.filter((n): n is FpText => n.kind === 'text' && freeLive.has(n.key));
  const liveTokens = new Map(liveText.map((n) => [n.key, tokens(n.text)]));
  const pairs: { o: string; l: string; score: number }[] = [];
  for (const o of oldText) {
    const ot = tokens(o.text);
    for (const l of liveText) {
      if (jaccard(ot, liveTokens.get(l.key)!) < s.jaccardShortlist) continue;
      const score = levSimilarity(o.text, l.text);
      if (score >= s.fuzzyThreshold) pairs.push({ o: o.key, l: l.key, score });
    }
  }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  pairs.sort((a, b) => b.score - a.score || cmp(a.o, b.o) || cmp(a.l, b.l));
  for (const p of pairs) if (freeOld.has(p.o) && freeLive.has(p.l)) take(p.o, p.l, 'fuzzy', p.score);
  return matches;
}

const coreLen = (n: FpNode) => (n.kind === 'text' ? n.text.length : 0);
/** Two text cards as they are compared. Where they differ, the source lines the hashes still count are left out of both. */
function forDiff(o: FpText, l: FpText): [FpText, FpText] {
  if ((o.text === l.text && o.markup_hash === l.markup_hash) || typeof o.raw !== 'string' || typeof l.raw !== 'string') return [o, l];
  const a = withoutOtherSources(o.raw), b = withoutOtherSources(l.raw);
  if (a === o.raw && b === l.raw) return [o, l];
  const as = (n: FpText, raw: string): FpText => { const t = textOf(raw); return { ...n, raw, text: t.text, markup_hash: t.markup_hash, links: [...t.links].sort() }; };
  return [as(o, a), as(l, b)];
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** How one matched pair changed, or null when it did not. */
function nodeDelta(was: FpNode, is: FpNode, s: NoveltySettings, relinked: Relinked | null, relinks: [string, string][]) {
  const [o, l] = was.kind === 'text' && is.kind === 'text' ? forDiff(was, is) : [was, is];
  let changedChars = 0, share = 0, markupOnly = false, linkChanged = false;
  if (o.kind === 'text' && l.kind === 'text') {
    // Links that only followed a rename: compare as if the live node still named the old targets.
    const pairs = !sameList(o.links, l.links) && relinked && typeof o.raw === 'string' && typeof l.raw === 'string' ? pairRelinks(textOf(o.raw).links, textOf(l.raw).links, relinked) : null;
    const back = pairs && typeof l.raw === 'string' ? textOf(swapLinks(l.raw, pairs)) : null;
    const lText = back ? back.text : l.text;
    const sameMarkup = (back ? back.markup_hash : l.markup_hash) === o.markup_hash;
    if (o.text !== lText) {
      changedChars = levenshtein(o.text, lText);
      share = changedChars / Math.max(o.text.length, lText.length, 1);
    } else if (!sameMarkup) {
      markupOnly = true;
      share = s.markupWeight;
      changedChars = s.markupWeight * o.text.length;
    }
    linkChanged = !sameList(o.links, l.links) && !pairs;
    if (pairs) relinks.push(...pairs);
  } else if (o.kind === 'file' && l.kind === 'file') {
    const followed = o.file !== l.file && o.portal === l.portal && o.file !== null && l.file !== null && !!relinked?.(o.file, l.file);
    linkChanged = !followed && (o.file !== l.file || o.portal !== l.portal);
    if (followed) relinks.push([o.file!, l.file!]);
    // The note this card shows was edited. Unknown on either side (not read) is not a change.
    if (!linkChanged && o.note !== undefined && l.note !== undefined && o.note !== l.note) {
      const max = Math.max(o.note.length, l.note.length, 1);
      // A whole long note: by words, since letter by letter takes seconds.
      share = o.note.length * l.note.length > 4e6 ? 1 - jaccard(tokens(o.note), tokens(l.note)) : levenshtein(o.note, l.note) / max;
      changedChars = Math.round(share * max);
    }
  } else if (o.kind === 'other' && l.kind === 'other') {
    linkChanged = o.data !== l.data || o.type !== l.type;
  }
  return share || linkChanged ? { changedChars, share, markupOnly, linkChanged } : null;
}

/** Edge differences, keyed by old node keys. Edges of an added or removed node belong to that node's change. */
function edgeChanges(old: Fingerprint, live: Fingerprint, liveToOld: Map<string, string>, removed: Set<string>): EdgeChange[] {
  const byEnds = (es: FpEdge[], map: (k: string) => string) => {
    const m = new Map<string, FpEdge[]>();
    for (const e of es) {
      const k = JSON.stringify([map(e.from), map(e.to)]);
      m.set(k, [...(m.get(k) ?? []), e]);
    }
    return m;
  };
  const oldE = byEnds(old.edges.filter((e) => !removed.has(e.from) && !removed.has(e.to)), (k) => k);
  const liveE = byEnds(live.edges.filter((e) => liveToOld.has(e.from) && liveToOld.has(e.to)), (k) => liveToOld.get(k)!);
  const out: EdgeChange[] = [];
  for (const k of new Set([...oldE.keys(), ...liveE.keys()])) {
    const [from, to] = JSON.parse(k) as [string, string];
    const a = [...(oldE.get(k) ?? [])], b = [...(liveE.get(k) ?? [])];
    for (let i = a.length - 1; i >= 0; i--) {
      const j = b.findIndex((e) => e.color === a[i].color && e.label === a[i].label);
      if (j >= 0) { a.splice(i, 1); b.splice(j, 1); }
    }
    while (a.length && b.length) {
      const x = a.shift()!, y = b.shift()!;
      const before = { color: x.color, label: x.label }, after = { color: y.color, label: y.label };
      if (x.color !== y.color) out.push({ change: 'recoloured', from, to, before, after });
      if (x.label !== y.label) out.push({ change: 'relabelled', from, to, before, after });
    }
    for (const x of a) out.push({ change: 'removed', from, to, before: { color: x.color, label: x.label } });
    for (const y of b) out.push({ change: 'added', from, to, after: { color: y.color, label: y.label } });
  }
  return out;
}

/**
 * Everything that changed from `old` (what you signed) to `live`, node by node and edge by edge, with the verdict
 * (none, quiet, changed) and what it asks of the schedule. `relinked`: links Obsidian rewrote after a rename, which are no edit.
 */
export function diffFingerprints(old: Fingerprint, live: Fingerprint, settings: Partial<NoveltySettings> = {}, relinked: Relinked | null = null): DiffResult {
  const s: NoveltySettings = { ...DEFAULT_NOVELTY, ...settings };
  const matches = matchNodes(old.nodes, live.nodes, s);
  const oldByKey = new Map(old.nodes.map((n) => [n.key, n]));
  const liveByKey = new Map(live.nodes.map((n) => [n.key, n]));
  const liveToOld = new Map(matches.map((m) => [m.live, m.old]));
  const matchedOld = new Set(matches.map((m) => m.old));
  const blank = { effect: 'none' as const, dueWithinDays: null, strengthCut: 0 };

  const nodes: NodeChange[] = [];
  const relinks: DiffResult['relinks'] = [], sourceOnly: string[] = [];
  for (const m of matches) {
    const found: [string, string][] = [];
    const o = oldByKey.get(m.old)!, l = liveByKey.get(m.live)!, d = nodeDelta(o, l, s, relinked, found);
    if (!d && !found.length && o.kind === 'text' && l.kind === 'text' && (o.text_hash !== l.text_hash || o.markup_hash !== l.markup_hash)) sourceOnly.push(m.old);
    for (const [from, to] of found) relinks.push({ key: m.old, from, to });
    if (d) nodes.push({ change: 'edited', key: m.old, liveKey: m.live, ...d, ...blank });
  }
  for (const o of old.nodes) if (!matchedOld.has(o.key)) {
    nodes.push({ change: 'removed', key: o.key, share: 1, changedChars: coreLen(o), markupOnly: false, linkChanged: false, ...blank });
  }
  for (const l of live.nodes) if (!liveToOld.has(l.key)) {
    nodes.push({ change: 'added', key: l.key, share: 1, changedChars: coreLen(l), markupOnly: false, linkChanged: false, ...blank });
  }
  const removed = new Set(nodes.filter((n) => n.change === 'removed').map((n) => n.key));
  const edges = edgeChanges(old, live, liveToOld, removed);

  const changedChars = nodes.reduce((t, n) => t + n.changedChars, 0);
  const nChars = old.n_chars;
  const canvasShare = changedChars / Math.max(nChars, 1);
  const structural = edges.length > 0 || nodes.some((n) => n.change !== 'edited' || n.linkChanged);
  const smallEverywhere = s.quietRule === 'canvas' || nodes.every((n) => n.share < s.quietNodeShare);
  const verdict: DiffResult['verdict'] =
    nodes.length === 0 && edges.length === 0 ? 'none'
      : !structural && canvasShare < s.quietCanvasShare && smallEverywhere ? 'quiet'
        : 'changed';

  let due: number | null = null;
  const sooner = (d: number) => { due = due === null ? d : Math.min(due, d); return d; };
  if (verdict === 'changed') {
    for (const n of nodes) {
      if (n.change === 'added') {
        n.effect = 'new';
        n.dueWithinDays = sooner(s.addedDays);
      } else if (n.change === 'edited') {
        if (!n.markupOnly && n.share >= s.quietNodeShare) {
          n.effect = 'lapse';
          n.strengthCut = n.share;
          n.dueWithinDays = n.share > s.editBigShare ? s.editBigDays : s.editSmallDays;
        }
        if (n.linkChanged) n.dueWithinDays = Math.min(n.dueWithinDays ?? s.edgeDays, s.edgeDays);
        if (n.dueWithinDays !== null) sooner(n.dueWithinDays);
      }
    }
    if (edges.length) sooner(s.edgeDays);
  }
  return { verdict, matches, nodes, edges, changedChars, nChars, canvasShare, dueWithinDays: due, settings: s, relinks, sourceOnly };
}

/**
 * Who changed the canvas.
 *  - claude:            the stamp differs from the one signed off.
 *  - your:               stamp unchanged, canvas open here.
 *  - your-elsewhere:     stamp unchanged, canvas closed here (e.g. synced from another device); listed
 *                       in the Changed elsewhere line, otherwise treated as your.
 *  - outside-unstamped: as your-elsewhere, but the setting holds such changes for sign-off.
 */
export type ChangeOrigin = 'claude' | 'his' | 'his-elsewhere' | 'outside-unstamped';

export interface OriginSettings {
  /** Stamp unchanged and the canvas closed here when it changed. 'your' is the DEFAULT. */
  unstampedClosed: 'his' | 'inbox';
}
export const DEFAULT_ORIGIN: Readonly<OriginSettings> = Object.freeze({ unstampedClosed: 'his' });

/** Who made the change, from the two Claude stamps and whether the canvas is open here. See ChangeOrigin. */
export function changeOrigin(signedStamp: string | null, liveStamp: string | null, openInObsidian: boolean,
  s: OriginSettings = DEFAULT_ORIGIN): ChangeOrigin {
  if (liveStamp !== signedStamp) return 'claude';
  if (openInObsidian) return 'his';
  return s.unstampedClosed === 'his' ? 'his-elsewhere' : 'outside-unstamped';
}

/**
 * What to do with a detected change. Lifecycle states are derived from the log in step 5; this says
 * only the action. A change by Claude or an unknown writer waits for your sign-off: the old schedule stands.
 *  - nothing:       no content change (a stamp alone, layout, frontmatter).
 *  - quiet:         your typo-size edit; replace the stored fingerprint, log `change.quiet`.
 *  - apply:         your real edit (here or elsewhere); apply the diff's schedule effects now.
 *  - await-signoff: unreviewed (Claude's write, or an unstamped change held by the setting).
 *                   Not yet queued: back to the first-pass backlog. Queued: due now; that review is
 *                   the re-sign-off.
 */
export type ChangeAction = 'nothing' | 'quiet' | 'apply' | 'await-signoff';

/** What to do about a change by that writer. See ChangeAction. */
export function changeAction(origin: ChangeOrigin, d: DiffResult): ChangeAction {
  if (d.verdict === 'none') return 'nothing';
  if (origin === 'claude' || origin === 'outside-unstamped') return 'await-signoff';
  return d.verdict === 'quiet' ? 'quiet' : 'apply';
}

/**
 * The part of a diff the scheduler needs, logged as `effect` in `change.detected` and in a sign-off
 * that follows a change. Canvas-level strength cut: the largest share among the nodes treated as a
 * lapse (DEFAULT: the item is a whole canvas in v1, and the most rewritten node is what you may now
 * recall wrongly). Null when the diff schedules nothing.
 */
export interface ScheduleEffect {
  due_within_days: number | null; strength_cut: number;
  /** The due date stays exactly where it was: a redesign into atomics, or cards only taken away. */
  keep_due?: true;
}
/** An effect that leaves the due date alone. */
export const KEEP_DUE: Readonly<ScheduleEffect> = Object.freeze({ due_within_days: null, strength_cut: 0, keep_due: true });

/** The effect to log for a diff. See ScheduleEffect. */
export function scheduleEffect(d: DiffResult): ScheduleEffect | null {
  if (d.verdict !== 'changed') return null;
  const cut = d.nodes.reduce((m, n) => Math.max(m, n.strengthCut), 0);
  if (d.dueWithinDays === null && cut === 0) return null;
  return { due_within_days: d.dueWithinDays, strength_cut: cut };
}
