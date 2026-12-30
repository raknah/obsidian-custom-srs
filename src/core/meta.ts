/**
 * What the plugin reads from a canvas's frontmatter (`metadata.frontmatter`, the place Advanced Canvas chose
 * for it): its tags, for study by tag, the `srs: hide` key, and its `curriculum` labels. Read only.
 */
type Json = Record<string, unknown>;

/** A canvas's frontmatter, or an empty object. */
export function frontmatterOf(json: Json): Json {
  const meta = json.metadata;
  const fm = meta && typeof meta === 'object' ? (meta as Json).frontmatter : undefined;
  return fm && typeof fm === 'object' && !Array.isArray(fm) ? (fm as Json) : {};
}

/** `#Immunology` and `immunology` are the same tag. */
export function normTag(t: string): string { return t.trim().replace(/^#+/, '').toLowerCase(); }

/** A `tags` value as written, without '#': a list, or text with commas or spaces between the tags. */
export function tagList(raw: unknown): string[] {
  const parts = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? raw.split(/[,\s]+/) : [];
  return parts.map((t) => t.trim().replace(/^#+/, '')).filter(Boolean);
}

/** Tags as a sorted, de-duplicated list. */
export function canvasTags(json: Json): string[] {
  return [...new Set(tagList(frontmatterOf(json).tags).map(normTag))].sort();
}

/** `srs: hide` (any case; a one-item list from the properties panel also counts). Anything else: shown. */
export function hiddenByFrontmatter(json: Json): boolean {
  const v = frontmatterOf(json).srs;
  const one: unknown = Array.isArray(v) && v.length === 1 ? v[0] : v;
  return typeof one === 'string' && one.trim().toLowerCase() === 'hide';
}

/** A curriculum label as stored and compared: 'Year 4', 'year_4' and 'year-4' are the same. */
export function normCurriculum(c: string): string { return c.trim().toLowerCase().replace(/[\s_]+/g, '-'); }

/** The canvas's `curriculum` frontmatter (a string, a comma-separated string or a list), normalised and sorted. Empty: unlabelled. */
export function canvasCurricula(json: Json): string[] {
  const raw = frontmatterOf(json).curriculum;
  const parts = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? raw.split(',') : [];
  return [...new Set(parts.map(normCurriculum).filter(Boolean))].sort();
}

/** True when the canvas carries every wanted tag (an empty filter matches everything). */
/** Whether a canvas carries every wanted tag, itself or nested under it (renal also takes renal/clinical), as Obsidian's search does. */
export function carriesTags(tags: readonly string[], wanted: readonly string[]): boolean {
  return wanted.every((w) => { const n = normTag(w); return tags.some((t) => t === n || t.startsWith(`${n}/`)); });
}

/** Whether every wanted tag is there exactly. For a tag that also covers its nested ones, use carriesTags. */
export function hasAllTags(tags: readonly string[], wanted: readonly string[]): boolean {
  return wanted.every((w) => tags.includes(normTag(w)));
}
