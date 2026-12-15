import mongoose from 'mongoose';
import { loadEnv } from './config/env.ts';
import { connectToDatabase, databaseReady, disconnectFromDatabase } from './db/mongo.ts';
import { createInstance, type Instance } from './instance.ts';
import { errorMeta, logger } from './logger.ts';
import { LeaseKeeper, MongoLeaseStore } from './rooms/lease.ts';
import { MemoryRoomRepository, MongoRoomRepository, type RoomRepository } from './rooms/persistence.ts';

/** Hosts send SIGKILL after their shutdown delay (Render: 30 s by default); finish well before. */
const SHUTDOWN_TIMEOUT_MS = 20_000;

async function main(): Promise<void> {
  const env = loadEnv();

  let instance: Instance | null = null;
  let lease: LeaseKeeper | null = null;
  let shuttingDown = false;

  const shutdown = async (reason: string, code: number, persist = true): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    const force = setTimeout(() => {
      logger.error('server.shutdown_timeout');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    force.unref();
    try {
      // The instance handles every state itself: waiting for the lease, restoring, serving.
      if (instance) await instance.shutdown({ reason, persist });
      else {
        // Not listening yet (connecting to the database): nothing to save or close.
        logger.info('server.stopping', { reason, started: false });
        lease?.cancel();
        await lease?.release();
      }
      await disconnectFromDatabase();
      logger.info('server.stopped', { reason });
      process.exit(code);
    } catch (error) {
      logger.error('server.shutdown_failed', errorMeta(error));
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT', 0));
  process.on('SIGTERM', () => void shutdown('SIGTERM', 0));
  process.on('unhandledRejection', (reason) => logger.error('process.unhandled_rejection', errorMeta(reason)));
  process.on('uncaughtException', (error) => {
    logger.error('process.uncaught_exception', errorMeta(error));
    void shutdown('uncaughtException', 1);
  });

  await connectToDatabase(env.MONGODB_URI);
  let repo: RoomRepository;
  if (env.MONGODB_URI) {
    const mongoRepo = new MongoRoomRepository();
    await mongoRepo.init();
    repo = mongoRepo;
    // Another instance took over (two instances running): stop at once, without saving over its rooms.
    lease = new LeaseKeeper(new MongoLeaseStore(mongoose.connection), {
      onLost: () => void shutdown('lease lost', 1, false),
    });
  } else {
    repo = new MemoryRoomRepository();
  }

  if (shuttingDown) return; // a signal arrived while connecting; don't open a port now

  // Listens at once (the platform's port scan and /health pass), then waits for the
  // lease in the background and only serves games once it owns it.
  instance = await createInstance(env, {
    repo,
    lease,
    ready: databaseReady,
    persistence: env.MONGODB_URI ? 'mongodb' : 'memory',
  });
  if (shuttingDown) {
    // A signal arrived while the port was opening: the running shutdown saw no instance yet.
    await instance.shutdown({ reason: 'shutdown during startup', persist: false });
    return;
  }
  // Startup failure has already closed HTTP and released the lease; exit so the host restarts us.
  instance.ready.catch(() => void shutdown('startup failed', 1, false));
}

main().catch((error: unknown) => {
  logger.error('server.start_failed', errorMeta(error));
  process.exit(1);
});
