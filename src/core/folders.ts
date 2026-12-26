/**
 * Folder renames. Settings name folders by path (the log folder, folders to read or leave
 * out, the subject root) and folder subjects by folder name (labels, gate rules, plans). A folder renamed
 * in Obsidian must carry those along, or the log is lost from view and a subject's settings and plans
 * fall away. Pure: no Obsidian, no file system.
 */
import type { SubjectConfig } from './subjects.ts';
import { DEFAULT_VOCAB, type VocabSettings } from './vocab.ts';

const clean = (f: string) => f.trim().replace(/^\/+|\/+$/g, '');

/** `path` with the folder `from` replaced by `to`, or null when `path` is not `from` or inside it. */
export function movePath(path: string, from: string, to: string): string | null {
  const p = clean(path), f = clean(from);
  if (!f) return null;
  if (p === f) return clean(to);
  if (p.startsWith(`${f}/`)) return `${clean(to)}${p.slice(f.length)}`;
  return null;
}

/**
 * The folder rename that explains a file's move, or null. Obsidian may report the files of a renamed folder
 * before the folder itself, so a file's move is read as a folder rename when: the shallowest of its old
 * folders that no longer exists is the folder that moved, everything below it (and the file name) is the
 * same in the new path, and the new folder exists. A file moved on its own (all its old folders still
 * there) is not a folder rename.
 */
export function folderRenameOf(oldPath: string, newPath: string, exists: (folder: string) => boolean): { from: string; to: string } | null {
  const o = oldPath.split('/'), n = newPath.split('/');
  const od = o.slice(0, -1);
  let k = 0;
  while (k < od.length && exists(od.slice(0, k + 1).join('/'))) k++;
  if (k === od.length) return null;
  const below = o.slice(k + 1); // folders under the moved one, then the file name
  if (n.length <= below.length || n.slice(n.length - below.length).join('/') !== below.join('/')) return null;
  const from = od.slice(0, k + 1).join('/');
  const to = n.slice(0, n.length - below.length).join('/');
  if (!to || from === to || !exists(to)) return null;
  return { from, to };
}

/** A folder subject's id changed because its folder was renamed: old id -> new id. */
export type SubjectRenames = Record<string, string>;

const renameKey = <T>(rec: Record<string, T>, a: string, b: string): Record<string, T> => {
  if (!(a in rec) || b in rec) return rec;
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(rec)) out[k === a ? b : k] = v;
  return out;
};

/**
 * Subject settings after the folder `from` became `to`: folder paths follow, and a subject named by the
 * renamed folder keeps its label, gate rule, order and on/off state under its new name. Returns the
 * changed config (or the same object when nothing changed) and the subject ids that changed.
 */
export function renameInSubjects(cfg: SubjectConfig, from: string, to: string): { cfg: SubjectConfig; ids: SubjectRenames } {
  const map = (p: string) => movePath(p, from, to) ?? p;
  const next: SubjectConfig = {
    ...cfg,
    include: cfg.include.map(map),
    exclude: cfg.exclude.map(map),
    root: cfg.root ? map(cfg.root) : cfg.root,
  };
  const ids: SubjectRenames = {};
  if (cfg.source === 'folder') {
    // The renamed folder names a subject when it sits exactly `depth` levels under the root (before and after).
    const level = (path: string, root: string) => {
      const r = clean(root), p = clean(path);
      if (r && !p.startsWith(`${r}/`)) return null;
      const rest = (r ? p.slice(r.length + 1) : p).split('/');
      return rest.length === cfg.depth ? rest[cfg.depth - 1] : null;
    };
    const a = level(from, cfg.root), b = level(to, next.root);
    if (a && b && a !== b && !a.startsWith('_') && !b.startsWith('_')) {
      if (a in cfg.merge) next.merge = renameKey(cfg.merge, a, b); // a merged folder: the subject id stays
      else {
        ids[a] = b;
        next.labels = renameKey(cfg.labels, a, b);
        next.gate = renameKey(cfg.gate, a, b);
        next.off = cfg.off.map((x) => (x === a ? b : x));
        next.order = cfg.order.map((x) => (x === a ? b : x));
        // Other folders merged into this subject now merge into its new id.
        next.merge = Object.fromEntries(Object.entries(cfg.merge).map(([k, v]) => [k, v === a ? b : v]));
      }
    }
  }
  const same = JSON.stringify(next) === JSON.stringify(cfg);
  return { cfg: same ? cfg : next, ids };
}

/** Folder paths in a list (folders to read, to leave out) after a rename; null when none changed. */
export function renameInList(list: readonly string[], from: string, to: string): string[] | null {
  let changed = false;
  const out = list.map((p) => { const m = movePath(p, from, to); if (m !== null && m !== p) changed = true; return m ?? p; });
  return changed ? out : null;
}

/**
 * The languages settings that name the renamed folder, under its new name; null when none does. A setting never saved
 * still names its default folder, so that follows too.
 */
export function moveVocabFolders(v: Partial<VocabSettings>, from: string, to: string): Partial<VocabSettings> | null {
  const out: Partial<VocabSettings> = {};
  const follow = (p: string): string | null => { const m = p ? movePath(p, from, to) : null; return m !== null && m !== p ? m : null; };
  for (const k of ['conceptFolder', 'mediaFolder', 'template', 'sentenceNote'] as const) { const m = follow(v[k] ?? DEFAULT_VOCAB[k]); if (m !== null) out[k] = m; }
  const notes = Object.entries(v.sentenceNotes ?? {}).map(([k, p]) => [k, follow(p) ?? p] as const);
  if (notes.some(([k, p]) => p !== v.sentenceNotes![k])) out.sentenceNotes = Object.fromEntries(notes);
  let any = false;
  const sets = Object.fromEntries(Object.entries(v.sets ?? {}).map(([k, xs]) => [k, xs.map((x) => { const m = x.kind === 'folder' && x.value ? follow(x.value) : null; if (m !== null) any = true; return m !== null ? { ...x, value: m } : x; })]));
  if (any) out.sets = sets;
  return Object.keys(out).length ? out : null;
}
