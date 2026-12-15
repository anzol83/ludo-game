import type { Server as HttpServer } from 'node:http';
import {
  pingPayloadSchema,
  type ClientToServerEvents,
  type ServerToClientEvents,
  type SocketData,
} from '@ludo/shared';
import { Server, type Socket } from 'socket.io';
import { originMatcher } from '../config/env.ts';
import { errorMeta, logger } from '../logger.ts';
import { RoomService } from '../rooms/roomService.ts';
import { APP_VERSION } from '../version.ts';
import { clientIp, KeyedRateLimiter } from './clientIp.ts';
import { registerRoomHandlers, type RateLimit } from './roomHandlers.ts';
import { isAck, validatePayload } from './validate.ts';

export type GameServer = Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;
export type GameSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

export interface SocketSecurity {
  /** Allowed browser origins (exact or single-label wildcard). */
  origins: readonly string[];
  /**
   * Accept connections that send no Origin header (non-browser clients).
   * Only for development and tests: browsers always send Origin.
   */
  allowMissingOrigin: boolean;
  /** Trusted proxy hops in front of the server (TRUST_PROXY). 0 ignores X-Forwarded-For. */
  trustProxy: number;
  maxConnectionsPerIp: number;
  roomCreatesPerIp: number;
  maxRooms: number;
}

export interface SocketServerOptions {
  rooms?: RoomService;
  /** How often to drop stale lobby players and expired rooms. */
  sweepIntervalMs?: number;
  /** Per-socket cap on game:roll/game:move. */
  gameActionLimit?: RateLimit;
  security?: Partial<SocketSecurity>;
  /**
   * Whether this instance may serve games yet. A replacement instance listens
   * (so the platform sees a healthy process) but refuses game connections and
   * requests until it owns the single-writer lease and has restored rooms.
   * Default: always.
   */
  acceptingGames?: () => boolean;
}

export const DEFAULT_GAME_ACTION_LIMIT: RateLimit = { limit: 8, windowMs: 2_000 };

export interface SocketServerHandle {
  io: GameServer;
  rooms: RoomService;
  sweep: () => void;
  /** Re-arms per-room timers after rooms were restored from the database. */
  resumeRooms: () => void;
  connections: () => number;
  /**
   * Starts a graceful shutdown: refuses new connections and every request
   * from connected players, and stops lobby sweeps and turn timers, so room
   * state is final and can be saved before sockets close.
   */
  drain: () => void;
}

export function createSocketServer(
  httpServer: HttpServer,
  origins: readonly string[],
  options: SocketServerOptions = {},
): SocketServerHandle {
  const security: SocketSecurity = {
    origins,
    allowMissingOrigin: true,
    trustProxy: 0,
    maxConnectionsPerIp: 20,
    roomCreatesPerIp: 20,
    maxRooms: 5_000,
    ...options.security,
  };
  const isAllowedOrigin = originMatcher(security.origins);
  const acceptingGames = options.acceptingGames ?? (() => true);
  let draining = false;

  const io: GameServer = new Server(httpServer, {
    cors: { origin: (origin, cb) => cb(null, origin === undefined ? security.allowMissingOrigin : isAllowedOrigin(origin)) },
    // CORS doesn't apply to WebSocket upgrades, so check Origin on every
    // handshake too — otherwise any website could open a socket as the visitor.
    allowRequest: (req, cb) => {
      if (draining) {
        cb('Server is restarting', false);
        return;
      }
      const origin = req.headers.origin;
      const ok = origin === undefined ? security.allowMissingOrigin : isAllowedOrigin(origin);
      if (!ok) {
        logger.warn('socket.origin_rejected', { origin: origin ?? null, allowedOrigins: security.origins });
        cb(null, false);
        return;
      }
      // Refused at the transport level, so clients retry with their normal backoff.
      if (!acceptingGames()) {
        cb('Server is starting', false);
        return;
      }
      cb(null, true);
    },
    // Lets a client that drops briefly (mobile network switch, tab sleep)
    // resume its session and receive missed events.
    connectionStateRecovery: { maxDisconnectionDuration: 2 * 60 * 1000 },
    maxHttpBufferSize: 16 * 1024,
    // Notice vanished players (phone lost signal, laptop lid closed) within ~18 s
    // instead of the default ~45 s, so turns don't stall.
    pingInterval: 10_000,
    pingTimeout: 8_000,
  });

  // Per-IP connection cap: one person can't exhaust the server with sockets.
  const perIp = new Map<string, number>();
  // Defense in depth behind allowRequest: never attach a socket before the instance is ready.
  io.use((_socket, next) => {
    if (draining || !acceptingGames()) {
      next(new Error('Server is starting'));
      return;
    }
    next();
  });
  io.use((socket, next) => {
    const ip = clientIp(socket.handshake.headers, socket.handshake.address, security.trustProxy);
    const count = perIp.get(ip) ?? 0;
    if (count >= security.maxConnectionsPerIp) {
      logger.warn('socket.ip_limit', { connections: count });
      next(new Error('Too many connections from this network'));
      return;
    }
    perIp.set(ip, count + 1);
    socket.once('disconnect', () => {
      const left = (perIp.get(ip) ?? 1) - 1;
      if (left <= 0) perIp.delete(ip);
      else perIp.set(ip, left);
    });
    next();
  });

  const createLimiter = new KeyedRateLimiter(security.roomCreatesPerIp, 10 * 60_000);
  const rooms = options.rooms ?? new RoomService();
  const roomHandlers = registerRoomHandlers(io, rooms, {
    gameActionLimit: options.gameActionLimit ?? DEFAULT_GAME_ACTION_LIMIT,
    canCreateRoom: (socket) => {
      if (rooms.size >= security.maxRooms) return 'SERVER_BUSY';
      const ip = clientIp(socket.handshake.headers, socket.handshake.address, security.trustProxy);
      return createLimiter.allow(ip) ? null : 'RATE_LIMITED';
    },
    // Not ready yet counts as draining: no room request runs before the lease is ours.
    isDraining: () => draining || !acceptingGames(),
  });

  io.on('connection', (socket) => {
    logger.debug('socket.connected', { id: socket.id, recovered: socket.recovered });
    socket.emit('system:welcome', { serverTime: Date.now(), version: APP_VERSION });

    socket.on('system:ping', (payload: unknown, ack: unknown) => {
      if (!isAck(ack)) return;
      try {
        const parsed = validatePayload(pingPayloadSchema, payload);
        if (!parsed.ok) return ack(parsed.failure);
        ack({ ok: true, data: { sentAt: parsed.data.sentAt, serverTime: Date.now() } });
      } catch (error) {
        logger.error('system.ping_failed', errorMeta(error));
        ack({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } });
      }
    });

    roomHandlers.onConnection(socket);

    socket.on('disconnect', (reason) => {
      logger.debug('socket.disconnected', { id: socket.id, reason });
    });
  });

  const interval = setInterval(() => {
    if (!acceptingGames()) return; // rooms aren't ours (or fully restored) yet
    roomHandlers.sweep();
    createLimiter.prune();
  }, options.sweepIntervalMs ?? 10_000);
  interval.unref();
  httpServer.on('close', () => {
    clearInterval(interval);
    roomHandlers.dispose();
  });

  return {
    io,
    rooms,
    sweep: roomHandlers.sweep,
    resumeRooms: roomHandlers.resumeRooms,
    connections: () => io.engine.clientsCount,
    drain: () => {
      if (draining) return;
      draining = true;
      clearInterval(interval);
      roomHandlers.dispose();
    },
  };
}
