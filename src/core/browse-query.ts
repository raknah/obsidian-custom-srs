/**
 * The browser's search, modelled on Anki's: words match anywhere in the row's text; `key:value`
 * matches a field (tag:renal, curriculum:year-4, subject:haem, group:anaemia, lang:el, is:queued); a leading
 * `-` negates; "quotes" keep spaces. Every term must hold. Case and accents are ignored. Pure.
 */
export interface Term { neg: boolean; key: string | null; value: string; /** ':' or a comparison (lapses>2, reviews<=1). */ op?: string }

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The search text as terms, folded for comparison. */
export function parseQuery(q: string): Term[] {
  const out: Term[] = [];
  const re = /(-?)(?:([a-z]+)(:|>=|<=|>|<))?(?:"([^"]*)"|(\S+))/giu;
  for (const m of q.matchAll(re)) {
    const value = fold((m[4] ?? m[5] ?? '').trim());
    if (!value && !m[2]) continue;
    out.push({ neg: m[1] === '-', key: m[2] ? m[2].toLowerCase() : null, value, ...(m[2] && m[3] !== ':' ? { op: m[3] } : {}) });
  }
  return out;
}

/** A row as the search sees it: free text, and values per field (all lower-cased by the matcher). */
export interface Searchable { text: string; fields: Record<string, readonly string[]> }

const ALIASES: Record<string, string> = { cur: 'curriculum', curricula: 'curriculum', t: 'tag', tags: 'tag', s: 'subject', g: 'group', l: 'lang', language: 'lang' };

/** Whether a row meets every term. */
export function matches(row: Searchable, terms: readonly Term[]): boolean {
  const text = fold(row.text);
  for (const t of terms) {
    let hit: boolean;
    if (!t.key) hit = text.includes(t.value);
    else {
      const key = ALIASES[t.key] ?? t.key;
      const vals = (row.fields[key] ?? []).map(fold);
      if (t.op) {
        // lapses>2, reviews<=1: numeric fields only.
        const want = Number(t.value);
        const cmp = (v: number) => (t.op === '>' ? v > want : t.op === '>=' ? v >= want : t.op === '<' ? v < want : v <= want);
        hit = Number.isFinite(want) && vals.some((v) => v !== '' && Number.isFinite(Number(v)) && cmp(Number(v)));
        if (hit === t.neg) return false;
        continue;
      }
      // tag:renal also finds renal/clinical (nested tags), as Obsidian does; is: and others match whole values.
      hit = key === 'tag' ? vals.some((v) => v === t.value || v.startsWith(`${t.value}/`)) : key === 'is' ? vals.includes(t.value) : vals.some((v) => v === t.value || v.includes(t.value));
    }
    if (hit === t.neg) return false;
  }
  return true;
}

/** Which keys each browser tab understands, for the help line. */
export const QUERY_HELP: Record<string, string> = {
  canvases: 'is:new is:learning is:due is:today is:missed is:unread is:hidden is:current · flag:red flag:any · lapses>2 · tag: curriculum: subject: group: path: · -negates (-path:individual)',
  words: 'flag:red flag:any is:new is:met is:due is:nopicture is:noaudio is:memory is:function is:basic · lapses>2 · lang: kind: tag: · -negates',
  sentences: 'flag:red flag:any is:due is:new · lang: source:mine source:generated · -negates',
  facts: 'is:new is:learning is:due is:later is:found is:aside is:check · flag:red flag:any · lapses>2 · tag: template: · -negates',
};
