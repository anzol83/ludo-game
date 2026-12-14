import type { AckResult } from '../types.ts';
import type {
  CreateRoomPayload,
  EmptyPayload,
  GameActionPayload,
  GameMovePayload,
  GameUpdate,
  JoinedRoom,
  JoinRoomPayload,
  LeftReason,
  PeekRoomPayload,
  Reaction,
  ReactionPayload,
  RematchVotePayload,
  RoomPreview,
  RoomSnapshot,
  SetColorPayload,
  SetReadyPayload,
} from './room.ts';
import type { PingPayload } from './schemas.ts';

/**
 * Typed Socket.IO contract. Both the server (`new Server<...>`) and the client
 * (`io(...) as Socket<...>`) use these interfaces, so an event can't drift
 * between the two sides. Every client → server payload also has a Zod schema
 * (./schemas.ts, ./room.ts) and is validated on the server before use.
 *
 * Pattern: every client → server event is a request with an acknowledgement
 * (`AckResult<T>`). Shared state changes are then broadcast to the whole room
 * (`room:updated`, `game:updated`), including to the requester, so every
 * client renders from the same server-produced state.
 */

export interface PongData {
  sentAt: number;
  serverTime: number;
}

type Ack<T> = (result: AckResult<T>) => void;

export interface ClientToServerEvents {
  'system:ping': (payload: PingPayload, ack: Ack<PongData>) => void;

  /** Does this room exist, and what can a visitor see? Used for invite links. */
  'room:peek': (payload: PeekRoomPayload, ack: Ack<RoomPreview>) => void;
  'room:create': (payload: CreateRoomPayload, ack: Ack<JoinedRoom>) => void;
  /** Joins, or — with a valid sessionToken — reclaims an existing seat. */
  'room:join': (payload: JoinRoomPayload, ack: Ack<JoinedRoom>) => void;
  'room:setColor': (payload: SetColorPayload, ack: Ack<RoomSnapshot>) => void;
  'room:setReady': (payload: SetReadyPayload, ack: Ack<RoomSnapshot>) => void;
  /** Host only. */
  'room:start': (payload: EmptyPayload, ack: Ack<RoomSnapshot>) => void;
  'room:leave': (payload: EmptyPayload, ack: Ack<null>) => void;
  /**
   * After a game: vote for (or withdraw from) a rematch. It starts automatically
   * once every connected player has voted yes (at least two).
   */
  'room:rematch': (payload: RematchVotePayload, ack: Ack<RoomSnapshot>) => void;
  /** Quick emoji reaction to the table. */
  'room:react': (payload: ReactionPayload, ack: Ack<null>) => void;
  /** "I'm back": clears your Away status (and your timeout count). */
  'room:back': (payload: EmptyPayload, ack: Ack<RoomSnapshot>) => void;
  /** Two-player game, opponent Away long enough: end it, winning by forfeit. */
  'room:forfeit': (payload: EmptyPayload, ack: Ack<RoomSnapshot>) => void;

  /** Ask the server to roll for you. The server picks the number. */
  'game:roll': (payload: GameActionPayload, ack: Ack<GameUpdate>) => void;
  /** Ask to move one of *your own* tokens with the pending roll. */
  'game:move': (payload: GameMovePayload, ack: Ack<GameUpdate>) => void;
}

export interface ServerToClientEvents {
  'system:welcome': (data: { serverTime: number; version: string }) => void;
  /** Full room state after any room-level change (players, presence, start, rematch). */
  'room:updated': (room: RoomSnapshot) => void;
  /** Someone at the table reacted. */
  'room:reaction': (reaction: Reaction) => void;
  /** New game state after every accepted roll/move or server-side turn skip. */
  'game:updated': (update: GameUpdate) => void;
  /** This connection no longer holds a seat (opened in another tab, removed, or room expired). */
  'room:left': (data: { code: string; reason: LeftReason }) => void;
}

/** Per-socket server state. */
export interface SocketData {
  roomCode?: string;
  playerId?: string;
}
