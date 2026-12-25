/**
 * The shortest time, in milliseconds, that `run` took in up to five tries, for a limit on code that only
 * computes. It stops at the first try under `limitMs`. A machine that pauses once makes one try slow, not
 * all five; code whose time grows out of proportion is slow in every try. Two tries that both took ten times
 * the limit are enough: one pause cannot explain them, and five could take minutes.
 * Not for code that waits for a file, a timer or another process: there the first try is the one that counts.
 */
export function fastestOfFive(limitMs: number, run: () => unknown): number {
  let best = Infinity
  for (let tries = 0; tries < (best >= 10 * limitMs ? 2 : 5) && best >= limitMs; tries += 1) {
    const started = performance.now()
    run()
    best = Math.min(best, performance.now() - started)
  }
  return best
}
