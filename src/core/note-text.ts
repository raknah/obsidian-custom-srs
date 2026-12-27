/**
 * Text changes to your notes. Each is a pure function from the note's text to
 * the new text, so the plugin can apply it atomically (vault.process) and only when you press a button.
 * Nothing here touches frontmatter: the plugin uses Obsidian's processFrontMatter for that.
 */
import { inert } from './inert.ts';
import { HEADING_RE } from './notecards.ts';
import type { Language } from './vocab.ts';

export { inert };

/**
 * A file name from the English word, what you search for: `vocabulary-apple.md`.
 * Lower case, words joined by hyphens like your canvas names; letters of any script are kept.
 */
export function conceptFileName(english: string, prefix = 'vocabulary-'): string {
  const base = english.normalize('NFC').toLocaleLowerCase('en').replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
  return `${prefix}${base || 'concept'}.md`;
}

export interface ConceptDraft {
  english: string;
  /** Language code -> headword (with article). Accepted variants after it, separated by ` | `. */
  headwords: Record<string, string>;
  /** Language code -> inflected forms, for finding the word in sentences. */
  forms?: Record<string, string[]>;
  /** Language code -> frequency rank (1 = most frequent). */
  rank?: Record<string, number>;
  /** Language code -> notes shown on the back (plural, past, …). */
  notes?: Record<string, string>;
  /** Credit lines for pictures and sentences. */
  credits?: string[];
  /** Language code -> IPA without slashes. */
  ipa?: Record<string, string>;
  /** Language code -> audio files to embed. */
  audio?: Record<string, string[]>;
  /** Language code -> sentences. */
  sentences?: Record<string, string[]>;
  pictures?: string[];
  /** The thing's own sounds, no language. */
  sounds?: string[];
  pos?: string;
  memory?: string;
  /** Anything else from an import (Anki fields that fit nowhere), kept under the base-language section. */
  extra?: string;
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
/** A value starting with an apostrophe or a dash means something else to YAML ('s avonds), so only a letter or digit may start a plain one. */
const yamlString = (s: string) => (/^[\p{L}\p{N}][\p{L}\p{M}\p{N}\s.,'()-]*$/u.test(s) && !/\s$/.test(s) && !/^(true|false|null|yes|no|\d+)$/i.test(s) ? s : JSON.stringify(s));

/**
 * A vocabulary note. One note per thing, whatever languages it has:
 *
 *   frontmatter   cards: vocab, pos, then one headword per language (with its article) and optional <code>-forms
 *   top           pictures, and the thing's own sound (a bark, a crunch): what it is, in no language
 *   ## <code>     per language: first line IPA and native recordings, then sentences as a list, then notes
 *   ## Memory     your own moment with the thing, optional (left empty for you to fill or not)
 *   ## en         the base-language gloss, shown only when you ask
 *
 * A language added later gets its section just before Memory (setPronunciation), so every note keeps one order.
 */
export function conceptNote(d: ConceptDraft, languages: readonly Pick<Language, 'code'>[], property = 'cards', base = 'en', memoryHeading = 'Memory', template = BUILT_IN_TEMPLATE): string {
  const codes = [...languages.map((l) => l.code), ...Object.keys(d.headwords).filter((k) => !languages.some((l) => l.code === k))].filter((c) => d.headwords[c]?.trim());
  const flow = (xs: string[]) => `[${xs.map((x) => (/[,[\]{}]/.test(x) ? JSON.stringify(x) : yamlString(x))).join(', ')}]`;
  const fm = [`${property}: vocab`];
  if (d.pos) fm.push(`pos: ${yamlString(oneLine(d.pos))}`);
  for (const c of codes) {
    const hs = headwordValue(d.headwords[c]);
    fm.push(`${c}: ${Array.isArray(hs) ? flow(hs) : yamlString(hs)}`);
    const forms = (d.forms?.[c] ?? []).map(oneLine).filter(Boolean);
    if (forms.length) fm.push(`${c}-forms: ${flow(forms)}`);
    if (d.rank?.[c]) fm.push(`${c}-rank: ${d.rank[c]}`);
  }
  if (d.credits?.length) fm.push('media-credits:', ...d.credits.map((x) => `  - ${JSON.stringify(oneLine(x))}`));
  const sections = codes.map((c) => [
    `## ${c}`,
    [d.ipa?.[c] ? `/${oneLine(d.ipa[c])}/` : '', ...(d.audio?.[c] ?? []).map((a) => `![[${a}]]`)].filter(Boolean).join(' '),
    ...(d.sentences?.[c] ?? []).map((x) => `- ${oneLine(x)}`),
    // A blank line first, or markdown reads the note as part of the last sentence.
    ...(d.notes?.[c]?.trim() ? ['', d.notes[c].trim()] : []),
  ].filter((l, i) => l || i > 1).join('\n'));
  return fillTemplate(template, {
    frontmatter: fm.join('\n'),
    pictures: [...(d.pictures ?? []), ...(d.sounds ?? [])].map((p) => `![[${p}]]`).join('\n'),
    languages: sections.join('\n\n'),
    'memory-heading': memoryHeading,
    memory: d.memory ?? '',
    base,
    english: [d.english, ...(d.extra ? ['', d.extra] : [])].join('\n'),
  });
}

/** A word as you type it, `a | b` for two accepted forms, as a list. */
export const headwordList = (s: string): string[] => { const x = s.split(/\s*\|\s*/).map(oneLine).filter(Boolean); return x.length ? x : ['']; };
/** The same as a frontmatter value. A comma in plain text would be read as two words: such a headword is a list. */
export const headwordValue = (s: string): string | string[] => { const hs = headwordList(s); return hs.length > 1 || hs[0].includes(',') ? hs : hs[0]; };

/**
 * The built-in layout, and what "Make a template note" writes for you to change. Each {{name}} is filled in; a
 * line holding only an empty one disappears. Anything else stays, Templater commands included.
 */
export const BUILT_IN_TEMPLATE = ['---', '{{frontmatter}}', '---', '{{pictures}}', '', '{{languages}}', '', '## {{memory-heading}}', '{{memory}}', '', '## {{base}}', '{{english}}', ''].join('\n');

/** What a template must have for the note to become a card; the missing names, or none. */
export function templateLacks(template: string): string[] {
  return ['frontmatter', 'pictures', 'languages', 'english'].filter((k) => !template.includes(`{{${k}}}`));
}

function fillTemplate(template: string, values: Record<string, string>): string {
  const out: string[] = [];
  for (const line of template.replace(/\r\n?/g, '\n').split('\n')) {
    const alone = /^\s*\{\{([a-z-]+)\}\}\s*$/.exec(line)?.[1];
    if (alone && alone in values && !values[alone]) continue;
    out.push(line.replace(/\{\{([a-z-]+)\}\}/g, (m, k: string) => (k in values ? inert(values[k]) : m)));
  }
  return out.join('\n');
}

/**
 * Add a draft to a note that exists (a new language, a sentence, pictures): only what it lacks. The
 * frontmatter is the caller's (processFrontMatter); nothing already in the note is changed.
 */
export function mergeIntoNote(text: string, d: ConceptDraft, languages: readonly Pick<Language, 'code' | 'name'>[], base = 'en', memoryHeading = 'Memory'): string {
  let t = addPictures(text, d.pictures ?? []);
  for (const l of languages) {
    if (!d.headwords[l.code]) continue;
    const lines = t.split('\n');
    const sec = findSection(lines, named(l.code, l.name));
    const body = sec ? lines.slice(sec.start + 1, sec.end).join('\n') : '';
    const hasIpa = /^\s*(?:\/[^/\n]+\/|\[(?!\[)[^\]\n]+\])/.test(body);
    if (!sec || (!hasIpa && d.ipa?.[l.code])) t = setPronunciation(t, l, hasIpa ? null : d.ipa?.[l.code] || null, [], base, memoryHeading);
    for (const s of d.sentences?.[l.code] ?? []) if (!body.includes(oneLine(s))) t = addSentence(t, l, inert(oneLine(s)), base, memoryHeading);
  }
  return t;
}

interface Section { start: number; end: number; level: number }

/** The section whose heading matches, as line indices: [heading, end) where end is the next heading of the same or higher level. */
function findSection(lines: string[], match: (heading: string) => boolean): Section | null {
  let inFence = false, fmEnd = -1;
  if (lines[0]?.trim() === '---') fmEnd = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  for (let i = fmEnd + 1; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) inFence = !inFence;
    if (inFence) continue;
    const m = HEADING_RE.exec(lines[i].trim());
    if (!m || !match(m[2])) continue;
    const level = m[1].length;
    let end = lines.length, fence = false;
    for (let j = i + 1; j < lines.length; j++) {
      if (/^\s*(```|~~~)/.test(lines[j])) fence = !fence;
      const n = !fence && HEADING_RE.exec(lines[j].trim());
      if (n && n[1].length <= level) { end = j; break; }
    }
    return { start: i, end, level };
  }
  return null;
}

const named = (...names: string[]) => (h: string) => names.some((n) => n && h.trim().toLowerCase() === n.trim().toLowerCase());

/** Where the body of the note starts (after frontmatter). */
function bodyStart(lines: string[]): number {
  if (lines[0]?.trim() !== '---') return 0;
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  return end < 0 ? 0 : end + 1;
}

/** Your lines, unable to end the section they stand in: a heading is written as plain text, an open code block is closed. */
function ownLines(text: string): string[] {
  let fence = '';
  const out = text.split('\n').map((l) => {
    const f = /^\s*(```|~~~)/.exec(l)?.[1];
    if (f) fence = fence ? '' : f;
    return !fence && HEADING_RE.test(l.trim()) ? l.replace('#', '\\#') : l;
  });
  return fence ? [...out, fence] : out;
}

/** Put your memory in the Memory section (replacing what was there), creating the section after the pictures if needed. */
export function setMemory(text: string, memory: string, heading = 'Memory', base = 'en'): string {
  const lines = text.split('\n');
  const sec = findSection(lines, named(heading));
  const body = memory.trim() ? ownLines(memory.trim()) : [];
  if (sec) {
    lines.splice(sec.start + 1, sec.end - sec.start - 1, ...body, '');
    return lines.join('\n');
  }
  // Where the template has it: just before the base language, else at the end.
  const b = findSection(lines, named(base, 'English'));
  const at = b ? b.start : lines.length;
  if (at === lines.length && lines[at - 1]?.trim()) lines.push('');
  lines.splice(b ? b.start : lines.length, 0, `## ${heading}`, ...body, '');
  return lines.join('\n');
}

/** Embed pictures at the top of the body (before the first heading), after any already there. */
export function addPictures(text: string, files: readonly string[]): string {
  const lines = text.split('\n');
  const start = bodyStart(lines);
  const firstHeading = lines.findIndex((l, i) => i >= start && HEADING_RE.test(l.trim()));
  const top = firstHeading < 0 ? lines.length : firstHeading;
  const existing = new Set(lines.slice(start, top).join('\n').match(/!\[\[([^\]|]+)/g)?.map((m) => m.slice(3)) ?? []);
  const add = files.filter((f) => !existing.has(f)).map((f) => `![[${f}]]`);
  if (!add.length) return text;
  let at = top;
  while (at > start && !lines[at - 1].trim()) at--;
  lines.splice(at, 0, ...add);
  return lines.join('\n');
}

/**
 * Set the IPA and add audio on the first line of a language's section (`## el` or `## Greek`), creating the
 * section before the base-language section if it is missing. Existing IPA is replaced only when `ipa` is given.
 */
export function setPronunciation(text: string, lang: Pick<Language, 'code' | 'name'>, ipa: string | null, audio: readonly string[], base = 'en', memoryHeading = 'Memory'): string {
  const lines = text.split('\n');
  let sec = findSection(lines, named(lang.code, lang.name));
  if (!sec) {
    // A new language goes after the other languages: before Memory when Memory sits just before the base
    // language (the template), else before the base language (older notes with Memory first), else at the end.
    const b = findSection(lines, named(base, 'English'));
    const m = findSection(lines, named(memoryHeading));
    const at = m && b && m.end === b.start ? m.start : b ? b.start : m && m.end === lines.length ? m.start : lines.length;
    lines.splice(at, 0, `## ${lang.code}`, '');
    sec = { start: at, end: at + 1, level: 2 };
  }
  let i = sec.start + 1;
  while (i < sec.end && !lines[i].trim()) i++;
  const isFirst = i < sec.end && /^(?:\/[^/]+\/|\[(?!\[)[^\]]+\]|!\[)/.test(lines[i].trim());
  const cur = isFirst ? lines[i].trim() : '';
  const curIpa = /^(?:\/([^/]+)\/|\[(?!\[)([^\]]+)\])/.exec(cur);
  const rest = curIpa ? cur.slice(curIpa[0].length).trim() : cur;
  const have = new Set(rest.match(/!\[\[([^\]|]+)/g)?.map((m) => m.slice(3)) ?? []);
  const newIpa = ipa !== null ? `/${ipa}/` : curIpa ? curIpa[0] : '';
  const line = [newIpa, rest, ...audio.filter((a) => !have.has(a)).map((a) => `![[${a}]]`)].filter(Boolean).join(' ');
  if (isFirst) lines[i] = line; else if (line) lines.splice(sec.start + 1, 0, line);
  return lines.join('\n');
}

/** Add a sentence as a list item in a language's section of a concept note. */
export function addSentence(text: string, lang: Pick<Language, 'code' | 'name'>, sentence: string, base = 'en', memoryHeading = 'Memory'): string {
  const withSec = setPronunciation(text, lang, null, [], base, memoryHeading);
  const lines = withSec.split('\n');
  const sec = findSection(lines, named(lang.code, lang.name))!;
  let at = sec.end;
  while (at > sec.start + 1 && !lines[at - 1].trim()) at--;
  lines.splice(at, 0, `- ${sentence.trim()}`);
  return lines.join('\n');
}

/**
 * Write each sentence's English on a line indented under it, where `english` knows it and none is there yet. Only
 * adds lines: everything already in the note stays as it is.
 */
export function addEnglish(text: string, lang: Pick<Language, 'code' | 'name'>, english: (sentence: string) => { text: string; machine: boolean } | null): { text: string; added: number } {
  const lines = text.split('\n');
  const sec = findSection(lines, named(lang.code, lang.name));
  if (!sec) return { text, added: 0 };
  let added = 0;
  for (let i = sec.end - 1; i > sec.start; i--) {
    const m = /^(?:[-*+]|\d+[.)])\s+(.*\S)\s*$/.exec(lines[i]);
    if (!m || /^(?:\t| {2,})(?:[-*+]|\d+[.)])\s/.test(lines[i + 1] ?? '')) continue;
    const e = english(m[1]);
    if (!e?.text.trim()) continue;
    lines.splice(i + 1, 0, `    - ${inert(oneLine(e.text))}${e.machine ? ' *machine*' : ''}`);
    added++;
  }
  return { text: added ? lines.join('\n') : text, added };
}

// ---- sentence notes -------------------------------------------------------------------

const SENTENCE_TAG = '#sentence';

/** One line whatever you typed, and the tag only where the plugin puts it. */
const inLine = (s: string) => inert(oneLine(s)).replace(/#(?=sentence\b)/giu, '#\u200b');
/** A line for the per-language sentence note. */
export function sentenceLine(sentence: string, source: 'generated' | 'mine', english?: string): string {
  return `- ${inLine(sentence)} ${SENTENCE_TAG} *${source}*${english ? ` %%${inert(oneLine(english.replace(/%%/g, '')))}%%` : ''}`;
}

export interface NoteSentence { text: string; source: string; english: string | null; line: number }

/** The sentences in a sentence note: list items tagged #sentence. The English sits in a %% comment %%, hidden in reading view. */
export function parseSentenceNote(text: string): NoteSentence[] {
  const out: NoteSentence[] = [];
  text.split('\n').forEach((l, i) => {
    const m = /^\s*[-*+]\s+(.*?)\s+#sentence\b(.*)$/u.exec(l);
    if (!m) return;
    const src = /\*(generated|mine)\*/.exec(m[2])?.[1] ?? 'mine';
    const en = /%%([\s\S]*?)%%/.exec(m[2])?.[1]?.trim() ?? null;
    out.push({ text: m[1].trim(), source: src, english: en, line: i + 1 });
  });
  return out;
}

/** The path of a language's sentence note from the setting: `{language}` is the name in lower case, `{name}` as it is, `{code}` the code. */
export function sentenceNotePath(template: string, lang: Pick<Language, 'name' | 'code'>): string {
  return template.replace(/\{language\}/g, (lang.name || lang.code).trim().toLowerCase().replace(/\s+/g, '-')).replace(/\{name\}/g, lang.name || lang.code).replace(/\{code\}/g, lang.code);
}

/** A text cut after each . ! or ? that a capital follows. No lookbehind: iOS before 16.4 cannot read one. */
export function sentences(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (const m of text.matchAll(/[.!?]\s+(?=\p{Lu})/gu)) { out.push(text.slice(from, m.index + 1)); from = m.index + m[0].length; }
  out.push(text.slice(from));
  return out;
}
