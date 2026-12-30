/**
 * Poems from Wikisource: which address to ask, and what its answer holds. Pure: the plugin does the asking.
 * Wikisource keeps texts that are free of copyright and names the printed page each was read from. Only the words you
 * searches for, or the title you pick, go out. The layouts were read from real pages in German, Greek and French, 2026-12-26.
 */
export interface PoemSound { url: string; /** Its name on Wikimedia Commons. */ file: string; seconds: number }
export interface PoemPage { title: string; author: string; year: string; text: string; sound: PoemSound | null; /** Pages it lists instead of holding a poem. */ editions: string[] }

function site(lang: string): string {
  if (!/^[a-z]{2,3}(?:-[a-z]{2,8})?$/u.test(lang)) throw new Error(`no language code: ${lang || 'none'}`);
  return `https://${lang}.wikisource.org`;
}
const api = (lang: string, q: Record<string, string>) => `${site(lang)}/w/api.php?${new URLSearchParams({ ...q, format: 'json', formatversion: '2' }).toString()}`;
export const searchUrl = (lang: string, words: string): string => api(lang, { action: 'query', list: 'search', srsearch: words.trim(), srlimit: '12', srnamespace: '0' });
export const pageUrl = (lang: string, title: string): string => api(lang, { action: 'parse', page: title, prop: 'text', redirects: '1', disableeditsection: '1', disabletoc: '1' });
export const wikiLink = (lang: string, title: string): string => `[Wikisource](${site(lang)}/wiki/${encodeURIComponent(title.replace(/ /gu, '_')).replace(/[()]/gu, (c) => (c === '(' ? '%28' : '%29'))})`;

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—' };
const decode = (s: string) => s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/giu, (all: string, d?: string, x?: string, n?: string) => (d || x ? String.fromCodePoint(Math.min(0x10ffff, parseInt(d ?? x!, d ? 10 : 16))) : NAMED[n!] ?? all)).replace(/\u00a0/gu, ' ');
const bare = (html: string) => decode(html.replace(/<[^>]*>/gu, '')).replace(/\s+/gu, ' ').trim();
const letters = (s: string) => s.normalize('NFD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export function readFound(json: unknown): { title: string; snippet: string }[] {
  const all = (json as { query?: { search?: { title?: string; snippet?: string }[] } } | null)?.query?.search;
  return (Array.isArray(all) ? all : []).filter((x) => x.title).map((x) => ({ title: x.title!, snippet: bare(x.snippet ?? '') }));
}

const VOID = /^(?:br|img|hr|input|link|meta|source|wbr|col|area)$/u;
/** Not part of the poem: numbers of pages and lines, notes, players, what the page itself hides. */
const ASIDE = /class="[^"]*(?:pagenum|PageNumber|pr1pn|zeilennummer|ws-noexport|ws-pagenum|linenum|reference|noprint|ProofRead|mw-editsection)[^"]*"|style="[^"]*display:\s*none/u;

/** The text of every `poem` block, as lines; whether a line is wholly bold is kept, for the poem's own heading. */
function verses(html: string): { text: string; bold: boolean }[] {
  const out: { text: string; bold: boolean }[] = [];
  let line = '', plain = false, bold = 0, inPoem = 0, aside = 0;
  /** `was`: what surrounds a poem does not count inside it, such as a table the page is laid out with. */
  const open: { tag: string; poem: boolean; aside: boolean; was: number }[] = [];
  const end = (always: boolean) => { const t = decode(line).replace(/\s+/gu, ' ').trim(); if (t || always) out.push({ text: t, bold: !!t && !plain }); line = ''; plain = false; };
  for (const m of html.matchAll(/<(\/?)([a-z][a-z0-9]*)([^>]*)>|([^<]+)/giu)) {
    if (m[4] !== undefined) { if (inPoem && !aside) { line += m[4]; if (!bold && decode(m[4]).trim()) plain = true; } continue; }
    const tag = m[2].toLowerCase(), closes = !!m[1];
    if (tag === 'br') { if (inPoem && !aside) end(true); continue; }
    if (VOID.test(tag) || m[3].endsWith('/')) continue;
    if (!closes) {
      const isPoem = tag === 'div' && /class="(?:[^"]* )?poem(?: [^"]*)?"/u.test(m[3]), isAside = /^(?:style|script|table|audio|sup)$/u.test(tag) || ASIDE.test(m[3]);
      if (isPoem) { if (!inPoem && out.length) out.push({ text: '', bold: false }); inPoem++; }
      open.push({ tag, poem: isPoem, aside: isAside, was: aside });
      if (isPoem) aside = 0;
      if (isAside) aside++;
      if (/^(?:b|strong)$/u.test(tag)) bold++;
      continue;
    }
    let i = open.length - 1;
    while (i >= 0 && open[i].tag !== tag) i--;
    if (i < 0) continue;
    for (const x of open.splice(i)) {
      if (/^(?:b|strong)$/u.test(x.tag)) bold--;
      if (x.aside) aside--;
      if ((x.poem || x.tag === 'p') && inPoem && !aside) end(false);
      if (x.poem) { inPoem--; aside = x.was; }
    }
  }
  return out;
}

/** The titles of the pages a list of editions leads to: in each entry the first that is a text, not a scanned book, a poet or a page nobody wrote yet. */
export function editionsIn(html: string): string[] {
  const out: string[] = [];
  for (const li of html.split(/<li\b/iu).slice(1)) for (const m of li.split(/<\/li>/iu)[0].matchAll(/<a\b([^>]*)>/giu)) {
    const title = decode(/title="([^"]*)"/u.exec(m[1])?.[1] ?? '');
    if (!title || !/href="\/wiki\//u.test(m[1]) || /class="[^"]*\bnew\b/u.test(m[1]) || /^[^\s:]+:\S/u.test(title)) continue;
    if (!out.includes(title)) out.push(title);
    break;
  }
  return out.slice(0, 12);
}

/** What a page holds; null when there is no such page. `text` is empty when it has no poem. */
export function poemPage(json: unknown): PoemPage | null {
  const page = (json as { parse?: { title?: string; text?: string } } | null)?.parse;
  if (typeof page?.text !== 'string') return null;
  const html = page.text.replace(/<!--[\s\S]*?-->/gu, '');
  const by = (id: string) => bare(new RegExp(`<(\\w+)[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)</\\1>`, 'u').exec(html)?.[2] ?? '');
  const name = (page.title ?? '').split('/').pop()!.replace(/\s*\([^()]*\)$/u, '').trim(), title = by('ws-title') || name;
  let author = by('ws-author') || bare(/<span[^>]*itemprop="author"[^>]*>([\s\S]*?)<\/a>/u.exec(html)?.[1] ?? ''), year = /\d{4}/u.exec(by('ws-year'))?.[0] ?? '';
  if (/^\d+$/u.test(author)) { // some Greek pages put the year there, and the poet between the title and it
    year ||= author;
    const above = html.slice(html.indexOf('id="ws-title"'), html.indexOf('id="ws-author"'));
    author = decode(/<a\b[^>]*href="\/wiki\/[^>]*title="([^"]*)"/u.exec(above)?.[1] ?? '');
  }
  const lines = verses(html);
  // A title above the poem has nothing right under it; a first verse that gave the poem its name does, and stays.
  while (lines.length > 1 && (!lines[0].text || lines[0].bold || (!lines[1].text && [title, name].some((t) => letters(t) === letters(lines[0].text))))) lines.shift();
  const text = lines.map((l) => l.text).join('\n').replace(/\n{3,}/gu, '\n\n').trim();
  let sound: PoemSound | null = null;
  const a = /<audio\b([^>]*)>([\s\S]*?)<\/audio>/u.exec(html);
  if (a) {
    const all = [...a[2].matchAll(/<source\b([^>]*)>/gu)].map((s) => ({ src: decode(/src="([^"]*)"/u.exec(s[1])?.[1] ?? ''), mp3: /type="audio\/mpeg"/u.test(s[1]) }));
    const src = (all.find((s) => s.mp3) ?? all[0])?.src.replace(/^\/\//u, 'https://');
    if (src && /^https:\/\/upload\.wikimedia\.org\//u.test(src)) sound = { url: src, file: decode(/data-mwtitle="([^"]*)"/u.exec(a[1])?.[1] ?? src.split('/').pop()!), seconds: Number(/data-durationhint="(\d+)/u.exec(a[1])?.[1] ?? 0) };
  }
  return { title, author, year, text, sound, editions: text ? [] : editionsIn(html) };
}

/** Words made of letters of two alphabets: almost always a slip of whoever typed the page (a Latin v for a Greek ν). */
export function mixedWords(text: string): string[] {
  const out: string[] = [];
  for (const [w] of text.matchAll(/[\p{L}\p{M}]+/gu)) if ([/\p{Script=Latin}/u, /\p{Script=Greek}/u, /\p{Script=Cyrillic}/u].filter((r) => r.test(w)).length > 1 && !out.includes(w)) out.push(w);
  return out;
}
