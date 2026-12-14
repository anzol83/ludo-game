import mongoose, { Schema, type Model } from 'mongoose';
import { errorMeta, logger } from '../logger.ts';
import type { RoomRecord } from './roomService.ts';

/**
 * Durable copy of every open room, so a deploy or crash doesn't end games:
 * on boot the server reloads rooms and players reclaim their seats with
 * their session tokens. The in-memory RoomService stays the source of truth
 * while running; this layer just mirrors it.
 */
export interface RoomRepository {
  /**
   * Every room that hasn't expired, exactly as stored. Untrusted: validate each
   * with parseRoomRecord (rooms/records.ts) before restoring it.
   */
  loadAll(): Promise<unknown[]>;
  save(record: RoomRecord, expiresAt: Date): Promise<void>;
  delete(code: string): Promise<void>;
}

/** Development/test repository. Round-trips through JSON to behave like a real store. */
export class MemoryRoomRepository implements RoomRepository {
  private readonly rows = new Map<string, { json: string; expiresAt: number }>();
  writes = 0;

  async loadAll(): Promise<unknown[]> {
    const now = Date.now();
    return [...this.rows.values()].filter((r) => r.expiresAt > now).map((r) => JSON.parse(r.json) as unknown);
  }

  /** Test helper: store an arbitrary document, as a damaged or foreign database row would be. */
  putRaw(code: string, value: unknown, expiresAt = Date.now() + 60 * 60_000): void {
    this.rows.set(code, { json: JSON.stringify(value), expiresAt });
  }

  async save(record: RoomRecord, expiresAt: Date): Promise<void> {
    this.writes++;
    this.rows.set(record.code, { json: JSON.stringify(record), expiresAt: expiresAt.getTime() });
  }

  async delete(code: string): Promise<void> {
    this.rows.delete(code);
  }

  get size(): number {
    return this.rows.size;
  }
}

interface RoomDocument {
  _id: string;
  record: RoomRecord;
  expiresAt: Date;
}

const roomSchema = new Schema<RoomDocument>(
  {
    _id: { type: String, required: true },
    record: { type: Schema.Types.Mixed, required: true },
    // MongoDB deletes the document once this passes (TTL index), so abandoned
    // rooms are cleaned up even if the server never gets to do it.
    expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
  },
  { collection: 'rooms', versionKey: false, minimize: false, timestamps: false },
);

export class MongoRoomRepository implements RoomRepository {
  private readonly model: Model<RoomDocument>;

  constructor(connection: mongoose.Connection = mongoose.connection) {
    this.model = connection.models.Room ?? connection.model<RoomDocument>('Room', roomSchema);
  }

  /** Creates the TTL index if it doesn't exist yet. */
  async init(): Promise<void> {
    await this.model.syncIndexes();
  }

  async loadAll(): Promise<unknown[]> {
    const docs = await this.model.find({ expiresAt: { $gt: new Date() } }).lean().exec();
    return docs.map((doc) => doc.record as unknown);
  }

  async save(record: RoomRecord, expiresAt: Date): Promise<void> {
    await this.model.replaceOne({ _id: record.code }, { _id: record.code, record, expiresAt }, { upsert: true }).exec();
  }

  async delete(code: string): Promise<void> {
    await this.model.deleteOne({ _id: code }).exec();
  }
}

export interface PersistenceOptions {
  /** Coalesce bursts of changes (a roll + move + broadcast) into one write. */
  debounceMs?: number;
  /** How long a stored room lives without changes. */
  ttlMs: number;
  /** First retry delay after a failed save; doubles per consecutive failure of that room. */
  retryMs?: number;
  /** Longest retry delay. */
  maxRetryMs?: number;
  /** During an outage, at most one summary log line per this interval. */
  summaryMs?: number;
  now?: () => number;
  /** 0–1 random source for retry jitter (tests pass a fixed one). */
  random?: () => number;
}

/** What's going wrong while the database is failing, for aggregated logs. */
interface Outage {
  since: number;
  /** Failed attempts since the last summary line. */
  failures: number;
  totalFailures: number;
  rooms: Set<string>;
  lastError: string;
  lastSummaryAt: number;
}

/**
 * Debounced, ordered writer. Each room has its own write chain so a save can
 * never land after that room's delete. Failures never block gameplay: the room
 * is retried with exponential backoff (with jitter, so rooms don't retry in
 * lockstep), always writing its latest state.
 *
 * Logging during an outage is aggregated: one error when saving starts to
 * fail, then at most one summary per `summaryMs`, then one line when it
 * recovers — not a line per room per retry.
 */
export class RoomPersistence {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly chains = new Map<string, Promise<void>>();
  private readonly debounceMs: number;
  private readonly retryMs: number;
  private readonly maxRetryMs: number;
  private readonly summaryMs: number;
  private readonly now: () => number;
  private readonly random: () => number;
  /** Consecutive failures per room, for its backoff. */
  private readonly attempts = new Map<string, number>();
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private outage: Outage | null = null;
  private closed = false;
  /** Failed attempts since start (for stats). */
  failures = 0;

  constructor(
    private readonly repo: RoomRepository,
    private readonly getRecord: (code: string) => RoomRecord | null,
    private readonly options: PersistenceOptions,
  ) {
    this.debounceMs = options.debounceMs ?? 250;
    this.retryMs = options.retryMs ?? 2_000;
    this.maxRetryMs = options.maxRetryMs ?? 60_000;
    this.summaryMs = options.summaryMs ?? 60_000;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
  }

  changed(code: string): void {
    if (this.closed || this.timers.has(code)) return;
    const timer = setTimeout(() => {
      this.timers.delete(code);
      this.enqueue(code, () => this.write(code));
    }, this.debounceMs);
    timer.unref?.();
    this.timers.set(code, timer);
  }

  deleted(code: string): void {
    if (this.closed) return;
    const timer = this.timers.get(code);
    if (timer) clearTimeout(timer);
    this.timers.delete(code);
    this.clearRetry(code);
    this.enqueue(code, async () => {
      try {
        await this.repo.delete(code);
        this.succeeded(code);
      } catch (error) {
        // Not retried: the database's TTL index removes the row anyway.
        this.failed(code, error, 'delete');
      }
    });
  }

  /**
   * Stops recording changes. Used at shutdown after the final flush: players
   * being disconnected must not overwrite the saved state, and once the lease
   * is released another instance owns the rooms.
   */
  close(): void {
    this.closed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();
  }

  /** True while saves are failing. */
  get degraded(): boolean {
    return this.outage !== null;
  }

  /** Writes everything pending now (graceful shutdown). */
  async flush(): Promise<void> {
    // Rooms waiting for a retry are written now too (one last attempt).
    for (const [code, timer] of this.retryTimers) {
      clearTimeout(timer);
      if (!this.timers.has(code)) this.enqueue(code, () => this.write(code));
    }
    this.retryTimers.clear();
    for (const [code, timer] of this.timers) {
      clearTimeout(timer);
      this.enqueue(code, () => this.write(code));
    }
    this.timers.clear();
    await Promise.all(this.chains.values());
  }

  private async write(code: string): Promise<void> {
    const record = this.getRecord(code);
    if (!record) {
      this.settled(code); // deleted meanwhile (the delete is queued separately): nothing left to retry
      return;
    }
    try {
      await this.repo.save(record, new Date(record.updatedAt + this.options.ttlMs));
      this.succeeded(code);
    } catch (error) {
      this.failed(code, error, 'save');
      if (this.closed) return;
      this.scheduleRetry(code);
    }
  }

  /** Delay before this room's next attempt: retryMs × 2^(failures−1), capped, ±20% jitter. */
  retryDelay(code: string): number {
    const attempt = this.attempts.get(code) ?? 1;
    const base = Math.min(this.maxRetryMs, this.retryMs * 2 ** (attempt - 1));
    return Math.round(base * (0.8 + 0.4 * this.random()));
  }

  private scheduleRetry(code: string): void {
    this.clearRetry(code);
    const timer = setTimeout(() => {
      this.retryTimers.delete(code);
      this.changed(code); // writes the room's latest state, not the one that failed
    }, this.retryDelay(code));
    timer.unref?.();
    this.retryTimers.set(code, timer);
  }

  private clearRetry(code: string): void {
    const timer = this.retryTimers.get(code);
    if (timer) clearTimeout(timer);
    this.retryTimers.delete(code);
  }

  private failed(code: string, error: unknown, operation: 'save' | 'delete'): void {
    this.failures++;
    this.attempts.set(code, (this.attempts.get(code) ?? 0) + 1);
    const message = String(errorMeta(error).error);
    const now = this.now();
    if (!this.outage) {
      // First failure: say so once, with the cause.
      // Only saves are retried, so only they keep the outage open.
      this.outage = { since: now, failures: 1, totalFailures: 1, rooms: new Set(operation === 'save' ? [code] : []), lastError: message, lastSummaryAt: now };
      logger.error('persistence.failing', { operation, code, ...errorMeta(error) });
      return;
    }
    const outage = this.outage;
    outage.failures++;
    outage.totalFailures++;
    if (operation === 'save') outage.rooms.add(code);
    outage.lastError = message;
    if (now - outage.lastSummaryAt >= this.summaryMs) {
      logger.error('persistence.still_failing', {
        failedAttempts: outage.failures,
        roomsAffected: outage.rooms.size,
        downForMs: now - outage.since,
        lastError: outage.lastError,
      });
      outage.failures = 0;
      outage.lastSummaryAt = now;
    }
  }

  private succeeded(code: string): void {
    this.settled(code);
  }

  /** This room has nothing left to retry (saved, or gone). Ends the outage once no room is waiting. */
  private settled(code: string): void {
    this.attempts.delete(code);
    if (!this.outage) return;
    this.outage.rooms.delete(code);
    if (this.outage.rooms.size > 0) return; // still rooms failing
    logger.info('persistence.recovered', { downForMs: this.now() - this.outage.since, failedAttempts: this.outage.totalFailures });
    this.outage = null;
  }

  private enqueue(code: string, task: () => Promise<void>): void {
    const next = (this.chains.get(code) ?? Promise.resolve()).then(task);
    this.chains.set(code, next);
    void next.finally(() => {
      if (this.chains.get(code) === next) this.chains.delete(code);
    });
  }
}
