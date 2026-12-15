import type { PlayerColor } from '../types.ts';

/**
 * Where a token is, in logical (rule) terms. Board coordinates are derived
 * from this in ./board.ts and never stored.
 *
 * Every non-yard position also has a *progress* value: the number of steps
 * the token has travelled from its own start square (see ./rules.ts).
 *
 *   yard              — not yet in play                  (progress: none)
 *   track  0..50      — on the shared 52-square loop     (progress 0..50)
 *   lane   1..5       — in the token's private home lane (progress 51..55)
 *   home              — finished                         (progress 56)
 */
export type TokenPosition =
  | { readonly kind: 'yard' }
  | { readonly kind: 'track'; readonly progress: number }
  | { readonly kind: 'lane'; readonly step: number }
  | { readonly kind: 'home' };

/** A token is identified by its owner's colour and its index (0..3). */
export interface TokenRef {
  readonly color: PlayerColor;
  readonly token: number;
}

export interface PlayerState {
  readonly color: PlayerColor;
  /** Always TOKENS_PER_PLAYER entries; index = token id. */
  readonly tokens: readonly TokenPosition[];
}

export type GamePhase = 'awaitingRoll' | 'awaitingMove' | 'finished';

export interface TurnState {
  /** Whose turn it is. */
  readonly color: PlayerColor;
  readonly phase: GamePhase;
  /** The die value waiting to be used (only set while awaitingMove). */
  readonly dice: number | null;
  /** Sixes rolled in a row by this player during the current turn. */
  readonly consecutiveSixes: number;
}

export interface GameState {
  /** Active players in turn order (clockwise seat order). */
  readonly players: readonly PlayerState[];
  readonly turn: TurnState;
  readonly winner: PlayerColor | null;
  /** Monotonic counter of accepted actions; useful for ordering and stale-action checks. */
  readonly version: number;
}

/** A legal move for the current die value. */
export interface Move {
  readonly token: number;
  readonly from: TokenPosition;
  readonly to: TokenPosition;
  /** Opponent tokens sent back to the yard by this move. */
  readonly captures: readonly TokenRef[];
}

/** Facts emitted by the engine so the UI can animate and the server can log. */
export type GameEvent =
  | { readonly type: 'diceRolled'; readonly color: PlayerColor; readonly value: number }
  | {
      readonly type: 'tokenMoved';
      readonly color: PlayerColor;
      readonly token: number;
      readonly from: TokenPosition;
      readonly to: TokenPosition;
    }
  | { readonly type: 'tokenCaptured'; readonly by: TokenRef; readonly captured: TokenRef }
  | { readonly type: 'tokenReachedHome'; readonly color: PlayerColor; readonly token: number }
  | { readonly type: 'noLegalMoves'; readonly color: PlayerColor; readonly value: number }
  | { readonly type: 'turnForfeited'; readonly color: PlayerColor; readonly reason: 'threeSixes' }
  /**
   * The same player rolls again — once, however many reasons apply. `reasons`
   * lists every bonus that one move earned (a six, a capture, reaching home).
   */
  | { readonly type: 'extraTurn'; readonly color: PlayerColor; readonly reasons: readonly ExtraTurnReason[] }
  | { readonly type: 'turnPassed'; readonly from: PlayerColor; readonly to: PlayerColor }
  /**
   * The player lost this turn without playing it: they ran out of time
   * (`timeout`), are marked Away after repeated timeouts (`away`), or left.
   */
  | { readonly type: 'turnSkipped'; readonly color: PlayerColor; readonly reason: SkipReason }
  /** `color` stopped playing and the game was ended by forfeit (a `gameWon` follows). */
  | { readonly type: 'gameForfeited'; readonly color: PlayerColor }
  | { readonly type: 'gameWon'; readonly color: PlayerColor };

export type SkipReason = 'timeout' | 'away' | 'left';

/** Why a player rolls again. */
export type ExtraTurnReason = 'six' | 'capture' | 'home';

export type EngineErrorCode =
  | 'GAME_FINISHED'
  | 'NOT_YOUR_TURN'
  | 'WRONG_PHASE'
  | 'INVALID_DICE'
  | 'INVALID_TOKEN'
  | 'ILLEGAL_MOVE';

export interface EngineError {
  readonly code: EngineErrorCode;
  readonly message: string;
}

export type EngineResult =
  | { readonly ok: true; readonly state: GameState; readonly events: readonly GameEvent[] }
  | { readonly ok: false; readonly error: EngineError };
