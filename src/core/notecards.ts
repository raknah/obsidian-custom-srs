/**
 * Flashcards in markdown notes.
 *
 * A *template* is a rule that turns part of a note into cards. All of them are generic: the tag, the
 * separators, the frontmatter key and the column names are settings, so nothing here is tied to one
 * vault, one subject or one language. Pure: no Obsidian, no file system. Never writes a note.
 *
 *   inline     `Question :: Answer`; with `:::` it also makes the reverse card.
 *   multiline  a tagged line with no separator is the question; the answer is the block below it,
 *              up to a horizontal rule, a heading, the next card or the end of the note.
 *   cloze      on a tagged line, each `==highlight==` (or `{{braces}}`) is hidden in turn.
 *   heading    in a note whose frontmatter says `cards: headings`, each heading asks for its section.
 *   table      in a note whose frontmatter says `cards: table`, each row of a table makes one card per
 *              answer column (`ask:` and `answer:` name the columns). Languages are just columns:
 *              `ask: [image, english]`, `answer: [german, greek]` gives one card per language per word.
 *
 * Identity (*a first design, to be decided with you*): a card's id is a hash of its template, its
 * prompt and which answer it asks for, not of its file path, so moving or renaming a note keeps the
 * card, and editing an answer keeps it too. Editing the prompt makes a new card; matching it to the
 * old one is left to a later step (the canvas fingerprint's similarity matching could do it).
 * Two cards with the same id are reported, not silently merged.
 */
import { realDay } from './schedule.ts';
import { sha1Hex } from './sha1.ts';

export type CardTemplate = 'inline' | 'reversed' | 'multiline' | 'cloze' | 'heading' | 'table';

export interface NoteCardSettings {
  /** Tag that marks a line (or, in frontmatter `tags`, a whole note) as cards. Empty: inline cards need no tag. DEFAULT 'flashcard'. */
  tag: string;
  /** DEFAULT '::'. */
  separator: string;
  /** Makes the card in both directions. DEFAULT ':::'. */
  reverseSeparator: string;
  /** Tagged line without a separator: question, answer below. DEFAULT on. */
  multiline: boolean;
  /** DEFAULT 'off': highlights often mean emphasis, not "hide this". */
  cloze: 'off' | 'highlight' | 'braces';
  /** Frontmatter key that turns on the note-level templates (`headings`, `table`). DEFAULT 'cards'. */
  property: string;
  /** Folders to read (empty: the whole vault). Folders starting with _ and .obsidian are never read. */
  folders: string[];
  exclude: string[];
}

export const DEFAULT_NOTECARDS: Readonly<NoteCardSettings> = Object.freeze({
  tag: 'flashcard', separator: '::', reverseSeparator: ':::', multiline: true, cloze: 'off', property: 'cards', folders: [], exclude: [],
});

export interface NoteCard {
  id: string;
  template: CardTemplate;
  path: string;
  /** 1-based line of the prompt in the note. */
  line: number;
  front: string;
  back: string;
  /** Tags on the card's line or the note's frontmatter, without '#', the card tag itself left out. */
  tags: string[];
  /** Embedded files (`![[x.png]]`, `![](x.png)`) in front or back, as written. */
  media: string[];
  /** Table cards: the answer column asked for. */
  column?: string;
  /** The day in the note's `created` property; absent when it has none that is a date. */
  created?: string;
}

export interface CardProblem { path: string; line: number; reason: string }
export interface NoteScan { cards: NoteCard[]; problems: CardProblem[] }
type Frontmatter = Record<string, unknown> | null | undefined;

// ---- helpers ------------------------------------------------------------------------------------------

const TAG_RE = /(^|\s)#([\p{L}\p{N}_/-]+)/gu;
const MEDIA_RE = /!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]|!\[[^\]]*\]\(([^)]+)\)/g;
export const HEADING_RE = /^(#{1,6})\s+(.*\S)\s*$/;
const RULE_RE = /^\s*([-*_])(\s*\1){2,}\s*$/;

/** Inline code removed, so a tag or separator quoted in backticks counts for nothing. */
function withoutCode(line: string): string { return line.replace(/`[^`]*`/g, (m) => ' '.repeat(m.length)); }
function tagsIn(line: string): string[] { return [...withoutCode(line).matchAll(TAG_RE)].map((m) => m[2].toLowerCase()); }
function stripTags(s: string): string { return s.replace(TAG_RE, (_m, pre: string) => pre).replace(/\s+$/, ''); }
/** Files embedded in a text, wikilink or markdown form. */
export function mediaIn(s: string): string[] { return [...s.matchAll(MEDIA_RE)].map((m) => (m[1] ?? m[2]).trim()); }
/** What two prompts must share to be the same card: text without markup, case or spacing. */
function normPrompt(s: string): string { return s.replace(/[*_=`~]/g, '').replace(/\s+/g, ' ').trim().toLowerCase(); }
/** A card's id from its template and prompt, so it stays the same when the note moves or the answer changes. */
export function cardId(template: CardTemplate, front: string, variant = ''): string {
  return sha1Hex(`${template}\u0000${normPrompt(front)}\u0000${variant}`).slice(0, 16);
}
/** A frontmatter value as a list: a YAML list, or text with commas. */
export function fmList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  if (typeof v === 'string') return v.split(',').map((x) => x.trim()).filter(Boolean);
  return [];
}
function fmTags(fm: Frontmatter): string[] { return fmList(fm?.tags ?? fm?.tag).map((t) => t.replace(/^#/, '').toLowerCase()); }
/** The day in a `created` property: a date, with a time or not, or a link to a daily note. */
function createdDay(fm: Frontmatter): string | undefined {
  const v = fm?.created, one: unknown = Array.isArray(v) && v.length === 1 ? v[0] : v;
  const d = typeof one === 'string' ? /^\s*(?:\[\[)?(\d{4}-\d{2}-\d{2})(?!\d)/.exec(one)?.[1] : undefined;
  return d && realDay(d) ? d : undefined;
}
const hasTag = (tags: string[], tag: string) => tags.some((t) => t === tag || t.startsWith(`${tag}/`));

/**
 * The note's lines with frontmatter, fenced code, math blocks and comments blanked (kept as empty
 * lines so line numbers stay true).
 */
export function visibleLines(text: string): string[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out = lines.slice();
  let i = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((l, k) => k > 0 && (l.trim() === '---' || l.trim() === '...'));
    if (end > 0) { for (let k = 0; k <= end; k++) out[k] = ''; i = end + 1; }
  }
  let fence: string | null = null, math = false, comment = false, html = false;
  for (; i < lines.length; i++) {
    const l = lines[i], t = l.trim();
    if (fence) { out[i] = ''; if (t.startsWith(fence)) fence = null; continue; }
    if (math) { out[i] = ''; if (t.includes('$$')) math = false; continue; }
    if (comment) { out[i] = ''; if (t.includes('%%')) comment = false; continue; }
    if (html) { out[i] = ''; if (t.includes('-->')) html = false; continue; }
    const f = /^(`{3,}|~{3,})/.exec(t);
    if (f) { fence = f[1]; out[i] = ''; continue; }
    // An odd number of $$ on the line leaves the block open.
    if (t.startsWith('$$') && t.split('$$').length % 2 === 0) { math = true; out[i] = ''; continue; }
    if (t.startsWith('%%') && !(t.length > 2 && t.indexOf('%%', 2) >= 0)) { comment = true; out[i] = ''; continue; }
    if (t.startsWith('<!--') && !t.includes('-->')) { html = true; out[i] = ''; continue; }
    out[i] = l.replace(/%%.*?%%/g, '').replace(/<!--.*?-->/g, '');
  }
  return out;
}

/** Split a markdown table row into cells; `\|` (an escaped pipe, as in `![[a.png\|100]]`) stays inside its cell. */
export function tableCells(row: string): string[] {
  const t = row.trim().replace(/^\|/, '').replace(/\|$/, '');
  // A bar with no backslash before it ends a cell. No lookbehind: iOS before 16.4 cannot read one.
  const cells: string[] = [];
  let from = 0;
  for (let i = 0; i < t.length; i++) if (t[i] === '|' && t[i - 1] !== '\\') { cells.push(t.slice(from, i)); from = i + 1; }
  cells.push(t.slice(from));
  return cells.map((c) => c.replace(/\\\|/g, '|').trim());
}
const isTableRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);
const isDivider = (l: string) => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(l) && l.includes('-');

/** Lines of a quotation kept from a book, the callout `[!hl]` (docs/modules.md: a form of note, whichever tool wrote it). */
function quotedLines(lines: string[]): Set<number> {
  const out = new Set<number>();
  let on = false;
  lines.forEach((l, i) => { on = /^\s*>[>\s]*\[!hl[\]|]/i.test(l) || (on && /^\s*>/.test(l)); if (on) out.add(i); });
  return out;
}

// ---- the parser ---------------------------------------------------------------------------------------

/**
 * Every card in one note. `fm` is the note's frontmatter as Obsidian parsed it (or null); the
 * frontmatter text itself is skipped. Problems are things that look meant as a card but cannot be one.
 */
export function parseNote(path: string, text: string, fm: Frontmatter, s: NoteCardSettings = DEFAULT_NOTECARDS): NoteScan {
  const cards: NoteCard[] = [];
  const problems: CardProblem[] = [];
  const lines = visibleLines(text);
  const quoted = quotedLines(lines);
  const tag = s.tag.replace(/^#/, '').toLowerCase();
  const noteTags = fmTags(fm);
  const noteTagged = !!tag && hasTag(noteTags, tag);
  const otherTags = (t: string[]) => [...new Set([...noteTags, ...t])].filter((x) => !(tag && (x === tag || x.startsWith(`${tag}/`))));
  const created = createdDay(fm);
  const mode = String(fm?.[s.property] ?? '').trim().toLowerCase();
  const add = (c: Omit<NoteCard, 'id' | 'media'>, variant = '') => {
    if (!normPrompt(c.front)) { problems.push({ path, line: c.line, reason: 'empty question' }); return; }
    if (!normPrompt(c.back)) { problems.push({ path, line: c.line, reason: 'empty answer' }); return; }
    cards.push({ ...c, id: cardId(c.template, c.front, variant), media: [...mediaIn(c.front), ...mediaIn(c.back)], ...(created ? { created } : {}) });
  };

  // Line templates: inline, reversed, cloze, multiline.
  const used = new Set<number>(); // lines that belong to a multiline answer
  for (let i = 0; i < lines.length; i++) {
    if (used.has(i)) continue;
    const raw = lines[i];
    if (!raw.trim() || isTableRow(raw)) continue;
    const plain = withoutCode(raw);
    const lineTags = tagsIn(raw);
    // What an author wrote is a card only if you say so on the line: a tag on the whole note means your own lines.
    const tagged = (!!tag && hasTag(lineTags, tag)) || (!quoted.has(i) && (!tag || noteTagged));
    const tags = otherTags(lineTags);
    const body = stripTags(raw).replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/^\s*>\s?/, '').trim(); // list bullets and quotes are not part of the card
    const sepAt = (sep: string) => {
      if (!sep) return -1;
      // Untagged inline cards (tag setting empty) need spaces round the separator, so Dataview's key:: value is not a card.
      const re = new RegExp(`${tag ? '' : '\\s'}${sep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${tag ? '' : '\\s'}`);
      const m = re.exec(withoutCode(body));
      return m ? m.index + (tag ? 0 : 1) : -1;
    };
    const rev = sepAt(s.reverseSeparator);
    const fwd = rev >= 0 ? -1 : sepAt(s.separator);
    if ((rev >= 0 || fwd >= 0) && tagged) {
      const at = rev >= 0 ? rev : fwd;
      const len = rev >= 0 ? s.reverseSeparator.length : s.separator.length;
      const front = body.slice(0, at).trim(), back = body.slice(at + len).trim();
      add({ template: rev >= 0 ? 'reversed' : 'inline', path, line: i + 1, front, back, tags });
      if (rev >= 0) add({ template: 'reversed', path, line: i + 1, front: back, back: front, tags }, 'reverse');
      continue;
    }
    if (!tag || !(hasTag(lineTags, tag))) continue; // the forms below need the tag on the line itself
    if (s.cloze !== 'off') {
      const re = s.cloze === 'highlight' ? /==([^=]+)==/g : /\{\{([^{}]+)\}\}/g;
      const holes = [...body.matchAll(re)];
      if (holes.length) {
        const full = body.replace(re, '$1');
        holes.forEach((h, k) => {
          let n = -1;
          const front = body.replace(re, (_m, inner: string) => (++n === k ? '[…]' : inner));
          add({ template: 'cloze', path, line: i + 1, front, back: full, tags }, `${k}:${normPrompt(h[1])}`);
        });
        continue;
      }
    }
    if (!s.multiline) continue;
    if (HEADING_RE.test(plain.trim()) && !body.replace(/^#+\s*/, '')) continue;
    // Multiline: the answer is the block below, up to a rule, a heading, the next tagged line or the end.
    const ans: string[] = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const l = lines[j];
      if (RULE_RE.test(l) || HEADING_RE.test(l.trim()) || hasTag(tagsIn(l), tag)) break;
      ans.push(l);
      used.add(j);
    }
    const back = ans.join('\n').trim();
    add({ template: 'multiline', path, line: i + 1, front: body.replace(/^#+\s*/, ''), back, tags });
  }

  // Note templates, switched on by the frontmatter property.
  if (mode === 'headings') headingCards(path, lines, fm, otherTags([]), add);
  else if (mode === 'table') tableCardsOf(path, lines, fm, otherTags([]), add, problems);
  else if (mode && mode !== 'none' && mode !== 'vocab' && mode !== 'poem' && mode !== 'word-list' && mode !== 'basic-words') problems.push({ path, line: 1, reason: `${s.property}: ${mode} is not a template (headings, table or vocab)` });
  return { cards, problems };
}

type Add = (c: Omit<NoteCard, 'id' | 'media'>, variant?: string) => void;

/** `cards: headings`: each heading asks for the text directly under it (not its subsections). The prompt carries the headings above it for context. */
function headingCards(path: string, lines: string[], _fm: Frontmatter, tags: string[], add: Add): void {
  const trail: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const h = HEADING_RE.exec(lines[i].trim());
    if (!h) continue;
    const level = h[1].length;
    trail.length = level - 1;
    trail[level - 1] = stripTags(h[2]);
    const body: string[] = [];
    for (let j = i + 1; j < lines.length && !HEADING_RE.test(lines[j].trim()); j++) body.push(lines[j]);
    const back = body.join('\n').trim();
    if (!back) continue; // a heading with only subsections asks nothing itself
    add({ template: 'heading', path, line: i + 1, front: trail.filter(Boolean).join(' › '), back, tags });
  }
}

/**
 * `cards: table` with `ask: [..]` and `answer: [..]` naming columns (case ignored). Every table whose
 * header has all the ask columns and at least one answer column is read; each row gives one card per
 * non-empty answer cell. `reverse: true` adds the answer-to-prompt card too.
 */
function tableCardsOf(path: string, lines: string[], fm: Frontmatter, tags: string[], add: Add, problems: CardProblem[]): void {
  const ask = fmList(fm?.ask).map((x) => x.toLowerCase());
  const answer = fmList(fm?.answer).map((x) => x.toLowerCase());
  const reverse = fm?.reverse === true || String(fm?.reverse).toLowerCase() === 'true';
  if (!ask.length || !answer.length) { problems.push({ path, line: 1, reason: 'cards: table needs ask: and answer: (the column names)' }); return; }
  let found = 0;
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!isTableRow(lines[i]) || !isDivider(lines[i + 1]) || (i > 0 && isTableRow(lines[i - 1]))) continue;
    const head = tableCells(lines[i]).map((c) => stripTags(c).toLowerCase());
    const askCol = ask.map((a) => head.indexOf(a));
    const ansCol = answer.map((a) => ({ name: a, at: head.indexOf(a) })).filter((a) => a.at >= 0);
    if (askCol.some((k) => k < 0) || !ansCol.length) continue;
    found++;
    for (let r = i + 2; r < lines.length && isTableRow(lines[r]); r++) {
      const cells = tableCells(lines[r]);
      const prompt = askCol.map((k) => cells[k] ?? '').filter(Boolean).join('\n');
      for (const a of ansCol) {
        const cell = cells[a.at] ?? '';
        if (!cell) continue;
        add({ template: 'table', path, line: r + 1, front: prompt, back: cell, tags, column: a.name }, a.name);
        if (reverse) add({ template: 'table', path, line: r + 1, front: cell, back: prompt, tags, column: a.name }, `${a.name}:reverse`);
      }
    }
  }
  if (!found) problems.push({ path, line: 1, reason: `no table has the columns ${[...ask, ...answer].join(', ')}` });
}

// ---- a whole vault ------------------------------------------------------------------------------------

/** Whether a note is read at all under the folder settings. */
export function noteInScope(path: string, s: NoteCardSettings): boolean {
  if (path.split('/').some((p) => p.startsWith('_') || p.startsWith('.'))) return false;
  const under = (f: string) => { const d = f.replace(/^\/+|\/+$/g, ''); return !d || path === d || path.startsWith(`${d}/`); };
  if (s.exclude.some((f) => f.trim() && under(f))) return false;
  return !s.folders.filter((f) => f.trim()).length || s.folders.some((f) => f.trim() && under(f));
}

export interface ScanSummary {
  cards: number;
  notes: number;
  byTemplate: Partial<Record<CardTemplate, number>>;
  /** Cards sharing an id (same template and prompt), each listed with every place it occurs. */
  duplicates: { id: string; front: string; at: { path: string; line: number }[] }[];
  problems: CardProblem[];
  withMedia: number;
}

/** Counts over many notes, with the prompts that occur more than once. */
export function summarise(scans: NoteScan[]): ScanSummary {
  const byId = new Map<string, NoteCard[]>();
  const byTemplate: Partial<Record<CardTemplate, number>> = {};
  let notes = 0, withMedia = 0;
  for (const sc of scans) {
    if (sc.cards.length) notes++;
    for (const c of sc.cards) {
      byTemplate[c.template] = (byTemplate[c.template] ?? 0) + 1;
      if (c.media.length) withMedia++;
      const l = byId.get(c.id);
      if (l) l.push(c); else byId.set(c.id, [c]);
    }
  }
  const duplicates = [...byId.entries()].filter(([, l]) => l.length > 1)
    .map(([id, l]) => ({ id, front: l[0].front, at: l.map((c) => ({ path: c.path, line: c.line })) }));
  return { cards: [...byId.values()].reduce((n, l) => n + l.length, 0), notes, byTemplate, duplicates, problems: scans.flatMap((s) => s.problems), withMedia };
}
