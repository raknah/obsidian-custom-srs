/**
 * Pictures, sound and IPA helpers. All on demand: each function returns candidates,
 * you pick, and only then does the plugin download the file into the vault with its credit.
 * Pure apart from the `Http` passed in (tests stub it).
 *
 * Sources:
 *   audio    Wikimedia Commons: Lingua Libre recordings `LL-Q<n> (<iso3>)-<speaker>-<word>.<ext>`, and
 *            Wiktionary-style `<Code>-<word>.<ext>` files (e.g. `El-μήλο.ogg`).
 *   sounds   the thing's own sound (a bark): Commons, or Freesound through Openverse when you ask.
 *   pictures Openverse (CC-licensed images, anonymous API) or Wikimedia Commons file search.
 *   IPA      English Wiktionary's rendered page: the first IPA in the language's section.
 * Only the word goes out, with a generic client name (no user details).
 */
import type { Http } from './sentences.ts';

export const USER_AGENT = 'CustomSRS-Obsidian-plugin/0.1 (vocabulary helper)';

export interface MediaCandidate {
  kind: 'audio' | 'picture';
  /** Where to download the file from. */
  url: string;
  /** A small preview (pictures), else the file itself. */
  preview: string;
  /** A version about 1000 px wide, when the source offers one: enough for a card, where an original can be tens of megabytes. */
  medium?: string;
  /** File extension to save with. */
  ext: string;
  title: string;
  author: string;
  licence: string;
  /** Page describing the file (for the credit). */
  page: string;
  source: 'commons' | 'lingualibre' | 'openverse' | 'freesound' | 'own';
  /** Length in seconds, when the source says (sounds). */
  seconds?: number;
  /** Lingua Libre: recorded by a native volunteer. */
  native?: boolean;
}

/**
 * Lingua Libre names files `LL-Q<Wikidata id of the language> (<ISO 639-3>)`. Commons search needs the whole
 * prefix (checked 2026-12-21: `intitle:"(ell)"` alone finds nothing). el, de, fr, ca seen on Commons that day;
 * the rest are Wikidata ids from memory (INFERENCE): a wrong one finds nothing, it cannot find a wrong file.
 * A language not listed can set `iso3` and `lingualibre` (the Q id) itself.
 */
export const LINGUA_LIBRE: Record<string, { iso3: string; q: string }> = {
  el: { iso3: 'ell', q: 'Q9129' }, de: { iso3: 'deu', q: 'Q188' }, fr: { iso3: 'fra', q: 'Q150' }, ca: { iso3: 'cat', q: 'Q7026' },
  es: { iso3: 'spa', q: 'Q1321' }, it: { iso3: 'ita', q: 'Q652' }, en: { iso3: 'eng', q: 'Q1860' }, pt: { iso3: 'por', q: 'Q5146' },
  ru: { iso3: 'rus', q: 'Q7737' }, nl: { iso3: 'nld', q: 'Q7411' }, pl: { iso3: 'pol', q: 'Q809' }, sv: { iso3: 'swe', q: 'Q9027' },
  ja: { iso3: 'jpn', q: 'Q5287' }, ar: { iso3: 'ara', q: 'Q13955' }, tr: { iso3: 'tur', q: 'Q256' }, uk: { iso3: 'ukr', q: 'Q8798' },
  cs: { iso3: 'ces', q: 'Q9056' }, fi: { iso3: 'fin', q: 'Q1412' }, he: { iso3: 'heb', q: 'Q9288' }, hu: { iso3: 'hun', q: 'Q9067' },
};

const stripTags = (s: string) => s.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
const ext = (name: string) => (/\.([a-z0-9]{2,5})$/i.exec(name)?.[1] ?? 'bin').toLowerCase();
const nfc = (s: string) => s.normalize('NFC');

/** The word to look up: the headword without a leading article, i.e. its longest word (ties: the last). */
export function lookupWord(headword: string): string {
  const ws = headword.trim().split(/\s+/);
  if (ws.length === 1) return ws[0];
  return ws.reduce((best, w) => ([...w].length >= [...best].length ? w : best), '');
}

interface CommonsPage { title: string; index?: number; imageinfo?: { url: string; duration?: number; thumburl?: string; responsiveUrls?: Record<string, string>; descriptionurl: string; extmetadata?: Record<string, { value: string }> }[] }

async function commonsInfo(http: Http, params: Record<string, string>): Promise<CommonsPage[]> {
  const q = new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', prop: 'imageinfo', iiprop: 'url|extmetadata', iiextmetadatafilter: 'Artist|LicenseShortName', origin: '*', ...params });
  const r = await http({ url: `https://commons.wikimedia.org/w/api.php?${q}`, method: 'GET', headers: { 'Api-User-Agent': USER_AGENT } });
  if (r.status >= 400) throw new Error(`Wikimedia Commons answered ${r.status}`);
  // A busy search answers 200 with an error inside: that is not "nothing found".
  const err = (r.json as { error?: { info?: string } } | null)?.error;
  if (err) throw new Error(`Wikimedia Commons: ${err.info ?? 'error'}`);
  return ((r.json as { query?: { pages?: CommonsPage[] } })?.query?.pages ?? []).filter((p) => p.imageinfo?.length);
}

function commonsCandidate(p: CommonsPage, kind: 'audio' | 'picture'): MediaCandidate {
  const ii = p.imageinfo![0];
  const md = ii.extmetadata ?? {};
  const native = /^File:LL-Q\d+ /.test(p.title);
  // Twice the 400 px asked for, in the size Wikimedia keeps ready. A TIFF's is a JPEG.
  const medium = kind === 'picture' ? ii.responsiveUrls?.['2'] : undefined;
  return {
    kind, url: ii.url, preview: ii.thumburl ?? ii.url, ...(medium ? { medium } : {}), ext: ext(medium ? medium.split('?')[0] : p.title), title: p.title.replace(/^File:/, ''),
    author: stripTags(md.Artist?.value ?? '').replace(/^No machine-readable author provided\.\s*(.+?) assumed\b.*$/su, '$1') || 'unknown', licence: stripTags(md.LicenseShortName?.value ?? '') || 'see page',
    page: ii.descriptionurl, source: native ? 'lingualibre' : 'commons', native,
  };
}

/**
 * Recordings on Commons: Lingua Libre (native volunteers) first, then Wiktionary-style files (`El-μήλο.ogg`).
 * A Lingua Libre file counts when its word part is the looked-up word or the whole headword (`der Apfel`).
 */
export async function findAudio(http: Http, headword: string, code: string, ll: { iso3?: string; q?: string } = {}): Promise<MediaCandidate[]> {
  const h = nfc(headword.trim()), w = nfc(lookupWord(headword));
  const iso3 = ll.iso3 ?? LINGUA_LIBRE[code]?.iso3, q = ll.q ?? LINGUA_LIBRE[code]?.q;
  const out: MediaCandidate[] = [];
  if (iso3 && q) {
    const pages = await commonsInfo(http, { generator: 'search', gsrnamespace: '6', gsrlimit: '20', gsrsearch: `intitle:"LL-${q} (${iso3})" intitle:"${w}"` });
    for (const p of pages) {
      const t = nfc(p.title);
      const e = ext(t);
      if (t.startsWith(`File:LL-${q} (${iso3})-`) && (t.endsWith(`-${w}.${e}`) || t.endsWith(`-${h}.${e}`))) out.push(commonsCandidate(p, 'audio'));
    }
  }
  const prefix = code.charAt(0).toUpperCase() + code.slice(1);
  const titles = [...new Set([w, h])].flatMap((x) => ['ogg', 'oga', 'mp3', 'wav', 'flac'].map((e2) => `File:${prefix}-${x}.${e2}`)).join('|');
  for (const p of await commonsInfo(http, { titles })) out.push(commonsCandidate(p, 'audio'));
  return out;
}

/** One recording on Commons by its name, with whoever read it and the licence; null when it is not there. */
export async function commonsSound(http: Http, file: string): Promise<MediaCandidate | null> {
  const [p] = await commonsInfo(http, { titles: `File:${file}` });
  return p ? commonsCandidate(p, 'audio') : null;
}

/** A thing's own sound is short: anything longer is a soundscape or a song. */
const SOUND_MAX = 30;

/** The thing's own sound, no words in it, from Commons: no limit on searches, so it can run by itself. */
export async function findSounds(http: Http, query: string, n = 6): Promise<MediaCandidate[]> {
  const pages = await commonsInfo(http, { generator: 'search', gsrnamespace: '6', gsrlimit: '40', gsrsearch: `${query} sound filetype:audio -intitle:LL -intitle:pronunciation`, iiprop: 'url|extmetadata|size' });
  // Commons returns the pages in any order; `index` is the search's. Names like `Sv-hund.ogg` are recordings of words.
  return pages.sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map((p) => ({ ...commonsCandidate(p, 'audio'), seconds: p.imageinfo![0].duration }))
    .filter((c) => !!c.seconds && c.seconds <= SOUND_MAX && c.ext !== 'mid' && !/^[A-Z][a-z]{1,2}-/.test(c.title)).slice(0, n);
}

/** The same from Freesound, which has far more, through Openverse: ten searches a day, so only when you ask. */
export async function findSoundsFreesound(http: Http, query: string, n = 6): Promise<MediaCandidate[]> {
  const q = new URLSearchParams({ q: query, source: 'freesound', page_size: '20', mature: 'false' });
  const r = await http({ url: `https://api.openverse.org/v1/audio/?${q}`, method: 'GET', headers: { 'User-Agent': USER_AGENT } });
  if (r.status === 429) throw new Error('Freesound is searched through Openverse, which allows ten searches a day: use Wikimedia, or try again tomorrow');
  if (r.status >= 400) throw new Error(`Openverse answered ${r.status}`);
  const res = (r.json as { results?: Record<string, unknown>[] })?.results ?? [];
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const got = res.filter((x) => str(x.url) && Number(x.duration) > 0 && Number(x.duration) <= SOUND_MAX * 1000).map((x) => ({
    kind: 'audio' as const, url: str(x.url), preview: str(x.url), ext: knownExt('audio', str(x.filetype), str(x.url)),
    title: str(x.title) || query, author: str(x.creator) || 'unknown', licence: `${str(x.license).toUpperCase()} ${str(x.license_version)}`.trim() || 'see page',
    page: str(x.foreign_landing_url) || str(x.url), source: 'freesound' as const, seconds: Number(x.duration) / 1000,
  })).filter((c) => c.ext);
  // The search's own order, but what is over ten seconds after what is not.
  return [...got.filter((x) => x.seconds <= 10), ...got.filter((x) => x.seconds > 10)].slice(0, n);
}

/** What a file you paste or drops is, by its type and else its name; null for anything a card cannot show or play. */
export function ownFileKind(name: string, type: string): { kind: 'picture' | 'audio'; ext: string } | null {
  const byType: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'image/svg+xml': 'svg',
    'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/ogg': 'ogg', 'audio/flac': 'flac', 'audio/aac': 'aac', 'audio/webm': 'webm' };
  const e = byType[type.split(';')[0].trim().toLowerCase()] ?? ext(name).replace('jpeg', 'jpg');
  if (/^(png|jpg|webp|gif|avif|svg)$/.test(e)) return { kind: 'picture', ext: e };
  if (/^(mp3|wav|m4a|ogg|oga|opus|flac|aac|webm)$/.test(e)) return { kind: 'audio', ext: e };
  return null;
}

/** The file type a catalogue gives, else its address: only one a card can show or play, else ''. It goes into a file
 *  name in the vault, so what a catalogue says is never taken as it is. */
function knownExt(kind: 'picture' | 'audio', type: unknown, url: string): string {
  for (const e of [typeof type === 'string' ? type.toLowerCase() : '', ext(url.split(/[?#]/)[0])]) {
    const k = /^[a-z0-9]+$/.test(e) ? ownFileKind(`x.${e}`, '') : null;
    if (k?.kind === kind) return k.ext;
  }
  return '';
}

/** Largest file taken from the web, in MB (DEFAULT). */
const MAX_MB = 50;
/** Why what a server sent is not to be saved as a picture or a sound; null when it may be. */
export function downloadProblem(contentType: string, bytes: number): string | null {
  const t = contentType.split(';')[0].trim().toLowerCase();
  if (!bytes) return 'the file is empty';
  if (bytes > MAX_MB * 1024 * 1024) return `the file is ${Math.round(bytes / 1024 / 1024)} MB (${MAX_MB} at most)`;
  if (t && !/^(image|audio|video)\//.test(t) && !['application/ogg', 'application/octet-stream', 'binary/octet-stream'].includes(t)) return `the address gave ${t}, not a picture or a sound`;
  return null;
}

/** Pictures from Openverse (licences that allow reuse). Searched with the English word. */
export async function findPicturesOpenverse(http: Http, query: string, n = 12): Promise<MediaCandidate[]> {
  const q = new URLSearchParams({ q: query, page_size: String(n), mature: 'false' });
  const r = await http({ url: `https://api.openverse.org/v1/images/?${q}`, method: 'GET', headers: { 'User-Agent': USER_AGENT } });
  if (r.status === 429) throw new Error('Openverse allows only a few searches a day without an account: use Wikimedia, or try again tomorrow');
  if (r.status >= 400) throw new Error(`Openverse answered ${r.status}`);
  const res = (r.json as { results?: Record<string, string>[] })?.results ?? [];
  return res.filter((x) => x.url).map((x) => ({
    kind: 'picture' as const, url: x.url, preview: x.thumbnail || x.url, ext: knownExt('picture', x.filetype, x.url) || 'jpg',
    title: x.title || query, author: x.creator || 'unknown', licence: `${(x.license || '').toUpperCase()} ${x.license_version || ''}`.trim() || 'see page',
    page: x.foreign_landing_url || x.url, source: 'openverse' as const,
  }));
}

/** Pictures from Wikimedia Commons file search (bitmaps only, thumbnails 400 px wide). */
export async function findPicturesCommons(http: Http, query: string, n = 12): Promise<MediaCandidate[]> {
  const pages = await commonsInfo(http, { generator: 'search', gsrnamespace: '6', gsrlimit: String(n), gsrsearch: `${query} filetype:bitmap`, iiurlwidth: '400' });
  return pages.map((p) => commonsCandidate(p, 'picture'));
}

/** The pictures that lead the Wikipedia articles matching the words: few, but of the thing itself. Free licences only. */
async function findPicturesWikipedia(http: Http, query: string, n = 6): Promise<MediaCandidate[]> {
  const q = new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', generator: 'search', gsrsearch: query, gsrlimit: String(n + 4), prop: 'pageimages', piprop: 'name', pilimit: 'max', pilicense: 'free', origin: '*' });
  const r = await http({ url: `https://en.wikipedia.org/w/api.php?${q}`, method: 'GET', headers: { 'Api-User-Agent': USER_AGENT } });
  if (r.status >= 400) throw new Error(`Wikipedia answered ${r.status}`);
  const pages = ((r.json as { query?: { pages?: { index?: number; pageimage?: string }[] } })?.query?.pages ?? []).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  // Drawings (SVG) are mostly logos and flags.
  const names = [...new Set(pages.map((p) => p.pageimage).filter((x): x is string => !!x && /\.(jpe?g|png|webp)$/i.test(x)))].slice(0, n);
  if (!names.length) return [];
  const key = (t: string) => nfc(t.replace(/^File:/, '').replace(/_/g, ' '));
  const info = await commonsInfo(http, { titles: names.map((x) => `File:${x}`).join('|'), iiurlwidth: '400' });
  const at = new Map(info.map((p) => [key(p.title), p]));
  return names.map((x) => at.get(key(x))).filter((p): p is CommonsPage => !!p).map((p) => commonsCandidate(p, 'picture'));
}

/**
 * Wikipedia's lead pictures, then Commons files. Commons wants every word to match, so a scene that finds
 * nothing ("person running on track") is asked again without its last word, down to one.
 */
export async function findPictures(http: Http, query: string, n = 18): Promise<MediaCandidate[]> {
  const commons = async () => {
    for (let ws = query.trim().split(/\s+/); ws.length; ws = ws.slice(0, -1)) {
      const r = await findPicturesCommons(http, ws.join(' '), n);
      if (r.length) return r;
    }
    return [];
  };
  const got = await Promise.allSettled([findPicturesWikipedia(http, query), commons()]);
  if (got.every((g) => g.status === 'rejected')) throw (got[1] as PromiseRejectedResult).reason;
  const seen = new Set<string>();
  return got.flatMap((g) => (g.status === 'fulfilled' ? g.value : [])).filter((c) => !seen.has(c.url) && !!seen.add(c.url)).slice(0, n);
}

/** A word's page on English Wiktionary, rendered; null if there is none. */
export async function wiktionaryPage(http: Http, word: string): Promise<string | null> {
  const q = new URLSearchParams({ action: 'parse', page: nfc(word.trim()), prop: 'text', format: 'json', formatversion: '2', redirects: '1', origin: '*' });
  const r = await http({ url: `https://en.wiktionary.org/w/api.php?${q}`, method: 'GET', headers: { 'Api-User-Agent': USER_AGENT } });
  if (r.status >= 400) return null;
  const html = (r.json as { parse?: { text?: string } })?.parse?.text;
  return typeof html === 'string' ? html : null;
}

/** The first IPA in the language's section of the word's English Wiktionary page, without slashes; null if none. */
export async function findIpa(http: Http, word: string, languageName: string): Promise<string | null> {
  const html = await wiktionaryPage(http, word);
  return html ? ipaFromHtml(html, languageName) : null;
}

/** One language's part of a rendered Wiktionary page; null if the page has none. */
function languageSection(html: string, languageName: string): string | null {
  const id = languageName.trim().replace(/ /g, '_');
  const start = html.search(new RegExp(`<h2[^>]*\\bid="${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
  if (start < 0) return null;
  const rest = html.slice(start + 4);
  const end = rest.search(/<h2[\s>]/);
  return end < 0 ? rest : rest.slice(0, end);
}

/** The gender a rendered Wiktionary page gives in the headword line of the language's first noun ("masculine"); '' if none. */
export function genderFromHtml(html: string, languageName: string): string {
  const sec = languageSection(html, languageName) ?? '';
  const noun = sec.search(/<h[3-6][^>]*\bid="Noun/);
  if (noun < 0) return '';
  // The headword line ends where the numbered meanings start: later genders belong to related words.
  const line = sec.slice(noun).split(/<ol[\s>]/)[0];
  return [...new Set([...line.matchAll(/<abbr title="(\w+) gender"/g)].map((m) => m[1]))].join(' or ');
}

/** Whether a noun has only a plural (τα λεφτά, die Eltern): its gender then does not give its article. */
export function pluralOnly(html: string, languageName: string): boolean {
  const sec = languageSection(html, languageName) ?? '', noun = sec.search(/<h[3-6][^>]*\bid="Noun/);
  return noun >= 0 && /<abbr title="plural number"/.test(sec.slice(noun).split(/<ol[\s>]/)[0]);
}

/** The IPA from a rendered Wiktionary page (exported for tests). */
export function ipaFromHtml(html: string, languageName: string): string | null {
  const sec = languageSection(html, languageName);
  if (sec === null) return null;
  for (const m of sec.matchAll(/<span class="IPA[^"]*"[^>]*>([\s\S]*?)<\/span>/g)) {
    const t = stripTags(m[1]);
    const ipa = /^[/[](.+)[/\]]$/.exec(t)?.[1];
    if (ipa) return ipa.trim();
  }
  return null;
}

/** A file name for a saved file: the English word, the source, a short id, so it is findable and unique. */
export function mediaFileName(english: string, c: Pick<MediaCandidate, 'source' | 'url' | 'ext'>, hash: (s: string) => string): string {
  if (!/^[a-z0-9]+$/.test(c.ext) || !(ownFileKind(`x.${c.ext}`, '') || c.ext === 'tif' || c.ext === 'tiff')) throw new Error(`a .${c.ext} file is not a picture or a sound`);
  const base = english.replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim() || 'concept';
  return `${base} ${c.source} ${hash(c.url).slice(0, 6)}.${c.ext}`;
}

/** The credit line stored in `media-credits`. */
export function creditLine(file: string, c: Pick<MediaCandidate, 'author' | 'licence' | 'page'>): string {
  return `${file}: ${c.author}, ${c.licence}, ${c.page}`;
}
