/**
 * Words of the base language itself: the word list, which of its words Learn offers next, what the local
 * model is asked and how its answers are checked, and the text of the notes. Nothing here names a language.
 * Pure: no Obsidian, no file system, no clock.
 */
import { visibleLines } from './notecards.ts';
import { inert, sentences } from './note-text.ts';
import { daysBetween } from './schedule.ts';
import type { LanguageState, KnownConcept, QueueCard } from './language.ts';
import { gapOwn, inWordSet, ownSets, words, type NearWord, type VocabSettings, type WordSet } from './vocab.ts';

/** One word, whatever its capitals or accents' encoding. */
export const wordKey = (w: string): string => w.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

// ---- the list ----------------------------------------------------------------------------------------

export interface ListEntry {
  word: string;
  group: string;
  /** A word for an illness or a symptom: said so wherever it is offered. */
  clinical: boolean;
  meaning: string;
  pos: string;
  ipa: string;
  /** What it goes with: "a wistful smile". */
  goesWith: string[];
  near: NearWord[];
  sentence: string;
  line: number;
}

const POS = /^(noun|verb|adjective|adverb|phrase)\b/i;

/**
 * A word list note (`cards: word-list`, `lang: en`): a heading per group, an item per word (`- wistful: gently sad`),
 * its details as items below it: `adjective /ˈwɪst.fʊl/`, `with: a; b`, `near: nostalgic (a definite past); x (y)`,
 * and any other line is the example sentence. A line that cannot be read is reported and skipped, never guessed at.
 */
export function parseWordList(text: string): { entries: ListEntry[]; problems: { line: number; reason: string }[] } {
  const entries: ListEntry[] = [], problems: { line: number; reason: string }[] = [];
  const seen = new Map<string, number>();
  let group = '', cur: ListEntry | null = null;
  visibleLines(text).forEach((raw, i) => {
    const line = i + 1, h = /^#{1,6}\s+(.*\S)\s*$/.exec(raw);
    if (h) { group = h[1]; cur = null; return; }
    const m = /^(\s*)[-*+]\s+(.*\S)\s*$/.exec(raw);
    if (!m) return;
    if (!m[1]) {
      cur = null;
      const at = m[2].indexOf(':');
      const head = at < 0 ? '' : m[2].slice(0, at).trim(), meaning = at < 0 ? '' : m[2].slice(at + 1).trim();
      const word = head.replace(/\s*\(clinical\)\s*$/i, '').trim();
      if (!word || !meaning) { problems.push({ line, reason: 'needs a word, a colon and its meaning' }); return; }
      const k = wordKey(word);
      if (seen.has(k)) { problems.push({ line, reason: `${word} is already on line ${seen.get(k)}` }); return; }
      seen.set(k, line);
      cur = { word, group, clinical: /\(clinical\)\s*$/i.test(head), meaning, pos: '', ipa: '', goesWith: [], near: [], sentence: '', line };
      entries.push(cur);
      return;
    }
    if (!cur) return;
    const t = m[2], kv = /^(with|near)\s*:\s*(.*)$/i.exec(t);
    if (kv?.[1].toLowerCase() === 'with') cur.goesWith = kv[2].split(';').map((x) => x.trim()).filter(Boolean);
    else if (kv) cur.near = kv[2].split(';').map((x) => { const n = /^([^(]+?)\s*(?:\((.*)\))?\s*$/.exec(x.trim()); return { word: n?.[1] ?? '', note: n?.[2]?.trim() ?? '' }; }).filter((x) => x.word);
    else if (POS.test(t) || /^\/[^/]+\/$/.test(t)) { cur.pos = POS.exec(t)?.[1].toLowerCase() ?? ''; cur.ipa = /\/([^/]+)\//.exec(t)?.[1].trim() ?? ''; }
    else cur.sentence = t.replace(/^["“]|["”]$/g, '');
  });
  return { entries, problems };
}

/** An empty word list with one entry that shows its form. */
export const WORD_LIST_START = (property: string, code: string, name: string): string => ['---', `${property}: word-list`, `lang: ${code}`, '---', `# ${name} words`, '',
  'One word a line, with a colon and its meaning. The lines under it are optional.', '', '## My words', '',
  ...listLines({ word: 'liminal', clinical: false, meaning: 'at a threshold, no longer one thing and not yet another', pos: 'adjective', ipa: 'ˈlɪmɪnəl', goesWith: ['a liminal state'], near: [{ word: 'transitional', note: 'without the strangeness' }], sentence: 'The empty station at four in the morning felt liminal.' }), ''].join('\n');

/** One entry as the lines of a word list note. */
export function listLines(e: Omit<ListEntry, 'line' | 'group'>): string[] {
  const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
  const out = [`- ${flat(e.word)}${e.clinical ? ' (clinical)' : ''}: ${flat(e.meaning)}`];
  if (e.pos || e.ipa) out.push(`\t- ${[e.pos, e.ipa ? `/${e.ipa}/` : ''].filter(Boolean).join(' ')}`);
  if (e.goesWith.length) out.push(`\t- with: ${e.goesWith.map(flat).join('; ')}`);
  if (e.near.length) out.push(`\t- near: ${e.near.map((n) => `${flat(n.word)}${n.note ? ` (${flat(n.note)})` : ''}`).join('; ')}`);
  if (e.sentence) out.push(`\t- ${flat(e.sentence)}`);
  return out;
}

/** Which of these words a text uses, as whole words. */
export function wordsUsed(text: string, keys: ReadonlySet<string>, code: string): Set<string> {
  const out = new Set<string>();
  for (const w of words(text, code)) { const k = wordKey(w.word); if (keys.has(k)) out.add(k); }
  return out;
}

// ---- which words come next ------------------------------------------------------------------------------

/** What Learn draws new words of the base language from. */
export interface OwnSource {
  entries: readonly ListEntry[];
  /** Words your notes already use (wordKey): not offered, but found by Find a word. */
  used: ReadonlySet<string>;
  /** Words you put off today (wordKey). */
  putOff: ReadonlySet<string>;
}

export interface NextOwn { items: { concept: string; path: string; word?: string }[]; left: number; /** List words still ahead. */ unmetListed: number; tomorrow: number }

/** Fields of jargon and other `<code>-set` names on your notes. */
export function ownFields(known: readonly KnownConcept[]): string[] {
  return [...new Set(known.map((k) => k.concept.own?.set ?? '').filter(Boolean))].sort();
}

/**
 * The next words to write with. Notes not yet met come first (you made them), then the list, its groups in step: each
 * word stands at its fraction of its group, or a short group after a long one would wait for months. A word whose near
 * word was met in the last `spacing` days, or is already chosen, waits. One put off today is not replaced.
 */
export function nextOwn(st: LanguageState, known: readonly KnownConcept[], s: VocabSettings, today: string, metToday: number, src: OwnSource | null): NextOwn {
  const code = s.base.code, study = s.study;
  const entries = src?.entries ?? [], putOff = src?.putOff ?? new Set<string>(), used = src?.used ?? new Set<string>();
  const mine = known.filter((k) => k.concept.own);
  const sets = ownSets(s, [...new Set(entries.map((e) => e.group))], ownFields(mine)).filter((x) => x.on);
  const knows = st.known[code] ?? {};
  const has = new Map<string, KnownConcept>();
  for (const k of mine) for (const h of k.concept.headwords[code] ?? []) has.set(wordKey(h), k);
  const size: Record<string, number> = {}, place = new Map<ListEntry, number>();
  for (const e of entries) place.set(e, (size[e.group] = (size[e.group] ?? 0) + 1) - 0.5);
  const near = new Map<string, Set<string>>();
  const link = (a: string, b: string) => { const x = near.get(a) ?? new Set<string>(); x.add(b); near.set(a, x); };
  for (const e of entries) for (const n of e.near) { link(wordKey(e.word), wordKey(n.word)); link(wordKey(n.word), wordKey(e.word)); }
  const recent = new Set<string>();
  for (const [w, k] of has) { const d = st.exposed[k.id]?.[code]; if (d && daysBetween(d, today) < study.spacing) recent.add(w); }

  const notes = mine.filter((k) => !st.exposed[k.id]?.[code] && !(k.concept.headwords[code] ?? []).some((h) => wordKey(h) in knows)
    && (!!k.concept.own!.meant || sets.some((x) => inWordSet(k.concept, x, code))));
  const ahead = study.list === false ? [] : entries.filter((e) => { const w = wordKey(e.word); return !has.has(w) && !(w in knows); });
  // With the list off its words are neither offered nor counted as ahead; Find a word goes on searching them.
  const listed = ahead.filter((e) => !used.has(wordKey(e.word)) && sets.some((x) => x.kind === 'list' && wordKey(x.value ?? '') === wordKey(e.group)))
    .sort((a, b) => place.get(a)! / size[a.group] - place.get(b)! / size[b.group] || a.line - b.line);

  const offNow = [...putOff].filter((w) => !(w in knows) && !recent.has(w)).length;
  const left = Math.max(0, study.newPerDay - metToday - offNow);
  const items: NextOwn['items'] = [];
  const take = (w: string) => { recent.add(w); };
  for (const k of notes) {
    if (items.length >= left) break;
    const w = wordKey(k.concept.headwords[code][0]);
    if (putOff.has(w)) continue;
    items.push({ concept: k.id, path: k.concept.path });
    take(w);
  }
  for (const e of listed) {
    if (items.length >= left) break;
    const w = wordKey(e.word);
    if (putOff.has(w) || [...(near.get(w) ?? [])].some((n) => recent.has(n))) continue;
    items.push({ concept: '', path: '', word: e.word });
    take(w);
  }
  return { items, left, unmetListed: ahead.length, tomorrow: Math.min(study.newPerDay, notes.length + listed.length) };
}

export interface SetProgress extends WordSet { met: number; all: number }

/** Each set with how many of its words you have met; words your notes already use, or you said you know, are not counted. */
export function ownProgress(st: LanguageState, known: readonly KnownConcept[], s: VocabSettings, src: OwnSource | null): { sets: SetProgress[]; skipped: number } {
  const code = s.base.code, entries = src?.entries ?? [], knows = st.known[code] ?? {};
  const mine = known.filter((k) => k.concept.own);
  const has = new Set(mine.flatMap((k) => (k.concept.headwords[code] ?? []).map(wordKey)));
  const open = entries.filter((e) => { const w = wordKey(e.word); return !has.has(w) && !(w in knows); });
  const fresh = open.filter((e) => !src!.used.has(wordKey(e.word)));
  const sets = ownSets(s, [...new Set(entries.map((e) => e.group))], ownFields(mine)).map((x) => {
    const notes = mine.filter((k) => inWordSet(k.concept, x, code) && !(k.concept.headwords[code] ?? []).some((h) => wordKey(h) in knows));
    const met = notes.filter((k) => st.exposed[k.id]?.[code]).length;
    return { ...x, met, all: notes.length + (x.kind === 'list' ? fresh.filter((e) => wordKey(e.group) === wordKey(x.value ?? '')).length : 0) };
  });
  return { sets, skipped: open.length - fresh.length };
}

/** A Use card that asks for a sentence instead of a gap: there is none of your yet, or you know the word well enough for a new one. */
export function asksForSentence(q: Pick<QueueCard, 'plan' | 'schedule'>, after: number, hasMine: boolean): boolean {
  const c = q.schedule;
  return q.plan?.front === 'cue' && (!hasMine || (c.state === 'review' && !!c.last && daysBetween(c.last, c.due) > after));
}

/** The sentence of a note that says what the word is ("Spike sorting is ..."), or ''. Its first paragraph is often no definition. */
export function definitionIn(text: string, words: readonly string[], max = 400): string {
  const w = words.filter(Boolean).map((x) => x.normalize('NFC').trim().replace(/[-_\s]+/g, ' ').split(' ').map((y) => y.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[-\\s]'));
  if (!w.length) return '';
  const rx = new RegExp(`^(?:the |an? )?(?:${w.join('|')})(?: \\([^)]*\\))?,? (?:is|are|was|means|refers to|describes|denotes|names|consists of) `, 'iu');
  for (const block of text.replace(/^---\n[\s\S]*?\n---\n/, '').split(/\n+/)) {
    const p = firstParagraph(block.replace(/^\s*[-*+]\s+/, ''), 4000);
    const hit = sentences(p).find((x) => rx.test(x));
    if (hit) return hit.slice(0, max);
  }
  return '';
}

/** The first plain paragraph of a note, as a definition to propose: no headings, lists, embeds, callouts or link brackets. */
export function firstParagraph(text: string, max = 400): string {
  const lines = visibleLines(text);
  const out: string[] = [];
  for (const l of lines) {
    const t = l.trim();
    const prose = !!t && !/^(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\||!\[|\$\$|---|\w+::)/.test(t);
    if (prose) out.push(t); else if (out.length) break;
  }
  const flat = out.join(' ').replace(/!\[\[[^\]]*\]\]/g, '').replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|==|`/g, '').replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max).replace(/\s+\S*$/, '')}…`;
}

/** Text you selected or copied, when it can be a word to learn; '' for anything longer. */
export function captured(text: string): string {
  const t = text.trim().replace(/^[\s"“'‘([]+|[\s"”'’)\].,;:!?]+$/g, '');
  return t && t.length <= 60 && !/\n/.test(t) && t.split(/\s+/).length <= 6 && /\p{L}/u.test(t) ? t : '';
}

// ---- the model: what is asked and how the answer is checked --------------------------------------------------

type Message = { role: 'system' | 'user'; content: string };

/** One word you could mean, whether from the list or a note of your. */
export interface FindWord { word: string; meaning: string; clinical: boolean }
export interface Found extends FindWord { /** How it differs from what you wrote; '' when found by searching. */ differs: string }

/** The words first and your description last: the server then keeps the long, unchanging part between questions. */
export function findPrompt(language: string, list: readonly FindWord[], description: string): Message[] {
  return [
    { role: 'system', content: `You help a fluent ${language} speaker find the word for what they mean. You choose only from the list.\n\nWORDS\n${list.map((x) => `${x.word}${x.clinical ? ' (clinical)' : ''}: ${x.meaning}`).join('\n')}` },
    { role: 'user', content: `A feeling or state, in their words:\n"${description.replace(/\s+/g, ' ').trim()}"\n\nPick the words from the list that fit best, at most 4, best first; fewer if fewer fit. Copy each word exactly. Choose a clinical word only if they describe an illness or a symptom. One line each: word | why it fits (max 12 words) | how it differs from what they said (max 12 words). If none fits, answer NONE. No commentary.` },
  ];
}

/** The model's picks that are in the list, with the list's own meaning; anything else it says is dropped. */
export function parseFound(reply: string, list: readonly FindWord[]): Found[] {
  const by = new Map(list.map((x) => [wordKey(x.word), x]));
  const out: Found[] = [];
  for (const l of reply.split('\n')) {
    const c = l.split('|').map((x) => x.trim());
    const w = by.get(wordKey((c[0] ?? '').replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/\*|\(clinical\)/gi, '')));
    if (w && !out.some((x) => x.word === w.word)) out.push({ ...w, differs: (c[2] ?? '').replace(/^[-–—]+$/, '') });
  }
  return out.slice(0, 4);
}

/** Without the model: words whose meaning shares the most (and the rarest) words with the description. */
export function searchWords(list: readonly FindWord[], description: string, code: string): Found[] {
  const stem = (w: string) => { const k = wordKey(w); return k.length > 5 ? k.slice(0, Math.max(4, k.length - 3)) : k; };
  const bag = (t: string) => new Set(words(t, code).map((x) => x.word).filter((w) => w.length > 3).map(stem));
  const texts = list.map((x) => bag(`${x.word} ${x.meaning}`));
  const freq = new Map<string, number>();
  for (const t of texts) for (const w of t) freq.set(w, (freq.get(w) ?? 0) + 1);
  const q = bag(description);
  const hits = list.map((x, i) => ({ x, n: [...q].reduce((n, w) => n + (texts[i].has(w) ? 1 / freq.get(w)! : 0), 0) }))
    .filter((r) => r.n > 0).sort((a, b) => b.n - a.n);
  // One shared everyday word ("life", "from") is no match beside a word that shares several.
  return hits.filter((r) => r.n >= hits[0].n * 0.6).slice(0, 4).map((r) => ({ ...r.x, differs: '' }));
}

/** Does your sentence use the word as it is meant? Advice only: the caller never blocks on it. */
export function judgePrompt(language: string, word: string, meaning: string, sentence: string): Message[] {
  return [
    { role: 'system', content: `A fluent ${language} speaker is practising a new word. Say whether the word fits its precise meaning, idiom and grammar in their sentence. Reply with one line: OK, or OFF: then the exact problem in at most 18 words. Do not praise, do not rewrite the sentence, do not comment on style.` },
    { role: 'user', content: `Word: ${word} (${meaning.split('\n')[0]})\nSentence: "${sentence.replace(/\s+/g, ' ').trim()}"` },
  ];
}
/** fits: null when the answer is neither, so it is never shown as approval. */
export function parseJudge(reply: string): { fits: boolean | null; why: string } {
  const l = reply.trim().split('\n')[0]?.trim() ?? '';
  const m = /^\W*(OK|OFF)\b[\s:.,–—-]*(.*)$/i.exec(l);
  if (!m) return { fits: null, why: '' };
  return { fits: m[1].toUpperCase() === 'OK', why: m[2].trim() };
}

/** An example sentence for a word that has none, set in one of your interests. */
export function examplePrompt(language: string, word: string, meaning: string, interest: string): Message[] {
  return [
    { role: 'system', content: `Write example sentences for a vocabulary card in ${language}. Every sentence contains the exact word. The situation makes the meaning clear. One concrete scene, at most 22 words, no clichés. Reply with the sentence only.` },
    { role: 'user', content: `Word: ${word} (${meaning.split('\n')[0]}).${interest ? ` Scene: ${interest}.` : ''} One sentence.` },
  ];
}
/** The sentence, or null when it leaves the word out (a small model often does). */
export function checkExample(reply: string, word: string, code: string): string | null {
  const t = reply.trim().split('\n')[0].replace(/^["“]|["”]$/g, '').trim();
  return t && gapOwn(t, [word], [], code) ? t : null;
}

// ---- notes --------------------------------------------------------------------------------------------------

/** One line, and never a Templater command: meanings and sentences come from dictionaries and models. */
const oneLine = (s: string) => inert(s.replace(/\s+/g, ' ').trim());
/** Text put under a heading must not start one, or a list the reader takes for a sentence. */
const plainText = (s: string) => s.split('\n').map((l) => oneLine(l).replace(/^(?:#{1,6}|[-*+]|\d+[.)])\s+/, '')).filter(Boolean).join('\n');

export interface OwnDraft { word: string; set: string; pos: string; ipa: string; meaning: string; near: readonly NearWord[]; sentences: readonly { text: string; mine: boolean }[]; meant: string;
  /** How you understand it. */
  reading?: string;
  /** The sentence of the book you met it in, and the link to its page, brackets and all ('' for none). */
  read?: { text: string; reference: string } }

/** `reference`: given for a sentence you read, whatever `mine` says. */
const markedSentence = (text: string, mine: boolean, reference?: string): string =>
  `- ${oneLine(text)} ${reference === undefined ? (mine ? '*mine*' : '*generated*') : `${reference ? `${oneLine(reference)} ` : ''}*read*`}`;
/** Your reading as you typed it, except that no line of it starts a heading: that would end it. */
const readingText = (s: string) => inert(s.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd().replace(/^\s*(?:#{1,6}\s+)+/, '')).join('\n').trim());

function ownBody(d: OwnDraft): string[] {
  return [
    ...(d.ipa ? [`/${oneLine(d.ipa)}/`] : []), plainText(d.meaning), ...(d.read ? [markedSentence(d.read.text, false, d.read.reference)] : []), ...d.sentences.map((x) => markedSentence(x.text, x.mine)),
    ...(d.reading?.trim() ? ['', '### My reading', readingText(d.reading)] : []),
    ...(d.meant ? ['', '### Meant', plainText(d.meant)] : []),
    ...(d.near.length ? ['', '### Near', ...d.near.map((n) => `- ${oneLine(n.word)}${n.note ? `: ${oneLine(n.note)}` : ''}`)] : []),
  ];
}

/** A new note for a word of the base language. */
export function ownNote(d: OwnDraft, code: string, property = 'cards'): string {
  const q = (s: string) => (/^[\p{L}\p{M}][\p{L}\p{M}\p{N} '-]*$/u.test(s) && !/^(true|false|null|yes|no)$/i.test(s) ? s : JSON.stringify(s));
  return ['---', `${property}: vocab`, ...(d.pos ? [`pos: ${q(oneLine(d.pos))}`] : []), `${code}: ${q(oneLine(d.word))}`, ...(d.set ? [`${code}-set: ${q(oneLine(d.set))}`] : []), '---', '', `## ${code}`, ...ownBody(d), ''].join('\n');
}

interface Span { start: number; end: number }
function section(lines: string[], code: string, name: string): Span | null {
  const vis = visibleLines(lines.join('\n'));
  const level = (l: string) => /^(#{1,6})\s+(.*\S)\s*$/.exec(l.trim());
  const start = vis.findIndex((l) => { const m = level(l); return !!m && [code.toLowerCase(), name.trim().toLowerCase()].includes(m[2].toLowerCase()); });
  if (start < 0) return null;
  const n = level(vis[start])![1].length;
  const rest = vis.findIndex((l, i) => i > start && (level(l)?.[1].length ?? 9) <= n);
  return { start, end: rest < 0 ? lines.length : rest };
}

/** The base-language parts added to a note that exists for another language: at the end of its section, nothing replaced. */
export function mergeOwn(text: string, d: OwnDraft, code: string, name: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const sec = section(lines, code, name);
  if (!sec) return `${lines.join('\n').replace(/\s*$/, '')}\n\n## ${code}\n${ownBody(d).join('\n')}\n`;
  let end = sec.end;
  while (end > sec.start + 1 && !lines[end - 1].trim()) end--;
  return [...lines.slice(0, end), ...ownBody(d), ...(sec.end < lines.length ? [''] : []), ...lines.slice(sec.end)].join('\n').replace(/\s*$/, '\n');
}

/** One more sentence, after the ones there (or after the meaning), before My reading, Meant and Near. `reference`: you read it there. */
export function addOwnSentence(text: string, sentence: string, mine: boolean, code: string, name: string, reference?: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const sec = section(lines, code, name);
  if (!sec) throw new Error(`the note has no ${code} section`);
  let at = lines.findIndex((l, i) => i > sec.start && i < sec.end && /^#{1,6}\s/.test(l.trim()));
  if (at < 0) at = sec.end;
  while (at > sec.start + 1 && !lines[at - 1].trim()) at--;
  return [...lines.slice(0, at), markedSentence(sentence, mine, reference), ...lines.slice(at)].join('\n');
}

/** The sentence you wrote before you undid it, put right: the line is replaced, not doubled. */
export function replaceOwnSentence(text: string, was: string, now: string): string {
  return text.replace(markedSentence(was, true), () => markedSentence(now, true));
}

/** What you meant, kept with a word that has a note already: under Meant, which is made before Near if missing. */
export function addMeant(text: string, meant: string, code: string, name: string): string {
  const add = plainText(oneLine(meant)); // one line each, so the same description is recognised
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const sec = section(lines, code, name);
  if (!sec) throw new Error(`the note has no ${code} section`);
  if (!add) return text;
  const head = (i: number) => /^#{1,6}\s+(.*\S)\s*$/.exec(lines[i].trim())?.[1].toLowerCase();
  const next = (from: number) => { for (let i = from; i < sec.end; i++) if (head(i)) return i; return sec.end; };
  let at = -1;
  for (let i = sec.start + 1; i < sec.end; i++) if (head(i) === 'meant') { at = i; break; }
  let end = at >= 0 ? next(at + 1) : next(sec.start + 1);
  if (at >= 0 && lines.slice(at + 1, end).some((l) => oneLine(l) === add)) return text;
  while (end > sec.start + 1 && !lines[end - 1].trim()) end--;
  return [...lines.slice(0, end), ...(at >= 0 ? [] : ['', '### Meant']), add, ...lines.slice(end)].join('\n');
}

/** Another meaning in place of the one there: your sentences, the sound, and what stands under headings stay as they are. */
export function setMeaning(text: string, meaning: string, code: string, name: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n'), sec = section(lines, code, name), now = plainText(meaning);
  if (!sec) throw new Error(`the note has no ${code} section`);
  if (!now) throw new Error('there is no meaning');
  const vis = visibleLines(lines.join('\n'));
  let end = vis.findIndex((l, i) => i > sec.start && i < sec.end && /^#{1,6}\s/.test(l.trim()));
  if (end < 0) end = sec.end;
  // As `readOwn` reads it: neither a sentence nor the sound.
  const sound = lines.findIndex((l, i) => i > sec.start && i < end && /^\/[^/]+\/(?=\s|$)/.test(l.trim()));
  const old = lines.flatMap((l, i) => (i > sec.start && i < end && i !== sound && l.trim() && !/^\s*(?:[-*+]|\d+[.)])\s+/.test(l) ? [i] : []));
  const at = old[0] ?? Math.max(sec.start, sound) + 1;
  return [...lines.slice(0, at), now, ...lines.slice(at).filter((_, i) => !old.includes(at + i))].join('\n');
}

/** How you understand the word, under My reading: in place of what stood there, made before Meant and Near if missing, taken out when empty. */
export function setReading(text: string, reading: string, code: string, name: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const sec = section(lines, code, name);
  if (!sec) throw new Error(`the note has no ${code} section`);
  const vis = visibleLines(lines.join('\n')), now = readingText(reading);
  const heads = vis.flatMap((l, i) => { const m = i > sec.start && i < sec.end ? /^#{1,6}\s+(.*\S)\s*$/.exec(l.trim()) : null; return m ? [{ i, name: m[1].toLowerCase() }] : []; });
  const k = heads.findIndex((h) => h.name === 'my reading');
  if (k < 0 && !now) return text;
  let from = k < 0 ? heads[0]?.i ?? sec.end : heads[k].i;
  const to = k < 0 ? from : heads[k + 1]?.i ?? sec.end;
  while (from > sec.start + 1 && !lines[from - 1].trim()) from--;
  const rest = lines.slice(to);
  while (rest.length && !rest[0].trim()) rest.shift();
  return [...lines.slice(0, from), ...(now ? ['', '### My reading', now] : []), '', ...rest].join('\n');
}
