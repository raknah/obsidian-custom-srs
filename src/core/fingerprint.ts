/**
 * Fingerprint of a canvas at sign-off. Pure.
 *
 * Text is stored, not only hashes. The diff needs the old text to measure how much changed
 * and to fuzzy-match nodes whose ids were regenerated (7.1); the canvas holds only the
 * new text. The raw text also lets the review show you what changed since you signed off, and lets
 * a corrected rule be replayed over old sign-offs.
 *
 * These hashes are not the parser's `text_hash`/`markup_hash`, which mirror the Python reference.
 *
 * Per text node:
 * - `text`: core text. Parser claims with markup stripped, joined by one space. Excludes source
 *   lines and everything from a "Beyond the course:" line to the end of the node.
 * - `text_hash`: hash of `text`. Case kept.
 * - `markup_hash`: hash of the raw lines with source lines, beyond lines and blank separator lines
 *   removed. A markup-only change moves this and not `text_hash`.
 * - `beyond_hash`: hash of the beyond text, or null. Never part of the change measure.
 * - `links`: wikilink targets in the core lines (a retargeted link keeps its label, so `text`
 *   alone would miss it).
 * Excluded: position, size, node order, colour, frontmatter, group frame geometry, and every node
 * inside a review zone (REVIEW: add, REVIEW: delete, add).
 */
import { h as hash, parseCanvas, type Block } from './parser.ts';
import { DIGIT, pyLstrip, pyLstripChars, pyStrip } from './pyre.ts';
import { sha1Hex } from './sha1.ts';

/**
 * Source line, corrected. The reference SOURCE_RX's `[^*]` swallows the first letter of the
 * keyword, so `*MED-404 W01*` was never a source line there. Here the character after the opening asterisk is only required not to be `*`.
 */
const SOURCE_LINE = new RegExp(
  `^\\*(?!\\*)[^\\n]*(MED-40${DIGIT}|Hoffbrand|Rang and Dale|OHCS|Hammer|Not in the|Lash|Modern Epidemiology)[^\\n]*\\*$`, 'u');
const BEYOND = 'Beyond the course:';

/** A raw line without its quote markers and surrounding whitespace. */
export function lineBody(line: string): string {
  return pyStrip(pyLstripChars(pyLstrip(line), '>'));
}
/** A line that only names a source: it is not part of what you recall. */
export const isSourceLine = (body: string): boolean => SOURCE_LINE.test(body);

/**
 * Source forms the rule above does not list, found in your epidemiology canvases. They stay in the hashes,
 * or every canvas signed with one would look edited; the diff leaves them out of the comparison instead.
 */
const OTHER_SOURCE = /^\*(?!\*)[^\n]*(ModernEpi|McMaster|No W\d+ deck)[^\n]*\*$/u;
export const isOtherSourceLine = (body: string): boolean => OTHER_SOURCE.test(body);

export interface FpText {
  key: string; id: string; kind: 'text'; chunk: string | null;
  text: string; text_hash: string; markup_hash: string; beyond_hash: string | null;
  links: string[]; raw: string;
}
export interface FpFile { key: string; id: string; kind: 'file'; chunk: string | null; file: string | null; portal: boolean;
  /** Text of an embedded markdown note, when it could be read. Not in the content hash, which is about the canvas file. */
  note?: string }
export interface FpOther { key: string; id: string; kind: 'other'; chunk: string | null; type: string | null; data: string }
export type FpNode = FpText | FpFile | FpOther;
export interface FpEdge { from: string; to: string; color: string | null; label: string | null }
export interface Fingerprint {
  v: 1;
  path: string;
  cid?: string;
  content_hash: string;
  /** The Claude write stamp seen, or null when the canvas has none. */
  claude_write_id: string | null;
  nodes: FpNode[];
  edges: FpEdge[];
  chunks: { label: string; member_keys: string[] }[];
  /** Total core text length: the denominator of the change share. */
  n_chars: number;
}

/** The top-level Claude write stamp id, if present and well formed. */
export function claudeWriteId(canvas: Record<string, unknown>): string | null {
  const s = canvas.claude_write;
  if (s && typeof s === 'object' && typeof (s as Record<string, unknown>).id === 'string') return (s as Record<string, string>).id;
  return null;
}

/** Core text, markup basis, beyond text and links (in the order written) of one text node. */
function textParts(raw: string, blocks: Block[]): { text: string; markupBasis: string; beyond: string; links: string[] } {
  // Claims, in order. Beyond starts at the claim whose raw line starts with the marker.
  const core: string[] = [], beyond: string[] = [], links: string[] = [];
  let inBeyond = false;
  for (const b of blocks) {
    for (const c of b.claims) {
      if (c.raw.startsWith(BEYOND)) inBeyond = true;
      if (isSourceLine(c.raw)) continue; // superset of the parser's 'source' role
      if (inBeyond) beyond.push(c.text);
      else { core.push(c.text); links.push(...c.links); }
    }
  }
  return { text: core.join(' '), markupBasis: markupBasis(raw), beyond: beyond.join(' '), links };
}

/** Core text and markup hash of one text node's raw text, as the fingerprint computes them, and its links in the order written. */
export function textOf(raw: string): { text: string; markup_hash: string; links: string[] } {
  const n = parseCanvas({ nodes: [{ id: 'x', type: 'text', text: raw, x: 0, y: 0, width: 1, height: 1 }], edges: [] }).nodes[0];
  const p = textParts(raw, n?.blocks ?? []);
  return { text: p.text, markup_hash: hash(p.markupBasis), links: p.links };
}

/** A card's raw text without the source lines the hashes still count (isOtherSourceLine). */
export const withoutOtherSources = (raw: string): string => raw.split('\n').filter((l) => !isOtherSourceLine(lineBody(l))).join('\n');

/** Raw lines for the markup hash, with the same exclusions at line level. */
function markupBasis(raw: string): string {
  const kept: string[] = [];
  let lineBeyond = false;
  for (const line of raw.split('\n')) {
    const body = lineBody(line);
    if (!body) continue;
    if (body.startsWith(BEYOND)) lineBeyond = true;
    if (lineBeyond || isSourceLine(body)) continue;
    kept.push(line.replace(/\s+$/u, ''));
  }
  return kept.join('\n');
}

/**
 * The fingerprint of a canvas as it is now. `noteOf` gives the text of an embedded note, so that editing the note
 * counts as editing the card that shows it.
 */
export function fingerprint(path: string, canvas: Record<string, unknown>, cid?: string, noteOf: ((file: string, subpath: string | null) => string | null) | null = null): Fingerprint {
  const parsed = parseCanvas(canvas);
  // Raw nodes by id, in file order, so a duplicated id still pairs each parsed node with its own raw node.
  const rawById = new Map<string, Record<string, unknown>[]>();
  for (const n of (Array.isArray(canvas.nodes) ? canvas.nodes : []) as Record<string, unknown>[]) {
    if (n.type === 'group') continue; // the parser lists groups separately
    rawById.set(String(n.id), [...(rawById.get(String(n.id)) ?? []), n]);
  }
  const rawOf = (id: string, ordinal: number) => rawById.get(id)?.[ordinal] ?? {};

  const nodes: FpNode[] = [];
  const keyOf = new Map<string, string>();
  const seen = new Map<string, number>();
  for (const n of parsed.nodes) {
    const ordinal = seen.get(n.id) ?? 0;
    seen.set(n.id, ordinal + 1);
    if (n.in_review_zone) continue;
    const k = ordinal ? `${n.id}#${ordinal + 1}` : n.id;
    if (!keyOf.has(n.id)) keyOf.set(n.id, k);
    if (n.type === 'text') {
      const rawText = String(rawOf(n.id, ordinal).text ?? '');
      const p = textParts(rawText, n.blocks ?? []);
      nodes.push({
        key: k, id: n.id, kind: 'text', chunk: n.chunk, text: p.text, text_hash: hash(p.text),
        markup_hash: hash(p.markupBasis), beyond_hash: p.beyond ? hash(p.beyond) : null, links: [...p.links].sort(), raw: rawText,
      });
    } else if (n.type === 'file') {
      const sub = rawOf(n.id, ordinal).subpath, note = n.file && noteOf ? noteOf(n.file, typeof sub === 'string' ? sub : null) : null;
      nodes.push({ key: k, id: n.id, kind: 'file', chunk: n.chunk, file: n.file ?? null, portal: Boolean(n.portal), ...(note === null ? {} : { note }) });
    } else {
      const r = { ...rawOf(n.id, ordinal) };
      for (const g of ['id', 'x', 'y', 'width', 'height', 'color', 'styleAttributes']) delete r[g];
      nodes.push({ key: k, id: n.id, kind: 'other', chunk: n.chunk, type: n.type, data: JSON.stringify(r) });
    }
  }
  const edges: FpEdge[] = [];
  for (const e of parsed.edges) {
    const a = keyOf.get(e.frm), b = keyOf.get(e.to);
    if (a && b) edges.push({ from: a, to: b, color: e.color, label: e.label });
  }
  const labels = new Map(parsed.groups.filter((g) => !g.review).map((g) => [g.id, g.label]));
  const chunks = [...labels].map(([id, label]) => ({
    label, member_keys: nodes.filter((n) => n.chunk === id).map((n) => n.key),
  }));
  const n_chars = nodes.reduce((s, n) => s + (n.kind === 'text' ? n.text.length : 0), 0);
  return {
    v: 1, path, ...(cid ? { cid } : {}), content_hash: contentHash(nodes, edges),
    claude_write_id: claudeWriteId(canvas), nodes, edges, chunks, n_chars,
  };
}

/** Hash of the embedded notes read; null when the canvas has none. */
export function notesHash(fp: Pick<Fingerprint, 'nodes'>): string | null {
  const notes = fp.nodes.flatMap((n) => (n.kind === 'file' && n.note !== undefined ? [JSON.stringify([n.file, n.note])] : [])).sort();
  return notes.length ? sha1Hex(JSON.stringify(notes)) : null;
}

/** What a node is, without its id: the identity used by the content hash and exact matching. */
export function nodeSig(n: FpNode): string {
  if (n.kind === 'text') return `t|${n.text_hash}|${n.markup_hash}|${n.links.join(',')}`;
  if (n.kind === 'file') return `f|${n.file}|${n.portal}`;
  return `o|${n.type}|${n.data}`;
}

/** Hash of the content: nodes and edges by what they are, ignoring ids, layout and chunks. */
function contentHash(nodes: FpNode[], edges: FpEdge[]): string {
  const sig = new Map(nodes.map((n) => [n.key, nodeSig(n)]));
  const ns = nodes.map((n) => sig.get(n.key)!).sort();
  const es = edges.map((e) => JSON.stringify([sig.get(e.from), sig.get(e.to), e.color, e.label])).sort();
  return sha1Hex(JSON.stringify([ns, es]));
}

