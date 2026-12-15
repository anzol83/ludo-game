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

/**
 * What this instance may do right now:
 *   waiting_for_lease — listening (health checks pass) but refusing game traffic,
 *   restoring         — owns the lease, loading rooms,
 *   ready             — serving games,
 *   stopping / failed — shutting down.
 */
export type GameState = 'waiting_for_lease' | 'restoring' | 'ready' | 'stopping' | 'failed';

export interface Instance {
  server: RunningServer;
  rooms: RoomService;
  persistence: RoomPersistence;
  /** Current game-serving state. */
  readonly state: GameState;
  /** Rooms restored from the database (0 until restored). */
  readonly restoredRooms: number;
  /** Stored rooms that failed validation and were left out. */
  readonly skippedRooms: number;
  /**
   * Settles when startup finishes: true once serving games, false if shutdown
   * came first. Rejects if startup failed — by then HTTP is closed and the
   * lease released.
   */
  ready: Promise<boolean>;
  /** Graceful, ordered shutdown. Safe in any state and safe to call more than once. */
  shutdown: (options: ShutdownOptions) => Promise<void>;
}

/**
 * Boots one game server instance:
 *   1. start HTTP + Socket.IO at once, so the platform sees an open port and a
 *      passing /health — but refuse game connections and requests,
 *   2. wait for the single-writer lease (the previous instance may still be
 *      serving its players until it is told to stop),
 *   3. load every saved room, re-arm turn timers, and only then accept players.
 * Rooms are only ever loaded or changed by the lease holder, so two instances
 * can never accept moves for the same room independently.
 *
 * Returns as soon as the server listens; `instance.ready` tracks the rest.
 */
export async function createInstance(env: InstanceEnv, deps: InstanceDeps): Promise<Instance> {
  let state: GameState = 'waiting_for_lease';
  let restoredRooms = 0;
  let skippedRooms = 0;

  let persistence: RoomPersistence | null = null;
  const rooms = new RoomService({
    turnTimeoutMs: env.TURN_TIMEOUT_MS,
    forfeitAfterMs: env.FORFEIT_AFTER_MS,
    onChange: (code) => persistence?.changed(code),
    onDelete: (code) => persistence?.deleted(code),
  });
  const store = new RoomPersistence(deps.repo, (code) => rooms.exportRoom(code), {
    ttlMs: ROOM_IDLE_TTL_MS,
    ...(deps.saveDebounceMs !== undefined ? { debounceMs: deps.saveDebounceMs } : {}),
  });
  persistence = store;

  let server: RunningServer;
  try {
    server = await startServer(env, {
      rooms,
      acceptingGames: () => state === 'ready',
      ready: () => state === 'ready' && (deps.ready ? deps.ready() : true),
      gameState: () => state,
      security: {
        allowMissingOrigin: env.NODE_ENV !== 'production',
        trustProxy: env.TRUST_PROXY,
        maxConnectionsPerIp: env.MAX_CONNECTIONS_PER_IP,
        roomCreatesPerIp: env.ROOM_CREATES_PER_IP,
        maxRooms: env.MAX_ROOMS,
      },
    });
  } catch (error) {
    store.close();
    throw error; // nothing listens and the lease was never requested
  }

  // Logged before the lease wait, so every instance shows the origins it actually enforces.
  logger.info('server.listening', {
    version: APP_VERSION,
    env: env.NODE_ENV,
    port: server.port,
    allowedOrigins: env.CLIENT_ORIGIN,
    persistence: deps.persistence,
    state,
  });

  const stats = setInterval(() => {
    const memory = process.memoryUsage();
    logger.info('server.stats', {
      state,
      rooms: rooms.size,
      connections: server.io.engine.clientsCount,
      rssMb: Math.round(memory.rss / 1_048_576),
      heapMb: Math.round(memory.heapUsed / 1_048_576),
      persistenceFailures: store.failures,
    });
  }, STATS_INTERVAL_MS);
  stats.unref();

  let stopRequested = false;
  let restored = false; // rooms in memory are the lease holder's, complete copy

  const startup = (async (): Promise<boolean> => {
    if (deps.lease && !(await deps.lease.acquire())) return false; // cancelled while waiting
    if (stopRequested) return false; // acquired in the same moment shutdown began; shutdown releases it
    state = 'restoring';
    // Each stored room is validated and restored on its own; bad ones are skipped, not fatal.
    const report = restoreRooms(rooms, await deps.repo.loadAll());
    restoredRooms = report.restored;
    skippedRooms = report.skipped.length;
    restored = true;
    if (stopRequested) return false;
    server.resumeRooms();
    state = 'ready';
    logger.info('server.started', {
      version: APP_VERSION,
      env: env.NODE_ENV,
      port: server.port,
      origins: env.CLIENT_ORIGIN,
      persistence: deps.persistence,
      restoredRooms,
      skippedRooms,
      lease: deps.lease?.owner ?? null,
    });
    return true;
  })();

  let stopping: Promise<void> | null = null;
  const stop = (reason: string, persist: boolean, failed: boolean): Promise<void> => {
    stopping ??= (async () => {
      const wasReady = state === 'ready';
      logger.info('server.stopping', { reason, persist, state });
      stopRequested = true;
      state = failed ? 'failed' : 'stopping';
      clearInterval(stats);
      // 1. Freeze: no new connections, no more requests, no timers. Room state is now final.
      server.drain();
      // Stop waiting for the lease, and let any restore in flight finish, so nothing races the steps below.
      deps.lease?.cancel();
      await startup.catch(() => undefined);
      // 2. Save while players are still connected (they'll resume from exactly this) —
      //    only rooms this instance owns: never a partial copy, never without the lease.
      const owns = restored && (deps.lease ? deps.lease.isHeld : true);
      if (persist && owns) {
        try {
          await store.flush();
          logger.info('server.rooms_saved', { rooms: rooms.size, failures: store.failures });
        } catch (error) {
          logger.error('server.save_failed', errorMeta(error));
        }
      } else if (persist && !wasReady) {
        logger.info('server.rooms_not_saved', { reason: 'instance never served games' });
      }
      store.close();
      // 3. Hand over: the next instance may load the rooms from here on.
      await deps.lease?.release();
      // 4. Only now drop the connections; clients reconnect to the next instance.
      await server.close();
    })();
    return stopping;
  };

  // Startup failure (e.g. the database fails while loading rooms): release and close everything.
  const ready = startup.catch(async (error: unknown) => {
    logger.error('server.start_failed', errorMeta(error));
    await stop('startup failed', false, true).catch((closeError: unknown) =>
      logger.error('server.shutdown_failed', errorMeta(closeError)),
    );
    throw error;
  });
  ready.catch(() => undefined); // callers that only call shutdown() mustn't see an unhandled rejection

  return {
    server,
    rooms,
    persistence: store,
    get state() {
      return state;
    },
    get restoredRooms() {
      return restoredRooms;
    },
    get skippedRooms() {
      return skippedRooms;
    },
    ready,
    shutdown: ({ reason, persist = true }) => stop(reason, persist, false),
  };
}

/**
 * Starts an instance and waits until it serves games. Resolves null if it was
 * shut down (or the lease wait cancelled) first — the server is closed by then.
 */
export async function startInstance(env: InstanceEnv, deps: InstanceDeps): Promise<Instance | null> {
  const instance = await createInstance(env, deps);
  if (await instance.ready) return instance;
  await instance.shutdown({ reason: 'startup cancelled', persist: false });
  return null;
}
