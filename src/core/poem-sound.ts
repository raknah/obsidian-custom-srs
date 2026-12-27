/**
 * Where each sentence of a poem stands in its recording. Readers say the title, the poet and often the site
 * first; the poem is found behind that from the pauses and the length of its sentences. No speech is recognised: this is
 * an estimate, and what you mark yourself stands above it. Pure: samples and times in, times out; seconds throughout.
 */
export interface Span { from: number; to: number }

const FRAME = 0.02;
/** Loudness of each 20 ms, in dB. */
export function loudness(x: Float32Array, rate: number): number[] {
  const n = Math.max(1, Math.round(rate * FRAME)), out: number[] = [];
  for (let i = 0; i + n <= x.length; i += n) { let s = 0; for (let k = i; k < i + n; k++) s += x[k] * x[k]; out.push(10 * Math.log10(s / n + 1e-10)); }
  return out;
}

/** The stretches with a voice in them: a pause is 0.18 s or more (shorter ones are inside words), a click is no voice. */
export function spoken(db: readonly number[]): Span[] {
  if (!db.length) return [];
  const sorted = [...db].sort((a, b) => a - b), at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))], loud = at(0.95), quiet = at(0.05);
  if (loud < -70 || loud - quiet < 6) return [];
  const over = Math.max(loud - 26, quiet + (loud - quiet) * 0.3), out: Span[] = [];
  db.forEach((v, i) => {
    if (v < over) return;
    const last = out[out.length - 1], from = i * FRAME, to = from + FRAME;
    if (last && from - last.to < 0.18) last.to = to; else out.push({ from, to });
  });
  return out.filter((s) => s.to - s.from >= 0.08);
}

const letters = (s: string) => (s.match(/[\p{L}\p{N}]/gu) ?? []).length;
/** Seconds a letter takes: from hurried to very slow. */
const PACES = Array.from({ length: 16 }, (_, i) => 0.045 * 1.1 ** i);
/** Beyond this cost a sentence, on average, the fit is no fit (set by the two recordings of tests/poem-sound.test.ts, whose fits cost under a third of it). */
const POOR = 0.6;

/**
 * Each sentence gets whole stretches, in order, one after the other. Of all ways the one wins in which every sentence takes
 * the time its letters need at one pace, and the long pauses stand between sentences and before the first. Null when none is good.
 */
export function fitSteps(texts: readonly string[], runs: readonly Span[]): Span[] | null {
  const K = texts.length, R = runs.length, w = texts.map(letters);
  if (!K || R < K || w.some((x) => !x)) return null;
  const said = [0]; for (const r of runs) said.push(said[said.length - 1] + r.to - r.from);
  const gap = (j: number) => (j <= 0 || j >= R ? 1.5 : Math.min(1.5, runs[j].from - runs[j - 1].to)); // before run j
  let best: { cost: number; ends: number[]; start: number } | null = null;
  for (const pace of PACES) {
    // cost[k][j]: sentences 0..k-1 end before run j; from[k][j]: where the last of them began.
    let cost = Array.from({ length: R + 1 }, (_, j) => (j < R ? 0.35 * (1.5 - gap(j)) + 0.02 * said[j] : Infinity));
    const from: number[][] = [];
    for (let k = 0; k < K; k++) {
      const next = new Array<number>(R + 1).fill(Infinity), back = new Array<number>(R + 1).fill(-1);
      for (let i = k; i < R; i++) {
        if (cost[i] === Infinity) continue;
        let inside = 0;
        for (let j = i + 1; j <= R; j++) {
          if (j > i + 1) inside += gap(j - 1);
          const t = (said[j] - said[i]) / (pace * w[k]);
          if (t > 2.2) break;
          if (t < 0.45) continue;
          const c = cost[i] + 4 * Math.log(t) ** 2 + 0.35 * inside + (k < K - 1 ? 0.35 * (1.5 - gap(j)) : 0);
          if (c < next[j]) { next[j] = c; back[j] = i; }
        }
      }
      cost = next; from.push(back);
    }
    for (let j = K; j <= R; j++) {
      const c = cost[j] + 0.35 * (1.5 - gap(j)) + 0.1 * (said[R] - said[j]); // words after the poem are rarer than before it
      if (c === Infinity || (best && c >= best.cost)) continue;
      const ends = [j]; let at = j;
      for (let k = K - 1; k > 0; k--) { at = from[k][at]; ends.unshift(at); }
      best = { cost: c, ends, start: from[0][ends[0]] };
    }
  }
  if (!best || best.cost / (K + 1) > POOR) return null;
  return best.ends.map((e, k) => ({ from: runs[k ? best.ends[k - 1] : best.start].from, to: runs[e - 1].to }));
}

/** A tap comes a moment early or late: the voice that begins nearest, within 0.6 s, is what you meant. */
export function snap(t: number, runs: readonly Span[]): number {
  let out = t, d = 0.6;
  for (const r of runs) if (Math.abs(r.from - t) <= d) { d = Math.abs(r.from - t); out = r.from; }
  return out;
}

/** The sentences between your taps: `begins` one for each, `end` when the last is over. Null when they are not in order. */
export function spansFrom(begins: readonly number[], end: number, runs: readonly Span[]): Span[] | null {
  const from = begins.map((t) => snap(t, runs)), out = from.map((a, i) => {
    const until = from[i + 1] ?? end, last = runs.filter((r) => r.from >= a - 0.01 && r.from < until - 0.01).at(-1);
    return { from: a, to: last ? Math.min(last.to, until) : until };
  });
  return out.length && out.every((x) => x.to > x.from) ? out : null;
}

// ---- your own marks, in the note ----------------------------------------------------------------------------

export const TIMES = 'sentences-at';
export function timesOf(v: unknown): Span[] | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  const out: Span[] = [];
  for (const x of v.trim().split(/\s+/u)) {
    const m = /^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/u.exec(x), s = m && { from: Number(m[1]), to: Number(m[2]) };
    if (!s || s.to <= s.from || s.from < (out[out.length - 1]?.to ?? 0) - 0.01) return null;
    out.push(s);
  }
  return out;
}
/** Into the properties, and nowhere else; null takes them out. */
export function writeTimes(text: string, at: readonly Span[] | null): string {
  const m = /^---\r?\n([\s\S]*?\r?\n)---(?=\r?\n|$)/u.exec(text);
  if (!m) throw new Error('the note has no properties');
  const n = (x: number) => String(Math.round(x * 100) / 100), head = m[1].replace(new RegExp(`^${TIMES}:.*\\r?\\n`, 'mu'), '');
  return `---\n${head}${at ? `${TIMES}: ${at.map((s) => `${n(s.from)}-${n(s.to)}`).join(' ')}\n` : ''}---${text.slice(m[0].length)}`;
}
