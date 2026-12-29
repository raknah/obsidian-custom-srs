/**
 * Replay: fold the merged event log into state. Pure and deterministic: the same events
 * give the same state, byte for byte once serialised. The state stores no scheduler internals:
 * reviews are kept as ratings and times, and the scheduler (step 6) derives due dates from them.
 */
import { validPlan, type StudyPlan } from './plans.ts';
import { notesHash, type Fingerprint } from './fingerprint.ts';
import { resolveAlias, withoutUndone, type SrsEvent } from './log.ts';
import { normTag } from './meta.ts';

/** Version of state.json. Raise it when SrsState changes shape; the old file is backed up and rebuilt from the log. */
export const STATE_SCHEMA = 1;

export interface Signoff {
  at: string;
  event: string;
  source: 'button' | 'import' | 'review';
  fingerprint: Fingerprint | null;
  claude_write_id: string | null;
}
export interface Review { at: string; event: string; rating: string; ms: number | null }
export interface Pending { at: string; event: string; origin: string; summary: unknown }
export interface Novelty { at: string; event: string; summary: unknown }

export interface CanvasState {
  cid: string;
  path: string | null;
  first_seen: string | null;
  excluded: boolean;
  /** The sign-off in force; null if never signed off or un-signed. */
  signoff: Signoff | null;
  /** When it first joined the queue. */
  queued: { at: string; group: string | null } | null;
  reviews: Review[];
  /** A change awaiting your sign-off (Claude's write, or an unstamped change held by the setting). */
  pending: Pending | null;
  /** Your changes applied since the last review: the canvas shows as Changed until it is reviewed. */
  novelty: Novelty[];
  /** content_hash of the last version evaluated (sign-off or change event), so a version is judged once. */
  last_hash: string | null;
  /** The same for the notes it embeds (notesHash); absent when it has none that were read. */
  last_notes?: string;
  /** Your right-click overrides of the curriculum label, per curriculum: true = in it, false = not in it. */
  curriculum: Record<string, boolean>;
  /** Tags you added in the browser, kept in the log because the plugin never writes a canvas. */
  tags: string[];
  /** Your note on the canvas, from the browser; null if none. */
  note: string | null;
  /** Flag colour: red, orange, green, blue, pink, turquoise, purple; null for none. */
  flag: string | null;
}

export interface ReplayFinding { event: string; problem: string }

export interface SrsState {
  schema: number;
  canvases: Record<string, CanvasState>;
  /** A cid created twice for one path (two devices saw it before syncing): later cid -> earlier cid. */
  aliases: Record<string, string>;
  /** Current path -> cid. */
  paths: Record<string, string>;
  groups_cleared: Record<string, string>;
  settings: Record<string, unknown>;
  /** Study plans by id, and the active one. */
  plans: Record<string, StudyPlan>;
  active_plan: string | null;
  /** Event ids of notices you dismissed (the Changed elsewhere line). */
  dismissed: Record<string, string>;
  events: { total: number; last_id: string | null; by_type: Record<string, number>; ignored: number };
  findings: ReplayFinding[];
}

/** Flag colours, in Anki's order. */
export const FLAGS = ['red', 'orange', 'green', 'blue', 'pink', 'turquoise', 'purple'];

/** Event types this version understands. Others (from a newer version) are counted and ignored. */
const KNOWN_TYPES = new Set([
  'canvas.seen', 'canvas.moved', 'canvas.excluded', 'canvas.included', 'signoff', 'unsignoff', 'import.reviewed',
  'group.cleared', 'queue.join', 'review', 'change.detected', 'change.quiet', 'change.relinked', 'change.accepted', 'plan.set', 'plan.saved', 'plan.deleted',
  'setting.set', 'integrity.finding', 'unit.alias', 'unit.retired', 'review.missed', 'notice.dismissed', 'stamp.seen', 'embed.seen', 'review.undone',
  'canvas.curriculum', 'drill', 'canvas.tagged', 'canvas.note', 'flag', 'drill.started',
]);

function emptyState(): SrsState {
  return {
    schema: STATE_SCHEMA, canvases: {}, aliases: {}, paths: {}, groups_cleared: {}, settings: {}, plans: {}, active_plan: null, dismissed: {},
    events: { total: 0, last_id: null, by_type: {}, ignored: 0 }, findings: [],
  };
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** The whole fold: every event in log order, undone reviews left out. */
export function replay(all: readonly SrsEvent[]): SrsState {
  const events = withoutUndone(all);
  const st = emptyState();
  const resolve = (cid: string) => resolveAlias(st.aliases, cid);
  const canvas = (cid: string, e: SrsEvent): CanvasState => {
    const id = resolve(cid);
    let c = st.canvases[id];
    if (!c) {
      if (e.type !== 'canvas.seen') st.findings.push({ event: e.id, problem: `${e.type} for ${id} before canvas.seen` });
      c = st.canvases[id] = {
        cid: id, path: null, first_seen: null, excluded: false, signoff: null, queued: null, reviews: [], pending: null, novelty: [],
        last_hash: null, curriculum: {}, tags: [], note: null, flag: null,
      };
    }
    return c;
  };
  const setPath = (c: CanvasState, path: string | null) => {
    if (c.path !== null && st.paths[c.path] === c.cid) delete st.paths[c.path];
    c.path = path;
    if (path !== null) st.paths[path] = c.cid;
  };
  const signoffFrom = (e: SrsEvent, source: Signoff['source']): Signoff => ({
    at: e.ts, event: e.id, source,
    fingerprint: (e.data.fingerprint as Fingerprint | undefined) ?? null,
    claude_write_id: str(e.data.claude_write_id),
  });

  for (const e of events) {
    st.events.total++;
    st.events.last_id = e.id;
    st.events.by_type[e.type] = (st.events.by_type[e.type] ?? 0) + 1;
    if (/^(concept|vocab|sentence|settings)\./.test(e.type)) continue; // language cards: folded by language.ts; a phone's settings: settings-relay.ts
    if (!KNOWN_TYPES.has(e.type)) { st.events.ignored++; continue; }
    const cid = e.unit?.kind === 'canvas' ? e.unit.id : null;

    switch (e.type) {
      case 'setting.set': {
        const k = str(e.data.key);
        if (k) st.settings[k] = e.data.value;
        continue;
      }
      case 'plan.set':
        if ('active' in e.data) st.active_plan = typeof e.data.active === 'string' && e.data.active in st.plans ? e.data.active : null;
        else st.findings.push({ event: e.id, problem: 'plan.set without an active plan (an older format): ignored' });
        continue;
      case 'plan.saved':
        if (validPlan(e.data.plan)) st.plans[e.data.plan.id] = e.data.plan;
        else st.findings.push({ event: e.id, problem: 'plan.saved with an invalid plan' });
        continue;
      case 'plan.deleted':
        delete st.plans[String(e.data.id)];
        if (st.active_plan === e.data.id) st.active_plan = null;
        continue;
      case 'group.cleared': {
        const p = str(e.data.parent);
        if (p && !(p in st.groups_cleared)) st.groups_cleared[p] = e.ts;
        continue;
      }
      case 'notice.dismissed':
        for (const id of Array.isArray(e.data.events) ? e.data.events : []) if (typeof id === 'string') st.dismissed[id] = e.ts;
        continue;
      case 'drill.started': continue; // history of temporary decks; no state
      case 'flag': if (e.unit?.kind !== 'canvas') continue; break; // card and fact flags are folded elsewhere
      case 'integrity.finding': case 'unit.alias': case 'unit.retired': case 'review.missed': case 'change.accepted':
        continue; // recorded in the log; no effect on canvas-level state in v1
    }
    if (!cid) { st.findings.push({ event: e.id, problem: `${e.type} without a canvas unit` }); continue; }

    if (e.type === 'canvas.seen') {
      const path = str(e.data.path);
      const owner = path !== null ? st.paths[path] : undefined;
      if (owner && owner !== resolve(cid) && !st.canvases[resolve(cid)]) {
        st.aliases[cid] = owner; // seen twice for one path: the earlier cid keeps the history
        continue;
      }
      const c = canvas(cid, e);
      if (c.first_seen === null) c.first_seen = e.ts;
      if (c.path === null && path !== null) setPath(c, path);
      continue;
    }

    const c = canvas(cid, e);
    if ((e.type === 'change.detected' || e.type === 'change.quiet' || e.type === 'change.relinked') && typeof e.data.content_hash === 'string') c.last_hash = e.data.content_hash;
    if (typeof e.data.notes_hash === 'string') c.last_notes = e.data.notes_hash;
    switch (e.type) {
      case 'canvas.moved': {
        // A canvas moved on disk while Obsidian was open was first seen under a new cid. When the
        // move is matched, the newcomer at the target path, if never studied, hands it back: it loses the path and
        // its later events fold into the matched canvas. A studied newcomer keeps its history and only loses the path.
        const to = str(e.data.to);
        const owner = to !== null ? st.paths[to] : undefined;
        if (owner && owner !== c.cid && st.canvases[owner]) {
          const o = st.canvases[owner];
          o.path = null;
          if (!studied(o)) {
            // Marks you put on the newcomer (curriculum, tags, flag, note) join the history that takes it over.
            st.aliases[owner] = c.cid;
            c.curriculum = { ...c.curriculum, ...o.curriculum };
            c.tags = [...new Set([...c.tags, ...o.tags])];
            c.flag ??= o.flag;
            c.note = c.note && o.note && c.note !== o.note ? `${c.note}\n${o.note}` : c.note ?? o.note;
            c.excluded ||= o.excluded;
          }
        }
        setPath(c, to);
        break;
      }
      case 'canvas.excluded': c.excluded = true; break;
      case 'canvas.curriculum': {
        // {curriculum, member: true | false | null}; null clears the override so the frontmatter decides again.
        const k = str(e.data.curriculum);
        if (!k) { st.findings.push({ event: e.id, problem: 'canvas.curriculum without a curriculum' }); break; }
        if (e.data.member === null) delete c.curriculum[k];
        else c.curriculum[k] = e.data.member === true;
        break;
      }
      case 'canvas.tagged': {
        // {tag, on: boolean}
        const t = normTag(str(e.data.tag) ?? '');
        if (!t) break;
        c.tags = e.data.on === false ? c.tags.filter((x) => x !== t) : c.tags.includes(t) ? c.tags : [...c.tags, t];
        break;
      }
      case 'canvas.note': c.note = str(e.data.text)?.trim() || null; break;
      case 'flag': c.flag = FLAGS.includes(str(e.data.color) ?? '') ? str(e.data.color) : null; break;
      case 'drill': break; // practice: misses only (engine.lastMissed), never the schedule
      case 'canvas.included': c.excluded = false; break;
      case 'signoff':
      case 'import.reviewed':
        c.signoff = signoffFrom(e, e.type === 'import.reviewed' ? 'import' : e.data.with_review ? 'review' : 'button');
        c.pending = null;
        c.last_hash = c.signoff.fingerprint?.content_hash ?? c.last_hash;
        { const h = c.signoff.fingerprint ? notesHash(c.signoff.fingerprint) : null; if (h) c.last_notes = h; else delete c.last_notes; }
        if (c.queued && e.data.novelty !== undefined) c.novelty.push({ at: e.ts, event: e.id, summary: e.data.novelty });
        break;
      case 'unsignoff': c.signoff = null; break;
      // Claude rewrote the file without changing what is reviewed (frontmatter, layout): the new stamp is your baseline.
      case 'stamp.seen': if (c.signoff) c.signoff = { ...c.signoff, claude_write_id: str(e.data.claude_write_id) }; break;
      // Embedded notes met for the first time since your sign-off: what they say now is the baseline, nothing is scheduled.
      case 'embed.seen': {
        const notes = (e.data.notes ?? {}) as Record<string, string>, fp = c.signoff?.fingerprint;
        if (c.signoff && fp) c.signoff = { ...c.signoff, fingerprint: { ...fp, nodes: fp.nodes.map((n) => (n.kind === 'file' && n.note === undefined && typeof notes[n.key] === 'string' ? { ...n, note: notes[n.key] } : n)) } };
        const h = c.signoff?.fingerprint ? notesHash(c.signoff.fingerprint) : null;
        if (h) c.last_notes = h;
        break;
      }
      case 'queue.join': if (!c.queued) c.queued = { at: e.ts, group: str(e.data.group) }; break;
      case 'review':
        c.reviews.push({ at: e.ts, event: e.id, rating: String(e.data.rating), ms: typeof e.data.ms === 'number' ? e.data.ms : null });
        c.novelty = [];
        break;
      case 'change.quiet':
        if (c.signoff && e.data.fingerprint) c.signoff = { ...c.signoff, fingerprint: e.data.fingerprint as Fingerprint };
        break;
      // Links Obsidian rewrote after a rename: the baseline follows, nothing is scheduled.
      case 'change.relinked':
        if (c.signoff && !c.pending && e.data.fingerprint) c.signoff = { ...c.signoff, fingerprint: e.data.fingerprint as Fingerprint };
        break;
      case 'change.detected': {
        const action = str(e.data.action);
        if (action === 'await-signoff') {
          c.pending = { at: e.ts, event: e.id, origin: String(e.data.origin), summary: e.data.summary ?? null };
        } else if (action === 'apply') {
          if (c.signoff && e.data.fingerprint) c.signoff = { ...c.signoff, fingerprint: e.data.fingerprint as Fingerprint };
          if (c.queued) c.novelty.push({ at: e.ts, event: e.id, summary: e.data.summary ?? null });
        } else if (action === 'quiet') {
          if (c.signoff && e.data.fingerprint) c.signoff = { ...c.signoff, fingerprint: e.data.fingerprint as Fingerprint };
        }
        break;
      }
    }
  }
  return st;
}

/** SPEC 5 lifecycle, derived. "Under review" has no event (opening counts for nothing), so it is Draft here. */
export type Lifecycle = 'draft' | 'reviewed' | 'queued' | 'changed' | 'excluded';

/** Signed off, in the queue or rated: a history of its own that nothing may take over. */
export const studied = (c: CanvasState): boolean => c.signoff !== null || c.queued !== null || c.reviews.length > 0;

/** Anything of your attached to a canvas: a sign-off, the queue, a rating, a flag, a note, tags or a curriculum override. */
export function hasHistory(c: CanvasState): boolean {
  return studied(c) || c.flag !== null || c.note !== null
    || c.tags.length > 0 || Object.keys(c.curriculum).length > 0 || c.excluded;
}

/** Where a canvas stands, worked out from its state and never stored. */
export function lifecycle(c: CanvasState): Lifecycle {
  if (c.excluded) return 'excluded';
  if (c.queued) return c.pending || c.novelty.length ? 'changed' : 'queued';
  return c.signoff && !c.pending ? 'reviewed' : 'draft';
}

/** JSON with object keys sorted at every level: the same state always gives the same bytes. */
export function stableStringify(x: unknown): string {
  return JSON.stringify(x, (_k, v: unknown) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      return Object.fromEntries(Object.keys(v).sort().map((k) => [k, (v as Record<string, unknown>)[k]]));
    }
    return v;
  });
}
