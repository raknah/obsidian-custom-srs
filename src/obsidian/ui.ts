/** Small display helpers shared by the panel and the review bar. */
export const RATING_LABEL: Record<string, string> = { again: 'Again', hard: 'Hard', good: 'Good', easy: 'Easy', fail: 'Fail', pass: 'Pass' };
export const name = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.canvas$/, '');
export const minutes = (m: number): string => (m < 1 ? '<1 min' : `${Math.round(m)} min`);
export const days = (n: number): string => (n <= 0 ? 'today' : n === 1 ? '1 day' : n < 30 ? `${n} days` : n < 365 ? `${Math.round(n / 30)} mo` : `${(n / 365).toFixed(1)} y`);
/** CSS class for a subject's colour slot (see styles.css, .csrs-dot.is-s0 to is-s7). */
export const slotClass = (slot: number | null): string => (slot === null ? '' : `is-s${slot}`);
