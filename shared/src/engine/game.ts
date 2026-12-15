/**
 * The game reducer. Two actions drive the whole game:
 *
 *   rollDice(state, color, value)   — awaitingRoll → awaitingMove | awaitingRoll(next/again)
 *   moveToken(state, color, token)  — awaitingMove → awaitingRoll(next/again) | finished
 *
 * Both are pure: they validate, return a brand-new state plus the events that
 * happened, or return a typed error and leave the input untouched. The die
 * value is passed in (see ./dice.ts) so randomness stays outside the engine
 * and the server alone decides it.
 */
import { MAX_PLAYERS, MIN_PLAYERS, PLAYER_COLORS, TOKENS_PER_PLAYER } from '../constants.ts';
import type { PlayerColor } from '../types.ts';
import { isValidDieValue } from './dice.ts';
import { applyMoveToPlayers, findPlayer, getLegalMoves, hasFinished } from './moves.ts';
import { BONUS_ROLL_VALUE, DEFAULT_COLORS_BY_PLAYER_COUNT, MAX_CONSECUTIVE_SIXES, YARD } from './rules.ts';
import type {
  EngineError,
  EngineErrorCode,
  EngineResult,
  ExtraTurnReason,
  GameEvent,
  GameState,
  Move,
  SkipReason,
  TurnState,
} from './types.ts';

export interface CreateGameOptions {
  /** Seats in play. Defaults to the standard layout for `playerCount`. */
  readonly colors?: readonly PlayerColor[];
  readonly playerCount?: 2 | 3 | 4;
  /** Who rolls first. Defaults to the first seat in clockwise order. */
  readonly firstColor?: PlayerColor;
}

/** Creates a new game with every token in its yard. Throws on an invalid configuration. */
export function createGame(options: CreateGameOptions = {}): GameState {
  const requested = options.colors ?? DEFAULT_COLORS_BY_PLAYER_COUNT[options.playerCount ?? 4];

  if (requested.length < MIN_PLAYERS || requested.length > MAX_PLAYERS) {
    throw new RangeError(`A game needs ${MIN_PLAYERS}–${MAX_PLAYERS} players, got ${requested.length}`);
  }
  if (new Set(requested).size !== requested.length) throw new RangeError('Player colours must be unique');
  if (options.playerCount !== undefined && options.playerCount !== requested.length) {
    throw new RangeError('playerCount does not match the number of colours');
  }

  // Turn order always follows clockwise seat order, whatever order colours were given in.
  const colors = PLAYER_COLORS.filter((color) => requested.includes(color));
  const firstColor = options.firstColor ?? colors[0];
  if (firstColor === undefined || !colors.includes(firstColor)) {
    throw new RangeError('firstColor must be one of the players');
  }

  return {
    players: colors.map((color) => ({
      color,
      tokens: Array.from({ length: TOKENS_PER_PLAYER }, () => YARD),
    })),
    turn: { color: firstColor, phase: 'awaitingRoll', dice: null, consecutiveSixes: 0 },
    winner: null,
    version: 0,
  };
}

/** The player after `color` in clockwise turn order. */
export function nextColor(state: GameState, color: PlayerColor): PlayerColor {
  const index = state.players.findIndex((player) => player.color === color);
  const next = state.players[(index + 1) % state.players.length];
  if (!next) throw new Error('Game has no players');
  return next.color;
}

/** Legal moves for the pending die, or [] when no move is awaited. */
export function currentLegalMoves(state: GameState): Move[] {
  const { phase, dice, color } = state.turn;
  return phase === 'awaitingMove' && dice !== null ? getLegalMoves(state, color, dice) : [];
}

function fail(code: EngineErrorCode, message: string): EngineResult {
  const error: EngineError = { code, message };
  return { ok: false, error };
}

function guardTurn(state: GameState, color: PlayerColor, phase: TurnState['phase']): EngineResult | null {
  if (state.turn.phase === 'finished') return fail('GAME_FINISHED', 'The game is over');
  if (!findPlayer(state, color)) return fail('NOT_YOUR_TURN', `${color} is not in this game`);
  if (state.turn.color !== color) return fail('NOT_YOUR_TURN', `It is ${state.turn.color}'s turn`);
  if (state.turn.phase !== phase) {
    return fail(
      'WRONG_PHASE',
      phase === 'awaitingRoll' ? 'Move a token before rolling again' : 'Roll the dice first',
    );
  }
  return null;
}

/** Hands the turn to the next player and records it. */
function passTurn(state: GameState, from: PlayerColor, events: GameEvent[]): TurnState {
  const to = nextColor(state, from);
  events.push({ type: 'turnPassed', from, to });
  return { color: to, phase: 'awaitingRoll', dice: null, consecutiveSixes: 0 };
}

/**
 * Same player rolls again — exactly one extra roll, whatever combination of
 * reasons earned it. The six streak is carried as is: it counts sixes actually
 * rolled, so a capture or home bonus after a non-six continues from 0 and a
 * bonus after a six neither resets nor extends the streak.
 */
function extraTurn(
  color: PlayerColor,
  consecutiveSixes: number,
  reasons: readonly ExtraTurnReason[],
  events: GameEvent[],
): TurnState {
  events.push({ type: 'extraTurn', color, reasons });
  return { color, phase: 'awaitingRoll', dice: null, consecutiveSixes };
}

export function rollDice(state: GameState, color: PlayerColor, value: number): EngineResult {
  const blocked = guardTurn(state, color, 'awaitingRoll');
  if (blocked) return blocked;
  if (!isValidDieValue(value)) return fail('INVALID_DICE', `Invalid die value: ${String(value)}`);

  const events: GameEvent[] = [{ type: 'diceRolled', color, value }];
  const sixes = value === BONUS_ROLL_VALUE ? state.turn.consecutiveSixes + 1 : 0;
  let turn: TurnState;

  if (sixes >= MAX_CONSECUTIVE_SIXES) {
    // Third six in a row: this roll is void and the turn ends. Earlier moves stand.
    events.push({ type: 'turnForfeited', color, reason: 'threeSixes' });
    turn = passTurn(state, color, events);
  } else if (getLegalMoves(state, color, value).length === 0) {
    events.push({ type: 'noLegalMoves', color, value });
    turn = value === BONUS_ROLL_VALUE ? extraTurn(color, sixes, ['six'], events) : passTurn(state, color, events);
  } else {
    turn = { color, phase: 'awaitingMove', dice: value, consecutiveSixes: sixes };
  }

  return { ok: true, state: { ...state, turn, version: state.version + 1 }, events };
}

export function moveToken(state: GameState, color: PlayerColor, token: number): EngineResult {
  const blocked = guardTurn(state, color, 'awaitingMove');
  if (blocked) return blocked;
  if (!Number.isInteger(token) || token < 0 || token >= TOKENS_PER_PLAYER) {
    return fail('INVALID_TOKEN', `Invalid token: ${String(token)}`);
  }

  const dice = state.turn.dice;
  if (dice === null) return fail('WRONG_PHASE', 'Roll the dice first');

  const move = getLegalMoves(state, color, dice).find((candidate) => candidate.token === token);
  if (!move) return fail('ILLEGAL_MOVE', `Token ${token} cannot move ${dice}`);

  const players = applyMoveToPlayers(state.players, color, move);
  const events: GameEvent[] = [{ type: 'tokenMoved', color, token, from: move.from, to: move.to }];
  for (const captured of move.captures) {
    events.push({ type: 'tokenCaptured', by: { color, token }, captured });
  }
  if (move.to.kind === 'home') events.push({ type: 'tokenReachedHome', color, token });

  const moved: GameState = { ...state, players };
  const mover = findPlayer(moved, color);

  let turn: TurnState;
  let winner: PlayerColor | null = state.winner;
  if (mover && hasFinished(mover)) {
    winner = color;
    events.push({ type: 'gameWon', color });
    turn = { color, phase: 'finished', dice: null, consecutiveSixes: 0 };
  } else {
    const reasons: ExtraTurnReason[] = [];
    if (dice === BONUS_ROLL_VALUE) reasons.push('six');
    if (move.captures.length > 0) reasons.push('capture');
    if (move.to.kind === 'home') reasons.push('home');
    turn = reasons.length > 0 ? extraTurn(color, state.turn.consecutiveSixes, reasons, events) : passTurn(moved, color, events);
  }

  return { ok: true, state: { ...moved, turn, winner, version: state.version + 1 }, events };
}

/**
 * Ends `color`'s turn without playing it (player away or gone). Works whether
 * they were about to roll or had rolled and not moved; any pending die is discarded.
 */
export function skipTurn(state: GameState, color: PlayerColor, reason: SkipReason): EngineResult {
  if (state.turn.phase === 'finished') return fail('GAME_FINISHED', 'The game is over');
  if (state.turn.color !== color) return fail('NOT_YOUR_TURN', `It is ${state.turn.color}'s turn`);
  const events: GameEvent[] = [{ type: 'turnSkipped', color, reason }];
  const turn = passTurn(state, color, events);
  return { ok: true, state: { ...state, turn, version: state.version + 1 }, events };
}

/**
 * Ends the game in `winner`'s favour because `loser` stopped playing (the room
 * decides when that's allowed). No tokens move; the winner is recorded as is.
 */
export function forfeitGame(state: GameState, winner: PlayerColor, loser: PlayerColor): EngineResult {
  if (state.turn.phase === 'finished') return fail('GAME_FINISHED', 'The game is over');
  if (winner === loser || !findPlayer(state, winner) || !findPlayer(state, loser)) {
    return fail('INVALID_TOKEN', 'Both players must be in the game');
  }
  const events: GameEvent[] = [
    { type: 'gameForfeited', color: loser },
    { type: 'gameWon', color: winner },
  ];
  return {
    ok: true,
    state: { ...state, winner, turn: { color: winner, phase: 'finished', dice: null, consecutiveSixes: 0 }, version: state.version + 1 },
    events,
  };
}
