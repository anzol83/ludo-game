import { DICE_FACES } from '../constants.ts';

/** A source of uniform random numbers in [0, 1). Injected so the engine stays pure and testable. */
export type RandomSource = () => number;

export function isValidDieValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= DICE_FACES;
}

/** Rolls one die using the supplied random source. The server passes a crypto-backed source. */
export function rollDie(random: RandomSource): number {
  const r = random();
  if (!(r >= 0 && r < 1)) throw new RangeError(`Random source must return [0, 1), got ${r}`);
  return Math.floor(r * DICE_FACES) + 1;
}

/**
 * Deterministic PRNG (mulberry32) for tests, replays and simulations.
 * Not for production dice — use a cryptographic source there.
 */
export function seededRandom(seed: number): RandomSource {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
