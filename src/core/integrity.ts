/**
 * Start-up reconciliation and integrity check, the gate, and the status export.
 * Pure: the caller lists and reads the canvases, appends the returned events and shows the findings.
 * Identity events (first sight, a move followed by an exact unique fingerprint match) are returned
 * for logging; every other problem is a finding for the Inbox and nothing is fixed automatically.
 */
import { fingerprint, notesHash, type Fingerprint } from './fingerprint.ts';
import { computeGroups, type CanvasRow, type GroupResult, type Scope } from './groups.ts';
import { findMoved, type MoveResult } from './moved.ts';
import { hasHistory, lifecycle, studied, type CanvasState, type Lifecycle, type SrsState } from './replay.ts';
import { DEFAULT_IGNORE, isIgnored, rowFromCanvas } from './rows.ts';

/** `blank`: the file has no bytes at all, as Obsidian leaves a canvas it has just made. */
export interface VaultCanvas { path: string; json?: Record<string, unknown>; error?: string; blank?: boolean }

export type FindingKind =
  | 'unreadable' | 'duplicate-basename' | 'parent-missing' | 'outside-groups'
  | 'history-missing' | 'move-ambiguous' | 'plan-tag';
export interface Finding { kind: FindingKind; message: string; paths: string[]; cid?: string }

export interface StartupResult {
  /** canvas.seen and canvas.moved, as {type, cid, data}; the caller wraps them in envelopes. */
  identity: { type: 'canvas.seen' | 'canvas.moved'; cid: string; data: Record<string, unknown> }[];
  findings: Finding[];
  groups: GroupResult;
  /** Signed-off canvases whose content differs from the sign-off: the caller runs the diff on them. */
  changed: { cid: string; path: string }[];
  /** Live fingerprints by path (readable, tracked canvases). */
  live: Map<string, Fingerprint>;
  /** Canvas basename -> vault path. */
  pathOfName: Map<string, string>;
}

const LIBRARY = '01 library/';
/** Canvases that get an identity: not ignored, not the library (never in scope). */
export const isTracked = (path: string, ignore = DEFAULT_IGNORE) => !isIgnored(path, ignore) && !path.startsWith(LIBRARY);
const base = (p: string) => p.slice(p.lastIndexOf('/') + 1).replace(/\.canvas$/, '');

/**
 * Canvases of your whose file is gone, matched to canvases never studied. `present`: every canvas file on
 * disk, readable or not, because an unreadable canvas is not a missing one. `hashAt`: the last content seen at a path.
 */
export function matchLost(state: SrsState, live: ReadonlyMap<string, Fingerprint>, present: ReadonlySet<string>, hashAt: ReadonlyMap<string, string>,
  only: { paths?: readonly string[] } = {}): MoveResult & { lost: CanvasState[] } {
  const lost = Object.values(state.canvases).filter((c) => c.path !== null && !present.has(c.path) && hasHistory(c));
  if (!lost.length) return { moved: [], ambiguous: [], missing: [], lost };
  const free = (only.paths ?? [...live.keys()]).filter((p) => {
    const o = state.paths[p] !== undefined ? state.canvases[state.paths[p]] : undefined;
    return live.has(p) && (!o || !studied(o));
  });
  const hashes = (c: CanvasState) => [hashAt.get(c.path!), c.last_hash].filter((h): h is string => !!h);
  return { ...findMoved(lost.map((c) => ({ cid: c.cid, fp: c.signoff?.fingerprint ?? null, hashes: hashes(c) })), free.map((p) => ({ path: p, fp: live.get(p)! }))), lost };
}

/** What to tell you about the canvases no move explains. */
export function lostFindings(state: SrsState, m: ReturnType<typeof matchLost>): Finding[] {
  const out: Finding[] = [];
  for (const a of m.ambiguous) {
    out.push({
      kind: 'move-ambiguous', cid: a.cid, paths: a.candidates.map((x) => x.path),
      message: `${state.canvases[a.cid].path} is gone; ${a.candidates.length} possible new location${a.candidates.length > 1 ? 's' : ''} (${a.candidates.map((x) => `${x.path} ${Math.round(x.overlap * 100)}%`).join(', ')})`,
    });
  }
  for (const cid of m.missing) {
    const c = state.canvases[cid];
    if (studied(c) && !c.excluded && !isIgnored(c.path!)) out.push({ kind: 'history-missing', cid, paths: [c.path!], message: `history kept for ${c.path}, which no longer exists` });
  }
  return out;
}

/**
 * Compare the vault with the state from the log at start-up: gives each new canvas an identity, follows moves made
 * while Obsidian was closed, and lists what you should look at. Writes nothing: the caller appends the events returned.
 */
export function startupCheck(state: SrsState, vault: readonly VaultCanvas[], scope: Scope, newCid: () => string,
  ignore = DEFAULT_IGNORE, opts: { allParents?: boolean; hashAt?: ReadonlyMap<string, string>; noteOf?: Parameters<typeof fingerprint>[3] } = {}): StartupResult {
  const findings: Finding[] = [];
  const rows: CanvasRow[] = [];
  const live = new Map<string, Fingerprint>();
  const pathOfName = new Map<string, string>();
  const byBase = new Map<string, string[]>();

  for (const c of [...vault].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    if (isIgnored(c.path, ignore)) continue;
    byBase.set(base(c.path), [...(byBase.get(base(c.path)) ?? []), c.path]);
    if (!c.json) {
      findings.push({ kind: 'unreadable', message: `cannot read ${c.path}: ${c.error ?? 'unknown error'}`, paths: [c.path] });
      continue;
    }
    const row = rowFromCanvas(c.path, c.json);
    if (row) rows.push(row);
    if (c.path.startsWith('year 4/') && (!pathOfName.has(base(c.path)) || !pathOfName.get(base(c.path))!.startsWith('year 4/'))) {
      pathOfName.set(base(c.path), c.path);
    }
    if (isTracked(c.path, ignore)) live.set(c.path, fingerprint(c.path, c.json, undefined, opts.noteOf));
  }
  for (const [name, paths] of byBase) {
    if (paths.length > 1) findings.push({ kind: 'duplicate-basename', message: `${name}.canvas exists ${paths.length} times; links resolve to one of them`, paths });
  }

  const groups = computeGroups(rows, scope, opts);
  for (const m of groups.missingParents) {
    findings.push({ kind: 'parent-missing', message: `scope lists ${m.name} (${m.course}) but no such parent canvas exists`, paths: [] });
  }
  if (groups.outside.length) {
    findings.push({
      kind: 'outside-groups', message: `${groups.outside.length} canvases belong to no group and never join the queue until attached`,
      paths: groups.outside.map((n) => pathOfName.get(n) ?? n),
    });
  }

  // Identity: paths we know, canvases that vanished, canvases never seen.
  const identity: StartupResult['identity'] = [];
  const known = new Set(Object.keys(state.paths));
  const unseen = [...live.keys()].filter((p) => !known.has(p));
  const moves = matchLost(state, live, new Set(vault.map((c) => c.path)), opts.hashAt ?? new Map());
  const claimed = new Set<string>();
  for (const m of moves.moved) {
    const from = state.canvases[m.cid].path;
    identity.push({ type: 'canvas.moved', cid: m.cid, data: { from, to: m.path, how: 'fingerprint' } });
    claimed.add(m.path);
  }
  findings.push(...lostFindings(state, moves));
  for (const p of unseen) if (!claimed.has(p)) identity.push({ type: 'canvas.seen', cid: newCid(), data: { path: p } });

  const changed: StartupResult['changed'] = [];
  for (const c of Object.values(state.canvases)) {
    const fp = c.path !== null ? live.get(c.path) : undefined;
    // A new write stamp alone counts too: unseen, your next edit would be taken for Claude's.
    if (fp && c.signoff?.fingerprint && (fp.content_hash !== c.signoff.fingerprint.content_hash || fp.claude_write_id !== (c.signoff.claude_write_id ?? null) || notesHash(fp) !== (c.last_notes ?? null))) changed.push({ cid: c.cid, path: c.path! });
  }
  return { identity, findings, groups, changed, live, pathOfName };
}

/** Members of each group: parent, ring 1, deeper atomics homed to it. */
export function groupMembers(g: GroupResult): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const p of g.parents) m.set(p.name, [p.name, ...(g.ring1.get(p.name) ?? []), ...(g.home.get(p.name) ?? [])]);
  return m;
}

/**
 * The gate: a group clears when every member is Reviewed or already Queued (excluded
 * members are not required). Then every member not yet queued joins, with the first group that
 * clears (scope order). A member with no canvas, or not yet seen, blocks its group.
 *
 * A canvas in no group joins when it is signed off if `ungrouped(path)` returns a label
 * for it (its subject's gate rule is 'signoff'); otherwise it waits, as before.
 */
/**
 * `optional`: canvases outside the current curriculum. They never hold a group back, but
 * one you have signed off joins with its group like any member, so a plan that includes earlier years
 * can review it.
 */
export function gate(state: SrsState, g: GroupResult, pathOfName: Map<string, string>, hidden: ReadonlySet<string> = new Set(),
  ungrouped: (path: string) => string | null = () => null, optional: ReadonlySet<string> = new Set()):
  { cleared: string[]; joins: { cid: string; group: string }[]; blocked: Map<string, string[]> } {
  const cleared: string[] = [];
  const joins: { cid: string; group: string }[] = [];
  const blocked = new Map<string, string[]>();
  const joining = new Set<string>();
  for (const [parent, members] of groupMembers(g)) {
    const waiting: string[] = [];
    const cids: string[] = [];
    for (const name of members) {
      const path = pathOfName.get(name);
      if (path !== undefined && hidden.has(path)) continue; // hidden by frontmatter `srs: hide`
      const cid = path !== undefined ? state.paths[path] : undefined;
      const c = cid !== undefined ? state.canvases[cid] : undefined;
      const opt = path !== undefined && optional.has(path);
      if (!c) { if (!opt) waiting.push(name); continue; }
      const s: Lifecycle = lifecycle(c);
      if (s === 'excluded') continue;
      if (s === 'draft') { if (!opt) waiting.push(name); }
      else cids.push(c.cid);
    }
    if (waiting.length) {
      blocked.set(parent, waiting);
      // A group already in the queue: an atomic added later joins on its own sign-off.
      const pp = pathOfName.get(parent);
      const pc = pp !== undefined ? state.canvases[state.paths[pp]] : undefined;
      if (pc?.queued && pc.queued.group !== 'signoff') for (const cid of cids) if (!state.canvases[cid].queued && !joining.has(cid)) { joins.push({ cid, group: parent }); joining.add(cid); }
      continue;
    }
    cleared.push(parent);
    for (const cid of cids) {
      if (!state.canvases[cid].queued && !joining.has(cid)) { joins.push({ cid, group: parent }); joining.add(cid); }
    }
  }
  const memberPaths = new Set<string>();
  for (const [, ms] of groupMembers(g)) for (const n of ms) { const p = pathOfName.get(n); if (p !== undefined) memberPaths.add(p); }
  for (const c of Object.values(state.canvases).sort((a, b) => ((a.path ?? '') < (b.path ?? '') ? -1 : 1))) {
    if (c.path === null || memberPaths.has(c.path) || hidden.has(c.path) || c.queued || joining.has(c.cid)) continue;
    if (lifecycle(c) !== 'reviewed') continue;
    const label = ungrouped(c.path);
    if (label) { joins.push({ cid: c.cid, group: label }); joining.add(c.cid); }
  }
  return { cleared, joins, blocked };
}

/** status.json: read-only export for your scripts. `due` is filled by the scheduler (step 6). */
export function statusExport(state: SrsState, g: GroupResult, pathOfName: Map<string, string>, generatedAt: string,
  due: (cid: string) => string | null = () => null, hidden: ReadonlySet<string> = new Set(),
  curriculum: (path: string) => 'current' | 'other' | 'unlabelled' | null = () => null, hashAt: ReadonlyMap<string, string> = new Map()) {
  const members = groupMembers(g);
  const groupsOf = new Map<string, string[]>();
  for (const [parent, ms] of members) for (const n of ms) groupsOf.set(n, [...(groupsOf.get(n) ?? []), parent]);
  const optional = new Set(Object.values(state.canvases).flatMap((c) => (c.path !== null && curriculum(c.path) === 'other' ? [c.path] : [])));
  const { cleared } = gate(state, g, pathOfName, hidden, undefined, optional);
  const canvases: Record<string, unknown> = {};
  for (const c of Object.values(state.canvases).sort((a, b) => ((a.path ?? '') < (b.path ?? '') ? -1 : 1))) {
    if (c.path === null) continue;
    const last = c.reviews[c.reviews.length - 1];
    const st = lifecycle(c);
    const hiddenBy = hidden.has(c.path) ? 'frontmatter' : st === 'excluded' ? 'button' : null;
    canvases[c.path] = { cid: c.cid, state: hiddenBy ? 'hidden' : st, ...(hiddenBy ? { hidden_by: hiddenBy } : {}), groups: groupsOf.get(base(c.path)) ?? [], due: due(c.cid), last_review: last ? last.at : null,
      ...(hashAt.has(c.path) ? { content_hash: hashAt.get(c.path) } : {}),
      ...(curriculum(c.path) !== null ? { curriculum: curriculum(c.path) } : {}) };
  }
  const groups: Record<string, unknown> = {};
  for (const [parent, ms] of members) groups[parent] = { parent, members: ms, cleared: cleared.includes(parent) };
  return { schema: 1, generated_at: generatedAt, canvases, groups };
}
