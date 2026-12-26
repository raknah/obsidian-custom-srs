/**
 * The ordered sentences of a language: one JSON file per language in the vault, each sentence adding one new
 * word or one new structure. What sounds alike and which words are numbers is data in that file, so nothing here names
 * a language. A sentence's card comes from its id in the file, not from its text: a corrected sentence keeps its history.
 * Pure.
 */
import { plainSentence, type LanguageState } from './language.ts';

export interface CourseItem { id: string; text: string; english: string; adds: { word?: string; structure?: string }; audio?: string; /** What each word means, in order; as many as the text has words between spaces. */ gloss?: string[]; /** How each word sounds on its own (IPA), likewise. */ ipa?: string[] }
/** `marks`: accents and umlauts tell words apart (German yes, Greek no). `doubled`: a doubled letter sounds single (Greek). */
export interface SoundRules { marks: boolean; doubled: boolean; sounds: [string, string][]; numbers: string[]; /** Names: never marked. */ names?: string[] }
export interface Course { lang: string; rules: SoundRules; items: CourseItem[]; /** What could not be read, in words. */ problems: string[] }

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Read a course file. A file half synced or broken gives no sentences and says why; one bad entry is left out alone. */
export function parseCourse(json: string, lang: string): Course {
  const out: Course = { lang, rules: { marks: true, doubled: false, sounds: [], numbers: [] }, items: [], problems: [] };
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { out.problems.push('not readable: the file is broken or not synced yet'); return out; }
  if (!isRecord(raw) || !Array.isArray(raw.items)) { out.problems.push('not readable: it has no list of sentences'); return out; }
  if (raw.lang !== lang) { out.problems.push(`it is for the language "${text(raw.lang)}", not "${lang}"`); return out; }
  out.rules = {
    marks: raw.marks !== false, doubled: raw.doubled === true,
    sounds: (Array.isArray(raw.sounds) ? raw.sounds : []).filter((p): p is [string, string] => Array.isArray(p) && p.length === 2 && p.every((x) => typeof x === 'string') && p[0] !== ''),
    numbers: (Array.isArray(raw.numbers) ? raw.numbers : []).filter((x): x is string => typeof x === 'string'),
    names: (Array.isArray(raw.names) ? raw.names : []).filter((x): x is string => typeof x === 'string'),
  };
  const seen = new Set<string>();
  raw.items.forEach((x: unknown, i: number) => {
    const e = isRecord(x) ? x : {}, adds = isRecord(e.adds) ? e.adds : {};
    const item: CourseItem = { id: text(e.id), text: text(e.text), english: text(e.english), adds: {} };
    if (text(adds.word)) item.adds.word = text(adds.word);
    if (text(adds.structure)) item.adds.structure = text(adds.structure);
    if (text(e.audio)) item.audio = text(e.audio);
    for (const k of ['gloss', 'ipa'] as const) {
      const v = e[k], each = Array.isArray(v) ? v.map(text) : [];
      if (each.length && each.length === item.text.split(/\s+/).length && each.every(Boolean)) item[k] = each; // a corrected text may no longer fit it
    }
    const lacks = !item.id ? 'no id' : !item.text ? 'no sentence' : !item.english ? 'no English' : Object.keys(item.adds).length !== 1 ? 'it must add one word or one structure' : seen.has(item.id) ? `the id ${item.id} is used twice` : '';
    if (lacks) { out.problems.push(`sentence ${i + 1}: ${lacks}`); return; }
    seen.add(item.id);
    out.items.push(item);
  });
  return out;
}

export const courseCard = (lang: string, id: string): string => `s:${lang}:c-${id}`;

/** The sentences to meet next: in the file's order, up to the day's number less those met today. */
export function courseNext(c: Course, st: LanguageState, today: string, perDay: number): CourseItem[] {
  const mine = Object.values(st.sentences).filter((s) => s.lang === c.lang);
  const left = perDay - mine.filter((s) => s.source === 'course' && s.at.slice(0, 10) === today).length;
  if (left <= 0) return [];
  const have = new Set(mine.map((s) => plainSentence(s.text)));
  return c.items.filter((x) => !st.sentences[courseCard(c.lang, x.id)] && !have.has(plainSentence(x.text))).slice(0, left);
}
