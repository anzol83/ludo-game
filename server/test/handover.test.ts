import type { AckResult, ClientToServerEvents, GuestProfile, ServerToClientEvents } from '@ludo/shared';
import { io as connect, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it } from 'vitest';
import { loadEnv, normalizeOrigins } from '../src/config/env.ts';
import { createInstance, type Instance, type InstanceEnv } from '../src/instance.ts';
import { LeaseKeeper, MemoryLeaseStore } from '../src/rooms/lease.ts';
import { MemoryRoomRepository } from '../src/rooms/persistence.ts';

/**
 * Production deploy deadlock (Render): a replacement instance waited for the
 * lease BEFORE opening its port, so the platform never saw it as healthy, never
 * stopped the old instance, and the deploy hung forever. Now an instance listens
 * at once, answers /health, and refuses players until it owns the lease and has
 * restored rooms. These tests run under the production origin policy with the
 * real Vercel origin.
 */

type Client = Socket<ServerToClientEvents, ClientToServerEvents>;
const SITE = 'https://ludo-game-liart.vercel.app';
const env: InstanceEnv = {
  ...loadEnv({
    NODE_ENV: 'production',
    // As it might be pasted into a dashboard: spaces, quotes and a trailing slash.
    CLIENT_ORIGIN: ` "${SITE}/" `,
    MONGODB_URI: 'mongodb://unused.invalid/test', // parsed only; these tests never connect
    TURN_TIMEOUT_MS: '60000',
  }),
  PORT: 0,
};

const instances: Instance[] = [];
const clients: Client[] = [];
const keepers: LeaseKeeper[] = [];
afterEach(async () => {
  clients.splice(0).forEach((c) => c.disconnect());
  await Promise.all(instances.splice(0).map((i) => i.shutdown({ reason: 'test', persist: false }).catch(() => undefined)));
  for (const k of keepers.splice(0)) {
    k.cancel();
    await k.release();
  }
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
function ok<T>(result: AckResult<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
}
const profile: GuestProfile = { name: 'Ana', avatar: '🦊', preferredColor: 'red' };

function keeper(store: MemoryLeaseStore) {
  const k = new LeaseKeeper(store, { retryMs: 20 });
  keepers.push(k);
  return k;
}

/** A store whose lease is held by a still-running "old" instance. */
async function heldStore() {
  const store = new MemoryLeaseStore();
  expect(await store.tryAcquire('old-instance', 60_000)).toBe(true);
  return store;
}

async function create(repo: MemoryRoomRepository, store: MemoryLeaseStore) {
  const instance = await createInstance(env, { repo, lease: keeper(store), persistence: 'memory', saveDebounceMs: 60_000 });
  instances.push(instance);
  return instance;
}

const url = (instance: Instance, path: string) => `http://localhost:${instance.server.port}${path}`;

function client(instance: Instance, origin: string | null = SITE): Client {
  const socket: Client = connect(`http://localhost:${instance.server.port}`, {
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
    ...(origin ? { extraHeaders: { origin } } : {}),
  });
  clients.push(socket);
  return socket;
}
const connects = (socket: Client) =>
  new Promise<boolean>((resolve) => {
    socket.once('connect', () => resolve(true));
    socket.once('connect_error', () => resolve(false));
  });

describe('startup while the previous instance still holds the lease', () => {
  it('listens at once and answers /health while waiting for the lease', async () => {
    const store = await heldStore();
    const instance = await create(new MemoryRoomRepository(), store); // resolves although the lease is taken

    expect(instance.state).toBe('waiting_for_lease');
    expect(instance.server.port).toBeGreaterThan(0);
    const health = await fetch(url(instance, '/health'));
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: 'ok', game: 'waiting_for_lease' });
  });

  it('/ready is 503 until the lease is owned and rooms restored, then 200', async () => {
    const store = await heldStore();
    const instance = await create(new MemoryRoomRepository(), store);

    const before = await fetch(url(instance, '/ready'));
    expect(before.status).toBe(503);
    expect(await before.json()).toMatchObject({ ready: false, game: 'waiting_for_lease' });

    await store.release('old-instance');
    expect(await instance.ready).toBe(true);
    const after = await fetch(url(instance, '/ready'));
    expect(after.status).toBe(200);
    expect(await after.json()).toMatchObject({ ready: true, game: 'ready' });
  });

  it('refuses game connections before the lease, accepts the Vercel site after it', async () => {
    const store = await heldStore();
    const instance = await create(new MemoryRoomRepository(), store);

    expect(await connects(client(instance))).toBe(false);
    await wait(100);
    expect(await connects(client(instance))).toBe(false); // still waiting: still refused
    expect(instance.rooms.size).toBe(0);

    await store.release('old-instance');
    await instance.ready;
    const socket = client(instance);
    expect(await connects(socket)).toBe(true);
    const created = ok(await socket.emitWithAck('room:create', { profile }));
    expect(created.room.code).toHaveLength(6);
  });

  it('restores rooms only after acquiring the lease', async () => {
    const repo = new MemoryRoomRepository();
    const store = new MemoryLeaseStore();

    // A first instance saves one room at shutdown.
    const first = await create(repo, store);
    expect(await first.ready).toBe(true);
    const socket = client(first);
    expect(await connects(socket)).toBe(true);
    const code = ok(await socket.emitWithAck('room:create', { profile })).room.code;

    // The replacement starts while the first still serves (Render zero-downtime overlap).
    let loads = 0;
    const loadAll = repo.loadAll.bind(repo);
    repo.loadAll = async () => {
      loads += 1;
      return loadAll();
    };
    const second = await create(repo, store);
    await wait(100);
    expect(loads).toBe(0);
    expect(second.rooms.size).toBe(0);
    expect(second.state).toBe('waiting_for_lease');

    await first.shutdown({ reason: 'SIGTERM' }); // saves, then hands the lease over
    expect(await second.ready).toBe(true);
    expect(loads).toBe(1);
    expect(second.restoredRooms).toBe(1);
    expect(second.rooms.snapshotOf(code)).not.toBeNull();
  });
});

describe('shutdown in every state', () => {
  it('while waiting for the lease: closes HTTP, writes nothing, leaves the old instance’s lease alone', async () => {
    const store = await heldStore();
    const repo = new MemoryRoomRepository();
    const instance = await create(repo, store);

    await instance.shutdown({ reason: 'SIGTERM' });
    expect(await instance.ready).toBe(false);
    expect(instance.server.http.listening).toBe(false);
    await expect(fetch(url(instance, '/health'))).rejects.toThrow();
    expect(repo.writes).toBe(0);
    expect((await store.holder())?.owner).toBe('old-instance');
  });

  it('after acquiring the lease: saves, releases the lease and closes HTTP', async () => {
    const store = new MemoryLeaseStore();
    const repo = new MemoryRoomRepository();
    const instance = await create(repo, store);
    expect(await instance.ready).toBe(true);
    const socket = client(instance);
    expect(await connects(socket)).toBe(true);
    ok(await socket.emitWithAck('room:create', { profile }));

    await instance.shutdown({ reason: 'SIGTERM' });
    expect(await store.holder()).toBeNull();
    expect(repo.size).toBe(1);
    expect(instance.server.http.listening).toBe(false);
  });

  it('is safe to call twice, and concurrently', async () => {
    const instance = await create(new MemoryRoomRepository(), await heldStore());
    const a = instance.shutdown({ reason: 'SIGTERM' });
    const b = instance.shutdown({ reason: 'SIGINT' });
    await Promise.all([a, b]);
    await instance.shutdown({ reason: 'again' });
    expect(instance.server.http.listening).toBe(false);
  });

  it('a failed startup closes HTTP and releases the lease', async () => {
    const store = new MemoryLeaseStore();
    const repo = new MemoryRoomRepository();
    repo.loadAll = async () => {
      throw new Error('database went away');
    };
    const instance = await create(repo, store);

    await expect(instance.ready).rejects.toThrow('database went away');
    expect(instance.state).toBe('failed');
    expect(await store.holder()).toBeNull();
    expect(instance.server.http.listening).toBe(false);
  });

  it('a port that cannot be opened never requests the lease', async () => {
    const store = new MemoryLeaseStore();
    const blocker = await create(new MemoryRoomRepository(), new MemoryLeaseStore());
    const lease = keeper(store);
    await expect(
      createInstance({ ...env, PORT: blocker.server.port }, { repo: new MemoryRoomRepository(), lease, persistence: 'memory' }),
    ).rejects.toThrow(/EADDRINUSE/);
    expect(lease.isHeld).toBe(false);
    expect(await store.holder()).toBeNull();
  });
});

describe('production origin policy', () => {
  it('parses CLIENT_ORIGIN to the exact Vercel origin', () => {
    expect(env.CLIENT_ORIGIN).toEqual([SITE]);
    expect(normalizeOrigins(` 'HTTPS://Ludo-Game-Liart.Vercel.App//' , ${SITE} ,, `)).toEqual([SITE]);
  });

  it('requires CLIENT_ORIGIN in production — no silent fallback', () => {
    expect(() => loadEnv({ NODE_ENV: 'production', MONGODB_URI: 'mongodb://x.invalid/db' })).toThrow(/CLIENT_ORIGIN is required in production/);
    expect(() => loadEnv({ NODE_ENV: 'production', MONGODB_URI: 'mongodb://x.invalid/db', CLIENT_ORIGIN: ' ' })).toThrow(/CLIENT_ORIGIN/);
    expect(() => loadEnv({ NODE_ENV: 'production', MONGODB_URI: 'mongodb://x.invalid/db', CLIENT_ORIGIN: 'http://ludo-game-liart.vercel.app' })).toThrow(/https/);
  });

  it('HTTP CORS and the socket handshake accept the site and reject everything else', async () => {
    const instance = await create(new MemoryRoomRepository(), new MemoryLeaseStore());
    await instance.ready;

    const allowed = await fetch(url(instance, '/health'), { headers: { origin: SITE } });
    expect(allowed.headers.get('access-control-allow-origin')).toBe(SITE);
    expect(await connects(client(instance, SITE))).toBe(true);

    for (const origin of ['https://evil.example', 'https://ludo-game-liart.vercel.app.evil.example', 'http://ludo-game-liart.vercel.app', 'https://other-liart.vercel.app']) {
      const res = await fetch(url(instance, '/health'), { headers: { origin } });
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
      expect(await connects(client(instance, origin))).toBe(false);
    }
    // Browsers always send Origin; in production a socket without one is refused too.
    expect(await connects(client(instance, null))).toBe(false);
  });
});
