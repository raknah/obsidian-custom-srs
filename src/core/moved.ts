/**
 * Moves and renames done outside Obsidian: a tracked canvas whose path vanished is matched
 * to a new path by fingerprint. Only an exact, unique content match is followed automatically: with what
 * you signed, or with any later version seen since.
 * Anything else is a candidate for the Inbox, never a silent merge or drop. Pure.
 */
import { nodeSig, type Fingerprint } from './fingerprint.ts';

/** `fp`: what you signed, null for a canvas never signed off. `hashes`: content hashes of later versions seen. */
export interface Lost { cid: string; fp: Fingerprint | null; hashes?: readonly string[] }
export interface Found { path: string; fp: Fingerprint }
export interface MoveResult {
  /** cid -> new path: exact content, one candidate each way. */
  moved: { cid: string; path: string }[];
  /** For the Inbox: several exact candidates, or a near match (share of node signatures in common). */
  ambiguous: { cid: string; candidates: { path: string; overlap: number; exact: boolean }[] }[];
  /** No candidate at all. */
  missing: string[];
}

/** Share of node signatures in common (multiset), relative to the larger canvas. */
export function overlap(a: Fingerprint, b: Fingerprint): number {
  const count = new Map<string, number>();
  for (const n of a.nodes) { const k = nodeSig(n); count.set(k, (count.get(k) ?? 0) + 1); }
  let common = 0;
  for (const n of b.nodes) { const k = nodeSig(n); const c = count.get(k) ?? 0; if (c > 0) { common++; count.set(k, c - 1); } }
  return common / Math.max(a.nodes.length, b.nodes.length, 1);
}

/**
 * Match canvases whose file is gone with files that have no history. `nearThreshold`: how alike two canvases must be
 * to be offered as a question (DEFAULT 0.8); only equal content is ever followed without asking.
 */
export function findMoved(lost: Lost[], found: Found[], nearThreshold = 0.8): MoveResult {
  const res: MoveResult = { moved: [], ambiguous: [], missing: [] };
  const byHash = new Map<string, Found[]>();
  // An empty canvas is like any other empty canvas: never a match.
  for (const f of found) if (f.fp.nodes.length) { const a = byHash.get(f.fp.content_hash); if (a) a.push(f); else byHash.set(f.fp.content_hash, [f]); }
  const exactOf = new Map(lost.map((l) => {
    const hashes = new Set([...(l.fp ? [l.fp.content_hash] : []), ...(l.hashes ?? [])]);
    return [l.cid, [...hashes].flatMap((h) => byHash.get(h) ?? [])];
  }));
  const claims = new Map<string, number>();
  for (const xs of exactOf.values()) for (const f of xs) claims.set(f.path, (claims.get(f.path) ?? 0) + 1);
  for (const l of lost) {
    const exact = exactOf.get(l.cid)!;
    if (exact.length === 1 && claims.get(exact[0].path) === 1) { res.moved.push({ cid: l.cid, path: exact[0].path }); continue; }
    if (exact.length) {
      res.ambiguous.push({ cid: l.cid, candidates: exact.map((f) => ({ path: f.path, overlap: 1, exact: true })) });
      continue;
    }
    const fp = l.fp;
    const near = !fp ? [] : found.map((f) => ({ path: f.path, overlap: overlap(fp, f.fp), exact: false })).filter((c) => c.overlap >= nearThreshold)
      .sort((a, b) => b.overlap - a.overlap);
    if (near.length) res.ambiguous.push({ cid: l.cid, candidates: near });
    else res.missing.push(l.cid);
  }
  return res;
}
