import { z } from 'zod';
import { AVATARS, PLAYER_COLORS, REACTIONS, TOKENS_PER_PLAYER } from '../constants.ts';
import type { GameStats } from '../engine/stats.ts';
import type { GameEvent, GameState } from '../engine/types.ts';
import type { Avatar, PlayerColor } from '../types.ts';
import { displayNameSchema, roomCodeSchema } from './schemas.ts';

// ── Payload schemas (client → server). The server validates every one. ──────

export const playerColorSchema = z.enum(PLAYER_COLORS);
export const avatarSchema = z.enum(AVATARS);

export const guestProfileSchema = z.object({
  name: displayNameSchema,
  avatar: avatarSchema,
  preferredColor: playerColorSchema,
});
export type GuestProfile = z.infer<typeof guestProfileSchema>;

/** Opaque secret that lets a player reclaim their seat after a refresh or reconnect. */
export const sessionTokenSchema = z.string().regex(/^[a-f0-9]{64}$/, 'Invalid session');

export const createRoomPayloadSchema = z.object({ profile: guestProfileSchema });
export type CreateRoomPayload = z.infer<typeof createRoomPayloadSchema>;

export const joinRoomPayloadSchema = z.object({
  code: roomCodeSchema,
  profile: guestProfileSchema,
  sessionToken: sessionTokenSchema.optional(),
});
export type JoinRoomPayload = z.infer<typeof joinRoomPayloadSchema>;

export const peekRoomPayloadSchema = z.object({ code: roomCodeSchema });
export type PeekRoomPayload = z.infer<typeof peekRoomPayloadSchema>;

export const setColorPayloadSchema = z.object({ color: playerColorSchema });
export type SetColorPayload = z.infer<typeof setColorPayloadSchema>;

export const setReadyPayloadSchema = z.object({ ready: z.boolean() });
export type SetReadyPayload = z.infer<typeof setReadyPayloadSchema>;

export const emptyPayloadSchema = z.object({}).strict();

/**
 * Every game action names the exact state it was decided on (round + version).
 * The server rejects anything else as stale, which also makes double taps and
 * replayed packets harmless.
 */
export const gameActionPayloadSchema = z
  .object({
    round: z.number().int().min(1),
    version: z.number().int().min(0),
  })
  .strict();
export type GameActionPayload = z.infer<typeof gameActionPayloadSchema>;

export const gameMovePayloadSchema = gameActionPayloadSchema
  .extend({ token: z.number().int().min(0).max(TOKENS_PER_PLAYER - 1) })
  .strict();
export type GameMovePayload = z.infer<typeof gameMovePayloadSchema>;

export const rematchVotePayloadSchema = z.object({ vote: z.boolean() }).strict();
export type RematchVotePayload = z.infer<typeof rematchVotePayloadSchema>;

export const reactionPayloadSchema = z.object({ emoji: z.enum(REACTIONS) }).strict();
export type ReactionPayload = z.infer<typeof reactionPayloadSchema>;
export type ReactionEmoji = (typeof REACTIONS)[number];
export type EmptyPayload = z.infer<typeof emptyPayloadSchema>;

// ── Views (server → client). Never include other players' session tokens. ──

export type RoomStatus = 'lobby' | 'playing' | 'finished';

export interface LobbyPlayer {
  readonly id: string;
  readonly name: string;
  readonly avatar: Avatar;
  readonly color: PlayerColor;
  readonly ready: boolean;
  readonly connected: boolean;
  /** Left during a game: the seat is kept (tokens stay) but their turns are skipped. */
  readonly left: boolean;
  /**
   * Marked Away after repeated timeouts: their turns are skipped quickly
   * until they act again or tap "I'm back".
   */
  readonly away: boolean;
}

/**
 * The current decision's countdown, as the server sees it. Times are relative
 * to when the server sent this (so client clock differences don't matter):
 * the clock starts `startsInMs` from now (animation grace) and runs for
 * `durationMs`. It belongs to one exact game state (round + version).
 */
export interface TurnClock {
  readonly round: number;
  readonly version: number;
  readonly color: PlayerColor;
  readonly startsInMs: number;
  /** Time left once it starts (less than totalMs if it's already running). */
  readonly durationMs: number;
  /** Full length of this clock, for drawing progress. */
  readonly totalMs: number;
  /** The player is Away: this is the short skip, not a full turn. */
  readonly away: boolean;
}

/** Why a finished game ended. */
export type EndReason = 'won' | 'abandoned' | 'forfeit' | 'allAway';

/** Two-player game whose opponent is Away: when the other player may end it by forfeit. */
export interface ForfeitOffer {
  readonly awayPlayerId: string;
  /** 0 = available now. */
  readonly availableInMs: number;
}

export interface RoomSnapshot {
  readonly code: string;
  readonly status: RoomStatus;
  readonly hostId: string;
  /** In join order. */
  readonly players: readonly LobbyPlayer[];
  /** Increments each time a game starts (first game = 1, rematch = 2, …). 0 in a fresh lobby. */
  readonly round: number;
  /** Present once the host has started the game. */
  readonly game: GameState | null;
  /** Stats for the current/last game. */
  readonly summary: GameSummary | null;
  /** After a game: ids of players who voted for a rematch. */
  readonly rematchVotes: readonly string[];
  /** Countdown for the current turn (null when no game is in progress). */
  readonly clock: TurnClock | null;
  /** Set once the room's game has finished. */
  readonly endReason: EndReason | null;
  readonly forfeit: ForfeitOffer | null;
}

export interface GameSummary {
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly players: GameStats;
}

/** A quick emoji reaction, broadcast to the room. */
export interface Reaction {
  readonly id: string;
  readonly playerId: string;
  readonly emoji: ReactionEmoji;
}

/** Broadcast after every accepted game action (and server-side turn skips). */
export interface GameUpdate {
  readonly code: string;
  readonly round: number;
  readonly game: GameState;
  /** What happened, in order — clients animate from these. */
  readonly events: readonly GameEvent[];
  /** Countdown for the decision that follows (null once the game is over). */
  readonly clock: TurnClock | null;
}

/** What someone holding an invite link can see before joining. */
export interface RoomPreview {
  readonly code: string;
  readonly status: RoomStatus;
  readonly hostName: string;
  readonly playerCount: number;
  readonly takenColors: readonly PlayerColor[];
  /** Public seat info only (no ids, no tokens). */
  readonly players: readonly { readonly name: string; readonly avatar: Avatar; readonly color: PlayerColor }[];
}

export interface JoinedRoom {
  readonly room: RoomSnapshot;
  readonly playerId: string;
  readonly sessionToken: string;
}

export type LeftReason = 'replaced' | 'removed' | 'expired';
