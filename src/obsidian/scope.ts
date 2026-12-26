// Which canvases are parents, per course: empty, so groups come from nothing but your own data.json.
import type { Scope } from '../core/groups.ts';

export const DEFAULT_EXAM: string | null = null;
export const DEFAULT_SCOPE: Scope = { haem: [], path: [], epi: [] };
