import type { RandomSource } from '@ludo/shared';

/** Cryptographically strong [0, 1) source for dice. Falls back to Math.random only where crypto is missing. */
export const cryptoRandom: RandomSource = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buffer = new Uint32Array(1);
    crypto.getRandomValues(buffer);
    return (buffer[0] ?? 0) / 4294967296;
  }
  return Math.random();
};
