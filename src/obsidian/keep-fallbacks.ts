import type { Scope } from '../core/groups.ts';

/**
 * A vault set up before 2026-12-23 has no groups or exam date in its settings and lives on what stands in the code (scope.ts).
 * The public build has nothing there, so changing to it would drop both without a word and move the schedule. So what is in
 * effect goes into the settings, once. What the settings say already stays. True when there is something to save.
 */
export function keepFallbacks(data: { scope?: Scope; scheduler?: unknown }, scope: Scope, examDate: string | null): boolean {
  let changed = false;
  if (!data.scope && Object.values(scope).some((parents) => parents.length)) { data.scope = structuredClone(scope); changed = true; }
  if (!data.scheduler && examDate) { data.scheduler = { examDate }; changed = true; }
  return changed;
}
