import mongoose from 'mongoose';
import { errorMeta, logger } from '../logger.ts';

export type DatabaseStatus = 'disabled' | 'connecting' | 'connected' | 'disconnected';

let enabled = false;

/**
 * Connects to MongoDB (Atlas in production). When no URI is configured
 * (development only — env validation enforces it in production) rooms are
 * kept in memory only. A configured-but-unreachable database fails the boot:
 * better than silently running without persistence.
 *
 * After boot the driver reconnects on its own; the game keeps running from
 * memory meanwhile and writes resume when the connection returns.
 */
export async function connectToDatabase(uri: string | undefined): Promise<void> {
  if (uri === undefined) {
    logger.warn('db.disabled', { reason: 'MONGODB_URI not set — rooms are kept in memory only (development)' });
    return;
  }

  enabled = true;
  mongoose.set('strictQuery', true);
  mongoose.connection.on('disconnected', () => logger.warn('db.disconnected'));
  mongoose.connection.on('reconnected', () => logger.info('db.reconnected'));
  mongoose.connection.on('error', (error: unknown) => logger.error('db.error', errorMeta(error)));

  try {
    await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 10_000,
      maxPoolSize: 10,
      // Indexes are created explicitly (MongoRoomRepository.init), not on every model compile.
      autoIndex: false,
      appName: 'ludo-social',
    });
    logger.info('db.connected', { db: mongoose.connection.name });
  } catch (error) {
    logger.error('db.connect_failed', errorMeta(error));
    throw error;
  }
}

export async function disconnectFromDatabase(): Promise<void> {
  if (enabled) await mongoose.disconnect();
}

export function getDatabaseStatus(): DatabaseStatus {
  if (!enabled) return 'disabled';
  switch (mongoose.connection.readyState) {
    case mongoose.ConnectionStates.connected:
      return 'connected';
    case mongoose.ConnectionStates.connecting:
      return 'connecting';
    default:
      return 'disconnected';
  }
}

/** Ready to serve: no database configured, or connected. */
export function databaseReady(): boolean {
  const status = getDatabaseStatus();
  return status === 'disabled' || status === 'connected';
}
