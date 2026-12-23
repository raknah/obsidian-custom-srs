/**
 * Moves and renames done outside Obsidian: a tracked canvas whose path vanished is matched
 * to a new path by fingerprint. Only an exact, unique content match is followed automatically.
 * Anything else is a candidate for the Inbox, never a silent merge or drop. Pure.
 */
import { nodeSig, type Fingerprint } from './fingerprint.ts';

export interface Lost { cid: string; fp: Fingerprint }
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

export function findMoved(lost: Lost[], found: Found[], nearThreshold = 0.8): MoveResult {
  const res: MoveResult = { moved: [], ambiguous: [], missing: [] };
  const byHash = new Map<string, Found[]>();
  for (const f of found) { const a = byHash.get(f.fp.content_hash); if (a) a.push(f); else byHash.set(f.fp.content_hash, [f]); }
  const lostByHash = new Map<string, number>();
  for (const l of lost) lostByHash.set(l.fp.content_hash, (lostByHash.get(l.fp.content_hash) ?? 0) + 1);
  for (const l of lost) {
    const exact = byHash.get(l.fp.content_hash) ?? [];
    if (exact.length === 1 && lostByHash.get(l.fp.content_hash) === 1) { res.moved.push({ cid: l.cid, path: exact[0].path }); continue; }
    if (exact.length > 1 || (exact.length === 1 && lostByHash.get(l.fp.content_hash)! > 1)) {
      res.ambiguous.push({ cid: l.cid, candidates: exact.map((f) => ({ path: f.path, overlap: 1, exact: true })) });
      continue;
    }
    const near = found.map((f) => ({ path: f.path, overlap: overlap(l.fp, f.fp), exact: false })).filter((c) => c.overlap >= nearThreshold)
      .sort((a, b) => b.overlap - a.overlap);
    if (near.length) res.ambiguous.push({ cid: l.cid, candidates: near });
    else res.missing.push(l.cid);
  }
  return res;
}
