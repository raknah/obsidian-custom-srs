/**
 * Importers: CSV or TSV, JSON, and Anki's "Notes in Plain Text" export. Each becomes
 * concept notes named by the English word. Pure: the plugin reads the file, shows the plan, and writes only
 * new notes on your go-ahead. An existing note is never overwritten.
 *
 * Anki packages (.apkg) are not read: since Anki 2.1.50 their collection is zstd-compressed SQLite, which
 * would need a SQLite reader and a zstd decoder in the plugin. Anki's own plain-text export carries the same
 * fields (pictures and sounds as file names; copy them from Anki's collection.media folder into the vault).
 */
import { conceptFileName, type ConceptDraft } from './note-text.ts';
import type { Language } from './vocab.ts';

export type Field = 'english' | 'headword' | 'ipa' | 'sentences' | 'audio' | 'pictures' | 'memory' | 'pos' | 'forms' | 'rank' | 'notes' | 'meanings' | 'extra' | 'ignore';
export interface ColumnMap { field: Field; lang?: string }

export interface Table { headers: string[]; rows: string[][]; html: boolean; comments: string[] }

/** RFC 4180 rows (quotes, doubled quotes, newlines inside quotes) with the given separator. */
function parseDelimited(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"' && cell === '') q = true;
    else if (c === sep) { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

/**
 * A CSV, TSV or Anki text export as a table. Anki's `#key:value` lines set the separator, HTML and the
 * column names; without `#columns`, an Anki file has no header row and its columns are named Field 1, 2...
 */
export function readTable(text: string): Table {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const comments: string[] = [];
  const meta: Record<string, string> = {};
  while (lines.length && /^#[a-z ]+:/i.test(lines[0])) {
    const l = lines.shift()!;
    comments.push(l);
    const m = /^#([a-z ]+):(.*)$/i.exec(l)!;
    meta[m[1].trim().toLowerCase()] = m[2];
  }
  const body = lines.join('\n');
  const named: Record<string, string> = { tab: '\t', comma: ',', semicolon: ';', pipe: '|', space: ' ', colon: ':' };
  const anki = comments.length > 0;
  const first = lines.find((l) => l.trim()) ?? '';
  const sep = meta.separator ? (named[meta.separator.trim().toLowerCase()] ?? meta.separator) : first.includes('\t') ? '\t' : first.split(';').length > first.split(',').length ? ';' : ',';
  const rows = parseDelimited(body, sep);
  const html = (meta.html ?? '').trim() === 'true';
  if (meta.columns) return { headers: meta.columns.split(sep).map((h) => h.trim()), rows, html, comments };
  if (anki) {
    const n = Math.max(0, ...rows.map((r) => r.length));
    return { headers: Array.from({ length: n }, (_, i) => `Field ${i + 1}`), rows, html, comments };
  }
  const [headers = [], ...rest] = rows;
  return { headers: headers.map((h) => h.trim()), rows: rest, html, comments };
}

/** JSON: an array of objects, keys as column names. */
export function readJson(text: string): Table {
  const data = JSON.parse(text) as unknown;
  const arr: unknown[] | null = Array.isArray(data) ? data : Array.isArray((data as { concepts?: unknown })?.concepts) ? (data as { concepts: unknown[] }).concepts : null;
  if (!arr) throw new Error('expected a JSON array of objects (or {"concepts": [...]})');
  const headers: string[] = [];
  for (const o of arr) if (o && typeof o === 'object') for (const k of Object.keys(o)) if (!headers.includes(k)) headers.push(k);
  const cell = (v: unknown) => (v === null || v === undefined ? '' : Array.isArray(v) ? v.map(String).join(' | ') : String(v));
  return { headers, rows: arr.map((o) => headers.map((h) => cell((o as Record<string, unknown>)?.[h]))), html: false, comments: [] };
}

/** A guess at what each column holds, from its name. You can change every guess before importing. */
export function guessColumns(headers: readonly string[], languages: readonly Pick<Language, 'code' | 'name'>[], base = 'en'): ColumnMap[] {
  return headers.map((raw) => {
    const h = raw.trim().toLowerCase().replace(/[_\s]+/g, '-');
    if (['english', base, 'meaning', 'translation', 'back'].includes(h)) return { field: 'english' };
    if (['picture', 'pictures', 'image', 'images', 'photo'].includes(h)) return { field: 'pictures' };
    if (h === 'memory') return { field: 'memory' };
    if (['pos', 'part-of-speech', 'type'].includes(h)) return { field: 'pos' };
    if (['tags', 'deck', 'notetype', 'guid'].includes(h) || h.endsWith('-source')) return { field: 'ignore' };
    if (h === 'meanings') return { field: 'meanings' };
    for (const l of languages) {
      const names = [l.code.toLowerCase(), l.name.toLowerCase().replace(/\s+/g, '-')];
      for (const n of names) {
        if (h === n) return { field: 'headword', lang: l.code };
        if (h === `${n}-forms`) return { field: 'forms', lang: l.code };
        if (h === `${n}-rank`) return { field: 'rank', lang: l.code };
        if (h === `${n}-notes`) return { field: 'notes', lang: l.code };
        if (h === `${n}-ipa`) return { field: 'ipa', lang: l.code };
        if (h === `${n}-audio` || h === `${n}-sound`) return { field: 'audio', lang: l.code };
        if (h === `${n}-sentence` || h === `${n}-sentences` || h === `${n}-example`) return { field: 'sentences', lang: l.code };
      }
    }
    if (h === 'ipa' && languages.length === 1) return { field: 'ipa', lang: languages[0].code };
    if (['front', 'word', 'headword', 'term'].includes(h) && languages.length === 1) return { field: 'headword', lang: languages[0].code };
    if (['sentence', 'sentences', 'example'].includes(h) && languages.length === 1) return { field: 'sentences', lang: languages[0].code };
    if (['audio', 'sound'].includes(h) && languages.length === 1) return { field: 'audio', lang: languages[0].code };
    return { field: 'extra' };
  });
}

export interface CellMedia { text: string; pictures: string[]; audio: string[] }

/** A file name as Anki writes it in HTML: percent-encoded, or not (a bare `%`, as in 100%.jpg). */
const decoded = (s: string): string => { try { return decodeURIComponent(s); } catch { return s; } };

/** Anki HTML to text: `<img src>` and `[sound:]` become file names, `<br>` a new line, other tags dropped. */
export function fromAnkiHtml(s: string, html: boolean): CellMedia {
  const pictures = [...s.matchAll(/<img[^>]*\bsrc\s*=\s*["']?([^"'>\s]+)/gi)].map((m) => decoded(m[1]));
  const audio = [...s.matchAll(/\[sound:([^\]]+)\]/g)].map((m) => m[1]);
  let t = s.replace(/\[sound:[^\]]+\]/g, '');
  if (html || /<[a-z][^>]*>/i.test(t)) {
    t = t.replace(/<img[^>]*>/gi, '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/?(div|p|li)\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  }
  return { text: t.split('\n').map((l) => l.trim()).filter(Boolean).join('\n'), pictures, audio };
}

export interface ImportPlan {
  notes: { file: string; draft: ConceptDraft; row: number }[];
  /** Rows not imported, with the reason. */
  skipped: { row: number; reason: string }[];
  /** Picture and sound files the rows name (to be copied into the vault if not there). */
  media: string[];
}

const splitList = (s: string) => s.split(/\s*\|\s*|\n/).map((x) => x.trim()).filter(Boolean);

/**
 * The notes an import would create. `existing` holds the vault's file names in the concept folder (lower case):
 * a clash with a note already there, or with another row, gets ` (2)`, ` (3)`… (homonyms: bat, bat (2)).
 */
export function planImport(t: Table, map: readonly ColumnMap[], existing: ReadonlySet<string>, prefix = 'vocabulary-'): ImportPlan {
  const plan: ImportPlan = { notes: [], skipped: [], media: [] };
  const taken = new Set([...existing].map((x) => x.toLowerCase()));
  const media = new Set<string>();
  t.rows.forEach((r, i) => {
    const row = i + 1;
    const d: ConceptDraft = { english: '', headwords: {}, ipa: {}, audio: {}, sentences: {}, forms: {}, rank: {}, notes: {}, pictures: [] };
    const meanings: string[] = [];
    const extra: string[] = [];
    map.forEach((m, c) => {
      const raw = r[c] ?? '';
      if (!raw.trim() || m.field === 'ignore') return;
      const cell = fromAnkiHtml(raw, t.html);
      for (const p of cell.pictures) { d.pictures!.push(p); media.add(p); }
      for (const a of cell.audio) { if (m.lang) (d.audio![m.lang] ??= []).push(a); else extra.push(`![[${a}]]`); media.add(a); }
      const v = cell.text;
      if (!v) return;
      switch (m.field) {
        case 'english': d.english = d.english ? `${d.english}; ${v}` : v; break;
        case 'headword': if (m.lang) d.headwords[m.lang] = v.split('\n')[0]; break;
        case 'ipa': if (m.lang) d.ipa![m.lang] = v.replace(/^[/[]|[/\]]$/g, '').trim(); break;
        case 'sentences': if (m.lang) (d.sentences![m.lang] ??= []).push(...splitList(v)); break;
        case 'audio': if (m.lang) for (const a of splitList(v)) { (d.audio![m.lang] ??= []).push(a); media.add(a); } break;
        case 'pictures': for (const p of splitList(v)) { d.pictures!.push(p); media.add(p); } break;
        case 'memory': d.memory = v; break;
        case 'forms': if (m.lang) (d.forms![m.lang] ??= []).push(...splitList(v)); break;
        case 'rank': if (m.lang && Number(v) > 0) d.rank![m.lang] = Number(v); break;
        case 'notes': if (m.lang) d.notes![m.lang] = v; break;
        case 'meanings': meanings.push(v); break;
        case 'pos': d.pos = v; break;
        case 'extra': extra.push(`${t.headers[c] ?? `Field ${c + 1}`}: ${v.replace(/\n/g, ' ')}`); break;
      }
    });
    if (!d.english) { plan.skipped.push({ row, reason: 'no English' }); return; }
    if (!Object.keys(d.headwords).length) { plan.skipped.push({ row, reason: 'no word in a language being learnt' }); return; }
    if (extra.length || meanings.length) d.extra = [...meanings, ...extra].join('\n');
    const first = d.english.split(/[;,\n]/)[0].trim();
    let file = conceptFileName(first, prefix);
    for (let k = 2; taken.has(file.toLowerCase()); k++) file = conceptFileName(`${first} (${k})`, prefix);
    taken.add(file.toLowerCase());
    plan.notes.push({ file, draft: d, row });
  });
  plan.media = [...media];
  return plan;
}
