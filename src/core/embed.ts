/**
 * Notes embedded in a canvas: the part of the note a card shows, so that editing the note counts
 * as editing the card. Pure.
 */
import { textOf } from './fingerprint.ts';

/** Reads a markdown note by its path; null when it is not there or not read yet. */
export type NoteText = (file: string) => string | null;

/** Headings as Obsidian links them: marks and punctuation do not count. */
const plain = (s: string) => s.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim().toLocaleLowerCase();

/** The raw text an embed shows: the whole note, a heading's section, or a block (`#^id`). Null when that part is not found. */
export function embeddedPart(text: string, subpath: string | null): string | null {
  const body = text.replace(/\r\n?/g, '\n').replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '');
  if (!subpath) return body;
  const lines = body.split('\n'), want = subpath.split('#').pop()!.trim();
  if (want.startsWith('^')) {
    const at = lines.findIndex((l) => l.trimEnd().endsWith(want));
    if (at < 0) return null;
    let from = at;
    while (from > 0 && lines[from - 1].trim()) from--;
    return lines.slice(from, at + 1).join('\n').replace(want, '');
  }
  // A line starting with # in a code block is code, not a heading.
  let fence = false;
  const level = lines.map((l) => { if (/^\s*(```|~~~)/.test(l)) fence = !fence; return fence ? 0 : /^(#{1,6})\s/.exec(l)?.[1].length ?? 0; });
  const start = lines.findIndex((l, i) => level[i] && plain(l) === plain(want));
  if (start < 0) return null;
  const end = level.findIndex((n, i) => i > start && n > 0 && n <= level[start]);
  return lines.slice(start, end < 0 ? undefined : end).join('\n');
}

/** What the card says, as the text of any card is compared; null when unknown (missing, empty, or the part is not found). */
export function embeddedText(read: NoteText, file: string, subpath: string | null): string | null {
  if (!file.endsWith('.md')) return null;
  const raw = read(file), part = raw?.trim() ? embeddedPart(raw, subpath) : null;
  return part?.trim() ? textOf(part).text : null;
}

/** The markdown notes a canvas embeds. */
export function embeddedNotes(json: Record<string, unknown>): string[] {
  const nodes = Array.isArray(json.nodes) ? (json.nodes as Record<string, unknown>[]) : [];
  return [...new Set(nodes.flatMap((n) => (n?.type === 'file' && typeof n.file === 'string' && n.file.endsWith('.md') ? [n.file] : [])))];
}
