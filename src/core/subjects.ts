/**
 * What the plugin sees, and how it groups it into subjects. Nothing here names a course.
 *
 * Visibility: `include` folders (empty = the whole vault) minus `exclude` folders. A canvas outside
 * is treated as hidden: not listed, not due, not blocking a group.
 *
 * Subjects come from folders or from tags:
 *  - 'folder': the folder at `depth` under `root`; `merge` folds several folders into one subject
 *;
 *  - 'tag': each of the canvas's tags that is listed in `tags` (empty = every tag) is a subject, so
 *    one canvas can sit in several subjects.
 *
 * Each subject has a gate rule:
 *  - 'group': a canvas joins the queue only when every member of its group is signed off;
 *    a canvas in no group waits;
 *  - 'signoff': a canvas in no group joins the queue when it is signed off.
 * A canvas that belongs to a group always follows the group gate, whatever its subject.
 */
export type GateRule = 'group' | 'signoff';

export interface SubjectConfig {
  source: 'folder' | 'tag';
  /** Folders the plugin sees. */
  include: string[];
  /** Tag rules the plugin also sees, wherever the canvas sits: each rule is a set of tags a canvas must all carry
   *  (one rule = one tag or one combination). With no folders and no rules, it sees the whole vault. */
  includeTags: string[][];
  /** Folders it never sees, even inside an included one. */
  exclude: string[];
  /** Folder mode: the folder the subjects live under ('' = vault root) and the level that names them. */
  root: string;
  depth: number;
  /** Folder mode: folder name -> subject id, to combine folders. */
  merge: Record<string, string>;
  /** Tag mode: the tags that name subjects; empty = every tag. */
  tags: string[];
  /** Subject id -> display name. */
  labels: Record<string, string>;
  /** Subjects left out entirely. */
  off: string[];
  /** Subject id -> gate rule; the rest use defaultGate. */
  gate: Record<string, GateRule>;
  defaultGate: GateRule;
  /** Display order (lower first); the rest follow alphabetically. */
  order: string[];
  /** Curricula: any named body of material studied for (a year, an exam, a course). `curricula` lists them in
   *  display order; `current` names the ones studied now. A canvas in none of the
   *  current ones is not current: out of Today, first-pass counts and the group gate, reachable through a plan
   *  that includes other curricula. A canvas with no curriculum counts as current. Empty `current`: the feature
   *  is off and every canvas is current. A single string is accepted for `current` (older settings). */
  curricula?: string[];
  current?: string | string[] | null;
  /** Whether canvases in no curriculum count with the ones studied now. Absent: they do. The curricula chips on the dashboard set it either way; once set, the feature stays on even with no curriculum ticked, so "No curriculum" alone
   *  means exactly that. The Inbox and the browser ignore all of this: they show every canvas. */
  noCurriculum?: boolean;
  /** A canvas no parent links, in a subject with the group gate: 'signoff' joins the queue when you sign it off
   *  (the gate rule is about a parent and its atomics, and it has no parent); 'wait' keeps it out until a parent
   *  links it. DEFAULT 'signoff'. */
  orphans?: 'signoff' | 'wait';
  /** Wait for the whole group (the old queue gate): a canvas in a group-gated subject joins only when its parent and
   *  every atomic are signed off. DEFAULT false: sign-off makes a New card at once;
   *  groups stay as subdecks and reading progress. Absent means false. */
  waitForGroup?: boolean;
}

/** What anyone starts with: the whole vault, one subject per top folder. */
export const GENERAL_SUBJECTS: SubjectConfig = {
  source: 'folder', include: [], includeTags: [], exclude: [], root: '', depth: 1, merge: {}, tags: [],
  labels: {}, off: [], gate: {}, defaultGate: 'signoff', order: [], curricula: [], current: [],
};

/** Your vault (DEFAULT for this vault, a setting): year 4 folders; ICP = clinical + communications;
 *  the three break courses keep the group gate. */
export const AUTHOR_SUBJECTS: SubjectConfig = {
  source: 'folder', include: ['year 4'], includeTags: [], exclude: [], root: 'year 4', depth: 1,
  merge: { clinical: 'icp', communications: 'icp' }, tags: [],
  labels: { haematology: 'Haematology', pathophysiology: 'Pathophysiology', epidemiology: 'Epidemiology', pharmacology: 'Pharmacology',
    icp: 'ICP', 'cross-discipline': 'Cross-discipline', research: 'Research' },
  off: [],
  gate: { haematology: 'group', pathophysiology: 'group', epidemiology: 'group' },
  defaultGate: 'signoff',
  order: ['haematology', 'pathophysiology', 'epidemiology', 'pharmacology', 'icp', 'cross-discipline', 'research'],
  curricula: ['year-1', 'year-2', 'year-3', 'year-4'],
  current: ['year-4'],
};

const clean = (f: string) => f.trim().replace(/^\/+|\/+$/g, '');
const under = (path: string, folder: string) => { const f = clean(folder); return f === '' || path === f || path.startsWith(`${f}/`); };

const normTag = (t: string) => t.trim().replace(/^#+/, '').toLowerCase();

/** Tag rules from text: one rule per line, tags in a rule joined by + , or spaces ("immunology + neurology"). */
export function parseTagRules(text: string): string[][] {
  return text.split('\n').map((l) => [...new Set(l.split(/[+,\s]+/).map(normTag).filter(Boolean))]).filter((r) => r.length);
}
/** Tag rules as you type them: the reverse of parseTagRules. */
export const tagRuleText = (rules: readonly string[][]) => rules.map((r) => r.join(' + ')).join('\n');

/** The first tag rule a canvas meets, if any. */
function matchedTagRule(tags: readonly string[], cfg: SubjectConfig): string[] | null {
  const have = new Set(tags.map(normTag));
  return (cfg.includeTags ?? []).find((r) => r.length && r.every((t) => have.has(normTag(t)))) ?? null;
}

/**
 * Whether the plugin sees this canvas: inside an included folder, or carrying every tag of a tag rule
 * (no folders and no rules: the whole vault). Left-out folders and underscore folders (the plugin's own) always win.
 */
export function visible(path: string, cfg: SubjectConfig, tags: readonly string[] = []): boolean {
  if (path.split('/').some((seg, i, a) => i < a.length - 1 && seg.startsWith('_'))) return false;
  if (cfg.exclude.map(clean).filter((f) => f !== '').some((f) => under(path, f))) return false;
  const inc = cfg.include.map(clean).filter((f) => f !== '');
  const rules = cfg.includeTags ?? [];
  if (!inc.length && !rules.length) return true;
  return inc.some((f) => under(path, f)) || matchedTagRule(tags, cfg) !== null;
}

/** Folder mode: the subject id of a path, or null (outside the root, above the subject level, or off). */
export function subjectOf(path: string, cfg: SubjectConfig): string | null {
  const root = clean(cfg.root);
  if (root && !path.startsWith(`${root}/`)) return null;
  const rest = (root ? path.slice(root.length + 1) : path).split('/');
  if (rest.length <= cfg.depth) return null;
  const folder = rest[cfg.depth - 1];
  if (!folder || folder.startsWith('_')) return null;
  const id = cfg.merge[folder] ?? folder;
  return cfg.off.includes(id) || cfg.off.includes(folder) ? null : id;
}

/** Every subject of a canvas: one folder subject, or each listed tag it carries. */
export function subjectsOf(path: string, tags: readonly string[], cfg: SubjectConfig): string[] {
  if (!visible(path, cfg, tags)) return [];
  if (cfg.source === 'folder') {
    const s = subjectOf(path, cfg);
    if (s !== null) return [s];
    // Seen only through a tag rule (outside the subject folders): its subject is the rule, so `haematology`
    // joins the Haematology folder subject and `immunology + neurology` becomes a subject of its own.
    const rule = matchedTagRule(tags, cfg);
    const id = rule ? rule.join(' + ') : null;
    return id && !cfg.off.includes(id) ? [id] : [];
  }
  const want = cfg.tags.map((t) => t.replace(/^#/, '').toLowerCase());
  return [...new Set(tags)].filter((t) => (!want.length || want.includes(t)) && !cfg.off.includes(t));
}

/** The name shown for a subject: your own label, else its folder or tag made readable. */
export function subjectLabel(s: string, cfg: SubjectConfig): string {
  return cfg.labels[s] ?? s.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

/** Whether a subject's canvases wait for their group or join on sign-off. A canvas in no subject follows its group. */
export function gateRule(s: string | null, cfg: SubjectConfig): GateRule {
  return s === null ? 'group' : cfg.gate[s] ?? cfg.defaultGate;
}

/** Subjects in display order: configured order first, then alphabetical. */
export function sortSubjects(list: Iterable<string>, cfg: SubjectConfig): string[] {
  const rank = (s: string) => { const i = cfg.order.indexOf(s); return i < 0 ? Infinity : i; };
  return [...new Set(list)].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
}
