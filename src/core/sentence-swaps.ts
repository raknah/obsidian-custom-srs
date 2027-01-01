/**
 * The same sentence with another word. The course file holds each version whole,
 * so nothing here knows a grammar. The first time the sentence itself is asked. After that it returns with a word you have met
 * and not yet had here, else with a new one, which is shown whole once before it is asked; when all were used, with the one
 * longest ago. The rating is the sentence's. Pure.
 */
import { courseCard, type Course, type CourseItem } from './course.ts';
import { bareWord, day, type LanguageState, type SentenceRecord } from './language.ts';
import type { Step, Swap } from './sentence-steps.ts';

/** So many new words a day arrive in sentences you know. DEFAULT. */
export const BRING_A_DAY = 3;

/** The words of the course you have met: in a sentence, in another version of one, or as a word of your (`heads`, bare); and those of the first `from` sentences, which you passed over as known. */
export function wordsMet(st: LanguageState, course: Course, heads: ReadonlySet<string>, from = 0): Set<string> {
  const out = new Set<string>(), mine = Object.values(st.sentences).filter((s) => s.source === 'course' && s.lang === course.lang), cards = new Set(mine.map((s) => s.card));
  for (const [i, x] of course.items.entries()) if (i < from || cards.has(courseCard(course.lang, x.id))) for (const w of x.words ?? []) if (w) out.add(w);
  for (const s of mine) for (const w of Object.keys(s.brought ?? {})) out.add(w);
  if (heads.size) for (const [k, w] of Object.entries(course.lexicon)) if (heads.has(bareWord(w.head, course.lang))) out.add(k);
  return out;
}

/** Which version comes next; null is the sentence itself. `bring`: a new word may come. */
export function pickSwap(item: CourseItem, rec: Pick<SentenceRecord, 'swaps'> | undefined, met: ReadonlySet<string>, bring: boolean, coming: ReadonlySet<string> = new Set()): Swap | null {
  const all = item.swaps ?? [], used = rec?.swaps ?? {}, known = all.filter((x) => met.has(x.word));
  const first = known.find((x) => !Object.hasOwn(used, x.word));
  if (first) return { word: first.word, brings: false };
  const fresh = bring ? all.find((x) => !met.has(x.word) && !coming.has(x.word)) : undefined;
  if (fresh) return { word: fresh.word, brings: true };
  const oldest = ['', ...known.map((x) => x.word)].sort((a, b) => ((used[a] ?? '') < (used[b] ?? '') ? -1 : (used[a] ?? '') > (used[b] ?? '') ? 1 : 0))[0];
  return oldest ? { word: oldest, brings: false } : null;
}

/** The steps of a session with their versions. `heads`: the words you have met as words. */
export function planSwaps(queue: readonly Step[], course: Course, st: LanguageState, heads: ReadonlySet<string>, today: string, from = 0): Step[] {
  if (!course.items.some((x) => x.swaps?.length)) return [...queue];
  const byCard = new Map(course.items.map((x) => [courseCard(course.lang, x.id), x])), met = wordsMet(st, course, heads, from);
  const coming = new Set(queue.flatMap((s) => (s.kind === 'meet' ? s.item.words ?? [] : [])).filter((w): w is string => !!w));
  let left = BRING_A_DAY - Object.values(st.sentences).filter((s) => s.lang === course.lang).flatMap((s) => Object.values(s.brought ?? {})).filter((at) => day(at) === today).length;
  const pick = (item: CourseItem, rec: Pick<SentenceRecord, 'swaps'> | undefined): Swap | null => {
    const x = pickSwap(item, rec, met, left > 0, coming);
    if (x?.brings) { left--; met.add(x.word); }
    return x;
  };
  return queue.map((s): Step => {
    const item = s.kind === 'meet' ? s.item : byCard.get(s.card);
    if (s.kind === 'meet') for (const w of s.item.words ?? []) if (w) met.add(w);
    if (!item?.swaps?.length || s.kind === 'bring') return s;
    const rec = s.kind === 'meet' ? undefined : st.sentences[s.card];
    const here = (k?: string) => (k && item.swaps!.some((x) => x.word === k) ? k : undefined);
    if (rec?.asked) {
      if (s.kind === 'see') return { ...s, swap: here(rec.swap) }; // after "not yet": what you did not know
      const x = pick(item, rec);
      return !x || s.kind !== 'ask' ? s : x.brings ? { kind: 'bring', card: s.card, swap: x.word, schedule: s.schedule } : { ...s, swap: x.word };
    }
    // Not asked yet: first the sentence itself. If it returns today, with another word.
    if (s.kind === 'see' && !s.then) return s;
    return { ...s, next: pick(item, { swaps: { ...rec?.swaps, '': `${today}T00:00:00` } }) ?? undefined };
  });
}
