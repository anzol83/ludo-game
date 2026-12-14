import { ROOM_IDLE_TTL_MS } from '@ludo/shared';
import type { Env } from './config/env.ts';
import { errorMeta, logger } from './logger.ts';
import type { LeaseKeeper } from './rooms/lease.ts';
import { RoomPersistence, type RoomRepository } from './rooms/persistence.ts';
import { restoreRooms } from './rooms/records.ts';
import { RoomService } from './rooms/roomService.ts';
import { startServer, type RunningServer } from './server.ts';
import { APP_VERSION } from './version.ts';

const STATS_INTERVAL_MS = 5 * 60_000;

export type InstanceEnv = Pick<
  Env,
  | 'NODE_ENV'
  | 'PORT'
  | 'CLIENT_ORIGIN'
  | 'TRUST_PROXY'
  | 'TURN_TIMEOUT_MS'
  | 'FORFEIT_AFTER_MS'
  | 'MAX_ROOMS'
  | 'MAX_CONNECTIONS_PER_IP'
  | 'ROOM_CREATES_PER_IP'
>;

export interface InstanceDeps {
  repo: RoomRepository;
  /** Single-writer lease. Null only without a database (development), where nothing is shared. */
  lease: LeaseKeeper | null;
  /** Readiness for /ready. */
  ready?: () => boolean;
  /** Persistence label for logs. */
  persistence: 'mongodb' | 'memory';
  /** Debounce for room saves (tests use a long one to prove shutdown flushes). */
  saveDebounceMs?: number;
}

export interface ShutdownOptions {
  reason: string;
  /**
   * Save rooms before stopping. False when another instance has taken the
   * lease: it owns the rooms now, and our copy must not overwrite them.
   */
  persist?: boolean;
}

export interface Instance {
  server: RunningServer;
  rooms: RoomService;
  persistence: RoomPersistence;
  restoredRooms: number;
  /** Stored rooms that failed validation and were left out. */
  skippedRooms: number;
  /** Graceful, ordered shutdown. Safe to call more than once. */
  shutdown: (options: ShutdownOptions) => Promise<void>;
}

/**
 * Boots one game server instance:
 *   1. wait for the single-writer lease (another instance may still be running),
 *   2. load every saved room,
 *   3. start HTTP + Socket.IO and re-arm turn timers.
 * Rooms are only ever loaded by the lease holder, so two instances can never
 * accept moves for the same room independently.
 */
export async function startInstance(env: InstanceEnv, deps: InstanceDeps): Promise<Instance | null> {
  if (deps.lease && !(await deps.lease.acquire())) return null; // cancelled while waiting

  let persistence: RoomPersistence | null = null;
  const rooms = new RoomService({
    turnTimeoutMs: env.TURN_TIMEOUT_MS,
    forfeitAfterMs: env.FORFEIT_AFTER_MS,
    onChange: (code) => persistence?.changed(code),
    onDelete: (code) => persistence?.deleted(code),
  });
  persistence = new RoomPersistence(deps.repo, (code) => rooms.exportRoom(code), {
    ttlMs: ROOM_IDLE_TTL_MS,
    ...(deps.saveDebounceMs !== undefined ? { debounceMs: deps.saveDebounceMs } : {}),
  });
  // Each stored room is validated and restored on its own; bad ones are skipped, not fatal.
  const report = restoreRooms(rooms, await deps.repo.loadAll());

  const server = await startServer(env, {
    rooms,
    ...(deps.ready ? { ready: deps.ready } : {}),
    security: {
      allowMissingOrigin: env.NODE_ENV !== 'production',
      trustProxy: env.TRUST_PROXY,
      maxConnectionsPerIp: env.MAX_CONNECTIONS_PER_IP,
      roomCreatesPerIp: env.ROOM_CREATES_PER_IP,
      maxRooms: env.MAX_ROOMS,
    },
  });
  server.resumeRooms();

  logger.info('server.started', {
    version: APP_VERSION,
    env: env.NODE_ENV,
    port: server.port,
    origins: env.CLIENT_ORIGIN,
    persistence: deps.persistence,
    restoredRooms: report.restored,
    skippedRooms: report.skipped.length,
    lease: deps.lease?.owner ?? null,
  });

  const stats = setInterval(() => {
    const memory = process.memoryUsage();
    logger.info('server.stats', {
      rooms: rooms.size,
      connections: server.io.engine.clientsCount,
      rssMb: Math.round(memory.rss / 1_048_576),
      heapMb: Math.round(memory.heapUsed / 1_048_576),
      persistenceFailures: persistence.failures,
    });
  }, STATS_INTERVAL_MS);
  stats.unref();

  let stopping: Promise<void> | null = null;
  const shutdown = ({ reason, persist = true }: ShutdownOptions): Promise<void> => {
    stopping ??= (async () => {
      logger.info('server.stopping', { reason, persist });
      clearInterval(stats);
      // 1. Freeze: no new connections, no more requests, no timers. Room state is now final.
      server.drain();
      // 2. Save it while players are still connected (they'll resume from exactly this).
      if (persist) {
        try {
          await persistence.flush();
          logger.info('server.rooms_saved', { rooms: rooms.size, failures: persistence.failures });
        } catch (error) {
          logger.error('server.save_failed', errorMeta(error));
        }
      }
      persistence.close();
      // 3. Hand over: the next instance may load the rooms from here on.
      await deps.lease?.release();
      // 4. Only now drop the connections; clients reconnect to the next instance.
      await server.close();
    })();
    return stopping;
  };

  return { server, rooms, persistence, restoredRooms: report.restored, skippedRooms: report.skipped.length, shutdown };
}
