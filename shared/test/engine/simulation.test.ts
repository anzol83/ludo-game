import { describe, expect, it } from 'vitest';
import {
  TOKENS_PER_PLAYER,
  createGame,
  currentLegalMoves,
  isSafeTrackIndex,
  moveToken,
  rollDice,
  rollDie,
  seededRandom,
  trackIndexOf,
  type GameState,
} from '../../src/index.ts';
import { expectOk } from './helpers.ts';

/** Invariants that must hold after every accepted action. */
function checkInvariants(state: GameState): void {
  const owners = new Map<number, Set<string>>();
  for (const player of state.players) {
    expect(player.tokens).toHaveLength(TOKENS_PER_PLAYER);
    for (const position of player.tokens) {
      const index = trackIndexOf(player.color, position);
      if (index === null) continue;
      const colors = owners.get(index) ?? new Set<string>();
      colors.add(player.color);
      owners.set(index, colors);
    }
  }
  // Two colours can only share a square if it is safe — otherwise a capture was missed.
  for (const [index, colors] of owners) {
    if (colors.size > 1) expect(isSafeTrackIndex(index), `square ${index} shared by ${[...colors]}`).toBe(true);
  }
  expect(state.turn.consecutiveSixes).toBeLessThan(3);
  if (state.turn.phase === 'awaitingMove') expect(currentLegalMoves(state).length).toBeGreaterThan(0);
}

function playToEnd(playerCount: 2 | 3 | 4, seed: number): GameState {
  const random = seededRandom(seed);
  let state = createGame({ playerCount });
  for (let actions = 0; actions < 20_000; actions++) {
    if (state.turn.phase === 'finished') return state;
    const before = state.version;
    if (state.turn.phase === 'awaitingRoll') {
      state = expectOk(rollDice(state, state.turn.color, rollDie(random))).state;
    } else {
      const moves = currentLegalMoves(state);
      const pick = moves[Math.floor(random() * moves.length)]!;
      state = expectOk(moveToken(state, state.turn.color, pick.token)).state;
    }
    expect(state.version).toBe(before + 1);
    checkInvariants(state);
  }
  throw new Error(`Game ${playerCount}p/seed ${seed} did not finish`);
}

describe('full-game simulation', () => {
  it.each([2, 3, 4] as const)('%i-player games always finish with exactly one valid winner', (playerCount) => {
    for (let seed = 1; seed <= 25; seed++) {
      const state = playToEnd(playerCount, seed * 101 + playerCount);
      const winner = state.players.find((p) => p.color === state.winner);
      expect(winner?.tokens.every((t) => t.kind === 'home')).toBe(true);
      const others = state.players.filter((p) => p.color !== state.winner);
      for (const other of others) expect(other.tokens.every((t) => t.kind === 'home')).toBe(false);
    }
  });

  it('is deterministic for a given seed', () => {
    expect(playToEnd(4, 12345)).toEqual(playToEnd(4, 12345));
  });
});
