import type { PlayerColor } from '../types.ts';
import {
  HOME_PROGRESS,
  ROLL_TO_LEAVE_YARD,
  START_PROGRESS,
  isSafeTrackIndex,
  positionFromProgress,
  progressOf,
  trackIndexOf,
} from './rules.ts';
import type { GameState, Move, PlayerState, TokenPosition, TokenRef } from './types.ts';

/**
 * Where a token would land with the given die value, or null if it cannot
 * move. Encodes: six to leave the yard, and exact roll to reach home
 * (overshooting is not allowed).
 */
export function destinationFor(position: TokenPosition, dice: number): TokenPosition | null {
  if (position.kind === 'home') return null;
  if (position.kind === 'yard') {
    return dice === ROLL_TO_LEAVE_YARD ? positionFromProgress(START_PROGRESS) : null;
  }
  const target = (progressOf(position) ?? 0) + dice;
  return target > HOME_PROGRESS ? null : positionFromProgress(target);
}

/**
 * Opponent tokens that would be captured by `color` landing on `destination`.
 * Only shared-track squares that are not safe can capture; every opponent
 * token on that square goes back to the yard.
 */
export function capturesAt(
  state: GameState,
  color: PlayerColor,
  destination: TokenPosition,
): TokenRef[] {
  const index = trackIndexOf(color, destination);
  if (index === null || isSafeTrackIndex(index)) return [];

  const captured: TokenRef[] = [];
  for (const player of state.players) {
    if (player.color === color) continue;
    player.tokens.forEach((position, token) => {
      if (trackIndexOf(player.color, position) === index) captured.push({ color: player.color, token });
    });
  }
  return captured;
}

export function findPlayer(state: GameState, color: PlayerColor): PlayerState | undefined {
  return state.players.find((player) => player.color === color);
}

/** Every legal move for `color` with die value `dice`, in token order. */
export function getLegalMoves(state: GameState, color: PlayerColor, dice: number): Move[] {
  const player = findPlayer(state, color);
  if (!player) return [];

  const moves: Move[] = [];
  player.tokens.forEach((from, token) => {
    const to = destinationFor(from, dice);
    if (to) moves.push({ token, from, to, captures: capturesAt(state, color, to) });
  });
  return moves;
}

/** Applies a move that is already known to be legal. Pure: returns new players. */
export function applyMoveToPlayers(
  players: readonly PlayerState[],
  color: PlayerColor,
  move: Move,
): PlayerState[] {
  const captured = new Set(move.captures.map((ref) => `${ref.color}:${ref.token}`));
  return players.map((player) => ({
    color: player.color,
    tokens: player.tokens.map((position, token) => {
      if (player.color === color && token === move.token) return move.to;
      if (captured.has(`${player.color}:${token}`)) return { kind: 'yard' } as const;
      return position;
    }),
  }));
}

export function hasFinished(player: PlayerState): boolean {
  return player.tokens.every((position) => position.kind === 'home');
}
