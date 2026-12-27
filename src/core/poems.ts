/**
 * Poems: one note per poem, read for the page and written only when you press something that says so.
 * Reading is never scheduled, counted or logged; learning by heart is in poem-learn.ts. Pure: no Obsidian, no clock; chance is passed in.
 *
 *   frontmatter     cards: poem, language, title, author, year, source; sentences-at: your marks in the recording (poem-sound.ts)
 *   top             an embedded picture (the painting) and an embedded sound (the recording), both optional
 *   then            the poem, a blank line between stanzas
 *   ## Meaning      laid out as the poem is, so that each line can stand under its own; *machine* on a line of its own marks a translation nobody checked
 *   ## Words        - word: meaning, with *old* for one nobody says today
 *   ## Today        - what people say: meaning
 *   ## When to say it   - words of the poem: the moment for them
 *   ## What I see   your line, for a painting
 */
import { conceptFileName, inert } from './note-text.ts';
import { TIMES, timesOf, type Span } from './poem-sound.ts';
import { chat, quick, translate, type Http, type TranslateConfig } from './sentences.ts';

export type Stanzas = string[][];
export interface PoemWord { word: string; means: string; old: boolean }
export interface Poem {
  path: string; title: string; author: string; year: string; lang: string; source: string;
  stanzas: Stanzas; meaning: Stanzas;
  /** The meaning came from a machine and nobody has checked it. */
  machine: boolean;
  words: PoemWord[]; today: { text: string; means: string }[];
  /** Words of the poem and the moment for them, as written: which colon parts them is for `whenOf`. */
  when: string[];
  /** Your marks: where each sentence stands in the recording. */
  times: Span[] | null;
  seen: string; picture: string | null; sound: string | null;
}

const EMBED = /^!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/u;
const PICTURE = /\.(?:png|jpe?g|webp|gif|avif|svg)$/iu, SOUND = /\.(?:mp3|m4a|ogg|oga|opus|wav|flac|webm)$/iu;
const FRONT = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u;
const MACHINE = '*machine*';
const word = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');

function stanzasOf(lines: readonly string[]): Stanzas {
  const out: Stanzas = [[]];
  for (const l of lines) { const t = l.trim(); if (t) out[out.length - 1].push(t); else if (out[out.length - 1].length) out.push([]); }
  return out.filter((s) => s.length);
}

interface Part { name: string; /** Of the line after the heading, and of the next heading or the end. */ from: number; to: number; at: number }
function partsOf(text: string): { top: number; parts: Part[] } {
  const start = FRONT.exec(text)?.[0].length ?? 0, parts: Part[] = [];
  for (const m of text.slice(start).matchAll(/^##[ \t]+(.+?)[ \t]*(?:\r?\n|$)/gmu)) {
    const at = start + m.index;
    if (parts.length) parts[parts.length - 1].to = at;
    parts.push({ name: m[1].toLowerCase(), at, from: at + m[0].length, to: text.length });
  }
  return { top: start, parts };
}
const items = (t: string): { text: string; means: string }[] => [...t.matchAll(/^\s*[-*+]\s+(.+)$/gmu)].map((m) => { const i = m[1].indexOf(': '); return i < 0 ? { text: m[1].trim(), means: '' } : { text: m[1].slice(0, i).trim(), means: m[1].slice(i + 2).trim() }; });

/** What a note says; null when it holds no verse. */
export function parsePoem(path: string, fm: Readonly<Record<string, unknown>> | null | undefined, text: string): Poem | null {
  const { top, parts } = partsOf(text), of = (name: string) => { const p = parts.find((x) => x.name === name); return p ? text.slice(p.from, p.to) : ''; };
  let picture: string | null = null, sound: string | null = null;
  const verse: string[] = [];
  for (const raw of text.slice(top, parts[0]?.at ?? text.length).split(/\r?\n/u)) {
    const l = raw.replace(/^\s*>[ \t]?/u, '').trim(), e = EMBED.exec(l)?.[1].trim();
    if (e) { if (PICTURE.test(e)) picture ??= e; else if (SOUND.test(e)) sound ??= e; continue; }
    if (/^#\s/u.test(l)) continue;
    verse.push(l.replace(/^\\(?=[^\p{L}\p{N}\s])/u, ''));
  }
  const stanzas = stanzasOf(verse);
  if (!stanzas.length) return null;
  const meaning = of('meaning').split(/\r?\n/u), machine = meaning.some((l) => l.trim() === MACHINE);
  return {
    path, stanzas, picture, sound, machine,
    title: word(fm?.title) || path.split('/').pop()!.replace(/\.md$/u, '').replace(/^poem-/u, ''),
    author: word(fm?.author), year: word(fm?.year), lang: word(fm?.language).toLowerCase(), source: word(fm?.source),
    meaning: stanzasOf(meaning.filter((l) => l.trim() !== MACHINE)),
    words: items(of('words')).map((x) => ({ word: x.text, means: x.means.replace(/\s*\*old\*\s*/gu, ' ').trim(), old: /\*old\*/u.test(x.means) })),
    today: items(of('today')), when: [...of('when to say it').matchAll(/^\s*[-*+]\s+(.+)$/gmu)].map((m) => m[1].trim()), times: timesOf(fm?.[TIMES]), seen: of('what i see').replace(/\s+/gu, ' ').trim(),
  };
}

/** The meaning, line under line, if it is laid out as the poem is; null otherwise: a line under the wrong verse would teach something false. */
export function meaningLines(p: Pick<Poem, 'stanzas' | 'meaning'>): Stanzas | null {
  const { stanzas: a, meaning: b } = p;
  return a.length === b.length && a.every((s, i) => s.length === b[i].length) ? b : null;
}

const plain = (s: string) => s.normalize('NFC').toLowerCase();
/** What the note says a word means. "die Lande" is found by *Lande*, not by *die*: the last word is the one that counts. */
export function glossOf(p: Pick<Poem, 'words'>, w: string): PoemWord | null {
  const x = plain(w);
  return p.words.find((k) => plain(k.word) === x) ?? p.words.find((k) => plain(k.word).split(/\s+/u).pop() === x) ?? null;
}

/** A verse cut into words and what stands between them. An apostrophe belongs to its word (hätt’, σ’). */
export function wordsOf(line: string): { text: string; word: boolean }[] {
  const out: { text: string; word: boolean }[] = []; let at = 0;
  for (const m of line.matchAll(/[\p{L}\p{M}\p{N}]+(?:['’‘ʼ-][\p{L}\p{M}\p{N}]+)*['’ʼ]?/gu)) {
    if (m.index > at) out.push({ text: line.slice(at, m.index), word: false });
    out.push({ text: m[0], word: true }); at = m.index + m[0].length;
  }
  if (at < line.length) out.push({ text: line.slice(at), word: false });
  return out;
}

// ---- writing ---------------------------------------------------------------------------------------------

const oneLine = (s: string) => inert(s.replace(/\s+/gu, ' ').trim());

/** Your line, in its own section; everything else in the note stays as it is, letter for letter. */
export function setSeen(text: string, line: string): string {
  const p = partsOf(text).parts.find((x) => x.name === 'what i see'), l = oneLine(line);
  if (!p) return l ? `${text.trimEnd()}\n\n## What I see\n${l}\n` : text;
  const head = text.slice(0, p.from), rest = text.slice(p.to);
  return `${head.endsWith('\n') ? head : `${head}\n`}${l ? `${l}\n` : ''}${rest ? `\n${rest}` : ''}`;
}

/** The moment for a line, under its heading; what is there stays. */
export function setWhen(text: string, line: string, when: string): string {
  const w = oneLine(when), p = partsOf(text).parts.find((x) => x.name === 'when to say it');
  if (!w) throw new Error('nothing was written');
  const item = `- ${oneLine(line)}: ${w}\n`;
  if (!p) return `${text.trimEnd()}\n\n## When to say it\n${item}`;
  const rest = text.slice(p.to);
  return `${text.slice(0, p.to).trimEnd()}\n${item}${rest ? `\n${rest}` : ''}`;
}

/** A machine's translation, marked as one. One that is there is your, or was checked: never replaced. */
export function setMeaning(text: string, meaning: Stanzas): string {
  const { parts } = partsOf(text), there = parts.find((x) => x.name === 'meaning');
  if (there && text.slice(there.from, there.to).trim()) throw new Error('this poem has a meaning already');
  const body = `## Meaning\n${MACHINE}\n${meaning.map((s) => s.map(oneLine).join('\n')).join('\n\n')}\n`;
  const at = there?.at ?? parts[0]?.at ?? text.length, rest = text.slice(there ? there.to : at);
  return `${text.slice(0, at).trimEnd()}\n\n${body}${rest ? `\n${rest}` : ''}`;
}

export interface PoemDraft { lang: string; title: string; author: string; year: string; source: string; text: string; sound?: string | null; credits?: readonly string[] }
export const poemFileName = (title: string): string => conceptFileName(title, 'poem-');

export function poemNote(d: PoemDraft, property = 'cards'): string {
  const q = (s: string) => JSON.stringify(oneLine(s));
  const fm = [`${property}: poem`, `language: ${d.lang}`, `title: ${q(d.title)}`, ...(d.author.trim() ? [`author: ${q(d.author)}`] : []), ...(d.year.trim() ? [`year: ${q(d.year)}`] : []),
    ...(d.source.trim() ? [`source: ${q(d.source)}`] : []), ...(d.credits?.length ? ['media-credits:', ...d.credits.map((c) => `  - ${q(c)}`)] : [])];
  // A verse that begins with a sign markdown reads as a heading, a list or a rule keeps its sign behind a backslash.
  const verse = stanzasOf(d.text.split(/\r?\n/u)).map((s) => s.map((l) => inert(l).replace(/^(?=[#>*+\-=!\\|`~])/u, '\\')).join('\n')).join('\n\n');
  return `---\n${fm.join('\n')}\n---\n${d.sound ? `![[${d.sound}]]\n\n` : ''}${verse}\n`;
}

// ---- wandering -------------------------------------------------------------------------------------------

/** Which poem comes next: any you have not met in this round. Kept while the page is open and nowhere else. */
export class Wander {
  private readonly chance: () => number;
  private met = new Set<string>();
  private trail: string[] = [];
  constructor(chance: () => number) { this.chance = chance; }

  next(all: readonly string[], now: string | null): string | null {
    if (!all.length) return null;
    if (now) this.met.add(now);
    let left = all.filter((x) => !this.met.has(x));
    if (!left.length) { this.met.clear(); left = all.filter((x) => x !== now); if (!left.length) left = [...all]; }
    const pick = left[Math.min(left.length - 1, Math.floor(this.chance() * left.length))];
    this.met.add(pick);
    if (now && now !== pick) this.trail.push(now);
    return pick;
  }
  /** The one before, if it is still there. */
  back(all: readonly string[]): string | null {
    while (this.trail.length) { const p = this.trail.pop()!; if (all.includes(p)) return p; }
    return null;
  }
  get canGoBack(): boolean { return this.trail.length > 0; }
  /** You chose one yourself: the way back leads to where you were. */
  chose(from: string | null, to: string): void { if (from && from !== to) this.trail.push(from); this.met.add(to); }
  renamed(from: string, to: string): void { if (this.met.delete(from)) this.met.add(to); this.trail = this.trail.map((x) => (x === from ? to : x)); }
}

// ---- translating -----------------------------------------------------------------------------------------

interface Lang { code: string; name: string; deepl?: string }
/** A plain translation, line for line. It never touches the poem. */
export async function translatePoem(http: Http, cfg: TranslateConfig, stanzas: Stanzas, from: Lang, to: Lang): Promise<Stanzas> {
  const text = stanzas.map((s) => s.join('\n')).join('\n\n'), n = stanzas.reduce((k, s) => k + s.length, 0);
  let out = '';
  if (cfg.deeplKey.trim()) { const t = await translate(http, cfg, text, from, to); if (t.service === 'deepl') out = t.text; }
  if (!out.trim()) out = await quick((more) => chat(http, cfg.llm, [
    { role: 'system', content: `Translate this ${from.name} poem into plain ${to.name}, literally, so that a learner sees what each line says. Write exactly one line for each line, ${n} in all, with a blank line where the poem has one. No rhyme, no notes, only the translation.` },
    { role: 'user', content: text },
  ], 0.1, more));
  const got = stanzasOf(out.split(/\r?\n/u)), lines = got.flat();
  if (!lines.length) throw new Error('nothing came back');
  if (lines.length !== n) return got;
  let i = 0;
  return stanzas.map((s) => s.map(() => lines[i++]));
}
