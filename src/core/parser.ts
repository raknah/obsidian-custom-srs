/**
 * Port of reference/parse_canvas.py. Canvas JSON -> chunks (group frames), nodes, blocks, claims,
 * cloze candidates, edges. Output field names match the Python output exactly (snake_case) so the
 * two can be compared object for object. Pure: no Obsidian, no Node.
 *
 * Deliberate differences from the reference (the reference crashes on these, the port does not):
 * - a node without x/y/width/height is placed in no chunk;
 * - a heading block with no text gives `heading: null`;
 * - a list line with an empty body gives an empty claim;
 * - non-string `text`, `label` or `file` values are read as empty / absent.
 */
import { DIGIT, WORD, WS, cpIndex, hasSurrogate, pyIntDigits, pyIsUpper, pyLen, pyLstrip, pyLstripChars, pyStrip } from './pyre.ts';
import { sha1Hex } from './sha1.ts';

/** The callout types you write with; any other is counted as unknown. */
export const CALLOUTS = new Set([
  'cause', 'idea', 'example', 'feature', 'method', 'important', 'problem', 'drug', 'treatment',
  'thing', 'tldr', 'pathogen', 'definition',
]);
const OPERATORS = new Set(['NOT', 'ONLY', 'ALWAYS', 'NEVER', 'AVOID', 'IF', 'BUT', 'ALSO', 'NO', 'DO NOT', 'DOES NOT', 'ALL', 'NONE']);

// `.` in Python matches everything but \n; JS `.` also refuses \r, \u2028, \u2029. Hence [^\n].
const CALLOUT_RX = new RegExp(`^${WS}*>${WS}*\\[!(${WORD}+)(?:\\|([^\\]]*))?\\]${WS}*([^\\n]*)$`, 'u');
const HEAD_RX = new RegExp(`^(#{1,6})${WS}+([^\\n]*)$`, 'u');
const LIST_RX = new RegExp(`^(${DIGIT}+)\\.${WS}+([^\\n]*)$|^[-*]${WS}+([^\\n]*)$`, 'u');
const SOURCE_RX = new RegExp(
  `^\\*[^*][^\\n]*(MED-40${DIGIT}|Hoffbrand|Rang and Dale|OHCS|Hammer|Not in the|Lash|Modern Epidemiology)[^\\n]*\\*$`, 'u');
const WIKI_SRC = '\\[\\[([^\\]|#]+?)(?:\\.canvas)?(?:[|#]([^\\]]*))?\\]\\]';
const ENTITY_SRC = '\\*\\*\\*([^\\n]+?)\\*\\*\\*';
/** Not after another asterisk: see `unled`. */
export const BOLD_SRC = '\\*\\*(?!\\*)([^\\n]*?[^\\n*])\\*\\*(?!\\*)', NO_STAR = /^\*$/;
const LAB_SRC = '`([^`]+)`';
const LABEL_SRC = '==([^\\n]+?)==';
// Python \b is Unicode-aware; JS \b is ASCII-only even with /u. Spell the boundary out.
export const CAPS_SRC = `[A-Z][A-Z0-9]{3,}(?!${WORD})`, NO_WORD = new RegExp(`^${WORD}$`, 'u');
const NUM_SRC =
  `[<>≥≤~]?${DIGIT}+(?:[.,]${DIGIT}+)?${WS}?(?:%|×${WS}?10[⁰-⁹]+/L|g/dL|g/L|fL|pg|mmol/L|µmol/L|mg|mL|IU|weeks?|days?|hours?|years?)`;
const REVIEW_RX = new RegExp(`^${WS}*(REVIEW|add(?!${WORD}))`, 'iu');
const ARROW = '→';

const rx = (src: string) => new RegExp(src, 'gud');
const WIKI_G = rx(WIKI_SRC);
const DOLLAR_RX = /\$[^$]*\$/gu;
/** The matches that do not follow a character that is `not`: a lookbehind, which an iPhone before iOS 16.4 cannot read. */
export function unled(raw: string, src: string, not: RegExp): RegExpExecArray[] {
  const out: RegExpExecArray[] = [], g = rx(src);
  for (let m = g.exec(raw); m; m = g.exec(raw)) {
    // The whole character before it, which may be two units long.
    if (not.test([...raw.slice(Math.max(0, m.index - 2), m.index)].pop() ?? '')) g.lastIndex = m.index + 1; else out.push(m);
  }
  return out;
}
const STARS_RX = /\*+/gu;
const WS_RUN = new RegExp(`${WS}+`, 'gu');

export type ClozeKind = 'entity' | 'lab' | 'operator' | 'caps' | 'key' | 'number' | 'label';
export interface Cloze { kind: ClozeKind; text: string; span: [number, number] }
export type ClaimRole = 'title' | 'heading' | 'item' | 'qualifier' | 'chain' | 'line' | 'source';
export interface Claim {
  role: ClaimRole;
  raw: string;
  depth: number;
  /** Present on every claim except `title` and `source`, as in the reference. */
  ordinal?: number | null;
  text: string;
  beyond: boolean;
  clozes: Cloze[];
  steps: string[];
  links: string[];
}
export type BlockType = 'callout' | 'heading' | 'quote' | 'plain';
export interface Block {
  type: BlockType;
  level?: number;
  callout?: string;
  modifier?: string;
  title_level?: number;
  title?: string;
  claims: Claim[];
}
export interface ParsedNode {
  id: string;
  type: string | null;
  chunk: string | null;
  x: number | null;
  y: number | null;
  w: number | null;
  h: number | null;
  in_review_zone: boolean;
  blocks?: Block[];
  heading?: string | null;
  callout?: string | null;
  modifier?: string | null;
  text_hash?: string;
  markup_hash?: string;
  file?: string | null;
  portal?: boolean;
}
export interface ParsedGroup { id: string; label: string; review: boolean }
export interface ParsedEdge { id: string; frm: string; to: string; color: string | null; label: string | null }
export interface ParsedCanvas {
  frontmatter: Record<string, unknown>;
  groups: ParsedGroup[];
  nodes: ParsedNode[];
  edges: ParsedEdge[];
}

/** First 12 hex characters of SHA-1 over UTF-8, as the reference's `h()`. */
export function h(s: string, n = 12): string {
  return sha1Hex(s).slice(0, n);
}

function stripMarkup(s: string): string {
  s = s.replace(WIKI_G, (_m, g1: string, g2: string | undefined) => g2 || g1);
  s = s.replace(DOLLAR_RX, '');
  s = s.replaceAll('==', '').replaceAll('`', '');
  s = s.replace(STARS_RX, '');
  return pyStrip(s.replace(WS_RUN, ' '));
}

const BOLD_ONLY_SYMBOLS = new Set([...'→/+@↑↓()~><=≥≤ ']);

/** Candidate answer spans inside one claim line. Spans are code point offsets, as in Python. */
export function clozes(raw: string): Cloze[] {
  const out: { kind: ClozeKind; text: string; a: number; b: number }[] = [];
  const add = (kind: ClozeKind, m: RegExpMatchArray, grp: number) => {
    const [a, b] = m.indices![grp]!;
    if (out.some((o) => a < o.b && b > o.a)) return;
    out.push({ kind, text: stripMarkup(m[grp]!), a, b });
  };
  for (const m of raw.matchAll(rx(ENTITY_SRC))) add('entity', m, 1);
  for (const m of raw.matchAll(rx(LAB_SRC))) add('lab', m, 1);
  for (const m of unled(raw, BOLD_SRC, NO_STAR)) {
    const inner = pyStrip(m[1]!);
    const t = stripMarkup(inner);
    if (!t || [...t].every((c) => BOLD_ONLY_SYMBOLS.has(c)) || t === '//' || t === '+' || t === '→') continue;
    if (inner.startsWith('==') && inner.endsWith('==')) { add('label', m, 1); continue; }
    if (OPERATORS.has(t.toUpperCase()) || OPERATORS.has(t)) add('operator', m, 1);
    else if (pyIsUpper(t) && pyLen(t) >= 4) add('caps', m, 1);
    else add('key', m, 1);
  }
  for (const m of raw.matchAll(rx(LABEL_SRC))) add('label', m, 1);
  const wiki = [...raw.matchAll(rx(WIKI_SRC))].map((m) => m.indices![0]!);
  for (const m of unled(raw, CAPS_SRC, NO_WORD)) {
    const st = m.index!;
    if (OPERATORS.has(m[0]) || wiki.some(([a, b]) => a <= st && st < b)) continue;
    add('caps', m, 0);
  }
  for (const m of raw.matchAll(rx(NUM_SRC))) add('number', m, 0);
  out.sort((p, q) => p.a - q.a);
  const conv = hasSurrogate(raw);
  return out.map((o) => ({
    kind: o.kind,
    text: o.text,
    span: conv ? [cpIndex(raw, o.a), cpIndex(raw, o.b)] : [o.a, o.b],
  }));
}

interface RawBlock {
  type: BlockType;
  level?: number;
  callout?: string;
  modifier?: string;
  title_level?: number;
  title?: string;
  lines: [number, string][];
}

/** Split a node's text into blocks: callout | heading | quote | plain. */
export function blocks(text: string): RawBlock[] {
  const res: RawBlock[] = [];
  let cur: RawBlock | null = null;
  const close = () => { if (cur) { res.push(cur); cur = null; } };
  for (const raw of text.split('\n')) {
    if (!pyStrip(raw)) { close(); continue; }
    const mh = HEAD_RX.exec(raw);
    if (mh && !pyLstrip(raw).startsWith('>')) {
      close();
      res.push({ type: 'heading', level: mh[1].length, lines: [[0, mh[2]]] });
      continue;
    }
    if (pyLstrip(raw).startsWith('>')) {
      const s = pyLstrip(raw);
      const depth = s.length - pyLstripChars(s, '>').length;
      const body = pyStrip(pyLstripChars(s, '>'));
      const mc = depth === 1 ? CALLOUT_RX.exec(raw) : null;
      if (mc) {
        close();
        const nb: RawBlock = { type: 'callout', callout: mc[1], modifier: mc[2] ?? '', lines: [] };
        let title = pyStrip(mc[3]);
        const mt = HEAD_RX.exec(title);
        if (mt) { nb.title_level = mt[1].length; title = mt[2]; }
        nb.title = title;
        cur = nb;
        continue;
      }
      if (cur === null) cur = { type: 'quote', lines: [] };
      (cur as RawBlock).lines.push([depth, body]);
      continue;
    }
    close();
    res.push({ type: 'plain', lines: [[0, pyStrip(raw)]] });
  }
  close();
  return res;
}

/** Blocks with claims. A claim is one non-empty logical line. */
function parseNode(text: string): Block[] {
  const out: Block[] = [];
  let beyond = false;
  for (const b of blocks(text)) {
    type Draft = Pick<Claim, 'role' | 'raw' | 'depth'> & { ordinal?: number | null };
    const claims: Draft[] = [];
    if (b.type === 'callout' && b.title) claims.push({ role: 'title', raw: b.title, depth: 1 });
    for (const [depth, line] of b.lines) {
      if (!line) continue;
      if (line.startsWith('Beyond the course:')) beyond = true;
      if (SOURCE_RX.test(line)) { claims.push({ role: 'source', raw: line, depth }); continue; }
      const ml = LIST_RX.exec(line);
      const role: ClaimRole = b.type === 'heading' ? 'heading'
        : ml ? 'item' : depth > 1 ? 'qualifier' : b.type === 'quote' ? 'chain' : 'line';
      const raw = ml ? (ml[2] || ml[3] || '') : line;
      claims.push({ role, raw, depth, ordinal: ml && ml[1] ? pyIntDigits(ml[1]) : null });
    }
    const full: Claim[] = claims.map((c) => ({
      ...c,
      text: stripMarkup(c.raw),
      beyond, // as the reference: the flag after the whole block, applied to every claim in it
      clozes: c.role === 'source' ? [] : clozes(c.raw),
      steps: c.raw.includes(ARROW) ? c.raw.split(ARROW).map(stripMarkup) : [],
      links: [...c.raw.matchAll(rx(WIKI_SRC))].map((m) => m[1]!),
    }));
    const { lines: _lines, ...rest } = b;
    out.push({ ...rest, claims: full });
  }
  return out;
}

type Json = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);

/** Parse canvas JSON (a string or an already parsed object). Unknown keys are ignored. */
export function parseCanvas(input: string | Json): ParsedCanvas {
  const d: Json = typeof input === 'string' ? JSON.parse(input) : input;
  const nodes = (Array.isArray(d.nodes) ? d.nodes : []) as Json[];
  const edges = (Array.isArray(d.edges) ? d.edges : []) as Json[];
  const meta = d.metadata && typeof d.metadata === 'object' ? (d.metadata as Json) : {};
  const fmRaw = meta.frontmatter;
  const fm = fmRaw && typeof fmRaw === 'object' && Object.keys(fmRaw).length ? (fmRaw as Json) : {};
  const groups = nodes.filter((n) => n.type === 'group');

  const inside = (n: Json, g: Json): boolean => {
    const nx = num(n.x), ny = num(n.y), gx = num(g.x), gy = num(g.y), gw = num(g.width), gh = num(g.height);
    if (nx === null || ny === null || gx === null || gy === null || gw === null || gh === null) return false;
    const cx = nx + (num(n.width) ?? 0) / 2;
    const cy = ny + (num(n.height) ?? 0) / 2;
    return gx <= cx && cx <= gx + gw && gy <= cy && cy <= gy + gh;
  };
  const chunkOf = (n: Json): string | null => {
    let best: Json | null = null;
    for (const g of groups) {
      if (g === n || !inside(n, g)) continue;
      if (best === null || (g.width as number) * (g.height as number) < (best.width as number) * (best.height as number)) best = g;
    }
    return best ? String(best.id) : null;
  };
  const review = new Set(groups.filter((g) => REVIEW_RX.test(str(g.label) ?? '')).map((g) => String(g.id)));
  const res: ParsedCanvas = {
    frontmatter: fm,
    groups: groups.map((g) => ({ id: String(g.id), label: str(g.label) ?? '', review: review.has(String(g.id)) })),
    nodes: [],
    edges: [],
  };
  for (const n of nodes) {
    if (n.type === 'group') continue;
    const chunk = chunkOf(n);
    const rec: ParsedNode = {
      id: String(n.id), type: str(n.type), chunk,
      x: num(n.x), y: num(n.y), w: num(n.width), h: num(n.height),
      in_review_zone: chunk !== null && review.has(chunk),
    };
    if (n.type === 'text') {
      const text = str(n.text) ?? '';
      const bl = parseNode(text);
      rec.blocks = bl;
      const head = bl.find((b) => b.type === 'heading');
      rec.heading = head ? (head.claims.length ? stripMarkup(head.claims[0].raw) : null) : null;
      const first = bl.length ? bl[0] : null;
      rec.callout = first && first.type === 'callout' ? first.callout! : null;
      rec.modifier = first && first.type === 'callout' ? first.modifier! : null;
      rec.text_hash = h(bl.flatMap((b) => b.claims).filter((c) => c.role !== 'source').map((c) => c.text).join(' '));
      rec.markup_hash = h(text);
    } else if (n.type === 'file') {
      rec.file = str(n.file);
      rec.portal = Boolean(n.portal);
    }
    res.nodes.push(rec);
  }
  for (const e of edges) {
    res.edges.push({
      id: String(e.id), frm: String(e.fromNode), to: String(e.toNode),
      color: str(e.color), label: str(e.label),
    });
  }
  return res;
}
