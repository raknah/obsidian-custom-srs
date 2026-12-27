/** Which dictionaries are asked for a word, in which order, and what is asked when none of them has it. Pure: whoever calls brings the sources. */
import { USER_AGENT } from './media.ts';
import { sentences } from './note-text.ts';
import type { Http } from './sentences.ts';
import type { Meaning } from './word-meaning.ts';

export type SourceId = Meaning['source'];
export interface Source { id: SourceId; on: boolean }
/** DEFAULT: nothing is sent if the Mac knows the word; Wikipedia, which knows the most terms of a field, comes after the dictionary proper. */
export const DEFAULT_SOURCES: Source[] = [{ id: 'mac', on: true }, { id: 'wiktionary', on: true }, { id: 'wikipedia', on: true }];

/** What was saved, in its order; a source that is newer than the settings is on, at the end. */
export function sourcesOf(saved: unknown): Source[] {
  const all = (Array.isArray(saved) ? saved : []).filter((s): s is Source => DEFAULT_SOURCES.some((d) => d.id === (s as Source | null)?.id));
  const out = all.filter((s, i) => all.findIndex((x) => x.id === s.id) === i).map((s) => ({ id: s.id, on: s.on !== false }));
  return [...out, ...DEFAULT_SOURCES.filter((d) => !out.some((s) => s.id === d.id))];
}

/** English words a rare one is made from, the likeliest first: subitist, subitism. Only endings that keep the meaning. */
const KIN: [RegExp, string[]][] = [
  [/istic(?:al|ally|s)?$/, ['ism', 'ist']], [/ists?$/, ['ism']], [/isms$/, ['ism']],
  [/ically$/, ['ic', 'ical']], [/ily$/, ['y']], [/ly$/, ['']], [/iness$/, ['y']], [/ness$/, ['']],
  [/ies$/, ['y']], [/ses$/, ['sis', 's', 'se']], [/(x|z|ch|sh)es$/, ['$1']], [/([^s])s$/, ['$1']],
];
export function kin(word: string): string[] {
  const w = word.toLowerCase(), rule = KIN.find(([end]) => end.test(w));
  return rule ? rule[1].map((to) => w.replace(rule[0], to)).filter((k) => k.length > (k.endsWith('ism') ? 5 : 3) && k !== w) : [];
}

const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** Two sentences, or one if two are long; a very long one ends at a word. */
function opening(text: string, most = 400): string {
  const all = sentences(text.trim()), two = all.slice(0, 2).join(' ').trim(), t = two.length <= most ? two : all[0].trim();
  return t.length <= most ? t : `${t.slice(0, most).replace(/\s+\S*$/, '')} …`;
}
/** The beginning of the Wikipedia article that has this name, or that the name leads to. Null: there is none, or only a list of what it can mean. */
export async function wikipedia(http: Http, word: string, code: string): Promise<Meaning | null> {
  const r = await http({ url: `https://${code}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(word.trim().replace(/ /g, '_'))}`, method: 'GET', headers: { 'Api-User-Agent': USER_AGENT } });
  if (r.status === 404) return null;
  if (r.status >= 400) throw new Error(`Wikipedia answered ${r.status}`);
  const j = r.json as { type?: string; title?: string; extract?: string } | null;
  const text = j?.type === 'standard' ? opening(j.extract ?? '') : '';
  if (!text) return null;
  // The name may lead to an article about something wider, which then says so itself.
  const about = j!.title && !fold(`${j!.title} ${text}`).includes(fold(word.trim())) ? `${j!.title}: ` : '';
  return { word: word.trim(), pos: '', ipa: '', senses: [about + text], source: 'wikipedia' };
}

/** The first answer. Null: every source was asked and none has it. An error: none has it, and one could not be asked. */
export async function lookUp(word: string, ask: Record<SourceId, (word: string) => Promise<Meaning | null>>, sources: Source[], english: boolean): Promise<Meaning | null> {
  let order = sources.filter((s) => s.on).map((s) => s.id);
  const failed: Error[] = [];
  const first = async (w: string): Promise<Meaning | null> => {
    for (const id of order) {
      try { const m = await ask[id](w); if (m) return m; } catch (e) { failed.push(e instanceof Error ? e : new Error(String(e))); order = order.filter((x) => x !== id); } // once is enough to wait for it
    }
    return null;
  };
  const m = await first(word);
  if (m) return m;
  for (const k of english ? kin(word) : []) { const r = await first(k); if (r) return { ...r, word, from: r.from ?? r.word, pos: '', ipa: '' }; }
  if (failed.length) throw failed[0];
  return null;
}
