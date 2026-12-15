import { spawn } from 'node:child_process';
import { join } from 'node:path';
import type { AckResult, ClientToServerEvents, GameUpdate, GuestProfile, PlayerColor, RoomSnapshot, ServerToClientEvents } from '@ludo/shared';
import { io as connect, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config/env.ts';
import { startInstance, type Instance, type InstanceEnv } from '../src/instance.ts';
import { LeaseKeeper, MemoryLeaseStore, type LeaseStore } from '../src/rooms/lease.ts';
import { MemoryRoomRepository } from '../src/rooms/persistence.ts';
import type { RoomRecord } from '../src/rooms/roomService.ts';

/**
 * Audit finding C4: during a deploy two instances could run at once, each
 * loading its own copy of every room and accepting moves independently. These
 * tests cover the single-writer lease, the shutdown order (freeze → save →
 * hand over → disconnect) and a full deploy handoff between two instances.
 */

type Client = Socket<ServerToClientEvents, ClientToServerEvents>;
const ORIGIN = 'https://ludo.example';
const env: InstanceEnv = { ...loadEnv({ NODE_ENV: 'test', CLIENT_ORIGIN: ORIGIN, TURN_TIMEOUT_MS: '60000' }), PORT: 0 };

const instances: Instance[] = [];
const clients: Client[] = [];
const keepers: LeaseKeeper[] = [];
afterEach(async () => {
  clients.splice(0).forEach((c) => c.disconnect());
  for (const k of keepers.splice(0)) {
    k.cancel();
    await k.release();
  }
  await Promise.all(instances.splice(0).map((i) => i.shutdown({ reason: 'test', persist: false }).catch(() => undefined)));
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, label: string, ms = 4000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error(`Timed out: ${label}`);
    await wait(5);
  }
}
function ok<T>(result: AckResult<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
}
const profile = (name: string, preferredColor: PlayerColor): GuestProfile => ({ name, avatar: '🦊', preferredColor });

function keeper(store: LeaseStore, options: ConstructorParameters<typeof LeaseKeeper>[1] = {}) {
  const k = new LeaseKeeper(store, { retryMs: 20, ...options });
  keepers.push(k);
  return k;
}

async function boot(repo: MemoryRoomRepository, lease: LeaseKeeper, saveDebounceMs = 60_000) {
  const instance = await startInstance(env, { repo, lease, persistence: 'memory', saveDebounceMs });
  if (!instance) throw new Error('instance did not start');
  instances.push(instance);
  return instance;
}

function client(instance: Instance): Client {
  const socket: Client = connect(`http://localhost:${instance.server.port}`, {
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
    extraHeaders: { origin: ORIGIN },
  });
  clients.push(socket);
  return socket;
}
const connected = (socket: Client) =>
  new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
  });

/** Two players in a started game on `instance`; returns their sockets, seats and the latest state. */
async function startedGame(instance: Instance) {
  const ana = client(instance);
  const ben = client(instance);
  await Promise.all([connected(ana), connected(ben)]);
  const a = ok(await ana.emitWithAck('room:create', { profile: profile('Ana', 'red') }));
  const b = ok(await ben.emitWithAck('room:join', { code: a.room.code, profile: profile('Ben', 'yellow') }));
  ok(await ben.emitWithAck('room:setReady', { ready: true }));
  const started = ok(await ana.emitWithAck('room:start', {}));
  return { ana, ben, a, b, code: a.room.code, round: started.round, game: started.game! };
}

/** The socket whose turn it is rolls once. */
async function rollOnce(g: Awaited<ReturnType<typeof startedGame>>, round: number, version: number, turn: PlayerColor) {
  const socket = turn === 'red' ? g.ana : g.ben;
  return socket.emitWithAck('game:roll', { round, version });
}

// ── The lease ────────────────────────────────────────────────────────────────

describe('single-writer lease', () => {
  it('a second instance waits until the first releases the lease', async () => {
    const store = new MemoryLeaseStore();
    const first = keeper(store);
    expect(await first.acquire()).toBe(true);

    const second = keeper(store);
    let got = false;
    const waiting = second.acquire().then((v) => (got = v));
    await wait(150);
    expect(got).toBe(false);

    await first.release();
    await waiting;
    expect(got).toBe(true);
    expect((await store.holder())?.owner).toBe(second.owner);
  });

  it('a crashed holder’s lease expires and is taken over; the old holder is told it lost it', async () => {
    let now = 1_000_000;
    const store = new MemoryLeaseStore(() => now);
    let lost = 0;
    // Renews only every 200 ms, standing in for a holder that froze or lost the network.
    const frozen = keeper(store, { ttlMs: 10_000, renewMs: 200, onLost: () => lost++ });
    await frozen.acquire();

    const successor = keeper(store, { ttlMs: 10_000 });
    const taken = successor.acquire();
    await wait(60);
    expect(successor.isHeld).toBe(false); // the lease is still valid

    now += 60_000; // …until it expires
    await taken;
    expect(successor.isHeld).toBe(true);
    // On its next renewal the old holder learns another instance owns the rooms now.
    await until(() => lost === 1, 'old holder notified', 2_000);
    expect(frozen.isHeld).toBe(false);
  });

  it('database errors while renewing do not drop the lease (no successor can take it without the database)', async () => {
    const store = new MemoryLeaseStore();
    let lost = 0;
    const k = keeper(store, { renewMs: 20, onLost: () => lost++ });
    await k.acquire();
    store.renew = async () => {
      throw new Error('database unreachable');
    };
    await wait(100);
    expect(k.isHeld).toBe(true);
    expect(lost).toBe(0);
  });

  it('a shutdown while waiting for the lease stops waiting', async () => {
    const store = new MemoryLeaseStore();
    await keeper(store).acquire();
    const second = keeper(store);
    const waiting = second.acquire();
    second.cancel();
    expect(await waiting).toBe(false);
  });
});

// ── Shutdown and deploy handoff ──────────────────────────────────────────────

describe('deploy handoff between two instances', () => {
  it('the new instance waits, the old one freezes → saves → hands over → disconnects, and players resume exactly where they were', async () => {
    const repo = new MemoryRoomRepository();
    const store = new MemoryLeaseStore();
    const log: string[] = [];
    const save = repo.save.bind(repo);
    repo.save = async (record: RoomRecord, expiresAt: Date) => {
      log.push(`save v${record.game?.version ?? '-'}`);
      return save(record, expiresAt);
    };
    const release = store.release.bind(store);
    store.release = async (owner: string) => {
      log.push('lease released');
      return release(owner);
    };

    // Old instance with a game in progress. Saves are debounced for 60 s, so
    // nothing is in the database yet — only a flush at shutdown can save it.
    const oldInstance = await boot(repo, keeper(store));
    const g = await startedGame(oldInstance);
    const rolled = ok(await rollOnce(g, g.round, g.game.version, g.game.turn.color));
    const live: GameUpdate = rolled;
    expect(repo.size).toBe(0);

    // New instance starts during the deploy: it must not load or serve anything yet.
    let newInstance: Instance | null = null;
    const booting = startInstance(env, { repo, lease: keeper(store), persistence: 'memory', saveDebounceMs: 60_000 }).then((i) => {
      newInstance = i;
      if (i) instances.push(i);
      log.push('new instance started');
    });
    await wait(150);
    expect(newInstance).toBeNull();

    // The client learns of the disconnect over the network, a moment after the server closes its
    // socket — and the successor (already listening) can finish starting before that arrives.
    // Wait for the event itself rather than assume it lands before `booting` settles.
    const anaDisconnected = new Promise<void>((resolve) =>
      g.ana.once('disconnect', () => {
        log.push('players disconnected');
        resolve();
      }),
    );
    await oldInstance.shutdown({ reason: 'SIGTERM' });
    await Promise.all([booting, anaDisconnected]);

    // Order: state saved (final version) → lease handed over → players disconnected → successor started.
    expect(log.filter((l) => l !== 'new instance started' && !l.startsWith('save v-'))).toEqual([
      `save v${live.game.version}`,
      'lease released',
      'players disconnected',
    ]);
    expect(log.indexOf('new instance started')).toBeGreaterThan(log.indexOf('lease released'));

    // The old instance is gone for good.
    const late = client(oldInstance);
    await expect(connected(late)).rejects.toThrow();

    // The new instance restored the room at exactly the state players last saw…
    const next = newInstance as unknown as Instance;
    expect(next.restoredRooms).toBe(1);
    expect(next.rooms.snapshotOf(g.code)?.game?.version).toBe(live.game.version);

    // …and both players reclaim their seats and carry on from that version.
    const ana2 = client(next);
    const ben2 = client(next);
    await Promise.all([connected(ana2), connected(ben2)]);
    const ra = ok(await ana2.emitWithAck('room:join', { code: g.code, profile: profile('Ana', 'red'), sessionToken: g.a.sessionToken }));
    const rb = ok(await ben2.emitWithAck('room:join', { code: g.code, profile: profile('Ben', 'yellow'), sessionToken: g.b.sessionToken }));
    expect([ra.playerId, rb.playerId]).toEqual([g.a.playerId, g.b.playerId]);
    const state = ra.room.game!;
    expect(state.version).toBe(live.game.version);
    const mover = state.turn.color === 'red' ? ana2 : ben2;
    const action =
      state.turn.phase === 'awaitingRoll'
        ? await mover.emitWithAck('game:roll', { round: ra.room.round, version: state.version })
        : await mover.emitWithAck('game:move', {
            round: ra.room.round,
            version: state.version,
            token: state.players.find((p) => p.color === state.turn.color)!.tokens.findIndex((_, i) => i >= 0),
          });
    // Any engine answer except a stale/lost-seat one proves the new instance is authoritative for this room.
    expect(action.ok || !['STALE_STATE', 'NOT_IN_ROOM', 'ROOM_NOT_FOUND'].includes(action.error.code)).toBe(true);
  });

  it('once shutdown starts, requests are refused and new connections rejected — nothing changes after the save', async () => {
    const repo = new MemoryRoomRepository();
    const save = repo.save.bind(repo);
    repo.save = async (record, expiresAt) => {
      await wait(200); // a real database round trip, so the refusal reaches the client before sockets close
      return save(record, expiresAt);
    };
    const instance = await boot(repo, keeper(new MemoryLeaseStore()));
    const g = await startedGame(instance);

    const stopping = instance.shutdown({ reason: 'SIGTERM' }); // drains synchronously
    const refused = await rollOnce(g, g.round, g.game.version, g.game.turn.color);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe('SERVER_BUSY');
    await stopping;

    const saved = ((await repo.loadAll()) as RoomRecord[]).find((r) => r.code === g.code);
    expect(saved?.game?.version).toBe(g.game.version); // the refused roll never happened
    expect(saved?.members.every((m) => m.connected)).toBe(true); // disconnects after the save aren't written
  });

  it('an instance that loses the lease stops serving without overwriting the new owner’s rooms', async () => {
    let now = 5_000_000;
    const store = new MemoryLeaseStore(() => now);
    const repo = new MemoryRoomRepository();
    const lease = keeper(store, { ttlMs: 10_000, renewMs: 30 });
    const instance = await boot(repo, lease);
    lease.onLost = () => void instance.shutdown({ reason: 'lease lost', persist: false });
    const g = await startedGame(instance); // pending (debounced) writes exist now
    const writesBefore = repo.writes;

    // Another instance takes over (our lease expired, e.g. after a long freeze).
    now += 60_000;
    expect(await store.tryAcquire('other-instance', 10_000)).toBe(true);

    await until(() => !g.ana.connected, 'old instance dropped its players');
    expect(repo.writes).toBe(writesBefore); // nothing written over the new owner
    expect((await store.holder())?.owner).toBe('other-instance');
  });
});

// ── The real process ─────────────────────────────────────────────────────────

describe('SIGTERM on the real server process', () => {
  it('logs freeze → save → stop in order, keeps players connected until after the save, and exits 0', async () => {
    const port = 40_000 + Math.floor(Math.random() * 20_000);
    const child = spawn(process.execPath, ['--import', 'tsx', join(import.meta.dirname, '..', 'src', 'index.ts')], {
      cwd: join(import.meta.dirname, '..'),
      env: { ...process.env, NODE_ENV: 'development', PORT: String(port), CLIENT_ORIGIN: ORIGIN, LOG_FORMAT: 'json', LOG_LEVEL: 'debug', MONGODB_URI: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const events: string[] = [];
    let buffer = '';
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        try {
          events.push((JSON.parse(line) as { msg: string }).msg);
        } catch {
          /* not a log line */
        }
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString().split('\n')) {
        try {
          events.push((JSON.parse(line) as { msg: string }).msg);
        } catch {
          /* not a log line */
        }
      }
    });
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    try {
      await until(() => events.includes('server.started'), 'server started', 15_000);
      const socket: Client = connect(`http://localhost:${port}`, { transports: ['websocket'], reconnection: false, extraHeaders: { origin: ORIGIN } });
      clients.push(socket);
      await connected(socket);
      const created = ok(await socket.emitWithAck('room:create', { profile: profile('Ana', 'red') }));
      expect(created.room.code).toHaveLength(6);
      let clientDisconnected = false;
      socket.on('disconnect', () => (clientDisconnected = true));

      child.kill('SIGTERM');
      expect(await exited).toBe(0);
      // Order as the server did it, read from its own log (one ordered stdout stream): the player
      // stays connected until the room is saved, is disconnected after that, then the server stops.
      // (The client's own 'disconnect' arrives over the network, unsynchronised with the log pipe,
      // so it is checked separately below rather than interleaved with the log lines.)
      const order = events.filter((e) => ['server.stopping', 'server.rooms_saved', 'socket.disconnected', 'server.stopped'].includes(e));
      expect(order).toEqual(['server.stopping', 'server.rooms_saved', 'socket.disconnected', 'server.stopped']);
      // …and the player really was disconnected.
      await until(() => clientDisconnected, 'client sees the disconnect', 5_000);
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  }, 30_000);
});

// Silence "unused" for the RoomSnapshot import in editors that check it.
export type { RoomSnapshot };
