/**
 * Derive a CanvasRow straight from a canvas file, so groups are computed from the vault and not from
 * the Python index. Ports the fields of CLAUDE/scripts/canvas_index.py `load_one()` that the group
 * computation reads (name, level, discipline, role, out, n_nodes). The index's keyword-guessed
 * fields (system, mechanism, kind) are deliberately not ported.
 */
import type { CanvasRow } from './groups.ts';
import { pyStrip, pySorted } from './pyre.ts';

/** Vault folders the index covers, and the prefix the index writes for them. */
const YEAR4 = 'year 4/';
const LIBRARY = '01 library/medicine/';

const WLINK = /\[\[([^\]|#]+?)(?:\.canvas)?(?:[|#][^\]]*)?\]\]/gu;
const NON_CANVAS_EXT = /\.(png|jpe?g|pdf|gif|svg|md)$/iu;
const DISC_FOLDER: Record<string, string> = {
  drugs: 'pharmacology', pathogens: 'microbiology', diagnostics: 'diagnostics', incomplete: 'library-incomplete',
};
const LIB_DISC: [string, RegExp][] = [
  ['immunology', /immun|antibod|complement|cytokine/iu],
  ['genetics', /genetic|chromos|biochem/iu],
  ['anatomy-histology', /anatomy|histolog/iu],
  ['physiology-pharmacology-basis', /receptor|neuromodulation|autonomic|pharmacokin|transmit/iu],
];

/** Default paths never scanned (docs/vault-structure.md section 7). A setting later. */
export const DEFAULT_IGNORE: readonly RegExp[] = [
  /(^|\/)_to_delete\//u,
  /(^|\/)_scratch\//u,
  /(^|\/)_srs\//u,
  /(^|\/)\.srs\//u,
  /(^|\/)\.obsidian\//u,
  /(^|\/)\.trash\//u,
  /-PREV-[^/]*\.canvas$/u,
];

/** Backups, trash and the plugin's own folders: canvases there are never tracked. */
export function isIgnored(vaultPath: string, ignore: readonly RegExp[] = DEFAULT_IGNORE): boolean {
  return ignore.some((r) => r.test(vaultPath));
}

const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1);

/** Canvas names a canvas links to: wikilinks in text nodes, and file nodes pointing at a .canvas. */
function outLinks(canvas: { nodes?: unknown }): string[] {
  const nodes = (Array.isArray(canvas.nodes) ? canvas.nodes : []) as Record<string, unknown>[];
  const outs = new Set<string>();
  for (const n of nodes) {
    if (n.type !== 'text') continue;
    const t = typeof n.text === 'string' ? n.text : '';
    for (const m of t.matchAll(WLINK)) {
      const tg = basename(pyStrip(m[1]!));
      if (!NON_CANVAS_EXT.test(tg)) outs.add(tg);
    }
  }
  for (const n of nodes) {
    if (n.type === 'file' && String(n.file ?? '').endsWith('.canvas')) outs.add(basename(String(n.file)).slice(0, -7));
  }
  return pySorted(outs);
}

/**
 * Row for one canvas at a vault-relative path, or null when the path is outside `year 4/` and
 * `01 library/medicine/` (the index covers only those). `path` in the row uses the index's form
 * (`year 4/...` or `medicine/...`).
 */
export function rowFromCanvas(vaultPath: string, canvas: Record<string, unknown>): CanvasRow | null {
  let level: string, rel: string, indexPath: string;
  if (vaultPath.startsWith(YEAR4)) {
    level = 'year4'; rel = vaultPath.slice(YEAR4.length); indexPath = vaultPath;
  } else if (vaultPath.startsWith(LIBRARY)) {
    level = 'library'; rel = vaultPath.slice(LIBRARY.length); indexPath = 'medicine/' + rel;
  } else {
    return null;
  }
  const parts = rel.split('/');
  const name = parts[parts.length - 1].slice(0, -7);
  let discipline: string, role: string;
  if (level === 'library') {
    discipline = DISC_FOLDER[parts[0]] ?? LIB_DISC.find(([, r]) => r.test(name))?.[0] ?? 'pathology';
    role = parts.length > 1 ? parts[0] : 'root';
  } else {
    discipline = parts.length > 1 ? parts[0] : 'year4-root';
    role = parts.length > 2 && parts[1] === 'individual' ? 'individual' : parts.length === 2 ? 'base' : parts[1];
  }
  const nodes = Array.isArray(canvas.nodes) ? canvas.nodes : [];
  return { name, path: indexPath, level, discipline, role, out: outLinks(canvas), n_nodes: nodes.length };
}
