/**
 * Port of reference/groups.py: review groups (parent + ring 1 atomics + deeper atomics homed to it).
 * Pure: works on CanvasRow records, whether they come from the Python index snapshot or are derived
 * from canvases by rows.ts. Names are basenames here, exactly as in the reference; keying on a
 * plugin canvas id belongs to a later step.
 */
import { pyCompare, pySorted } from './pyre.ts';

export type Course = 'haem' | 'path' | 'epi';
const COURSES: readonly Course[] = ['haem', 'path', 'epi'];
const COURSE_DISC: Readonly<Record<Course, string>> = {
  haem: 'haematology',
  path: 'pathophysiology',
  epi: 'epidemiology',
};

/** The fields of an index row the group computation reads. */
export interface CanvasRow {
  name: string;
  path: string;
  level: string;
  discipline: string;
  role: string;
  out: string[];
  n_nodes: number;
}

/** In-scope parents per course, in course order. A setting, seeded from fixtures/data/scope.json. */
export type Scope = Record<Course, string[]>;

export interface Parent { course: Course; name: string; row: CanvasRow }

export interface GroupResult {
  parents: Parent[];
  /** parent name -> ring 1 atomics, sorted */
  ring1: Map<string, string[]>;
  /** parent name -> deeper atomics homed to it, sorted. Parents with none are absent, as in the reference. */
  home: Map<string, string[]>;
  /** same-course atomics no parent reaches, sorted */
  outside: string[];
  /** name -> row, year 4 individual canvases (last row wins on a duplicate name, as in the reference) */
  atomic: Map<string, CanvasRow>;
  /** deeper atomic -> [hops, parent] */
  hops: Map<string, [number, string]>;
  /** scope entries with no matching base or imaging canvas. The reference crashes; the port reports. */
  missingParents: { course: Course; name: string }[];
}

/**
 * The listed parents, then every other year 4 subject-root or imaging canvas of the same course,
 * alphabetically. Listed parents keep their order, so ties still go to them.
 */
function withAllParents(rows: readonly CanvasRow[], scope: Scope): Scope {
  const out = {} as Scope;
  for (const course of COURSES) {
    const listed = scope[course] ?? [];
    const extra = rows.filter((r) => r.level === 'year4' && r.discipline === COURSE_DISC[course] && (r.role === 'base' || r.role === 'imaging') && !listed.includes(r.name))
      .map((r) => r.name);
    out[course] = [...listed, ...pySorted([...new Set(extra)])];
  }
  return out;
}

/**
 * The review groups of the year 4 canvases: each parent with its members, and the canvases in no group.
 * `allParents`: every subject-root canvas is a parent, not only those listed in the scope.
 */
export function computeGroups(rows: readonly CanvasRow[], listedScope: Scope, opts: { allParents?: boolean } = {}): GroupResult {
  const scope = opts.allParents ? withAllParents(rows, listedScope) : listedScope;
  const y4 = rows.filter((r) => r.level === 'year4');
  const by = new Map<string, CanvasRow[]>();
  for (const r of y4) {
    const l = by.get(r.name);
    if (l) l.push(r); else by.set(r.name, [r]);
  }
  const atomic = new Map<string, CanvasRow>();
  for (const r of y4) if (r.role === 'individual') atomic.set(r.name, r);

  const parents: Parent[] = [];
  const missingParents: { course: Course; name: string }[] = [];
  for (const course of COURSES) {
    const disc = COURSE_DISC[course];
    for (const name of scope[course] ?? []) {
      const cand = (by.get(name) ?? []).filter((r) => r.discipline === disc && (r.role === 'base' || r.role === 'imaging'));
      if (cand.length) parents.push({ course, name, row: cand[0] });
      else missingParents.push({ course, name });
    }
  }
  const order = new Map<string, number>();
  parents.forEach((p, i) => order.set(p.name, i));

  /** Same-discipline atomics a canvas links to. */
  const links = (row: CanvasRow, disc: string): string[] => {
    const out: string[] = [];
    for (const t of row.out) {
      const a = atomic.get(t);
      if (a && a.discipline === disc && t !== row.name) out.push(t);
    }
    return out;
  };

  const ring1 = new Map<string, string[]>();
  for (const p of parents) ring1.set(p.name, pySorted(new Set(links(p.row, p.row.discipline))));
  const direct = new Set<string>();
  for (const v of ring1.values()) for (const t of v) direct.add(t);

  // BFS from each parent through atomic -> atomic links, same discipline only.
  const dist = new Map<string, [number, number, string]>(); // atomic -> [hops, parent order, parent]
  for (const p of parents) {
    const disc = p.row.discipline;
    const seen = new Map<string, number>();
    for (const t of ring1.get(p.name)!) seen.set(t, 1);
    let frontier = [...ring1.get(p.name)!];
    let d = 1;
    while (frontier.length) {
      d += 1;
      const nxt: string[] = [];
      for (const t of frontier) {
        for (const u of links(atomic.get(t)!, disc)) {
          if (!seen.has(u)) { seen.set(u, d); nxt.push(u); }
        }
      }
      frontier = nxt;
    }
    const o = order.get(p.name)!;
    for (const [t, hops] of seen) {
      if (direct.has(t)) continue;
      const cur = dist.get(t);
      if (!cur || hops < cur[0] || (hops === cur[0] && o < cur[1])) dist.set(t, [hops, o, p.name]);
    }
  }
  const homeLists = new Map<string, string[]>();
  const hops = new Map<string, [number, string]>();
  for (const [t, [hh, , p]] of dist) {
    const l = homeLists.get(p);
    if (l) l.push(t); else homeLists.set(p, [t]);
    hops.set(t, [hh, p]);
  }
  const home = new Map<string, string[]>();
  for (const [p, l] of homeLists) home.set(p, l.sort(pyCompare));
  const courseDiscs = new Set(Object.values(COURSE_DISC));
  const outside = pySorted(
    [...atomic.entries()].filter(([n, r]) => !direct.has(n) && !dist.has(n) && courseDiscs.has(r.discipline)).map(([n]) => n));
  return { parents, ring1, home, outside, atomic, hops, missingParents };
}

export interface GroupSummary { groups: number; canvases: number; nodes: number; outside: number }

/** Port of `summarise()`: distinct canvases and their nodes over all gate sets. */
export function summarise(g: GroupResult): GroupSummary {
  const owned = new Set<string>();
  let totalNodes = 0;
  for (const p of g.parents) {
    owned.add(p.name);
    totalNodes += p.row.n_nodes;
    for (const t of [...g.ring1.get(p.name)!, ...(g.home.get(p.name) ?? [])]) {
      if (!owned.has(t)) { owned.add(t); totalNodes += g.atomic.get(t)!.n_nodes; }
    }
  }
  return { groups: g.parents.length, canvases: owned.size, nodes: totalNodes, outside: g.outside.length };
}

export interface ExpectedGroups { ring1: Record<string, string[]>; home: Record<string, string[]> }

/** The reference's check against expected-groups.json. Returns one line per difference. */
export function diffExpected(g: GroupResult, exp: ExpectedGroups): string[] {
  const bad: string[] = [];
  const same = (a: string[], b: string[]) => {
    const x = pySorted(a), y = pySorted(b);
    return x.length === y.length && x.every((v, i) => v === y[i]);
  };
  for (const p of g.parents) {
    if (!same(g.ring1.get(p.name)!, exp.ring1[p.name] ?? [])) bad.push(`ring1 differs: ${p.name}`);
    const mine = g.home.get(p.name) ?? [];
    const theirs = exp.home[p.name] ?? [];
    if (!same(mine, theirs)) {
      const a = new Set(mine), b = new Set(theirs);
      const sym = pySorted([...mine.filter((x) => !b.has(x)), ...theirs.filter((x) => !a.has(x))]);
      bad.push(`home differs: ${p.name} ${JSON.stringify(sym)}`);
    }
  }
  return bad;
}
