import type { AVATARS, PLAYER_COLORS } from './constants.ts';

export type PlayerColor = (typeof PLAYER_COLORS)[number];
export type Avatar = (typeof AVATARS)[number];

/** Stable machine-readable error codes returned to clients. */
export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'ROOM_NOT_FOUND'
  | 'ROOM_FULL'
  | 'ROOM_IN_PROGRESS'
  | 'COLOR_TAKEN'
  | 'NOT_IN_ROOM'
  | 'NOT_HOST'
  | 'NOT_ENOUGH_PLAYERS'
  | 'PLAYERS_NOT_READY'
  | 'GAME_NOT_ACTIVE'
  | 'NOT_YOUR_TURN'
  | 'WRONG_PHASE'
  | 'ILLEGAL_MOVE'
  | 'FORFEIT_NOT_ALLOWED'
  | 'STALE_STATE'
  | 'RATE_LIMITED'
  | 'SERVER_BUSY'
  | 'INTERNAL_ERROR';

export interface AppError {
  code: ErrorCode;
  message: string;
}

/** Shape of every Socket.IO acknowledgement: success with data, or a typed error. */
export type AckResult<T> = { ok: true; data: T } | { ok: false; error: AppError };
