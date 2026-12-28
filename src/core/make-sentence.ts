/**
 * The step after sentences and words. Which words are your by now, which of them is asked for next, whether
 * what you wrote answers it, and what you meant when you typed without accents or in Latin letters. Everything here is
 * worked out from the log; nothing names a language: what differs between them is in the course file. Pure.
 */
import { courseCard, type Course } from './course.ts';
import { soundKey } from './heard.ts';
import { bareWord, bareWords, cardIdOf, plainSentence, type CardSchedule, type CourseSource, type KnownConcept, type LanguageState, type ReviewRecord } from './language.ts';
import { addDays, daysBetween } from './schedule.ts';
import { sha1Hex } from './sha1.ts';
import { words } from './vocab.ts';

/** A word is your once FSRS expects you to know its cards for so many days. DEFAULT. */
export const HIS_AFTER = 7;
/** A word you have made a sentence with is asked for again after so many days, then after three times as many each time. DEFAULT. */
export const AGAIN_AFTER = 21;
/** Fewer words than this are not a sentence of your. DEFAULT. */
export const AT_LEAST = 3;

/** A sentence to make: with this word, and from the second time on with another you know that you have never met beside it. */
export interface ToMake { concept: string; beside?: string }
/** What you have made with a word: how often, when last, and which words stood beside it. */
export interface MadeRecord { n: number; at: string; beside: string[] }
export interface MakeWork {
  /** For today, in order. */ items: ToMake[];
  /** The last day you studied ended without them: they come before anything new. */ owed: boolean;
  /** Words that are your by now. */ his: number;
}

const fold = (w: string, code: string) => { try { return w.normalize('NFC').toLocaleLowerCase(code); } catch { return w.normalize('NFC').toLowerCase(); } };

interface Index { /** A sentence's card -> the bare dictionary words in it. */ inCard: Map<string, string[]>; /** Bare word -> its forms in the whole course. */ forms: Map<string, Set<string>>; /** Every form, and how often. */ all: Map<string, number>; /** Sound -> forms, the commonest first. */ bySound: Map<string, string[]>; kind: Map<string, string>; /** Forms the course writes with a capital wherever they stand: names, days. */ names: Set<string> }
const indexes = new WeakMap<Course, Index>();
function indexOf(c: Course): Index {
  const had = indexes.get(c);
  if (had) return had;
  const x: Index = { inCard: new Map(), forms: new Map(), all: new Map(), bySound: new Map(), kind: new Map(), names: new Set() }, small = new Set<string>(), bare = new Map<string, string>();
  for (const [k, w] of Object.entries(c.lexicon)) { const b = bareWord(w.head, c.lang); bare.set(k, b); x.kind.set(b, w.pos ?? ''); for (const p of words(w.head, c.lang)) { const f = fold(p.word, c.lang); x.all.set(f, x.all.get(f) ?? 0); } }
  for (const i of c.items) {
    const here = new Set<string>();
    for (const s of [i, ...(i.swaps ?? [])]) s.text.split(/\s+/).forEach((part, n) => {
      const key = s.words?.[n], b = key ? bare.get(key) : undefined;
      if (b && s === i) here.add(b);
      for (const w of words(part, c.lang)) { const f = fold(w.word, c.lang); if (w.word === f) small.add(f); else if (n) x.names.add(f); x.all.set(f, (x.all.get(f) ?? 0) + 1); if (b) { const set = x.forms.get(b) ?? new Set(); set.add(f); x.forms.set(b, set); } }
    });
    x.inCard.set(courseCard(c.lang, i.id), [...here]);
  }
  for (const f of [...x.all.keys()].sort((a, b) => x.all.get(b)! - x.all.get(a)! || (a < b ? -1 : 1))) { const k = soundKey(f, c.lang, c.rules), l = x.bySound.get(k); if (l) l.push(f); else x.bySound.set(k, [f]); }
  for (const f of small) x.names.delete(f);
  indexes.set(c, x);
  return x;
}

/** The word of a note as the course knows it. */
const bareOf = (k: KnownConcept, code: string) => bareWords(k.concept.headwords[code] ?? [], code);

type Schedule = (card: string, start: string, reviews: readonly ReviewRecord[], kind: 'vocab' | 'sentence') => CardSchedule;

/**
 * The sentences to make today. A word is your when every card of it that you have answered is out of its steps with a
 * stability of `HIS_AFTER` days, and, if you have met it in sentences of the course, one of those has been asked and is out
 * of its steps too. Words you have made none with come first, the longest your before the others; one of the day's places
 * goes to a word whose turn has come again. `perDay` 0 turns it off. Only for a language with a course.
 */
export function toMake(st: LanguageState, known: readonly KnownConcept[], { course, basic }: CourseSource, perDay: number, today: string, schedule: Schedule): MakeWork {
  const code = course.lang, none: MakeWork = { items: [], owed: false, his: 0 }, most = Math.max(0, Math.round(perDay) || 0);
  if (!most) return none;
  const ix = indexOf(course), met = new Set<string>(), firm = new Set<string>(), beside = new Map<string, Set<string>>();
  let last = ''; // the day before today on which you last studied this language
  const day = (d: string) => { if (d < today && d > last) last = d; };
  for (const s of Object.values(st.sentences)) {
    if (s.lang !== code || s.source !== 'course') continue;
    const rs = st.reviews[s.card] ?? [], ws = ix.inCard.get(s.card) ?? [];
    day(s.at.slice(0, 10)); if (s.seenOn) day(s.seenOn.day); for (const r of rs) day(r.day);
    const sure = !!s.asked && rs.length > 0 && schedule(s.card, s.at.slice(0, 10), rs, 'sentence').state === 'review';
    for (const w of ws) { met.add(w); if (sure) firm.add(w); const set = beside.get(w) ?? new Set(); for (const o of ws) set.add(o); beside.set(w, set); }
  }
  const his: { id: string; bare: string[]; since: string; made: MadeRecord | null }[] = [];
  for (const k of known) {
    const start = st.exposed[k.id]?.[code];
    if (!start || !k.concept.headwords[code] || k.concept.isFunction) continue;
    const bare = bareOf(k, code), rated = k.cards.filter((c) => c.lang === code).map((c) => cardIdOf(k.id, code, c.direction)).filter((c) => st.reviews[c]?.length);
    let since = '';
    const sure = rated.length > 0 && rated.every((c) => {
      const rs = st.reviews[c], x = schedule(c, start, rs, 'vocab'), at = rs[rs.length - 1].day;
      for (const r of rs) day(r.day);
      if (at > since) since = at;
      return x.state === 'review' && (x.s ?? 0) >= HIS_AFTER;
    });
    if (!sure || bare.some((b) => basic.has(b)) || (bare.some((b) => met.has(b)) && !bare.some((b) => firm.has(b)))) continue;
    his.push({ id: k.id, bare, since, made: st.made[k.id]?.[code] ?? null });
  }
  if (!his.length) return none;
  const on = st.madeOn[code] ?? {}, left = most - (on[today] ?? 0);
  const fresh = his.filter((x) => !x.made).sort((a, b) => (a.since < b.since ? -1 : a.since > b.since ? 1 : a.id < b.id ? -1 : 1));
  const turn = (m: MadeRecord) => addDays(m.at.slice(0, 10), AGAIN_AFTER * 3 ** Math.min(5, m.n - 1));
  const again = his.filter((x) => x.made && turn(x.made) <= today).sort((a, b) => daysBetween(turn(b.made!), turn(a.made!)) || (a.id < b.id ? -1 : 1));
  const owed = !!last && (on[last] ?? 0) < most && left > 0 && (fresh.some((x) => x.since <= last) || again.some((x) => turn(x.made!) <= last));
  if (left <= 0) return { items: [], owed: false, his: his.length };
  const picked = [...fresh.slice(0, again.length ? Math.max(0, left - 1) : left), ...again];
  /** Another word of your, of another kind if there is one, that has never stood beside this one. */
  const other = (x: (typeof his)[number]): string | undefined => {
    const seen = new Set(x.bare.flatMap((b) => [...(beside.get(b) ?? [])])), kind = ix.kind.get(x.bare[0]) ?? '', had = new Set(x.made!.beside);
    const from = his.filter((y) => y.id !== x.id && !had.has(y.id) && !y.bare.some((b) => seen.has(b) || x.bare.includes(b)));
    const best = from.filter((y) => (ix.kind.get(y.bare[0]) ?? '') !== kind), order = (y: { id: string }) => sha1Hex(`${x.id} ${x.made!.n} ${y.id}`);
    return (best.length ? best : from).sort((a, b) => (order(a) < order(b) ? -1 : 1))[0]?.id;
  };
  return { items: picked.slice(0, left).map((x) => { const y = x.made ? other(x) : undefined; return { concept: x.id, ...(y ? { beside: y } : {}) }; }), owed, his: his.length };
}

// ---- what you wrote ----------------------------------------------------------------------------------

/** Latin letters as the letters of the language, every way they can be meant. */
function readings(word: string, pairs: readonly (readonly string[])[]): string[] {
  let all: { made: string; rest: string }[] = [{ made: '', rest: word.toLowerCase() }];
  const done: string[] = [];
  while (all.length) {
    const next: typeof all = [];
    for (const x of all) {
      if (!x.rest) { done.push(x.made); continue; }
      const fits = pairs.filter(([from]) => x.rest.startsWith(from)).sort((a, b) => b[0].length - a[0].length);
      if (!fits.length) next.push({ made: x.made + x.rest[0], rest: x.rest.slice(1) });
      for (const [from, ...to] of fits) for (const t of to) next.push({ made: x.made + t, rest: x.rest.slice(from.length) });
    }
    all = next.slice(0, 4000);
  }
  return done;
}

/**
 * What you typed, in the spelling of the course: a word that is written as it should be stays, one without its accents or
 * in Latin letters becomes the word that sounds so, the commonest first. A word the course does not have is left as you
 * wrote it, in the language's letters. You see the result before anything is kept.
 */
export function spell(text: string, course: Course, asked: readonly KnownConcept[] = []): string {
  const ix = indexOf(course), code = course.lang, latin = course.rules.latin ?? [], plain = text.normalize('NFC');
  const sound = (x: string) => soundKey(x, code, course.rules), letters = (x: string) => x.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase();
  const parts = words(plain, code).map((w) => {
    const f = fold(w.word, code), foreign = latin.length > 0 && /^[a-z0-9]*[a-z][a-z0-9]*$/i.test(w.word);
    if (!foreign && (ix.all.has(f) || course.rules.marks)) return { w, is: w.word, may: [] as string[] };
    const ways = foreign ? readings(w.word, latin) : [f], exact = new Set(ways.map(letters));
    const odd = (x: string) => (x.normalize('NFD').match(/\p{M}/gu)?.length ?? 0) > 1; // a second accent is there only before another word (όνομά μου)
    // Those written with the letters you typed come before those that only sound so, then the commoner.
    const may = [...new Set(ways.flatMap((x) => ix.bySound.get(sound(x)) ?? []))].sort((a, b) => Number(exact.has(letters(b))) - Number(exact.has(letters(a))) || Number(odd(a)) - Number(odd(b)) || ix.all.get(b)! - ix.all.get(a)!);
    return { w, may, is: may[0] ?? (foreign ? ways[0]?.toUpperCase().toLowerCase() ?? w.word : w.word) }; // the round trip writes a letter's last form at the end (σ, ς)
  });
  // A word that is asked for is meant where it could be: "exo" is έχω, but έξω when that is the word on the card.
  for (const k of asked) {
    if (parts.some((p) => usesWord(p.is, k, course))) continue;
    const forms = new Set(bareOf(k, code).flatMap((b) => [b, ...(ix.forms.get(b) ?? [])])), at = parts.find((p) => p.may.some((m) => forms.has(m)));
    if (at) at.is = at.may.find((m) => forms.has(m))!;
  }
  let out = '', at = 0;
  for (const { w, is } of parts) {
    const big = is !== w.word && (/^\p{Lu}/u.test(w.word) || ix.names.has(is)) || ix.names.has(w.word);
    out += plain.slice(at, w.index) + (big ? is.charAt(0).toUpperCase() + is.slice(1) : is);
    at = w.index + w.word.length;
  }
  // A sign the language writes otherwise is in the same table: "?" for the Greek ";".
  const said = latin.filter(([k]) => !/[\p{L}\p{N}]/u.test(k)).reduce((t, [k, v]) => t.replaceAll(k, v), out + plain.slice(at));
  return plainSentence(said);
}
/** As it goes into the note: a capital first, and a full stop where you left the end open. Not by the language's own rule: that of Greek drops the accent. */
export function asSentence(text: string): string {
  const t = plainSentence(text), i = t.search(/\p{L}/u);
  return i < 0 ? t : t.slice(0, i) + t.charAt(i).toUpperCase() + t.slice(i + 1) + (/[\p{L}\p{N}]$/u.test(t) ? '.' : '');
}

/** Whether a sentence uses a word, in any form the course or its note knows, or one that begins as they do. */
export function usesWord(text: string, k: KnownConcept, course: Course): boolean {
  const code = course.lang, ix = indexOf(course), bare = bareOf(k, code), key = (w: string) => soundKey(w, code, course.rules);
  const forms = new Set([...bare, ...(k.concept.forms[code] ?? []), ...bare.flatMap((b) => [...(ix.forms.get(b) ?? [])])].flatMap((f) => words(f, code).map((w) => key(w.word))));
  return words(text, code).some((w) => {
    const x = key(w.word);
    if (forms.has(x)) return true;
    return [...forms].some((f) => { let n = 0; while (n < f.length && f[n] === x[n]) n++; return n >= 3 && n >= f.length - 2 && x.length - n <= 4; }); // only the ending differs
  });
}

/** Why what you wrote is not yet the sentence asked for; null when it is. */
export type Lacks = { what: 'short' } | { what: 'met' } | { what: 'word'; concept: string } | null;
export function lacks(text: string, ask: { word: KnownConcept; beside?: KnownConcept | null }, course: Course, st: LanguageState): Lacks {
  const ws = words(text, course.lang);
  if (ws.length < AT_LEAST) return { what: 'short' };
  for (const k of [ask.word, ask.beside]) if (k && !usesWord(text, k, course)) return { what: 'word', concept: k.id };
  const same = (t: string) => words(t, course.lang).map((w) => soundKey(w.word, course.lang, course.rules)).join(' '), mine = same(text);
  const had = Object.values(st.sentences).some((s) => s.lang === course.lang && same(s.text) === mine) || course.items.some((x) => st.sentences[courseCard(course.lang, x.id)] && [x, ...(x.swaps ?? [])].some((s) => same(s.text) === mine));
  return had ? { what: 'met' } : null;
}

/** Of two sentences the words of the second that the first does not have, by sound and in order: where to look, not a verdict. */
export function differs(his: string, other: string, course: Course): boolean {
  const key = (t: string) => words(t, course.lang).map((w) => soundKey(w.word, course.lang, course.rules)).join(' ');
  return key(his) !== key(other);
}
