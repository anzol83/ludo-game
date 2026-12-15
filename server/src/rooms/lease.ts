import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import type mongoose from 'mongoose';
import { errorMeta, logger } from '../logger.ts';

/**
 * Single-writer guard for the game server.
 *
 * Live rooms are held in the memory of one process. If two processes ran at
 * once (a deploy overlap, a stray second instance), each would load its own
 * copy of a room and accept moves for it independently, and the copies would
 * diverge. So a process only loads rooms and serves players while it holds
 * this lease, stored in MongoDB next to the rooms. A second process waits
 * until the first releases it (graceful shutdown) or it expires (crash).
 */
export interface LeaseStore {
  /** Takes the lease if it is free, expired, or already ours. */
  tryAcquire(owner: string, ttlMs: number): Promise<boolean>;
  /** Extends our lease. `false` means another owner holds it now. Throws if the store is unreachable. */
  renew(owner: string, ttlMs: number): Promise<boolean>;
  /** Gives the lease up (only if it is ours). */
  release(owner: string): Promise<void>;
  /** Current holder, for logs. */
  holder(): Promise<{ owner: string; expiresAt: number } | null>;
}

/** In-process lease, for tests (several "instances" can share one). */
export class MemoryLeaseStore implements LeaseStore {
  private state: { owner: string; expiresAt: number } | null = null;
  constructor(private readonly now: () => number = Date.now) {}

  async tryAcquire(owner: string, ttlMs: number): Promise<boolean> {
    const now = this.now();
    if (this.state && this.state.owner !== owner && this.state.expiresAt > now) return false;
    this.state = { owner, expiresAt: now + ttlMs };
    return true;
  }

  async renew(owner: string, ttlMs: number): Promise<boolean> {
    if (this.state?.owner !== owner) return false;
    this.state = { owner, expiresAt: this.now() + ttlMs };
    return true;
  }

  async release(owner: string): Promise<void> {
    if (this.state?.owner === owner) this.state = null;
  }

  async holder() {
    return this.state ? { ...this.state } : null;
  }
}

const LEASE_ID = 'game-server';

interface LeaseDocument {
  _id: string;
  owner: string;
  expiresAt: Date;
}

/** The lease as one document in the `leases` collection. */
export class MongoLeaseStore implements LeaseStore {
  constructor(private readonly connection: mongoose.Connection) {}

  private get collection() {
    return this.connection.collection<LeaseDocument>('leases');
  }

  async tryAcquire(owner: string, ttlMs: number): Promise<boolean> {
    const now = new Date();
    try {
      // Matches only if the lease is ours or has expired; otherwise the upsert
      // tries to insert a second document with the same _id and fails (E11000).
      const doc = await this.collection.findOneAndUpdate(
        { _id: LEASE_ID, $or: [{ owner }, { expiresAt: { $lte: now } }] },
        { $set: { owner, expiresAt: new Date(now.getTime() + ttlMs) } },
        { upsert: true, returnDocument: 'after' },
      );
      return doc?.owner === owner;
    } catch (error) {
      if ((error as { code?: number }).code === 11000) return false;
      throw error;
    }
  }

  async renew(owner: string, ttlMs: number): Promise<boolean> {
    const result = await this.collection.updateOne(
      { _id: LEASE_ID, owner },
      { $set: { expiresAt: new Date(Date.now() + ttlMs) } },
    );
    return result.matchedCount === 1;
  }

  async release(owner: string): Promise<void> {
    await this.collection.deleteOne({ _id: LEASE_ID, owner });
  }

  async holder() {
    const doc = await this.collection.findOne({ _id: LEASE_ID });
    return doc ? { owner: doc.owner, expiresAt: doc.expiresAt.getTime() } : null;
  }
}

export interface LeaseKeeperOptions {
  /** How long a lease lasts without renewal (how long a crashed holder blocks a successor). */
  ttlMs?: number;
  /** How often the holder renews. Must be well under ttlMs. */
  renewMs?: number;
  /** How often a waiting instance retries. */
  retryMs?: number;
  /** Called once if another instance takes the lease while we hold it. */
  onLost?: () => void;
}

/** Acquires, renews and releases the lease for this process. */
export class LeaseKeeper {
  readonly owner = `${hostname()}:${process.pid}:${randomBytes(4).toString('hex')}`;
  private readonly ttlMs: number;
  private readonly renewMs: number;
  private readonly retryMs: number;
  private renewTimer: ReturnType<typeof setInterval> | null = null;
  private held = false;
  private cancelled = false;
  private wake: (() => void) | null = null;
  onLost: () => void;

  constructor(
    private readonly store: LeaseStore,
    options: LeaseKeeperOptions = {},
  ) {
    this.ttlMs = options.ttlMs ?? 20_000;
    this.renewMs = options.renewMs ?? 5_000;
    this.retryMs = options.retryMs ?? 2_000;
    this.onLost = options.onLost ?? (() => undefined);
  }

  get isHeld(): boolean {
    return this.held;
  }

  /** Resolves once this process holds the lease (true), or false if cancelled while waiting. */
  async acquire(): Promise<boolean> {
    let waitingSince: number | null = null;
    let lastLog = 0;
    while (!this.cancelled) {
      try {
        if (await this.store.tryAcquire(this.owner, this.ttlMs)) {
          this.held = true;
          this.startRenewing();
          logger.info('lease.acquired', { owner: this.owner, waitedMs: waitingSince === null ? 0 : Date.now() - waitingSince });
          return true;
        }
        waitingSince ??= Date.now();
        if (Date.now() - lastLog >= 15_000) {
          lastLog = Date.now();
          const holder = await this.store.holder().catch(() => null);
          logger.warn('lease.waiting', {
            owner: this.owner,
            holder: holder?.owner ?? null,
            expiresInMs: holder ? holder.expiresAt - Date.now() : null,
            hint: 'Another game server instance holds the lease. This one answers /health but refuses players until that instance stops (or its lease expires).',
          });
        }
      } catch (error) {
        logger.error('lease.acquire_failed', errorMeta(error));
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.retryMs);
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.wake = null;
    }
    return false;
  }

  /** Stops waiting for the lease (shutdown before startup finished). */
  cancel(): void {
    this.cancelled = true;
    this.wake?.();
  }

  /** Gives the lease up so a successor can start immediately. */
  async release(): Promise<void> {
    this.stopRenewing();
    if (!this.held) return;
    this.held = false;
    try {
      await this.store.release(this.owner);
      logger.info('lease.released', { owner: this.owner });
    } catch (error) {
      // The lease expires on its own after ttlMs.
      logger.error('lease.release_failed', errorMeta(error));
    }
  }

  private startRenewing(): void {
    this.renewTimer = setInterval(() => void this.renew(), this.renewMs);
    this.renewTimer.unref();
  }

  private stopRenewing(): void {
    if (this.renewTimer) clearInterval(this.renewTimer);
    this.renewTimer = null;
  }

  private async renew(): Promise<void> {
    if (!this.held) return;
    try {
      if (await this.store.renew(this.owner, this.ttlMs)) return;
      // Someone else holds it: we must stop serving at once.
      this.held = false;
      this.stopRenewing();
      logger.error('lease.lost', { owner: this.owner });
      this.onLost();
    } catch (error) {
      // Database unreachable: keep serving (no successor can take the lease
      // without the database either), and keep trying.
      logger.warn('lease.renew_failed', errorMeta(error));
    }
  }
}
