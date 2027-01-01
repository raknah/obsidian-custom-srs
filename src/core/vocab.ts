/**
 * Vocabulary concept notes.
 *
 * A concept note has `cards: vocab` in its frontmatter, a headword per language code there
 * (`el: το μήλο`), pictures before the first heading, a Memory section, one section per language
 * (IPA and audio on its first line, sentences as list items) and a base-language section that review
 * hides until asked. Nothing here names a language: codes, names and the base language come from
 * settings. Pure: no Obsidian, no file system.
 */
import { DEFAULT_SOURCES, type Source } from './look-up.ts';
import { HEADING_RE, fmList, mediaIn, visibleLines } from './notecards.ts';

export interface Language {
  /** ISO 639-1 code, the frontmatter key and section heading, e.g. 'el'. */
  code: string;
  /** Display name, also accepted as a section heading, e.g. 'Greek'. */
  name: string;
  /** Writing direction. DEFAULT 'ltr'. */
  dir: 'ltr' | 'rtl';
  /** DeepL's target code where it differs from `code` (15.7). */
  deepl?: string;
  /** ISO 639-3 code and Wikidata id, to find Lingua Libre recordings; a table covers common languages. */
  iso3?: string;
  lingualibre?: string;
  /** Learning now (15.3): a language not ticked keeps its schedule and leaves Today. DEFAULT true. */
  now: boolean;
  /** On the side, while it is learnt now. `since`: the day you put it there; words added from then on are still offered. */
  aside?: Aside & { on: boolean };
  /** Where in its course you begin: the sentence's id, and its place for when the file no longer has it. What stands before it is never offered. */
  begin?: { id: string; at: number };
  /** New sentences are asked from their English before you have seen them. Not set: on once you begin further on. */
  askFirst?: boolean;
}
/** Is a new sentence asked before it is shown? DEFAULT: where you say you know part of the course. */
export const asksFirst = (l: Pick<Language, 'begin' | 'askFirst'>): boolean => l.askFirst ?? !!l.begin;
/** `recall`: a card is due when it is predicted to be known less well than this. `minutes`: its own share of a day. */
export interface Aside { recall: number; minutes: number; since: string }
const DEFAULT_ASIDE = Object.freeze({ recall: 0.8, minutes: 5 });

/** Put on the side, or learnt as usual again: your target and minutes are kept, and the day is that of the change. */
export function putAside(l: Language, on: boolean, today: string): Language {
  if (!on) return l.aside ? { ...l, aside: { ...l.aside, on: false } } : l;
  return l.aside?.on ? l : { ...l, aside: { ...DEFAULT_ASIDE, ...l.aside, on: true, since: today } };
}

/** How a language on the side is learnt; null for one learnt as usual. What cannot be meant is the DEFAULT. */
export function asideOf(s: Pick<VocabSettings, 'languages'>, code: string): Aside | null {
  const a = s.languages.find((l) => l.code === code)?.aside;
  if (!a?.on) return null;
  const within = (x: unknown, lo: number, hi: number, or: number) => (typeof x === 'number' && x >= lo && x <= hi ? x : or);
  return { recall: within(a.recall, 0.7, 0.97, DEFAULT_ASIDE.recall), minutes: within(a.minutes, 1, 600, DEFAULT_ASIDE.minutes), since: typeof a.since === 'string' ? a.since : '' };
}

export type Direction = 'say' | 'hear' | 'read';

export interface VocabSettings {
  /** Languages being learned. General DEFAULT: none (you add them in Settings). */
  languages: Language[];
  /** The base language, never on a front. DEFAULT English. */
  base: { code: string; name: string };
  /** Where the meaning of a word of the base language is looked up, in this order. */
  sources: Source[];
  /** Heading of the personal-memory section. DEFAULT 'Memory'. */
  memoryHeading: string;
  /** Card directions in use. DEFAULT Say it and Hear it on, Read it off. */
  directions: Record<Direction, boolean>;
  /** New concepts per day per language (used from step 16). DEFAULT 10. */
  newPerDay: number;
  /** Daily minutes for languages, separate from canvases (used from step 16; sharing the canvas cap is OPEN). DEFAULT 20. */
  dailyMinutes: number;
  /** Where New concept and importers put concept notes, named by the English word. DEFAULT 'languages/vocabulary'. */
  conceptFolder: string;
  /** File names start with this, then the English word in lower case with hyphens: vocabulary-apple.md. DEFAULT 'vocabulary-'. */
  filePrefix: string;
  /** Several pictures: a collage shuffled at every showing or one at a time. */
  pictures: 'collage' | 'one';
  /** A concept's other cards wait for another day once one of them is shown (DEFAULT true). */
  siblings: boolean;
  /** FSRS settings per card type: words and sentences. DEFAULT Anki's steps 1m 10m, relearning 10m, retention 0.9.
   * */
  fsrs: { vocab: FsrsParams; sentence: FsrsParams };
  /** Estimated seconds per card, to fit the daily minutes (DEFAULT 12). */
  secondsPerCard: number;
  /** Folder for pictures and sounds fetched for concepts (DEFAULT 'languages/media'). */
  mediaFolder: string;
  /** Where a found poem becomes a note. DEFAULT 'languages/poems'. */
  poemFolder: string;
  /** Saved sentences go to this note per language; {language} is the language's name in lower case, {name} as written (DEFAULT 'languages/{language}/{language}-sentences.md'). */
  sentenceNote: string;
  /** Language code -> its sentence note, when you renamed or moved that note yourself. */
  sentenceNotes?: Record<string, string>;
  /** Sentences asked for per practice round (DEFAULT 10). */
  sentencesPerRound: number;
  /** Sentences of the course met a day, per language. DEFAULT 10. */
  newSentences: number;
  /** How often a sentence of the course is shown whole at most before it is asked from its English, 1 to 10; fewer times when you know most of its words. DEFAULT 5. */
  seenFirst: number;
  /** Sentences of your own you make a day, with words that are your by now. 0: none. DEFAULT 3. */
  makeSentences: number;
  /** A sentence you know returns with another word in it. DEFAULT on. */
  swaps: boolean;
  /** What each word means under a sentence of the course. DEFAULT on. */
  wordByWord: boolean;
  /** How each word sounds, in IPA, under a sentence of the course. DEFAULT on. */
  wordSounds: boolean;
  /** How often, and how fast, a sentence of the course is said each time it is heard; changed on the card. DEFAULT 1 and 1. */
  /** In a sentence session at the Mac: the microphone is on, and a returning sentence said right shows itself. */
  mic: boolean;
  saidShows: boolean;
  voiceTimes: number;
  voiceSpeed: number;
  /** The course of a language, written as `sentenceNote` is (DEFAULT 'languages/{language}/{language}-course.json'). */
  courseFile: string;
  /** A generated sentence with a word not yet met: 'mark' shows it marked (DEFAULT), 'drop' discards it. */
  unknownWords: 'mark' | 'drop';
  /** OpenAI-compatible local server (LM Studio's DEFAULT) and the models for sentences and for translation. */
  llm: { endpoint: string; model: string; translateModel: string;
    /** Names new words and suggests pictures; empty = `model`, else the first chat model the server lists. */
    wordModel: string };
  /** A template note for new vocabulary cards (Templater commands in it are run); empty = the built-in layout. */
  template: string;
  /** A fill-in-the-blank front also shows the sentence's English, so that one word fits. */
  gapEnglish: boolean;
  /** A word or fact forgotten often says so when it comes back, with what may help. DEFAULT on. */
  oftenMissed: boolean;
  /** Which new words Learn offers, per language code: absent = the DEFAULT sets (wordSetsOf). */
  sets?: Record<string, WordSet[]>;
  /** The base language studied from within. It is never in `languages`; off = nothing changes. */
  study: StudySettings;
  /** DeepL stops at this share of the monthly limit (DEFAULT 0.95). The key is stored apart (secret). */
  deeplStopAt: number;
}

/** Studying the base language itself: words come with their meaning, and you write a sentence with each. */
export interface StudySettings {
  on: boolean;
  /** DEFAULT 3 new words a day. */
  newPerDay: number;
  /** Its own minutes a day, apart from the other languages. DEFAULT 10. */
  minutes: number;
  /** What generated sentences are about. Only this list goes into a prompt, never your notes. */
  interests: string[];
  /** Once a Use card's interval passes this many days it asks for a new sentence. DEFAULT 30. */
  rewriteAfter: number;
  /** Two near words are not both new within this many days. DEFAULT 7. */
  spacing: number;
  /** The model that comments on your sentences and finds words; empty = a Gemma if the server has one, else the word model. */
  model: string;
  /** Whether Learn draws new words from the word lists; missing = yes. Find a word searches them either way. */
  list?: boolean;
  /** Words you kept while reading that are asked for the first time in one day, the oldest first. DEFAULT 10. */
  firstPerDay: number;
  /** A word you kept is asked for on the same day already, so that the morning's words can come in the evening. Missing: yes. */
  sameDay?: boolean;
}
export const DEFAULT_STUDY: Readonly<StudySettings> = Object.freeze({ on: false, newPerDay: 3, minutes: 10, interests: [], rewriteAfter: 30, spacing: 7, model: '', firstPerDay: 10 });

/** Every language in Learn: the foreign ones, and the base language when you study it. */
export function studied(s: Pick<VocabSettings, 'languages' | 'base' | 'study'>): Language[] {
  const others = s.languages.filter((l) => l.code !== s.base.code);
  return s.study?.on && s.base.code ? [...others, { code: s.base.code, name: s.base.name, dir: 'ltr', now: true }] : others;
}

/**
 * A set of words new cards come from, the curricula of a language. 'sentences': the words
 * of the course sentences you have met. 'own': words with no frequency rank (you added them; a note with one is
 * from a word list, and is met when a sentence brings it). 'folder' and 'tag': notes there. Sets only choose which unmet
 * words Learn offers. 'list' (the base language only): a group of the word list, or a field of jargon. A word already met keeps its schedule whatever is ticked.
 */
export interface WordSet { id: string; name: string; kind: 'sentences' | 'own' | 'folder' | 'tag' | 'list'; value?: string; on: boolean }

import { DEFAULT_SHORT_CARD, type FsrsParams } from './steps.ts';

export const DEFAULT_VOCAB: Readonly<VocabSettings> = Object.freeze({
  languages: [],
  base: { code: 'en', name: 'English' },
  memoryHeading: 'Memory',
  directions: { say: true, hear: true, read: false },
  newPerDay: 10,
  dailyMinutes: 20,
  conceptFolder: 'languages/vocabulary',
  filePrefix: 'vocabulary-',
  pictures: 'collage',
  siblings: true,
  fsrs: { vocab: { ...DEFAULT_SHORT_CARD }, sentence: { ...DEFAULT_SHORT_CARD } },
  secondsPerCard: 12,
  mediaFolder: 'languages/media',
  poemFolder: 'languages/poems',
  sentenceNote: 'languages/{language}/{language}-sentences.md',
  sentencesPerRound: 10,
  newSentences: 10,
  seenFirst: 5,
  swaps: true,
  makeSentences: 3,
  wordByWord: true,
  wordSounds: true,
  mic: false,
  saidShows: true,
  voiceTimes: 1,
  voiceSpeed: 1,
  courseFile: 'languages/{language}/{language}-course.json',
  unknownWords: 'mark',
  llm: { endpoint: 'http://127.0.0.1:1234', model: '', translateModel: '', wordModel: '' },
  template: '',
  sources: DEFAULT_SOURCES,
  gapEnglish: true,
  oftenMissed: true,
  deeplStopAt: 0.95,
  study: DEFAULT_STUDY,
});

/** `machine`: translated by a model, not by a person (the line ends *machine*). */
export interface SentenceEnglish { text: string; machine: boolean }

export interface LanguageSection {
  /** IPA between slashes or square brackets at the start of the section's first line, without them. */
  ipa: string | null;
  /** Audio files embedded in the section's first line. */
  audio: string[];
  /** List items of the section: sentences in this language. */
  sentences: string[];
  /** The English of each sentence, from the line indented under it; null where none is written. */
  english?: (SentenceEnglish | null)[];
  /** Everything else in the section, shown on the back. */
  notes: string;
  /** 1-based line of the section heading. */
  line: number;
}

export interface Concept {
  path: string;
  /** Headwords per language code; the first is shown, all are accepted. */
  headwords: Record<string, string[]>;
  /** Extra forms per language code from frontmatter `<code>-forms` (15.5), for matching inflected words. */
  forms: Record<string, string[]>;
  /** Frequency rank per language code from frontmatter `<code>-rank`: Learn offers the most frequent words first. */
  rank: Record<string, number>;
  pictures: string[];
  /** The thing's own sounds (a bark, a crunch): audio before the first heading, no language. */
  sounds: string[];
  memory: string;
  sections: Record<string, LanguageSection>;
  /** The base-language gloss: shown only through Show English. */
  base: string;
  pos: string | null;
  isFunction: boolean;
  /** Frontmatter tags, without #, lower case (word sets from a tag). */
  tags?: string[];
  /** Only for a word of the base language itself. */
  own?: OwnWord;
}

export interface NearWord { word: string; note: string }
export interface OwnWord {
  code: string;
  meaning: string;
  /** What you wanted to say when you looked for the word, in your own words; '' if you did not. */
  meant: string;
  /** How you understand the word, in your own words; '' if you wrote nothing. */
  reading: string;
  near: NearWord[];
  /** Its group in the word list or its field of jargon; '' for a word you added without one. */
  set: string;
  /** `at`: only for a sentence marked *read*, the link to its page as written, brackets and all; '' where there is none. */
  sentences: { text: string; mine: boolean; at?: string }[];
}

/** What the front of a card shows (15.4). */
export type Front = 'picture' | 'gap' | 'audio' | 'word' | 'cue' | 'context';

export interface PlannedCard {
  /** Language code. */
  lang: string;
  direction: Direction;
  front: Front;
  /** For a gap front: the sentence with the word replaced by […]. */
  gap?: string;
  /** For a gap front: that sentence's English, if written. */
  english?: string;
  /** For a cue front (the base language): your own description if there is one, else the meaning. */
  cue?: string;
  /** For a cue front: how you understand the word, without the word. */
  reading?: string;
}

/** A direction that cannot make a card for this concept and language, and why. */
export interface Missing { lang: string; direction: Direction; reason: string }

export interface ConceptScan {
  concept: Concept | null;
  cards: PlannedCard[];
  missing: Missing[];
  problems: { path: string; line: number; reason: string }[];
}

const AUDIO_EXT = /\.(mp3|wav|m4a|ogg|oga|opus|webm|flac|aac|3gp)$/i;
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|svg|avif|bmp|heic)$/i;
const LIST_RE = /^\s*(?:[-*+]|\d+[.)])\s+(.*\S)\s*$/;

/** Case-folded, composed form, so 'Μήλο' and 'μήλο' (in any Unicode composition) compare equal. */
function fold(s: string, code: string): string {
  try { return s.normalize('NFC').toLocaleLowerCase(code); } catch { return s.normalize('NFC').toLowerCase(); }
}

/** One segmenter per language: making one is slow, and thousands of notes are read at start-up. */
const segmenters = new Map<string, Intl.Segmenter>();

/** The word-like pieces of a text in a language, with their positions (Intl.Segmenter handles scripts without spaces). */
export function words(text: string, code: string): { word: string; index: number }[] {
  let seg = segmenters.get(code);
  if (!seg) {
    try { seg = new Intl.Segmenter(code, { granularity: 'word' }); } catch { seg = new Intl.Segmenter(undefined, { granularity: 'word' }); }
    segmenters.set(code, seg);
  }
  return [...seg.segment(text)].filter((x) => x.isWordLike).map((x) => ({ word: x.segment, index: x.index }));
}

/**
 * The sentence with the concept's word replaced by […], or null if the word cannot be found. Tries in
 * order: the whole headword; a whole word equal to one of the headword's words (longest first, so the
 * noun and not its article is blanked) or to a listed form; then a headword word of 3 or more
 * characters inside a longer word (an attached article, as in Arabic). Inflected forms not listed are
 * not found: that is 15.5's open question.
 */
export function gapSentence(sentence: string, headwords: string[], forms: string[], code: string): string | null {
  const s = sentence.normalize('NFC');
  const low = fold(s, code);
  // Case-folding can change a text's length (Turkish İ); then positions in the folded text are not positions in s.
  if (low.length === s.length) for (const h of headwords) {
    const hl = fold(h.trim(), code);
    if (hl.length >= 2) {
      const at = low.indexOf(hl);
      // whole phrase, on word edges
      if (at >= 0 && words(s, code).some((w) => w.index === at) && words(s, code).some((w) => w.index + w.word.length === at + hl.length)) {
        return `${s.slice(0, at)}[…]${s.slice(at + hl.length)}`;
      }
    }
  }
  const tokens = [...new Set([...headwords.flatMap((h) => words(h.normalize('NFC'), code).map((w) => w.word)), ...forms.map((f) => f.normalize('NFC'))])]
    .sort((a, b) => b.length - a.length);
  const ws = words(s, code);
  for (const t of tokens) {
    const tl = fold(t, code);
    const hit = ws.find((w) => fold(w.word, code) === tl);
    if (hit) return `${s.slice(0, hit.index)}[…]${s.slice(hit.index + hit.word.length)}`;
  }
  for (const t of tokens) {
    const tl = fold(t, code);
    if ([...tl].length < 3) continue;
    for (const w of ws) {
      const k = fold(w.word, code).indexOf(tl);
      if (k >= 0 && fold(w.word, code).length > tl.length) {
        const at = w.index + k;
        return `${s.slice(0, at)}[…]${s.slice(at + t.length)}`;
      }
    }
  }
  return null;
}

/** Whether a section heading names this language (its code or its name, case ignored). */
function headingIs(text: string, l: { code: string; name: string }): boolean {
  const t = text.trim().toLowerCase();
  return t === l.code.toLowerCase() || t === l.name.trim().toLowerCase();
}

/**
 * Read one note. Returns concept null when the note is not a vocabulary note (no `cards: vocab`).
 * `property` is the frontmatter key that names the card type (the notecards setting, DEFAULT 'cards').
 */
export function parseConcept(path: string, text: string, fm: Record<string, unknown> | null | undefined, s: VocabSettings = DEFAULT_VOCAB, property = 'cards'): ConceptScan {
  const out: ConceptScan = { concept: null, cards: [], missing: [], problems: [] };
  if (String(fm?.[property] ?? '').trim().toLowerCase() !== 'vocab') return out;
  const langs = s.languages;
  const headwords: Record<string, string[]> = {};
  const forms: Record<string, string[]> = {};
  const rank: Record<string, number> = {};
  for (const l of langs) {
    const h = fmList(fm?.[l.code]);
    if (h.length) headwords[l.code] = h;
    const f = fmList(fm?.[`${l.code}-forms`]);
    if (f.length) forms[l.code] = f;
    const k = Number(fm?.[`${l.code}-rank`] ?? NaN);
    if (Number.isFinite(k) && k > 0) rank[l.code] = k;
  }
  const ownWords = langs.some((l) => l.code === s.base.code) ? [] : fmList(fm?.[s.base.code]);
  if (ownWords.length) {
    headwords[s.base.code] = ownWords;
    const f = fmList(fm?.[`${s.base.code}-forms`]);
    if (f.length) forms[s.base.code] = f;
  }
  if (!langs.length && !ownWords.length) { out.problems.push({ path, line: 1, reason: 'a vocabulary note, but no languages are set up (Settings > Custom SRS > Languages)' }); return out; }

  // Sections: each heading runs to the next heading of the same or a higher level.
  const lines = visibleLines(text);
  const heads: { level: number; text: string; line: number }[] = [];
  lines.forEach((l, i) => { const m = HEADING_RE.exec(l.trim()); if (m) heads.push({ level: m[1].length, text: m[2], line: i }); });
  /** The section under heading `k`; `from` the note as written, to keep what is hidden on cards (code, comments). */
  const body = (k: number, from = lines): string[] => {
    const h = heads[k];
    const end = heads.slice(k + 1).find((x) => x.level <= h.level)?.line ?? lines.length;
    return from.slice(h.line + 1, end);
  };
  const top = lines.slice(0, heads[0]?.line ?? lines.length).join('\n');
  const pictures = mediaIn(top).filter((m) => IMAGE_EXT.test(m.split(/[?#]/)[0]) || /^https?:/i.test(m));
  const sounds = mediaIn(top).filter((m) => AUDIO_EXT.test(m.split(/[?#]/)[0]));
  const find = (pred: (t: string) => boolean) => heads.findIndex((h) => pred(h.text));

  const mk = find((t) => t.trim().toLowerCase() === s.memoryHeading.trim().toLowerCase());
  // Whole, since you edit it in the memory box and the box writes back what it was given.
  const memory = mk >= 0 ? body(mk, text.replace(/\r\n?/g, '\n').split('\n')).join('\n').trim() : '';
  const bk = find((t) => headingIs(t, s.base));
  let base = bk >= 0 ? body(bk).join('\n').trim() : '';

  const sections: Record<string, LanguageSection> = {};
  for (const l of langs) {
    const k = find((t) => headingIs(t, l));
    if (k < 0) continue;
    const b = body(k);
    const first = b.findIndex((x) => x.trim());
    // The pronunciation line starts with IPA or a recording; any other first line is a note.
    const firstLine = first >= 0 && !LIST_RE.test(b[first]) && /^(?:\/[^/]+\/|\[(?!\[)[^\]]+\]|!\[)/.test(b[first].trim()) ? b[first].trim() : '';
    const ipaM = /^(?:\/([^/]+)\/|\[(?!\[)([^\]]+)\])/.exec(firstLine);
    const sentences: string[] = [];
    const english: (SentenceEnglish | null)[] = [];
    const notes: string[] = [];
    b.forEach((x, i) => {
      const li = LIST_RE.exec(x);
      // Indented under a sentence: its English, not a sentence of this language.
      if (li && /^(?:\t| {2,})/.test(x) && sentences.length) {
        const machine = /\s*\*machine\*$/.test(li[1]);
        english[english.length - 1] ??= { text: li[1].replace(/\s*\*machine\*$/, '').trim(), machine };
      } else if (li) { sentences.push(li[1]); english.push(null); }
      else if (i !== first || !firstLine) notes.push(x);
    });
    sections[l.code] = {
      ipa: ipaM ? (ipaM[1] ?? ipaM[2]).trim() : null,
      audio: mediaIn(firstLine).filter((m) => AUDIO_EXT.test(m)),
      sentences,
      // Only where one is written: a section without any reads as it always did.
      ...(english.some(Boolean) ? { english } : {}),
      notes: notes.join('\n').trim(),
      line: heads[k].line + 1,
    };
    if (!headwords[l.code]) out.problems.push({ path, line: heads[k].line + 1, reason: `a ${l.name} section but no ${l.code}: headword in the frontmatter` });
  }
  let own: OwnWord | null = null;
  if (ownWords.length) {
    const o = readOwn(bk >= 0 ? body(bk) : [], ownWords[0], s.base.code, String(fm?.[`${s.base.code}-set`] ?? '').trim());
    own = o.own;
    sections[s.base.code] = { ipa: o.ipa, audio: o.audio, sentences: own.sentences.map((x) => x.text), notes: own.meaning, line: bk >= 0 ? heads[bk].line + 1 : 1 };
    base = [ownWords[0], own.meaning].filter(Boolean).join('\n'); // Show English on another language's card: the word and its meaning, not your sentences
  }
  if (!Object.keys(headwords).length) {
    out.problems.push({ path, line: 1, reason: `no headword for any language set up (${langs.map((l) => `${l.code}:`).join(', ')})` });
    return out;
  }
  const tags = fmList(fm?.tags).map((t) => t.replace(/^#/, '').toLowerCase()).filter(Boolean);
  const pos = typeof fm?.pos === 'string' ? fm.pos.trim().toLowerCase() : null;
  const concept: Concept = { path, headwords, forms, rank, pictures, sounds, memory, sections, base, pos, isFunction: pos === 'function',
    ...(tags.length ? { tags } : {}), ...(own ? { own } : {}) };
  out.concept = concept;

  // Cards (15.4): one per language with a headword, per direction switched on.
  for (const l of langs) {
    const hw = headwords[l.code];
    if (!hw) continue;
    const sec = sections[l.code];
    if (s.directions.say) {
      let gap: string | null = null, english: string | undefined;
      if (concept.isFunction || !pictures.length) {
        for (const [i, sent] of (sec?.sentences ?? []).entries()) { gap = gapSentence(sent, hw, forms[l.code] ?? [], l.code); if (gap) { english = sec.english?.[i]?.text; break; } }
      }
      if (!concept.isFunction && pictures.length) out.cards.push({ lang: l.code, direction: 'say', front: 'picture' });
      else if (gap) out.cards.push({ lang: l.code, direction: 'say', front: 'gap', gap, ...(english ? { english } : {}) });
      else out.missing.push({ lang: l.code, direction: 'say', reason: concept.isFunction
        ? 'a function word needs a sentence containing it'
        : sec?.sentences.length ? 'no picture, and no sentence contains the word as written (add a picture or the inflected form)' : 'no picture and no sentence' });
    }
    if (s.directions.hear) {
      if (sec?.audio.length) out.cards.push({ lang: l.code, direction: 'hear', front: 'audio' });
      else out.missing.push({ lang: l.code, direction: 'hear', reason: 'no audio' });
    }
    if (s.directions.read) out.cards.push({ lang: l.code, direction: 'read', front: 'word' });
  }
  // The base language: Use (say) and Understand (read), always both.
  if (own) {
    const code = own.code, cue = hideWord(own.meant || own.meaning, ownWords, own.code), reading = hideWord(own.reading, ownWords, own.code);
    const his = own.sentences.filter((x) => x.mine).reverse(); // your newest first
    let gap: string | null = null;
    for (const x of [...his, ...own.sentences.filter((y) => !y.mine)]) { gap = gapOwn(x.text, ownWords, forms[code] ?? [], code); if (gap) break; }
    if (cue || gap) out.cards.push({ lang: code, direction: 'say', front: 'cue', ...(cue ? { cue } : {}), ...(reading ? { reading } : {}), ...(gap ? { gap } : {}) });
    else out.missing.push({ lang: code, direction: 'say', reason: 'no meaning and no sentence' });
    if (own.meaning) out.cards.push({ lang: code, direction: 'read', front: own.sentences.length ? 'context' : 'word' });
    else out.missing.push({ lang: code, direction: 'read', reason: 'no meaning written' });
  }
  return out;
}

/** A sentence of a book and, at its end, the link to the page it stands on. Any other link belongs to the sentence. */
const PAGE_LINK = /^(.*\S)\s+(\[\[[^[\]]+\.(?:pdf|epub)#[^[\]]*\]\])$/i;

/**
 * The base-language section of a word studied from within: IPA, meaning, sentences (marked *mine*, *generated* or *read*),
 * and below their own headings your reading, what you meant and the near words. A gloss left from another language's card stays part of
 * the meaning, except a line that only repeats the word.
 */
function readOwn(b: string[], word: string, code: string, set: string): { own: OwnWord; ipa: string | null; audio: string[] } {
  const part: Record<'' | 'reading' | 'meant' | 'near' | 'other', string[]> = { '': [], reading: [], meant: [], near: [], other: [] };
  let at: keyof typeof part = '';
  for (const x of b) {
    const h = HEADING_RE.exec(x.trim());
    if (h) { const t = h[2].trim().toLowerCase(); at = t === 'my reading' ? 'reading' : t === 'meant' || t === 'near' ? t : 'other'; } else part[at].push(x);
  }
  let ipa: string | null = null;
  const audio: string[] = [], notes: string[] = [], sentences: OwnWord['sentences'] = [];
  for (const x of part['']) {
    const li = LIST_RE.exec(x);
    if (li) {
      const m = /^(.*\S)\s+\*(mine|generated|read)\*$/.exec(li[1]), page = m?.[2] === 'read' ? PAGE_LINK.exec(m[1]) : null;
      sentences.push({ text: (page ? page[1] : m ? m[1] : li[1]).trim(), mine: m?.[2] === 'mine', ...(m?.[2] === 'read' ? { at: page?.[2] ?? '' } : {}) });
      continue;
    }
    const p: RegExpExecArray | null = ipa === null ? /^\/([^/]+)\/(?=\s|$)/.exec(x.trim()) : null;
    if (p) { ipa = p[1].trim(); audio.push(...mediaIn(x).filter((m) => AUDIO_EXT.test(m))); continue; }
    if (fold(x.trim(), code) !== fold(word, code)) notes.push(x);
  }
  const near = part.near.flatMap((x): NearWord[] => {
    const li = LIST_RE.exec(x);
    if (!li) return [];
    const i = li[1].indexOf(':');
    return [i < 0 ? { word: li[1].trim(), note: '' } : { word: li[1].slice(0, i).trim(), note: li[1].slice(i + 1).trim() }];
  }).filter((x) => x.word);
  return { own: { code, meaning: notes.join('\n').trim(), meant: part.meant.join('\n').trim(), reading: part.reading.join('\n').trim(), near, set, sentences }, ipa, audio };
}

/** The base-language section without the lines that only repeat a translation shown under its sentence. */
export function glossWithout(base: string, shown: readonly string[]): string {
  const bare = (x: string) => x.replace(/^\s*\*|\*\s*$/g, '').trim();
  const out = new Set(shown.map(bare));
  const left = !out.size ? base : base.split('\n').filter((l) => !l.trim() || !out.has(bare(l))).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  // The word itself stands first in a note and often opens its explanation too ("well", then "well; good"): said once.
  const [first, next, ...rest] = left.split(/\n{2,}/), f = first?.trim() ?? '', n = next?.trim() ?? '';
  return f && !f.includes('\n') && n.toLowerCase().startsWith(f.toLowerCase()) && !/^[\p{L}\p{N}]/u.test(n.slice(f.length)) ? [n, ...rest].join('\n\n') : left;
}

/** A meaning often says its own word ("Spike sorting is ..."): on the front of a card every place of it is a gap. */
function hideWord(text: string, headwords: string[], code: string): string {
  let t = text;
  for (let n = 0; n < 20; n++) { const g = gapOwn(t, headwords, [], code); if (!g) break; t = g.replace('[…]', '…'); }
  return t;
}

/**
 * The gap for a word of the base language: as `gapSentence`, then an inflection that changes the word's end
 * (reverie/reveries, placid/placidly are found there; serene/serenity, weary/wearily here). Null: the word is not used.
 */
export function gapOwn(sentence: string, headwords: string[], forms: string[], code: string): string | null {
  const g = gapSentence(sentence, headwords, forms, code);
  if (g) return g;
  const s = sentence.normalize('NFC');
  for (const h of headwords) {
    const w = fold(h.trim(), code);
    const stem = w.replace(/(?:e|y)$/u, '');
    if (/\s/.test(w) || stem === w || [...stem].length < 4) continue;
    const hit = words(s, code).find((x) => { const f = fold(x.word, code); return f.startsWith(stem) && f.length <= w.length + 4; });
    if (hit) return `${s.slice(0, hit.index)}[…]${s.slice(hit.index + hit.word.length)}`;
  }
  return null;
}

export interface VocabSummary {
  concepts: number;
  /** Per language code: cards per direction, concepts with a headword, cards that cannot be made. */
  perLanguage: Record<string, { concepts: number; say: number; hear: number; read: number; gaps: number; missing: number }>;
  /** Concepts with at least one direction that cannot make a card, and why. */
  incomplete: { path: string; missing: Missing[] }[];
  problems: { path: string; line: number; reason: string }[];
}

/** Counts for Settings > Languages, and the notes that cannot make a card yet. */
export function summariseVocab(scans: ConceptScan[]): VocabSummary {
  const perLanguage: VocabSummary['perLanguage'] = {};
  const row = (code: string) => (perLanguage[code] ??= { concepts: 0, say: 0, hear: 0, read: 0, gaps: 0, missing: 0 });
  let concepts = 0;
  for (const sc of scans) {
    if (!sc.concept) continue;
    concepts++;
    for (const code of Object.keys(sc.concept.headwords)) row(code).concepts++;
    for (const c of sc.cards) { row(c.lang)[c.direction]++; if (c.front === 'gap') row(c.lang).gaps++; }
    for (const m of sc.missing) row(m.lang).missing++;
  }
  return {
    concepts, perLanguage,
    incomplete: scans.filter((sc) => sc.concept && sc.missing.length).map((sc) => ({ path: sc.concept!.path, missing: sc.missing })),
    problems: scans.flatMap((sc) => sc.problems),
  };
}

// ---- word sets -----------------------------------------------------------------------

const FROM_SENTENCES: WordSet = { id: 'sentences', name: 'Words of your sentences', kind: 'sentences', on: true };
/** The sets of a language: your, or the DEFAULT: the words of your sentences, and your own. No word list since 2026-12-27; the ticks of one in your settings are passed over. */
export function wordSetsOf(s: Pick<VocabSettings, 'sets'>, code: string): WordSet[] {
  const saved = s.sets?.[code];
  if (Array.isArray(saved) && saved.length) {
    const ok = saved.filter((x) => x && typeof x.id === 'string' && typeof x.name === 'string' && ['sentences', 'own', 'folder', 'tag'].includes(x.kind));
    if (ok.length) return ok.some((x) => x.kind === 'sentences') ? ok : [FROM_SENTENCES, ...ok];
  }
  return [FROM_SENTENCES, { id: 'own', name: 'Words you added', kind: 'own', on: true }];
}

/** Whether a word belongs to a set for the language `code`. */
export function inWordSet(c: Pick<Concept, 'path' | 'rank' | 'tags' | 'own'>, set: WordSet, code: string): boolean {
  const rank = c.rank?.[code] ?? 0;
  const v = (set.value ?? '').trim();
  switch (set.kind) {
    case 'sentences': return false; // which these are is in the course (language.ts)
    case 'own': return !rank && !(c.own?.code === code && c.own.set);
    case 'list': return !!v && c.own?.code === code && sameSet(c.own.set, v);
    case 'folder': { const f = v.replace(/^\/+|\/+$/g, ''); return !!f && c.path.startsWith(`${f}/`); }
    case 'tag': { const t = v.replace(/^#/, '').toLowerCase(); return !!t && (c.tags ?? []).some((x) => x === t || x.startsWith(`${t}/`)); }
  }
}

const sameSet = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The base language's sets: your own words, each group of the word list, each field of jargon. DEFAULT all ticked. */
export function ownSets(s: Pick<VocabSettings, 'sets' | 'base'>, groups: readonly string[], fields: readonly string[]): WordSet[] {
  const saved = s.sets?.[s.base.code] ?? [];
  const names: string[] = [];
  for (const n of [...groups, ...fields]) if (n.trim() && !names.some((x) => sameSet(x, n))) names.push(n.trim());
  const all: WordSet[] = [{ id: 'own', name: 'My own words', kind: 'own', on: true },
    ...names.map((n): WordSet => ({ id: `list ${n.toLowerCase()}`, name: n, kind: 'list', value: n, on: true }))];
  return all.map((x) => ({ ...x, on: saved.find((y) => y?.id === x.id)?.on ?? x.on }));
}

/** Whether Learn may offer this word as new: it is in a ticked set. */
export function inWordSets(c: Pick<Concept, 'path' | 'rank' | 'tags' | 'own'>, sets: readonly WordSet[], code: string): boolean {
  return sets.some((x) => x.on && inWordSet(c, x, code));
}
