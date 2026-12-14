import type {
  AckResult,
  ClientToServerEvents,
  GuestProfile,
  JoinedRoom,
  RoomSnapshot,
  ServerToClientEvents,
} from '@ludo/shared';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { RoomService } from '../src/rooms/roomService.ts';
import { startServer, type RunningServer } from '../src/server.ts';

type Client = Socket<ServerToClientEvents, ClientToServerEvents>;

let server: RunningServer;
let clock = 0;
const clients: Client[] = [];

beforeAll(async () => {
  clock = Date.now();
  server = await startServer(
    { PORT: 0, CLIENT_ORIGIN: ['http://localhost:5173'] },
    { rooms: new RoomService({ now: () => clock, graceMs: 1_000 }), sweepIntervalMs: 60_000 },
  );
});
afterEach(() => {
  clients.splice(0).forEach((c) => c.disconnect());
});
afterAll(async () => {
  await server.close();
});

async function client(): Promise<Client> {
  const socket: Client = connect(`http://localhost:${server.port}`, { transports: ['websocket'], forceNew: true });
  clients.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  return socket;
}

const profile = (name: string, preferredColor: GuestProfile['preferredColor'] = 'red'): GuestProfile => ({
  name,
  avatar: '🐼',
  preferredColor,
});

function ok<T>(result: AckResult<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
}

const nextUpdate = (socket: Client) => new Promise<RoomSnapshot>((resolve) => socket.once('room:updated', resolve));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('room sockets', () => {
  it('creates, joins, and broadcasts changes to everyone', async () => {
    const ana = await client();
    const ben = await client();
    const created = ok(await ana.emitWithAck('room:create', { profile: profile('Ana') }));

    const anaSees = nextUpdate(ana);
    const joined = ok(await ben.emitWithAck('room:join', { code: created.room.code.toLowerCase(), profile: profile('Ben') }));
    expect(joined.room.players.map((p) => p.name)).toEqual(['Ana', 'Ben']);
    expect((await anaSees).players).toHaveLength(2);

    const benSees = nextUpdate(ben);
    ok(await ana.emitWithAck('room:setColor', { color: 'blue' }));
    expect((await benSees).players[0]?.color).toBe('blue');

    const anaSeesReady = nextUpdate(ana);
    ok(await ben.emitWithAck('room:setReady', { ready: true }));
    expect((await anaSeesReady).players[1]?.ready).toBe(true);

    const benSeesStart = nextUpdate(ben);
    const started = ok(await ana.emitWithAck('room:start', {}));
    expect(started.status).toBe('playing');
    expect((await benSeesStart).game?.players.map((p) => p.color)).toEqual(['green', 'blue']);
  });

  it('validates payloads and refuses actions without a seat', async () => {
    const sock = await client();
    const raw = sock as unknown as Socket;
    const bad = (await raw.emitWithAck('room:create', { profile: { name: '', avatar: '💣', preferredColor: 'pink' } })) as AckResult<JoinedRoom>;
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe('VALIDATION_ERROR');

    const noSeat = await sock.emitWithAck('room:setReady', { ready: true });
    expect(noSeat.ok).toBe(false);
    if (!noSeat.ok) expect(noSeat.error.code).toBe('NOT_IN_ROOM');

    const missing = await sock.emitWithAck('room:peek', { code: 'ZZZZZZ' });
    expect(missing.ok ? null : missing.error.code).toBe('ROOM_NOT_FOUND');
  });

  it('enforces four players and unique colours over the wire', async () => {
    const sockets = await Promise.all([client(), client(), client(), client(), client()]);
    const [host, ...rest] = sockets;
    const { room } = ok(await host!.emitWithAck('room:create', { profile: profile('P0', 'red') }));
    for (const [i, s] of rest.slice(0, 3).entries()) {
      ok(await s.emitWithAck('room:join', { code: room.code, profile: profile(`P${i + 1}`, 'red') }));
    }
    const full = await rest[3]!.emitWithAck('room:join', { code: room.code, profile: profile('P4') });
    expect(full.ok ? null : full.error.code).toBe('ROOM_FULL');
    const clash = await rest[0]!.emitWithAck('room:setColor', { color: 'red' });
    expect(clash.ok ? null : clash.error.code).toBe('COLOR_TAKEN');
  });

  it('reclaims a seat after reconnecting and evicts the older tab', async () => {
    const first = await client();
    const host = await client();
    const { room } = ok(await host.emitWithAck('room:create', { profile: profile('Host') }));
    const seat = ok(await first.emitWithAck('room:join', { code: room.code, profile: profile('Ben') }));

    const second = await client();
    const evicted = new Promise((resolve) => first.once('room:left', resolve));
    const again = ok(
      await second.emitWithAck('room:join', { code: room.code, profile: profile('Ben'), sessionToken: seat.sessionToken }),
    );
    expect(again.playerId).toBe(seat.playerId);
    expect(again.room.players).toHaveLength(2);
    expect(await evicted).toEqual({ code: room.code, reason: 'replaced' });
    const orphan = await first.emitWithAck('room:setReady', { ready: true });
    expect(orphan.ok ? null : orphan.error.code).toBe('NOT_IN_ROOM');
  });

  it('marks disconnected players offline, then removes them after the grace period', async () => {
    const host = await client();
    const ben = await client();
    const { room } = ok(await host.emitWithAck('room:create', { profile: profile('Host') }));
    ok(await ben.emitWithAck('room:join', { code: room.code, profile: profile('Ben') }));

    const offline = nextUpdate(host);
    ben.disconnect();
    expect((await offline).players[1]?.connected).toBe(false);

    clock += 1_000;
    const removed = nextUpdate(host);
    server.sweep();
    expect((await removed).players.map((p) => p.name)).toEqual(['Host']);
  });

  it('hands over host when the host leaves, and moves players between rooms cleanly', async () => {
    const ana = await client();
    const ben = await client();
    const first = ok(await ana.emitWithAck('room:create', { profile: profile('Ana') }));
    ok(await ben.emitWithAck('room:join', { code: first.room.code, profile: profile('Ben') }));

    const benSees = nextUpdate(ben);
    ok(await ana.emitWithAck('room:leave', {}));
    const after = await benSees;
    expect(after.hostId).toBe(after.players[0]?.id);
    expect(after.players.map((p) => p.name)).toEqual(['Ben']);

    // Creating a new room from a socket that is still seated elsewhere leaves the old one.
    const benLeftUpdate = ok(await ben.emitWithAck('room:create', { profile: profile('Ben') }));
    await wait(20);
    expect(server.rooms.snapshotOf(first.room.code)).toBeNull();
    expect(benLeftUpdate.room.code).not.toBe(first.room.code);
  });
});
