/**
 * Launch-readiness tests: security config, limits, health, persistence and
 * restart recovery — all against real HTTP / Socket.IO servers.
 */
import {
  currentLegalMoves,
  seededRandom,
  type AckResult,
  type ClientToServerEvents,
  type GameUpdate,
  type GuestProfile,
  type JoinedRoom,
  type PlayerColor,
  type RoomSnapshot,
  type ServerToClientEvents,
} from '@ludo/shared';
import mongoose from 'mongoose';
import { io as connect, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { loadEnv, originMatcher } from '../src/config/env.ts';
import { clientIp, KeyedRateLimiter } from '../src/realtime/clientIp.ts';
import { MemoryRoomRepository, MongoRoomRepository, RoomPersistence } from '../src/rooms/persistence.ts';
import { restoreRooms } from '../src/rooms/records.ts';
import { hashToken, RoomService, type RoomRecord } from '../src/rooms/roomService.ts';
import { startServer, type RunningServer, type StartOptions } from '../src/server.ts';

type Client = Socket<ServerToClientEvents, ClientToServerEvents>;

const servers: RunningServer[] = [];
const clients: Client[] = [];
afterEach(async () => {
  clients.splice(0).forEach((c) => c.disconnect());
  await Promise.all(servers.splice(0).map((s) => s.close().catch(() => undefined)));
});

async function serve(options: StartOptions = {}, origins = ['https://ludo.example']): Promise<RunningServer> {
  const server = await startServer({ PORT: 0, CLIENT_ORIGIN: origins }, { sweepIntervalMs: 60_000, ...options });
  servers.push(server);
  return server;
}

function client(server: RunningServer, headers: Record<string, string> = {}): Client {
  const socket: Client = connect(`http://localhost:${server.port}`, {
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
    extraHeaders: headers,
  });
  clients.push(socket);
  return socket;
}

const connected = (socket: Client) =>
  new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
  });

function ok<T>(result: AckResult<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
}
const code = <T>(r: AckResult<T>) => (r.ok ? 'OK' : r.error.code);
const profile = (name: string, preferredColor: PlayerColor = 'red'): GuestProfile => ({ name, avatar: '🦊', preferredColor });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, label: string, ms = 4000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error(`Timed out: ${label}`);
    await wait(5);
  }
}

// ── configuration ───────────────────────────────────────────────────────────

describe('production configuration', () => {
  const prod = { NODE_ENV: 'production', MONGODB_URI: 'mongodb+srv://u:p@cluster.example/ludo' };

  it('requires https origins and a database in production', () => {
    expect(() => loadEnv({ NODE_ENV: 'production', CLIENT_ORIGIN: 'https://ludo.example' })).toThrow(/MONGODB_URI/);
    expect(() => loadEnv({ ...prod, CLIENT_ORIGIN: 'http://ludo.example' })).toThrow(/https/);
    expect(loadEnv({ ...prod, CLIENT_ORIGIN: 'https://ludo.example/' }).CLIENT_ORIGIN).toEqual(['https://ludo.example']);
  });

  it('refuses over-broad wildcards', () => {
    for (const bad of ['*', 'https://*', 'https://*.vercel.app', 'https://ludo.example/path']) {
      expect(() => loadEnv({ ...prod, CLIENT_ORIGIN: bad })).toThrow();
    }
  });

  it('matches exact origins and single-label preview patterns only', () => {
    const allowed = originMatcher(['https://ludosocial.app', 'https://ludo-social-*-team.vercel.app']);
    expect(allowed('https://ludosocial.app')).toBe(true);
    expect(allowed('https://LUDOSOCIAL.app')).toBe(true);
    expect(allowed('https://ludo-social-a1b2c3-team.vercel.app')).toBe(true);
    expect(allowed('https://ludo-social-x.evil.com-team.vercel.app')).toBe(false);
    expect(allowed('https://evil-ludo-social-1-team.vercel.app')).toBe(false);
    expect(allowed('https://ludosocial.app.evil.com')).toBe(false);
    expect(allowed(undefined)).toBe(false);
  });

  it('parses limits and proxy settings', () => {
    const env = loadEnv({ ...prod, CLIENT_ORIGIN: 'https://ludo.example', TRUST_PROXY: '1', MAX_ROOMS: '50' });
    expect(env).toMatchObject({ TRUST_PROXY: 1, MAX_ROOMS: 50, MAX_CONNECTIONS_PER_IP: 20, TURN_TIMEOUT_MS: 20_000, FORFEIT_AFTER_MS: 300_000 });
    // TURN_TIMEOUT_MS replaces AWAY_TURN_MS, which still works as the old name.
    const base = { ...prod, CLIENT_ORIGIN: 'https://ludo.example' };
    expect(loadEnv({ ...base, AWAY_TURN_MS: '30000' }).TURN_TIMEOUT_MS).toBe(30_000);
    expect(loadEnv({ ...base, AWAY_TURN_MS: '30000', TURN_TIMEOUT_MS: '15000' }).TURN_TIMEOUT_MS).toBe(15_000);
    expect(() => loadEnv({ ...base, TURN_TIMEOUT_MS: '500' })).toThrow();
    // TRUST_PROXY is a hop count; the old boolean spellings still work.
    const hops = (v: string) => loadEnv({ ...prod, CLIENT_ORIGIN: 'https://ludo.example', TRUST_PROXY: v }).TRUST_PROXY;
    expect([hops('true'), hops('false'), hops('0'), hops('1'), hops('2')]).toEqual([1, 0, 0, 1, 2]);
    expect(() => hops('yes')).toThrow();
    expect(() => hops('-1')).toThrow();
    expect(loadEnv({ ...prod, CLIENT_ORIGIN: 'https://ludo.example' }).TRUST_PROXY).toBe(0);
  });

  describe('client IP behind proxies (X-Forwarded-For)', () => {
    const PROXY = '10.1.2.3'; // the platform's load balancer: our socket peer
    const xff = (value: string) => ({ 'x-forwarded-for': value });

    it('one trusted proxy: the client is the entry our proxy appended (the last one)', () => {
      expect(clientIp(xff('203.0.113.9'), PROXY, 1)).toBe('203.0.113.9');
    });

    it('client-supplied entries in front are ignored, however many', () => {
      // A client sends "X-Forwarded-For: 6.6.6.6"; the proxy appends the real address.
      expect(clientIp(xff('6.6.6.6, 203.0.113.9'), PROXY, 1)).toBe('203.0.113.9');
      expect(clientIp(xff('1.1.1.1, 2.2.2.2, 3.3.3.3, 203.0.113.9'), PROXY, 1)).toBe('203.0.113.9');
      expect(clientIp(xff(' 6.6.6.6 ,203.0.113.9 '), PROXY, 1)).toBe('203.0.113.9');
    });

    it('two trusted proxies (e.g. a CDN in front of the platform)', () => {
      expect(clientIp(xff('6.6.6.6, 203.0.113.9, 198.51.100.4'), PROXY, 2)).toBe('203.0.113.9');
    });

    it('with no trusted proxy the header is ignored entirely', () => {
      expect(clientIp(xff('6.6.6.6'), '203.0.113.9', 0)).toBe('203.0.113.9');
    });

    it('a missing or short header falls back to the furthest address our proxies vouch for', () => {
      expect(clientIp({}, PROXY, 1)).toBe(PROXY);
      expect(clientIp(xff(''), PROXY, 1)).toBe(PROXY);
      expect(clientIp(xff('203.0.113.9'), PROXY, 3)).toBe('203.0.113.9');
    });

    it('repeated headers and IPv4-mapped IPv6 addresses', () => {
      expect(clientIp({ 'x-forwarded-for': ['6.6.6.6', '203.0.113.9'] }, PROXY, 1)).toBe('203.0.113.9');
      expect(clientIp({}, '::ffff:203.0.113.9', 0)).toBe('203.0.113.9');
      expect(clientIp(xff('2001:db8::1'), PROXY, 1)).toBe('2001:db8::1');
    });
  });

  it('rate-limits by key in a sliding window', () => {
    let now = 0;
    const limiter = new KeyedRateLimiter(2, 1000, () => now);
    expect([limiter.allow('a'), limiter.allow('a'), limiter.allow('a'), limiter.allow('b')]).toEqual([true, true, false, true]);
    now = 1000;
    expect(limiter.allow('a')).toBe(true);
  });
});

// ── HTTP ────────────────────────────────────────────────────────────────────

describe('health and readiness', () => {
  it('reports liveness with live counts, and readiness from the database check', async () => {
    let dbUp = false;
    const server = await serve({ ready: () => dbUp });
    const s = client(server, { origin: 'https://ludo.example' });
    await connected(s);
    ok(await s.emitWithAck('room:create', { profile: profile('Ana') }));
    const health = await request(server.http).get('/health').expect(200);
    expect(health.body).toMatchObject({ status: 'ok', rooms: 1, connections: 1 });
    expect(health.headers['cache-control']).toBe('no-store');
    await request(server.http).get('/ready').expect(503);
    dbUp = true;
    await request(server.http).get('/ready').expect(200);
  });

  it('sends security headers and only allows configured origins over CORS', async () => {
    const server = await serve();
    const good = await request(server.http).get('/health').set('Origin', 'https://ludo.example');
    expect(good.headers['access-control-allow-origin']).toBe('https://ludo.example');
    expect(good.headers['x-content-type-options']).toBe('nosniff');
    const bad = await request(server.http).get('/health').set('Origin', 'https://evil.example');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });
});

// ── socket security ─────────────────────────────────────────────────────────

describe('socket security', () => {
  it('rejects WebSocket handshakes from other sites (no cross-site socket hijacking)', async () => {
    const server = await serve({ security: { allowMissingOrigin: false } });
    await expect(connected(client(server, { origin: 'https://evil.example' }))).rejects.toThrow();
    await expect(connected(client(server))).rejects.toThrow(); // no Origin at all
    await connected(client(server, { origin: 'https://ludo.example' }));
  });

  it('caps connections per IP', async () => {
    const server = await serve({ security: { maxConnectionsPerIp: 3 } });
    for (let i = 0; i < 3; i++) await connected(client(server));
    await expect(connected(client(server))).rejects.toThrow(/Too many connections/);
  });

  it('limits room creation per IP and in total', async () => {
    const server = await serve({ security: { roomCreatesPerIp: 2, maxRooms: 100 } });
    const s = client(server);
    await connected(s);
    ok(await s.emitWithAck('room:create', { profile: profile('A') }));
    ok(await s.emitWithAck('room:create', { profile: profile('B') }));
    expect(code(await s.emitWithAck('room:create', { profile: profile('C') }))).toBe('RATE_LIMITED');

    const full = await serve({ security: { maxRooms: 1 } });
    const t = client(full);
    await connected(t);
    ok(await t.emitWithAck('room:create', { profile: profile('A') }));
    const u = client(full);
    await connected(u);
    const refused = await u.emitWithAck('room:create', { profile: profile('B') });
    expect(code(refused)).toBe('SERVER_BUSY');
  });
});

// ── spoofed forwarding headers ─────────────────────────────────────────────

describe('spoofed X-Forwarded-For cannot bypass per-IP limits', () => {
  // In these tests the socket peer (127.0.0.1) stands in for the platform's proxy,
  // and the last X-Forwarded-For entry is the one that proxy appended.
  const viaProxy = (realIp: string, spoofed?: string) => ({
    origin: 'https://ludo.example',
    'x-forwarded-for': spoofed ? `${spoofed}, ${realIp}` : realIp,
  });

  it('connection cap: one client rotating fake addresses is still one client (the audit attack)', async () => {
    const server = await serve({ security: { trustProxy: 1, maxConnectionsPerIp: 3 } });
    for (let i = 0; i < 3; i++) await connected(client(server, viaProxy('203.0.113.9', `6.6.6.${i}`)));
    await expect(connected(client(server, viaProxy('203.0.113.9', '6.6.6.99')))).rejects.toThrow(/Too many connections/);
    await expect(connected(client(server, viaProxy('203.0.113.9', '1.1.1.1, 2.2.2.2, 3.3.3.3')))).rejects.toThrow(/Too many connections/);
  });

  it('connection cap: different real clients behind the same proxy are counted separately', async () => {
    const server = await serve({ security: { trustProxy: 1, maxConnectionsPerIp: 1 } });
    await connected(client(server, viaProxy('203.0.113.9')));
    await connected(client(server, viaProxy('198.51.100.7')));
    await connected(client(server, viaProxy('192.0.2.44', '203.0.113.9'))); // can't borrow someone else's quota either
  });

  it('room-creation limit: spoofed addresses do not reset it', async () => {
    const server = await serve({ security: { trustProxy: 1, roomCreatesPerIp: 2, maxConnectionsPerIp: 100 } });
    const results: string[] = [];
    for (let i = 0; i < 5; i++) {
      const s = client(server, viaProxy('203.0.113.9', `6.6.6.${i}`));
      await connected(s);
      results.push(code(await s.emitWithAck('room:create', { profile: profile(`Spam${i}`) })));
    }
    expect(results).toEqual(['OK', 'OK', 'RATE_LIMITED', 'RATE_LIMITED', 'RATE_LIMITED']);
    // Someone else on the internet is unaffected.
    const other = client(server, viaProxy('198.51.100.7', '203.0.113.9'));
    await connected(other);
    expect(code(await other.emitWithAck('room:create', { profile: profile('Ok') }))).toBe('OK');
  });

  it('without TRUST_PROXY the header is ignored: everyone is keyed by the socket peer', async () => {
    const server = await serve({ security: { trustProxy: 0, maxConnectionsPerIp: 2 } });
    await connected(client(server, viaProxy('203.0.113.1')));
    await connected(client(server, viaProxy('203.0.113.2')));
    await expect(connected(client(server, viaProxy('203.0.113.3')))).rejects.toThrow(/Too many connections/);
  });

  it('GET /ip reports the address the limits use, for checking TRUST_PROXY after a deploy', async () => {
    const behindProxy = await startServer({ PORT: 0, CLIENT_ORIGIN: ['https://ludo.example'], TRUST_PROXY: 1 }, { sweepIntervalMs: 60_000 });
    servers.push(behindProxy);
    const res = await request(behindProxy.http).get('/ip').set('X-Forwarded-For', '6.6.6.6, 203.0.113.9');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ip: '203.0.113.9', trustedHops: 1 });
    const direct = await serve();
    const plain = await request(direct.http).get('/ip').set('X-Forwarded-For', '6.6.6.6');
    expect(plain.body.ip).not.toBe('6.6.6.6');
  });
});

// ── persistence ─────────────────────────────────────────────────────────────

describe('room persistence', () => {
  it('stores only hashed session tokens', async () => {
    const repo = new MemoryRoomRepository();
    let persistence: RoomPersistence | null = null;
    const rooms = new RoomService({ onChange: (c) => persistence?.changed(c) });
    persistence = new RoomPersistence(repo, (c) => rooms.exportRoom(c), { ttlMs: 60_000, debounceMs: 5 });
    const seat = rooms.create(profile('Ana'));
    await persistence.flush();
    const [record] = (await repo.loadAll()) as RoomRecord[];
    expect(JSON.stringify(record)).not.toContain(seat.sessionToken);
    expect(record?.members[0]?.sessionTokenHash).toBe(hashToken(seat.sessionToken));
  });

  it('coalesces bursts into one write, keeps save/delete order, and retries failures', async () => {
    const repo = new MemoryRoomRepository();
    let failNext = true;
    const flaky = {
      ...repo,
      loadAll: () => repo.loadAll(),
      delete: (c: string) => repo.delete(c),
      save: async (record: Parameters<typeof repo.save>[0], at: Date) => {
        if (failNext) {
          failNext = false;
          throw new Error('network blip');
        }
        return repo.save(record, at);
      },
    };
    const rooms = new RoomService();
    const seat = rooms.create(profile('Ana'));
    const persistence = new RoomPersistence(flaky, (c) => rooms.exportRoom(c), { ttlMs: 60_000, debounceMs: 10, retryMs: 20 });
    for (let i = 0; i < 20; i++) persistence.changed(seat.room.code);
    await wait(30);
    expect(persistence.failures).toBe(1);
    await wait(60); // retry
    expect(repo.size).toBe(1);
    expect(repo.writes).toBe(1);
    persistence.changed(seat.room.code);
    persistence.deleted(seat.room.code);
    await persistence.flush();
    expect(repo.size).toBe(0);
  });

  it('defines a Mongo document that holds a full room unchanged (TTL-indexed)', async () => {
    const connection = mongoose.createConnection(); // not connected: schema-level checks only
    const repo = new MongoRoomRepository(connection);
    const model = connection.models.Room!;
    const rooms = new RoomService();
    const seat = rooms.create(profile('Ana'));
    const record = rooms.exportRoom(seat.room.code)!;
    const doc = new model({ _id: record.code, record, expiresAt: new Date(Date.now() + 1000) });
    expect(doc.validateSync()).toBeUndefined();
    expect(JSON.parse(JSON.stringify(doc.toObject().record))).toEqual(JSON.parse(JSON.stringify(record)));
    expect(model.schema.indexes()).toContainEqual([{ expiresAt: 1 }, expect.objectContaining({ expireAfterSeconds: 0 })]);
    expect(repo).toBeDefined();
    await connection.close();
  });
});

// ── restart recovery ────────────────────────────────────────────────────────

describe('server restart', () => {
  it('restores rooms after a restart: players reclaim seats and the game continues', async () => {
    const repo = new MemoryRoomRepository();
    const boot = async (turnTimeoutMs: number) => {
      let persistence: RoomPersistence | null = null;
      // Fixed dice: red rolls a 3 (no move possible), so it's green's turn when the server restarts.
      const rooms = new RoomService({
        rollDie: () => 3,
        turnTimeoutMs,
        turnGraceMs: 0,
        onChange: (c) => persistence?.changed(c),
        onDelete: (c) => persistence?.deleted(c),
      });
      persistence = new RoomPersistence(repo, (c) => rooms.exportRoom(c), { ttlMs: 60 * 60_000, debounceMs: 5 });
      restoreRooms(rooms, await repo.loadAll());
      const server = await serve({ rooms });
      server.resumeRooms();
      return { server, persistence };
    };

    // First instance: a game in progress.
    const first = await boot(60_000);
    const ana = client(first.server);
    const ben = client(first.server);
    await Promise.all([connected(ana), connected(ben)]);
    const host = ok(await ana.emitWithAck('room:create', { profile: profile('Ana', 'red') }));
    const guest = ok(await ben.emitWithAck('room:join', { code: host.room.code, profile: profile('Ben', 'green') }));
    ok(await ben.emitWithAck('room:setReady', { ready: true }));
    ok(await ana.emitWithAck('room:start', {}));
    const rolled = ok(await ana.emitWithAck('game:roll', { round: 1, version: 0 }));
    await first.persistence.flush();
    await first.server.close();

    // Second instance (new process): same database.
    const second = await boot(150);
    const ana2 = client(second.server);
    await connected(ana2);
    const back = ok(await ana2.emitWithAck('room:join', { code: host.room.code, profile: profile('Ana', 'red'), sessionToken: host.sessionToken }));
    expect(back.playerId).toBe(host.playerId);
    expect(back.room.game).toEqual(rolled.game);
    expect(back.room.players.find((p) => p.id === guest.playerId)?.connected).toBe(false);

    // The game goes on: Ben (not back yet) has his turn skipped by the restored timers…
    expect(rolled.game.turn.color).toBe('green');
    const updates: GameUpdate[] = [];
    ana2.on('game:updated', (u) => updates.push(u));
    await until(() => updates.some((u) => u.events[0]?.type === 'turnSkipped'), 'away skip after restart');
    // …and Ana plays on the restored board.
    const afterSkip = updates.at(-1)!.game;
    expect(afterSkip.turn.color).toBe('red');
    ok(await ana2.emitWithAck('game:roll', { round: 1, version: afterSkip.version }));
    const ben2 = client(second.server);
    await connected(ben2);
    const benBack = ok(await ben2.emitWithAck('room:join', { code: host.room.code, profile: profile('Ben', 'green'), sessionToken: guest.sessionToken }));
    expect(benBack.playerId).toBe(guest.playerId);
    expect(benBack.room.players.every((p) => p.connected)).toBe(true);
  });
});

// ── multiplayer at scale ────────────────────────────────────────────────────

interface Seat {
  socket: Client;
  joined: JoinedRoom;
  color: PlayerColor;
  updates: GameUpdate[];
  rooms: RoomSnapshot[];
}

describe('simultaneous rooms', () => {
  it('runs many games at once with no cross-talk between rooms', async () => {
    const dice = seededRandom(5);
    const server = await serve({
      rooms: new RoomService({ rollDie: () => 1 + Math.floor(dice() * 6) }),
      gameActionLimit: { limit: 1_000_000, windowMs: 1_000 },
      security: { maxConnectionsPerIp: 100 },
    });
    const sizes = [2, 3, 4, 2, 4, 3, 2, 4];
    const colors: PlayerColor[] = ['red', 'green', 'yellow', 'blue'];
    const tables: Seat[][] = [];
    for (const size of sizes) {
      const seats: Seat[] = [];
      for (let i = 0; i < size; i++) {
        const socket = client(server);
        await connected(socket);
        const joined =
          i === 0
            ? ok(await socket.emitWithAck('room:create', { profile: profile(`P${i}`, colors[i]) }))
            : ok(await socket.emitWithAck('room:join', { code: seats[0]!.joined.room.code, profile: profile(`P${i}`, colors[i]) }));
        const seat: Seat = { socket, joined, color: colors[i]!, updates: [], rooms: [] };
        socket.on('game:updated', (u) => seat.updates.push(u));
        socket.on('room:updated', (r) => seat.rooms.push(r));
        if (i > 0) ok(await socket.emitWithAck('room:setReady', { ready: true }));
        seats.push(seat);
      }
      ok(await seats[0]!.socket.emitWithAck('room:start', {}));
      tables.push(seats);
    }
    expect(server.rooms.size).toBe(sizes.length);

    // Every table plays 40 actions concurrently.
    const random = seededRandom(9);
    await Promise.all(
      tables.map(async (seats) => {
        let game = seats[0]!.rooms.at(-1)?.game ?? (await wait(20), seats[0]!.rooms.at(-1)!.game!);
        for (let i = 0; i < 40 && game.turn.phase !== 'finished'; i++) {
          const actor = seats.find((s) => s.color === game.turn.color)!;
          const round = 1;
          const update =
            game.turn.phase === 'awaitingRoll'
              ? ok(await actor.socket.emitWithAck('game:roll', { round, version: game.version }))
              : ok(
                  await actor.socket.emitWithAck('game:move', {
                    round,
                    version: game.version,
                    token: currentLegalMoves(game)[Math.floor(random() * currentLegalMoves(game).length)]!.token,
                  }),
                );
          game = update.game;
        }
      }),
    );
    await wait(100);

    for (const seats of tables) {
      const roomCode = seats[0]!.joined.room.code;
      for (const seat of seats) {
        expect(seat.updates.every((u) => u.code === roomCode)).toBe(true); // nothing from other rooms
        expect(seat.rooms.every((r) => r.code === roomCode)).toBe(true);
        expect(seat.updates.at(-1)?.game).toEqual(seats[0]!.updates.at(-1)?.game); // everyone agrees
      }
      expect(seats[0]!.updates.length).toBeGreaterThanOrEqual(40);
    }
  });
});

describe('host disconnection and room expiry', () => {
  it('lobby: a vanished host is replaced after the grace period', async () => {
    let now = 1_000_000;
    const server = await serve({ rooms: new RoomService({ now: () => now, graceMs: 1_000 }) });
    const host = client(server);
    const guest = client(server);
    await Promise.all([connected(host), connected(guest)]);
    const created = ok(await host.emitWithAck('room:create', { profile: profile('Host') }));
    const joined = ok(await guest.emitWithAck('room:join', { code: created.room.code, profile: profile('Guest') }));
    const seen: RoomSnapshot[] = [];
    guest.on('room:updated', (r) => seen.push(r));
    host.disconnect();
    await until(() => seen.at(-1)?.players[0]?.connected === false, 'host offline');
    expect(seen.at(-1)?.hostId).toBe(created.playerId); // still host during the grace period
    now += 1_000;
    server.sweep();
    await until(() => seen.at(-1)?.hostId === joined.playerId, 'host handed over');
    ok(await guest.emitWithAck('room:setColor', { color: 'blue' })); // the room still works
  });

  it('in game: the host dropping out never stops the game, and they keep host on return', async () => {
    const server = await serve({ rooms: new RoomService({ turnTimeoutMs: 100, turnGraceMs: 0 }) });
    const host = client(server);
    const guest = client(server);
    await Promise.all([connected(host), connected(guest)]);
    const created = ok(await host.emitWithAck('room:create', { profile: profile('Host', 'red') }));
    ok(await guest.emitWithAck('room:join', { code: created.room.code, profile: profile('Guest', 'green') }));
    ok(await guest.emitWithAck('room:setReady', { ready: true }));
    ok(await host.emitWithAck('room:start', {}));
    const updates: GameUpdate[] = [];
    guest.on('game:updated', (u) => updates.push(u));
    host.disconnect(); // it's the host's (red) turn
    await until(() => updates.some((u) => u.events[0]?.type === 'turnSkipped'), 'host turn skipped');
    const g = updates.at(-1)!.game;
    expect(g.turn.color).toBe('green');
    ok(await guest.emitWithAck('game:roll', { round: 1, version: g.version }));

    const back = client(server);
    await connected(back);
    const rejoined = ok(await back.emitWithAck('room:join', { code: created.room.code, profile: profile('Host', 'red'), sessionToken: created.sessionToken }));
    expect(rejoined.room.hostId).toBe(created.playerId);
  });

  it('idle rooms expire: players are told and the link stops working', async () => {
    let now = 1_000_000;
    const server = await serve({ rooms: new RoomService({ now: () => now, idleTtlMs: 10_000 }) });
    const host = client(server);
    await connected(host);
    const created = ok(await host.emitWithAck('room:create', { profile: profile('Host') }));
    const left = new Promise((resolve) => host.once('room:left', resolve));
    now += 10_000;
    server.sweep();
    expect(await left).toEqual({ code: created.room.code, reason: 'expired' });
    expect(code(await host.emitWithAck('room:peek', { code: created.room.code }))).toBe('ROOM_NOT_FOUND');
  });
});
