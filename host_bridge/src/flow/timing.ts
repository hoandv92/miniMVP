/** Random wait helpers that blur the machine-like rhythm of UI actions (Flow spec 10.1). */

/** Waits vary by ±25% around the base value. */
export const JITTER_RATIO = 0.25;

/** No wait goes below this, so a tiny base never turns into a zero-delay burst. */
export const MIN_DELAY_MS = 50;

/** `rand(base × 0.75, base × 1.25)`, never below the floor. `random` is injectable for tests. */
export function jitter(baseMs: number, random: () => number = Math.random): number {
  if (!Number.isFinite(baseMs) || baseMs < 0) {
    throw new RangeError(`jitter base must be a non-negative number, got ${baseMs}`);
  }
  const low = baseMs * (1 - JITTER_RATIO);
  const high = baseMs * (1 + JITTER_RATIO);
  return Math.max(MIN_DELAY_MS, low + random() * (high - low));
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
