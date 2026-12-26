/**
 * A new vocabulary card from one word you came across: what the note should be called in
 * English, the same thing in each of your languages, how it sounds in IPA, an example, and what to search pictures
 * for. Everything here is a proposal: the dialog shows it, you correct it, and only then is a note written.
 *
 * Who does what:
 *   local model   the English name, the kind of word and the picture searches
 *   DeepL         the word in your other languages (the local model if DeepL is off)
 *   Wiktionary    meanings, IPA, dictionary forms, and a check on the translations
 *   Tatoeba       example sentences written by people
 * Any of them may fail: the rest still answers, and `notes` says what is missing. No sound is fetched.
 * Pure apart from the `Http` passed in.
 */
import { LINGUA_LIBRE, USER_AGENT, ipaFromHtml, genderFromHtml, lookupWord, pluralOnly, wiktionaryPage } from './media.ts';
import { chat, quick, translate, type Http, type LlmConfig, type TranslateConfig } from './sentences.ts';
import type { Language } from './vocab.ts';

export const KINDS = ['noun', 'verb', 'adjective', 'adverb', 'function', 'other'] as const;
export type Kind = (typeof KINDS)[number];

const nfc = (s: string) => s.normalize('NFC');
const same = (a: string, b: string) => nfc(a).toLowerCase() === nfc(b).toLowerCase();
const unescape = (s: string) => s.replace(/&nbsp;|&#160;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const text = (html: string) => unescape(html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]*>/g, '')).replace(/[ \t\u200e]+/g, ' ').trim();

/**
 * The English word alone, for searching and translating: the names in the notes are made to be told apart
 * ("time (occasion)", "hour, time"), which a search or DeepL would take literally.
 */
export function plainEnglish(base: string): string {
  const first = base.split('\n')[0].replace(/\([^()]*\)/g, ' ').split(/[,;/]/)[0].replace(/\s+/g, ' ').trim();
  return first || base.split('\n')[0].trim();
}

// ---- dictionary ------------------------------------------------------------------------------------

export interface DictionaryEntry { kinds: Kind[]; meanings: string[]; /** Dictionary forms this word is a form of (μήλα -> μήλο). */ lemmas: string[]; /** Its first meaning is only "a form of". */ isForm: boolean; /** Partnerin -> Partner: a word of its own, with its own article, that the dictionary explains by the other. */ femaleOf: string | null }

const kindOf = (pos: string): Kind => {
  const p = pos.toLowerCase();
  if (/noun|proper/.test(p) && !/pronoun/.test(p)) return 'noun';
  if (/adverb/.test(p)) return 'adverb';
  if (/verb/.test(p)) return 'verb';
  if (/adjective|participle/.test(p)) return 'adjective';
  if (/article|pronoun|preposition|conjunction|particle|determiner/.test(p)) return 'function';
  return 'other';
};

/** What English Wiktionary says a word means, in one language; null if it has no such word. */
export async function dictionaryEntry(http: Http, word: string, code: string): Promise<DictionaryEntry | null> {
  const r = await http({ url: `https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(nfc(word.trim()))}`, method: 'GET', headers: { 'Api-User-Agent': USER_AGENT } });
  if (r.status >= 400) return null;
  const list = (r.json as Record<string, { partOfSpeech?: string; definitions?: { definition?: string }[] }[]> | null)?.[code];
  if (!Array.isArray(list) || !list.length) return null;
  const e: DictionaryEntry = { kinds: [], meanings: [], lemmas: [], isForm: false, femaleOf: null };
  let first = true;
  for (const p of list) {
    const k = kindOf(p.partOfSpeech ?? '');
    if (!e.kinds.includes(k)) e.kinds.push(k);
    for (const d of p.definitions ?? []) {
      const html = d.definition ?? '';
      const of = /form-of-definition-link[\s\S]*?<a[^>]*title="([^"]+)"/.exec(html)?.[1];
      const t = text(html).split('\n')[0].trim();
      if (!t) continue;
      if (of && /^(female|feminine) equivalent of/i.test(t)) { e.femaleOf ??= unescape(of); first = false; continue; }
      if (first) { e.isForm = !!of; first = false; }
      if (of) { const l = unescape(of); if (!e.lemmas.includes(l)) e.lemmas.push(l); } else if (!e.meanings.includes(t)) e.meanings.push(t);
    }
  }
  return e;
}

/** The word in one language from an English page's translation tables: dictionary forms, the first sense first. */
export function translationsFromHtml(html: string, lang: Pick<Language, 'code' | 'name'>, kind: Kind | '' = ''): string[] {
  const heads = [...html.matchAll(/<h[2-6][^>]*\bid="([^"]+)"/g)].map((m) => ({ at: m.index, kind: /^(Noun|Verb|Adjective|Adverb|Proper_noun|Pronoun|Preposition|Conjunction|Article|Determiner|Particle|Interjection|Numeral)/.test(m[1]) ? kindOf(m[1]) : null })).filter((h) => h.kind);
  const name = lang.name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rows: { kind: Kind | null; word: string }[] = [];
  let h = 0;
  for (const m of html.matchAll(new RegExp(`<li>${name}:([\\s\\S]*?)(?=<dl>|</li>)`, 'g'))) {
    while (h + 1 < heads.length && heads[h + 1].at < m.index) h++;
    const under = heads.length && heads[h].at < m.index ? heads[h].kind : null;
    for (const w of m[1].matchAll(/<span class="[^"]*" lang="([^"]+)"[^>]*>([\s\S]*?)<\/span>/g)) {
      const t = text(w[2]);
      if (w[1] === lang.code && t) rows.push({ kind: under, word: t });
    }
  }
  const right = kind ? rows.filter((r) => r.kind === kind) : [];
  return [...new Set((right.length ? right : rows).map((r) => r.word))];
}

// ---- examples --------------------------------------------------------------------------------------

export interface Example { text: string; credit: string; /** Its English, written by a person too; absent when Tatoeba has none. */ english?: string }

/** Short sentences containing the word, written by Tatoeba's volunteers: those someone has put into English first. */
export async function findExamples(http: Http, word: string, lang: Pick<Language, 'code' | 'iso3'>, n = 4): Promise<Example[]> {
  const iso3 = lang.iso3 ?? LINGUA_LIBRE[lang.code]?.iso3;
  if (!iso3) return [];
  type Found = { id: number; text: string; license?: string; user?: { username?: string } | null; translations?: { lang?: string; text?: string }[][] };
  const ask = async (more: Record<string, string>): Promise<Found[]> => {
    const q = new URLSearchParams({ from: iso3, query: `="${nfc(word)}"`, sort: 'relevance', ...more });
    const r = await http({ url: `https://tatoeba.org/en/api_v0/search?${q}`, method: 'GET', headers: { 'User-Agent': USER_AGENT } });
    return r.status >= 400 ? [] : (r.json as { results?: Found[] } | null)?.results ?? [];
  };
  let res = await ask({ to: 'eng' });
  if (!res.length) res = await ask({});
  const english = (x: Found) => (Array.isArray(x.translations) ? x.translations.flat() : []).find((t) => t?.lang === 'eng' && t.text)?.text?.trim();
  const count = (x: string) => x.trim().split(/\s+/).length;
  // Three words or more say something about the word; shorter ones (or a script without spaces) come after.
  return res.filter((x) => x.text && [...x.text].length <= 70).sort((a, b) => Number(count(b.text) >= 3) - Number(count(a.text) >= 3)).slice(0, n)
    .map((x) => ({ text: x.text.trim(), ...(english(x) ? { english: english(x) } : {}), credit: `"${x.text.trim()}": ${x.user?.username ?? 'unknown'}, ${x.license ?? 'see page'}, https://tatoeba.org/sentences/show/${x.id}` }));
}

// ---- naming (the local model) ------------------------------------------------------------------------

export interface Naming { english: string; kind: Kind; pictures: string[] }

const NAMING_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['english', 'kind', 'pictures'],
  properties: { english: { type: 'string' }, kind: { type: 'string', enum: [...KINDS] }, pictures: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'string' } } },
};

/** Ask the local model for the English name, the kind and three picture searches. Throws if it gives none. */
export async function nameWord(http: Http, cfg: LlmConfig, word: string, language: string, meanings: readonly string[]): Promise<Naming> {
  const ask = (more: Record<string, unknown>) => chat(http, cfg, [
    { role: 'system', content: "You name vocabulary cards. Reply with one JSON object only: {\"english\", \"kind\", \"pictures\"}. english: the everyday English word for the thing, action or quality, 1 to 3 words, no article, singular; a verb starts with 'to'. kind: noun, verb, adjective, adverb, function (and, of, the, with) or other. pictures: three English photo searches of 1 to 3 words each that show it concretely; for an abstract word, a scene that means it." },
    { role: 'user', content: `Word: ${word} (${language}). Dictionary: ${meanings.slice(0, 5).join('; ').slice(0, 400) || 'none'}` },
  ], 0.2, more);
  const reply = await quick(ask, { max_tokens: 300, response_format: { type: 'json_schema', json_schema: { name: 'card', strict: true, schema: NAMING_SCHEMA } } });
  const m = /\{[\s\S]*\}/.exec(reply);
  const j = (m ? JSON.parse(m[0]) : {}) as Partial<Naming>;
  let english = typeof j.english === 'string' ? j.english.replace(/\s+/g, ' ').trim() : '';
  if (english && j.kind === 'verb' && !/^to /i.test(english)) english = `to ${english}`;
  if (!english) throw new Error('the local model gave no name');
  return {
    english, kind: KINDS.includes(j.kind as Kind) ? j.kind as Kind : 'other',
    pictures: Array.isArray(j.pictures) ? [...new Set(j.pictures.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean))].slice(0, 3) : [],
  };
}

// ---- the whole proposal --------------------------------------------------------------------------------

export interface HeadwordProposal {
  code: string;
  word: string;
  /** Where the word came from. */
  source: 'typed' | 'deepl' | 'local' | 'wiktionary' | '';
  /** Wiktionary lists the same word. */
  confirmed: boolean;
  /** Other words Wiktionary gives for it. */
  options: string[];
  ipa: string;
  /** The noun's gender from Wiktionary, in English; '' when unknown or not a noun. */
  gender: string;
  examples: Example[];
}

/** `inDictionary`: Wiktionary has the word you typed. False is often a slip of the finger. */
export interface WordProposal { inDictionary: boolean; english: string; kind: Kind; meanings: string[]; pictures: string[]; words: HeadwordProposal[]; /** Set when the typed word was a form and its dictionary form was used. */ lemma: string | null; notes: string[] }

export interface LookUpConfig { languages: readonly Language[]; base: { code: string; name: string }; /** null: the dictionary names the word, and the model is asked separately (nameWord) so nothing waits for it. */ naming: LlmConfig | null; translate: TranslateConfig }

const attempt = async <T>(p: Promise<T>, otherwise: T, failed?: (e: Error) => void): Promise<T> => { try { return await p; } catch (e) { failed?.(e as Error); return otherwise; } };
/** The article a dictionary's gender gives. Never the local model's: it is often wrong ("das Leuchtturm"). */
const ARTICLE: Record<string, Record<string, string>> = { el: { masculine: 'ο', feminine: 'η', neuter: 'το' }, de: { masculine: 'der', feminine: 'die', neuter: 'das' } };
export const articleFor = (code: string, gender: string): string => ARTICLE[code]?.[gender] ?? '';
const hasWord = (phrase: string, w: string) => nfc(phrase).toLowerCase().split(/\s+/).includes(nfc(w).toLowerCase());

/**
 * Look one word up. `from` is the language it was typed in: one of your, or the base language.
 * Nouns are asked for with "the", so the article comes back. Other words are asked of Wiktionary first, because
 * a translator inflects them ("to run" comes back as "να τρέξω", "red" as "κόκκινο") and a dictionary does not.
 */
export async function lookUp(web: Http, cfg: LookUpConfig, typed: string, from: { code: string; name: string; deepl?: string }): Promise<WordProposal> {
  // Each address is asked once, so what is started early below is not asked again when it is needed.
  const asked = new Map<string, ReturnType<Http>>();
  const http: Http = (r) => {
    if (r.method !== 'GET') return web(r);
    let a = asked.get(r.url);
    if (!a) { a = web(r); asked.set(r.url, a); }
    return a;
  };
  const notes: string[] = [];
  const isBase = from.code === cfg.base.code;
  const eng = cfg.base.code === 'en';
  let word = nfc(typed.trim().replace(/\s+/g, ' '));
  let lemma: string | null = null;
  const plain = isBase ? plainEnglish(word) : lookupWord(word);
  // Examples are the slowest answer, so they are asked for while the dictionary is read.
  const mine = cfg.languages.find((l) => l.code === from.code);
  if (!isBase && mine && plain) { void findExamples(http, plain, mine).catch(() => []); void wiktionaryPage(http, plain).catch(() => null); }
  let entry = eng ? await attempt(dictionaryEntry(http, isBase ? plain.replace(/^to /i, '') : plain, from.code), null, (e) => notes.push(`Wiktionary: ${e.message}`)) : null;
  if (!isBase && entry?.isForm && entry.lemmas.length) {
    const next = await attempt(dictionaryEntry(http, entry.lemmas[0], from.code), null);
    if (next) { lemma = entry.lemmas[0]; word = lemma; entry = next; }
  } else if (!isBase && entry?.femaleOf && !entry.meanings.length) {
    const other = await attempt(dictionaryEntry(http, entry.femaleOf, from.code), null);
    if (other) entry = { ...entry, meanings: other.meanings.map((m) => `female ${plainEnglish(m)}`) };
  }

  let naming = cfg.naming && await attempt<Naming | null>(nameWord(http, cfg.naming, word, from.name, entry?.meanings ?? []), null, (e) => notes.push(`Local model: ${e.message}`));
  if (isBase) naming = { english: word, kind: naming?.kind ?? entry?.kinds[0] ?? 'other', pictures: naming?.pictures ?? [] };
  if (!naming) {
    const gloss = entry?.meanings[0] ? plainEnglish(entry.meanings[0]) : '';
    const english = gloss || (await attempt(translate(http, cfg.translate, word, from, cfg.base), { text: '', service: 'local' as const }, (e) => notes.push(`Translation: ${e.message}`))).text.replace(/[.!]$/, '').replace(/^the /i, '').toLowerCase();
    const kind = entry?.kinds[0] ?? 'other';
    naming = { english: kind === 'verb' && english && !/^to /i.test(english) ? `to ${english}` : english, kind, pictures: [] };
  }
  const en = plainEnglish(naming.english);
  const kind = naming.kind;
  // A thing is best found by its own name; the model's ideas follow, and lead for actions and abstract words.
  const own = en.replace(/^to /, '');
  const pictures = own && (kind === 'noun' || !naming.pictures.length) ? [...new Set([own, ...naming.pictures])] : naming.pictures;

  const page = eng && en ? await translationsPage(http, en) : null;
  // μήλα is also a word of its own ("dodgeball"), but if "apple" is μήλο, you meant μήλο.
  if (!isBase && !lemma && page && entry?.lemmas.length) {
    const listed = translationsFromHtml(page, from, kind);
    const l = !listed.some((x) => same(x, plain)) && entry.lemmas.find((x) => listed.some((y) => same(x, y)));
    if (l) { lemma = l; word = l; entry = await attempt(dictionaryEntry(http, l, from.code), entry) ?? entry; }
  }
  const words = await Promise.all(cfg.languages.filter((l) => l.code).map((l) => proposeWord(http, cfg, { english: naming.english, kind, page, typed: !isBase && l.code === from.code ? word : null }, l, notes)));
  return { inDictionary: !!entry, english: naming.english, kind, meanings: entry?.meanings.slice(0, 5) ?? [], pictures, words, lemma, notes: [...new Set(notes)] };
}

/** English Wiktionary's page with the translation tables of a word. */
export async function translationsPage(http: Http, english: string): Promise<string | null> {
  const bare = plainEnglish(english).replace(/^to /i, '');
  const page = await attempt(wiktionaryPage(http, bare), null);
  // Common words keep their translations on a page of their own ("run/translations").
  return page?.includes('/translations#') ? await attempt(wiktionaryPage(http, `${bare}/translations`), page) ?? page : page;
}

/**
 * One thing in one language: the word, how it sounds, its gender and examples. `typed` is the word itself when it was
 * typed in this language. Whatever fails is told in `notes`.
 */
export async function proposeWord(http: Http, cfg: Pick<LookUpConfig, 'base' | 'translate'>, w: { english: string; kind: Kind; page: string | null; typed: string | null }, l: Language, notes: string[] = []): Promise<HeadwordProposal> {
  const { kind, page } = w, eng = cfg.base.code === 'en', en = plainEnglish(w.english);
  const listed = page ? translationsFromHtml(page, l, kind) : [];
  const mine = w.typed !== null;
  const p: HeadwordProposal = { code: l.code, word: w.typed ?? '', source: mine ? 'typed' : '', confirmed: false, options: [], ipa: '', gender: '', examples: [] };
  const ask = async (q: string) => {
    const t = await attempt(translate(http, cfg.translate, q, cfg.base, l), null, (e) => notes.push(`${l.name}: ${e.message}`));
    if (t?.note && !notes.includes(`Translation: ${t.note}`)) notes.push(`Translation: ${t.note}`);
    return t && t.text.trim() ? { word: t.text.replace(/[.!]$/, '').trim(), source: t.service } : null;
  };
  if (en && kind === 'noun' && !mine) {
    const t = await ask(eng ? `the ${en}` : en);
    // The local model invents endings ("die Apfels"): the dictionary's word is safer, without its article.
    // It also gets articles wrong, and a wrong gender learnt is hard to unlearn: its
    // article is never kept when a dictionary has the word. DeepL's is.
    if (t?.source === 'local') {
      const inDict = listed.find((x) => same(x, lookupWord(t.word)) || same(x, t.word));
      if (inDict || !listed.length) { p.word = inDict ?? t.word; p.source = 'local'; }
    } else if (t) { p.word = t.word; p.source = t.source; }
    if (!p.word && listed.length) { p.word = listed[0]; p.source = 'wiktionary'; }
  } else if (en && !mine) {
    if (listed.length) { p.word = listed[0]; p.source = 'wiktionary'; } else { const t = await ask(en); if (t) { p.word = t.word; p.source = t.source; } }
  }
  const bare = lookupWord(p.word);
  p.confirmed = p.source !== 'wiktionary' && listed.some((x) => same(x, bare) || same(x, p.word));
  p.options = listed.filter((x) => !same(x, bare) && !same(x, p.word)).slice(0, 5);
  if (bare) {
    const [html, ex] = await Promise.all([attempt(wiktionaryPage(http, bare), null), attempt(findExamples(http, bare, l), [])]);
    p.ipa = html ? ipaFromHtml(html, l.name) ?? '' : '';
    p.gender = html && kind === 'noun' ? genderFromHtml(html, l.name) : '';
    p.examples = ex;
    // One word and one gender: the article is certain. Words used only in the plural have another one.
    if (html && kind === 'noun' && !/[\s'’]/.test(p.word) && !pluralOnly(html, l.name)) { const a = articleFor(l.code, p.gender); if (a) p.word = `${a} ${p.word}`; }
    // For the word you typed, a translation is only good for its article, and only DeepL's.
    if (mine && en && kind === 'noun' && p.word === w.typed && !/\s/.test(w.typed) && cfg.translate.deeplKey.trim()) {
      const t = await ask(eng ? `the ${en}` : en);
      if (t?.source === 'deepl' && hasWord(t.word, w.typed)) p.word = t.word;
    }
  }
  return p;
}
