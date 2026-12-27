// A vault of notes with the language cards on it, for the tests of the Obsidian side (stubbed: tests/adapter.ts).
import { adapter, TFile } from './adapter.ts';

export const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const { LanguageCards } = adapter<{ LanguageCards: new (p: unknown) => any }>('src/obsidian/language.ts');
const fmOf = (t: string) => { const m = /^---\n([\s\S]*?)\n---/.exec(t); return m ? Object.fromEntries(m[1].split('\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()])) : undefined; };
export const word = (de: string, more = '') => `---\ncards: vocab\nde: ${de}\n${more}---\n![[a.png]]\n\n## de\n- ${de} ist gut.\n\n## en\nx\n`;

/** A vault of notes with the language cards on it. `edit` is what Obsidian does after a change; `disk` a change behind its back. */
export function noteVault(files: Record<string, string>, readOnly: string | null = null) {
  const disk = new Map(Object.entries(files)), objs = new Map<string, TFile>();
  const file = (p: string) => { if (!disk.has(p)) return null; if (!objs.has(p)) objs.set(p, new TFile(p)); return objs.get(p)!; };
  const events: any[] = [], trashed: string[] = [], local: Record<string, unknown> = {}; let n = 0;
  const v = {
    getMarkdownFiles: () => [...disk.keys()].filter((p) => p.endsWith('.md')).map((p) => file(p)), getAbstractFileByPath: (p: string) => file(p), getFileByPath: (p: string) => file(p),
    cachedRead: async (f: TFile) => disk.get(f.path) ?? '', read: async (f: TFile) => disk.get(f.path) ?? '', process: async (f: TFile, g: (t: string) => string) => { disk.set(f.path, g(disk.get(f.path)!)); },
    create: async (p: string, t: string) => { disk.set(p, t); return file(p); }, createFolder: async () => {}, adapter: { exists: async (p: string) => disk.has(p), read: async (p: string) => { if (!disk.has(p)) throw new Error(`no file ${p}`); return disk.get(p)!; } },
  };
  const { DEFAULT_VOCAB } = adapter<any>('src/core/vocab.ts');
  const p: any = {
    app: { vault: v, fileManager: { trashFile: async (f: TFile) => { trashed.push(f.path); disk.delete(f.path); }, processFrontMatter: async (f: TFile, g: (m: Record<string, unknown>) => void) => { const t = disk.get(f.path)!, m: Record<string, unknown> = { ...fmOf(t) }; g(m); disk.set(f.path, `---\n${Object.entries(m).map(([k, x]) => `${k}: ${x}`).join('\n')}\n---\n${t.replace(/^---\n[\s\S]*?\n---\n/, '')}`); } }, metadataCache: { getFileCache: (f: TFile) => ({ frontmatter: fmOf(disk.get(f.path) ?? '') }) }, loadLocalStorage: (k: string) => (k in local ? plain(local[k]) : null), saveLocalStorage: (k: string, x: unknown) => { local[k] = plain(x); } },
    data: {}, vocabSettings: () => ({ ...DEFAULT_VOCAB, languages: [{ code: 'de', name: 'German', dir: 'ltr', now: true }, { code: 'el', name: 'Greek', dir: 'ltr', now: true }], sentenceNote: 'l/{language}.md', ...p.data.vocab }), saveSettings: async () => {},
    noteCardSettings: () => ({ property: 'cards' }), refresh() {}, serial: async (f: () => Promise<unknown>) => f(), run: (f: () => Promise<unknown>) => { p.last = f(); }, scope: () => ({ tags: [] }),
    engine: { events, readOnly, today: () => '2026-12-24', nowIso: () => '2026-12-24T12:00:00', newId: () => `ID${n++}`, settings: { scheduler: { learnAhead: 20 } }, vaultCheck: () => ({ findings: [], notices: [] }),
      keeps: true, logOther: async (xs: any[]) => { const evs = xs.map((x) => ({ v: 1, id: String(events.length + 1).padStart(26, '0'), ts: new Date(Date.UTC(2026, 11, 24, 0, 2 * events.length)).toISOString().slice(0, 19) + '+00:00', dev: 'd', ...plain(x) })); evs.forEach((e, i) => { e.id = String(events.length + 1 + i).padStart(26, '0'); }); events.push(...evs); return evs; } },
  };
  const begin = () => { const x = new LanguageCards(p); x.tellAfter = 0; x.settleFor = 0; p.languages = x; return x; };
  let lc = begin();
  const look = async () => { await lc.scanAll(); };
  /** Obsidian quits and starts again; the log and what this device keeps stay. */
  const restart = async () => { lc = begin(); await look(); };
  /** A note renamed in Obsidian. */
  const move = async (from: string, to: string) => { disk.set(to, disk.get(from)!); disk.delete(from); await lc.renamed(from, to); };
  const study = async (path: string, times: number) => { const id = lc.state().paths[path]; await p.engine.logOther([{ type: 'vocab.exposed', unit: { kind: 'concept', id }, data: { lang: 'de' } }, ...Array.from({ length: times }, () => ({ type: 'vocab.review', unit: null, data: { card: `${id}:de:say`, rating: 3 } }))]); };
  const reviews = (path: string) => { const st = lc.state(), id = st.paths[path]; return Object.entries(st.reviews).filter(([c]) => c.startsWith(`${id}:`)).reduce((k, [, r]) => k + (r as unknown[]).length, 0); };
  return { disk, events, trashed, p, get lc() { return lc; }, look, study, reviews, file, restart, move };
}
