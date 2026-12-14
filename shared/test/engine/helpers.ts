import { expect } from 'vitest';
import {
  TOKENS_PER_PLAYER,
  createGame,
  moveToken,
  rollDice,
  type EngineErrorCode,
  type EngineResult,
  type GameEvent,
  type GameState,
  type PlayerColor,
  type TokenPosition,
  type TurnState,
} from '../../src/index.ts';

export const yard: TokenPosition = { kind: 'yard' };
export const home: TokenPosition = { kind: 'home' };
export const track = (progress: number): TokenPosition => ({ kind: 'track', progress });
export const lane = (step: number): TokenPosition => ({ kind: 'lane', step });

interface Setup {
  colors?: readonly PlayerColor[];
  /** Positions per colour; missing tokens are padded with `yard`. */
  tokens?: Partial<Record<PlayerColor, readonly TokenPosition[]>>;
  turn?: Partial<TurnState>;
}

/** Builds a mid-game state directly, for testing specific situations. */
export function setup({ colors = ['red', 'green', 'yellow', 'blue'], tokens = {}, turn = {} }: Setup = {}): GameState {
  const base = createGame({ colors });
  return {
    ...base,
    players: base.players.map((player) => {
      const given = tokens[player.color] ?? [];
      return {
        color: player.color,
        tokens: Array.from({ length: TOKENS_PER_PLAYER }, (_, i) => given[i] ?? yard),
      };
    }),
    turn: { ...base.turn, ...turn },
  };
}

export function expectOk(result: EngineResult): { state: GameState; events: readonly GameEvent[] } {
  if (!result.ok) throw new Error(`Expected ok, got ${result.error.code}: ${result.error.message}`);
  return result;
}

export function expectError(result: EngineResult, code: EngineErrorCode): void {
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.code).toBe(code);
}

/** Rolls `dice` for the current player and then moves `token`. */
export function rollAndMove(state: GameState, dice: number, token: number) {
  const color = state.turn.color;
  const rolled = expectOk(rollDice(state, color, dice));
  const moved = expectOk(moveToken(rolled.state, color, token));
  return { state: moved.state, events: [...rolled.events, ...moved.events] };
}

export function tokensOf(state: GameState, color: PlayerColor): readonly TokenPosition[] {
  const player = state.players.find((p) => p.color === color);
  if (!player) throw new Error(`No player ${color}`);
  return player.tokens;
}

export function eventTypes(events: readonly GameEvent[]): string[] {
  return events.map((event) => event.type);
}
