import {
  createRoomPayloadSchema,
  emptyPayloadSchema,
  gameActionPayloadSchema,
  gameMovePayloadSchema,
  joinRoomPayloadSchema,
  peekRoomPayloadSchema,
  reactionPayloadSchema,
  rematchVotePayloadSchema,
  setColorPayloadSchema,
  setReadyPayloadSchema,
  type AckResult,
  type ErrorCode,
  type GameUpdate,
  type LeftReason,
  type RoomSnapshot,
} from '@ludo/shared';
import type { z } from 'zod';
import { errorMeta, logger } from '../logger.ts';
import type { RoomService, Seat, ServiceResult } from '../rooms/roomService.ts';
import type { GameServer, GameSocket } from './socket.ts';
import { isAck, validatePayload } from './validate.ts';

const channel = (code: string) => `room:${code}`;

/** Fixed-window counter: at most `limit` events per `windowMs`. */
class RateLimiter {
  private start = Date.now();
  private count = 0;
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}
  allow(): boolean {
    const now = Date.now();
    if (now - this.start > this.windowMs) {
      this.start = now;
      this.count = 0;
    }
    return ++this.count <= this.limit;
  }
}

export interface RateLimit {
  limit: number;
  windowMs: number;
}

export interface RoomHandlerOptions {
  /** Per-socket cap on game actions (a human needs ~2 per turn). */
  gameActionLimit: RateLimit;
  /** Gate for room creation (capacity, per-IP limits). Returns an error code to refuse. */
  canCreateRoom?: (socket: GameSocket) => Extract<ErrorCode, 'SERVER_BUSY' | 'RATE_LIMITED'> | null;
  /** True while the server shuts down: every request is refused so nothing changes after the final save. */
  isDraining?: () => boolean;
}

const DRAINING = {
  ok: false as const,
  error: { code: 'SERVER_BUSY' as const, message: 'Ludo Social is restarting — reconnecting you in a moment' },
};

const CREATE_REFUSALS = {
  SERVER_BUSY: 'Ludo Social is very busy right now — please try again in a few minutes',
  RATE_LIMITED: 'You’ve created a lot of rooms — please wait a few minutes',
} as const;

export function registerRoomHandlers(io: GameServer, rooms: RoomService, options: RoomHandlerOptions) {
  /** playerId → the one socket currently holding that seat. */
  const seatSockets = new Map<string, string>();
  /**
   * room code → the one timer enforcing that room's turn clock. It is tied to
   * the exact game state (round + version) it was set for; the room service
   * re-checks that on expiry, so a stale timer can never touch a newer turn.
   */
  const turnTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; round: number; version: number; dueAt: number }>();
  let disposed = false;

  const broadcastRoom = (room: RoomSnapshot) => io.to(channel(room.code)).emit('room:updated', room);
  const broadcastGame = (update: GameUpdate) => {
    io.to(channel(update.code)).emit('game:updated', update);
    // Room-level status (finished) rides along with the snapshot.
    if (update.game.turn.phase === 'finished') {
      const room = rooms.snapshotOf(update.code);
      if (room) broadcastRoom(room);
      logger.info('game.finished', {
        code: update.code,
        round: update.round,
        winner: update.game.winner,
        players: update.game.players.length,
        actions: update.game.version,
      });
    }
  };

  /** Makes the room's timer match its current turn clock (idempotent; call after any change). */
  const scheduleTurn = (code: string) => {
    const deadline = disposed ? null : rooms.turnDeadline(code);
    const existing = turnTimers.get(code);
    if (existing && deadline) {
      const dueAt = Date.now() + deadline.inMs;
      const same = existing.round === deadline.round && existing.version === deadline.version && Math.abs(existing.dueAt - dueAt) < 50;
      if (same) return; // already timing exactly this turn
    }
    if (existing) clearTimeout(existing.timer);
    turnTimers.delete(code);
    if (!deadline) return;
    const timer = setTimeout(() => {
      turnTimers.delete(code);
      const result = rooms.expireTurn(code, deadline.round, deadline.version);
      if (result) {
        const away = result.update.events.some((e) => e.type === 'turnSkipped' && e.reason === 'away');
        logger.info('turn.timed_out', { code, away });
        // Game update first: clients animate and announce the skip from it. A room
        // snapshot sent first would jump them to the new state and the update would look stale.
        broadcastGame(result.update);
        broadcastRoom(result.room);
        if (result.room.status === 'finished') logger.info('game.ended', { code, reason: result.room.endReason });
      }
      scheduleTurn(code);
    }, deadline.inMs);
    timer.unref();
    turnTimers.set(code, { timer, round: deadline.round, version: deadline.version, dueAt: Date.now() + deadline.inMs });
  };

  const release = (socket: GameSocket | undefined, code: string, reason: LeftReason | null) => {
    if (!socket) return;
    if (reason) socket.emit('room:left', { code, reason });
    void socket.leave(channel(code));
    if (socket.data.playerId && seatSockets.get(socket.data.playerId) === socket.id) {
      seatSockets.delete(socket.data.playerId);
    }
    socket.data = {};
  };

  const leaveRoom = (code: string, playerId: string) => {
    const left = rooms.leave(code, playerId);
    if (!left.ok) return;
    // Game update first, so clients play (and announce) the skip before the snapshot catches them up.
    if (left.value.update) broadcastGame(left.value.update);
    if (left.value.room) broadcastRoom(left.value.room);
    scheduleTurn(code);
  };

  /** Gives this socket the seat, leaving any previous room and evicting older sockets for the same seat. */
  const attach = (socket: GameSocket, seat: Seat) => {
    const { roomCode, playerId } = socket.data;
    if (roomCode && playerId && (roomCode !== seat.room.code || playerId !== seat.playerId)) {
      release(socket, roomCode, null);
      leaveRoom(roomCode, playerId);
    }

    const previous = seatSockets.get(seat.playerId);
    if (previous && previous !== socket.id) {
      release(io.sockets.sockets.get(previous), seat.room.code, 'replaced');
    }

    seatSockets.set(seat.playerId, socket.id);
    socket.data = { roomCode: seat.room.code, playerId: seat.playerId };
    void socket.join(channel(seat.room.code));
  };

  const sweep = () => {
    const result = rooms.sweep();
    for (const { code, playerId } of result.removed) {
      const socketId = seatSockets.get(playerId);
      release(socketId ? io.sockets.sockets.get(socketId) : undefined, code, 'removed');
    }
    if (result.expired.length > 0) logger.info('room.expired', { count: result.expired.length });
    for (const code of result.expired) {
      io.to(channel(code)).emit('room:left', { code, reason: 'expired' });
      io.in(channel(code)).socketsLeave(channel(code));
      scheduleTurn(code); // the room is gone: clears its timer
    }
    result.changed.forEach(broadcastRoom);
  };

  /** After a restart: start the turn timer of every restored room (one bad room can't stop the rest). */
  const resumeRooms = () => {
    for (const code of rooms.codes()) {
      try {
        scheduleTurn(code);
      } catch (error) {
        logger.error('room.resume_failed', { code, ...errorMeta(error) });
      }
    }
  };

  const dispose = () => {
    disposed = true;
    for (const { timer } of turnTimers.values()) clearTimeout(timer);
    turnTimers.clear();
  };

  /**
   * Socket.IO's connection-state recovery restores a dropped socket's id, rooms
   * and data without a new join. Put the player back online (or tell them their
   * seat is gone) so the server never treats a connected player as away.
   */
  const restoreRecovered = (socket: GameSocket) => {
    const { roomCode, playerId } = socket.data;
    if (!socket.recovered || !roomCode || !playerId) return;
    const holder = seatSockets.get(playerId);
    if (holder && holder !== socket.id) {
      release(socket, roomCode, 'replaced'); // the seat moved to another tab meanwhile
      return;
    }
    const room = rooms.setConnected(roomCode, playerId, true);
    if (!room) {
      release(socket, roomCode, 'removed');
      return;
    }
    seatSockets.set(playerId, socket.id);
    broadcastRoom(room);
    scheduleTurn(roomCode);
  };

  const onConnection = (socket: GameSocket) => {
    restoreRecovered(socket);
    const general = new RateLimiter(30, 5_000);
    const gameActions = new RateLimiter(options.gameActionLimit.limit, options.gameActionLimit.windowMs);
    // Reactions are fun until someone holds the button down.
    const reactions = new RateLimiter(4, 3_000);

    /** Validates, rate-limits and error-wraps one request. */
    function handle<S extends z.ZodType, T>(
      event: string,
      schema: S,
      payload: unknown,
      ack: unknown,
      run: (data: z.output<S>) => AckResult<T>,
      limiter: RateLimiter = general,
    ): void {
      if (!isAck(ack)) return;
      if (options.isDraining?.()) {
        ack(DRAINING);
        return;
      }
      if (!limiter.allow()) {
        ack({ ok: false, error: { code: 'RATE_LIMITED', message: 'Slow down a little' } });
        return;
      }
      const parsed = validatePayload(schema, payload);
      if (!parsed.ok) {
        ack(parsed.failure);
        return;
      }
      try {
        ack(run(parsed.data));
      } catch (error) {
        logger.error('socket.handler_failed', { event, ...errorMeta(error) });
        ack({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } });
      }
    }

    const toAck = <T>(result: ServiceResult<T>): AckResult<T> =>
      result.ok ? { ok: true, data: result.value } : { ok: false, error: result.error };

    /**
     * Room-scoped authorisation: the seat comes only from this socket's
     * verified session (set by create/join), never from the payload.
     */
    const seat = (): { code: string; playerId: string } | null => {
      const { roomCode, playerId } = socket.data;
      return roomCode && playerId ? { code: roomCode, playerId } : null;
    };
    const notSeated = { ok: false as const, error: { code: 'NOT_IN_ROOM' as const, message: 'Join a room first' } };

    const roomAction = (fn: (code: string, playerId: string) => ServiceResult<RoomSnapshot>): AckResult<RoomSnapshot> => {
      const s = seat();
      if (!s) return notSeated;
      const result = fn(s.code, s.playerId);
      if (result.ok) {
        broadcastRoom(result.value);
        scheduleTurn(s.code);
      }
      return toAck(result);
    };

    const gameAction = (fn: (code: string, playerId: string) => ServiceResult<GameUpdate>): AckResult<GameUpdate> => {
      const s = seat();
      if (!s) return notSeated;
      const wasAway = rooms.isAway(s.code, s.playerId);
      const result = fn(s.code, s.playerId);
      if (result.ok) {
        broadcastGame(result.value);
        if (wasAway && result.value.game.turn.phase !== 'finished') {
          const room = rooms.snapshotOf(s.code); // acting cleared their Away badge
          if (room) broadcastRoom(room);
        }
        scheduleTurn(s.code);
      }
      return toAck(result);
    };

    socket.on('room:peek', (payload, ack) =>
      handle('room:peek', peekRoomPayloadSchema, payload, ack, ({ code }) => toAck(rooms.peek(code))),
    );

    socket.on('room:create', (payload, ack) =>
      handle('room:create', createRoomPayloadSchema, payload, ack, ({ profile }) => {
        const refused = options.canCreateRoom?.(socket) ?? null;
        if (refused) return { ok: false, error: { code: refused, message: CREATE_REFUSALS[refused] } };
        const created = rooms.create(profile);
        attach(socket, created);
        logger.info('room.created', { code: created.room.code, rooms: rooms.size });
        return { ok: true, data: { room: created.room, playerId: created.playerId, sessionToken: created.sessionToken } };
      }),
    );

    socket.on('room:join', (payload, ack) =>
      handle('room:join', joinRoomPayloadSchema, payload, ack, ({ code, profile, sessionToken }) => {
        const result = rooms.join(code, profile, sessionToken);
        if (!result.ok) return { ok: false, error: result.error };
        const joined = result.value;
        attach(socket, joined);
        broadcastRoom(joined.room);
        scheduleTurn(code); // a returning player cancels their pending turn skip
        return { ok: true, data: { room: joined.room, playerId: joined.playerId, sessionToken: joined.sessionToken } };
      }),
    );

    socket.on('room:setColor', (payload, ack) =>
      handle('room:setColor', setColorPayloadSchema, payload, ack, ({ color }) =>
        roomAction((code, id) => rooms.setColor(code, id, color)),
      ),
    );

    socket.on('room:setReady', (payload, ack) =>
      handle('room:setReady', setReadyPayloadSchema, payload, ack, ({ ready }) =>
        roomAction((code, id) => rooms.setReady(code, id, ready)),
      ),
    );

    socket.on('room:start', (payload, ack) =>
      handle('room:start', emptyPayloadSchema, payload, ack, () => {
        const result = roomAction((code, id) => rooms.start(code, id));
        if (result.ok) logger.info('room.started', { code: result.data.code, players: result.data.players.length });
        return result;
      }),
    );

    socket.on('room:rematch', (payload, ack) =>
      handle('room:rematch', rematchVotePayloadSchema, payload, ack, ({ vote }) =>
        roomAction((code, id) => rooms.rematch(code, id, vote)),
      ),
    );

    socket.on('room:react', (payload, ack) =>
      handle(
        'room:react',
        reactionPayloadSchema,
        payload,
        ack,
        ({ emoji }) => {
          const s = seat();
          if (!s) return notSeated;
          const result = rooms.react(s.code, s.playerId, emoji);
          if (!result.ok) return { ok: false, error: result.error };
          io.to(channel(s.code)).emit('room:reaction', result.value);
          return { ok: true, data: null };
        },
        reactions,
      ),
    );

    socket.on('room:back', (payload, ack) =>
      handle('room:back', emptyPayloadSchema, payload, ack, () => roomAction((code, id) => rooms.back(code, id))),
    );

    socket.on('room:forfeit', (payload, ack) =>
      handle('room:forfeit', emptyPayloadSchema, payload, ack, () => {
        const s = seat();
        if (!s) return notSeated;
        const result = rooms.claimForfeit(s.code, s.playerId);
        if (!result.ok) return { ok: false, error: result.error };
        broadcastGame(result.value.update); // first, so clients play the result (see scheduleTurn)
        broadcastRoom(result.value.room);
        scheduleTurn(s.code);
        logger.info('game.ended', { code: s.code, reason: 'forfeit' });
        return { ok: true, data: result.value.room };
      }),
    );

    socket.on('room:leave', (payload, ack) =>
      handle('room:leave', emptyPayloadSchema, payload, ack, () => {
        const s = seat();
        if (!s) return { ok: true, data: null };
        release(socket, s.code, null);
        leaveRoom(s.code, s.playerId);
        return { ok: true, data: null };
      }),
    );

    socket.on('game:roll', (payload, ack) =>
      handle(
        'game:roll',
        gameActionPayloadSchema,
        payload,
        ack,
        ({ round, version }) => gameAction((code, id) => rooms.roll(code, id, round, version)),
        gameActions,
      ),
    );

    socket.on('game:move', (payload, ack) =>
      handle(
        'game:move',
        gameMovePayloadSchema,
        payload,
        ack,
        ({ round, version, token }) => gameAction((code, id) => rooms.move(code, id, round, version, token)),
        gameActions,
      ),
    );

    socket.on('disconnect', () => {
      if (disposed) return; // shutdown: the saved state already has everyone as they were
      const s = seat();
      if (!s || seatSockets.get(s.playerId) !== socket.id) return;
      seatSockets.delete(s.playerId);
      const room = rooms.setConnected(s.code, s.playerId, false);
      if (room) broadcastRoom(room);
      scheduleTurn(s.code);
    });
  };

  return { onConnection, sweep, dispose, resumeRooms };
}
