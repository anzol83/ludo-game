/**
 * Multiplayer over real Socket.IO: several independent clients connected to a
 * real server. Nothing here is simulated in-process — every action is a
 * network round-trip and every assertion is on what clients actually receive.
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
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { RoomService } from '../src/rooms/roomService.ts';
import { startServer, type RunningServer } from '../src/server.ts';

type Client = Socket<ServerToClientEvents, ClientToServerEvents>;

interface Player {
  socket: Client;
  joined: JoinedRoom;
  /** Every game update this client received, in order. */
  updates: GameUpdate[];
  rooms: RoomSnapshot[];
}

let server: RunningServer;
let forced: number[] = [];
const seeded = seededRandom(424242);
const clients: Client[] = [];
/** Turn clock for this suite: short, and no animation grace, so skips happen quickly. */
const TURN_MS = 3_000;

beforeAll(async () => {
  server = await startServer(
    { PORT: 0, CLIENT_ORIGIN: ['http://localhost:5173'] },
    {
      rooms: new RoomService({
        rollDie: () => forced.shift() ?? 1 + Math.floor(seeded() * 6),
        turnTimeoutMs: TURN_MS,
        turnGraceMs: 0,
      }),
      sweepIntervalMs: 60_000,
    },
  );
});
afterEach(() => {
  forced = [];
  clients.splice(0).forEach((c) => c.disconnect());
});
afterAll(async () => {
  await server.close();
});

async function client(target: RunningServer = server): Promise<Client> {
  const socket: Client = connect(`http://localhost:${target.port}`, { transports: ['websocket'], forceNew: true });
  clients.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  return socket;
}

function ok<T>(result: AckResult<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
}
const errorOf = <T>(result: AckResult<T>) => (result.ok ? 'OK' : result.error.code);
const profile = (name: string, preferredColor: PlayerColor): GuestProfile => ({ name, avatar: '🐯', preferredColor });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(check: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await wait(5);
  }
}

function track(socket: Client, joined: JoinedRoom): Player {
  const player: Player = { socket, joined, updates: [], rooms: [] };
  socket.on('game:updated', (u) => player.updates.push(u));
  socket.on('room:updated', (r) => player.rooms.push(r));
  return player;
}

/** N separate clients in one room; the host starts the game. */
async function table(colors: PlayerColor[], target: RunningServer = server): Promise<{ players: Player[]; code: string }> {
  const hostSocket = await client(target);
  const created = ok(await hostSocket.emitWithAck('room:create', { profile: profile('P0', colors[0]!) }));
  const players = [track(hostSocket, created)];
  for (const [i, color] of colors.slice(1).entries()) {
    const socket = await client(target);
    const joined = ok(await socket.emitWithAck('room:join', { code: created.room.code, profile: profile(`P${i + 1}`, color) }));
    players.push(track(socket, joined));
    ok(await socket.emitWithAck('room:setReady', { ready: true }));
  }
  const room = ok(await hostSocket.emitWithAck('room:start', {}));
  expect(room.status).toBe('playing');
  await until(() => players.every((p) => p.rooms.at(-1)?.status === 'playing'), 'everyone to see the start');
  return { players, code: created.room.code };
}

const latest = (p: Player) => p.updates.at(-1)?.game ?? p.rooms.at(-1)?.game ?? p.joined.room.game!;
const stateOf = (p: Player) => {
  const room = p.rooms.at(-1)!;
  return { round: room.round, version: latest(p).version };
};

describe('multiplayer over Socket.IO', () => {
  it('two browsers: start, dice roll and token move reach both clients identically', async () => {
    const { players } = await table(['red', 'green']);
    const [ana, ben] = players as [Player, Player];
    expect(ben.rooms.at(-1)!.game!.turn.color).toBe('red');

    forced.push(6);
    const rolled = ok(await ana.socket.emitWithAck('game:roll', { round: 1, version: 0 }));
    expect(rolled.events[0]).toEqual({ type: 'diceRolled', color: 'red', value: 6 });
    await until(() => ben.updates.length === 1 && ana.updates.length === 1, 'roll broadcast');
    expect(ben.updates[0]).toEqual(rolled);

    const moved = ok(await ana.socket.emitWithAck('game:move', { round: 1, version: 1, token: 0 }));
    await until(() => ben.updates.length === 2, 'move broadcast');
    expect(ben.updates[1]).toEqual(moved);
    expect(ben.updates[1]!.game.players[0]!.tokens[0]).toEqual({ kind: 'track', progress: 0 });
  });

  it('four browsers: every client sees every turn change in the same order', async () => {
    const { players } = await table(['red', 'green', 'yellow', 'blue']);
    const order: PlayerColor[] = [];
    for (let turn = 0; turn < 8; turn++) {
      const g = latest(players[0]!);
      const actor = players.find((p) => p.joined.room.players.find((x) => x.id === p.joined.playerId)!.color === g.turn.color)!;
      order.push(g.turn.color);
      forced.push(3); // never a six → no tokens out → turn always passes
      const seen = players[0]!.updates.length;
      ok(await actor.socket.emitWithAck('game:roll', { round: 1, version: g.version }));
      await until(() => players.every((p) => p.updates.length === seen + 1), `turn ${turn} broadcast`);
    }
    expect(order).toEqual(['red', 'green', 'yellow', 'blue', 'red', 'green', 'yellow', 'blue']);
    const versions = players.map((p) => p.updates.map((u) => u.game.version).join(','));
    expect(new Set(versions).size).toBe(1);
  });

  it('rejects illegal moves, stale/duplicate requests and spoofed payloads', async () => {
    const { players } = await table(['red', 'green']);
    const [ana, ben] = players as [Player, Player];
    expect(errorOf(await ana.socket.emitWithAck('game:move', { round: 1, version: 0, token: 0 }))).toBe('WRONG_PHASE');

    forced.push(5);
    ok(await ana.socket.emitWithAck('game:roll', { round: 1, version: 0 })); // no legal move → passes to Ben
    // Double-tap / replay of the same request:
    expect(errorOf(await ana.socket.emitWithAck('game:roll', { round: 1, version: 0 }))).toBe('STALE_STATE');

    forced.push(6);
    ok(await ben.socket.emitWithAck('game:roll', { round: 1, version: 1 }));
    expect(errorOf(await ben.socket.emitWithAck('game:move', { round: 1, version: 2, token: 7 }))).toBe('VALIDATION_ERROR');

    const raw = ben.socket as unknown as Socket;
    const spoofDice = (await raw.emitWithAck('game:roll', { round: 1, version: 2, value: 6 })) as AckResult<unknown>;
    expect(errorOf(spoofDice)).toBe('VALIDATION_ERROR'); // clients cannot choose dice
    const spoofColor = (await raw.emitWithAck('game:move', { round: 1, version: 2, token: 0, color: 'red' })) as AckResult<unknown>;
    expect(errorOf(spoofColor)).toBe('VALIDATION_ERROR'); // or whose tokens to move
    const spoofPlayer = (await raw.emitWithAck('game:move', { round: 1, version: 2, token: 0, playerId: ana.joined.playerId })) as AckResult<unknown>;
    expect(errorOf(spoofPlayer)).toBe('VALIDATION_ERROR'); // or who they are
  });

  it('a player cannot act on another player’s turn or in another room', async () => {
    const { players } = await table(['red', 'green']);
    const [ana, ben] = players as [Player, Player];
    expect(errorOf(await ben.socket.emitWithAck('game:roll', { round: 1, version: 0 }))).toBe('NOT_YOUR_TURN');
    forced.push(6);
    ok(await ana.socket.emitWithAck('game:roll', { round: 1, version: 0 }));
    expect(errorOf(await ben.socket.emitWithAck('game:move', { round: 1, version: 1, token: 0 }))).toBe('NOT_YOUR_TURN');

    // A stranger who knows the room code but has no seat:
    const stranger = await client();
    expect(errorOf(await stranger.emitWithAck('game:move', { round: 1, version: 1, token: 0 }))).toBe('NOT_IN_ROOM');
    // A player seated in a different room can't reach this one:
    const otherHost = await client();
    ok(await otherHost.emitWithAck('room:create', { profile: profile('Else', 'red') }));
    expect(errorOf(await otherHost.emitWithAck('game:move', { round: 1, version: 1, token: 0 }))).toBe('GAME_NOT_ACTIVE');
    // A forged session token can't take Ana's seat:
    const forger = await client();
    const forged = await forger.emitWithAck('room:join', {
      code: ana.joined.room.code,
      profile: profile('Ana?', 'red'),
      sessionToken: 'a'.repeat(64),
    });
    expect(errorOf(forged)).toBe('ROOM_IN_PROGRESS');
    expect(latest(ana).turn).toMatchObject({ color: 'red', phase: 'awaitingMove' });
  });

  it('rate-limits floods of game actions', async () => {
    const { players } = await table(['red', 'green']);
    const results = await Promise.all(
      Array.from({ length: 20 }, () => players[1]!.socket.emitWithAck('game:roll', { round: 1, version: 0 })),
    );
    expect(results.map(errorOf)).toContain('RATE_LIMITED');
  });

  it('a disconnect keeps the game; the absent player’s turn times out; reconnecting restores the seat', async () => {
    const { players, code } = await table(['red', 'green', 'yellow']);
    const [ana, ben, cat] = players as [Player, Player, Player];
    forced.push(6);
    ok(await ana.socket.emitWithAck('game:roll', { round: 1, version: 0 }));
    ok(await ana.socket.emitWithAck('game:move', { round: 1, version: 1, token: 0 }));
    forced.push(2);
    ok(await ana.socket.emitWithAck('game:roll', { round: 1, version: 2 }));
    ok(await ana.socket.emitWithAck('game:move', { round: 1, version: 3, token: 0 }));
    await until(() => latest(cat).turn.color === 'green', 'green’s turn');

    ben.socket.disconnect();
    await until(() => cat.rooms.at(-1)!.players.find((p) => p.name === 'P1')?.connected === false, 'Ben shown offline');

    await until(() => latest(cat).turn.color === 'yellow', 'Ben’s turn to be skipped', TURN_MS * 10);
    const skip = cat.updates.at(-1)!;
    expect(skip.events[0]).toEqual({ type: 'turnSkipped', color: 'green', reason: 'timeout' });
    expect(skip.clock).toMatchObject({ color: 'yellow', version: skip.game.version });
    expect(latest(cat).players[0]!.tokens[0]).toEqual({ kind: 'track', progress: 2 }); // board intact

    // Ben comes back on a new connection with his session token.
    const again = await client();
    const resumed = ok(
      await again.emitWithAck('room:join', { code, profile: profile('P1', 'green'), sessionToken: ben.joined.sessionToken }),
    );
    expect(resumed.playerId).toBe(ben.joined.playerId);
    expect(resumed.room.game).toEqual(latest(cat));
    await until(() => cat.rooms.at(-1)!.players.find((p) => p.name === 'P1')?.connected === true, 'Ben shown online');

    // …and plays his next turn normally.
    forced.push(4, 4);
    ok(await cat.socket.emitWithAck('game:roll', { round: 1, version: latest(cat).version }));
    await until(() => latest(cat).turn.color === 'red', 'turn to pass to red');
    // Move at the version the server returned for Ana's own roll. Cat's copy can't be used here:
    // the roll is broadcast to Cat before it is acknowledged to Ana, on another socket, so Cat may
    // already be one version ahead when Ana's ack arrives (+1 would then be two ahead → STALE_STATE).
    const anaRoll = ok(await ana.socket.emitWithAck('game:roll', { round: 1, version: latest(cat).version }));
    ok(await ana.socket.emitWithAck('game:move', { round: 1, version: anaRoll.game.version, token: 0 }));
    await until(() => latest(cat).turn.color === 'green', 'Ben’s turn');
    forced.push(3);
    const benRoll = ok(await again.emitWithAck('game:roll', { round: 1, version: latest(cat).version }));
    expect(benRoll.events[0]).toEqual({ type: 'diceRolled', color: 'green', value: 3 });
  });

  it('a brief network drop recovers the session and the player is back online (their clock keeps running, nothing extra)', async () => {
    const { players } = await table(['red', 'green']);
    const [ana, ben] = players as [Player, Player];
    const reconnected = new Promise<void>((resolve) => ben.socket.once('connect', () => resolve()));
    ben.socket.io.engine.close(); // abrupt transport loss, like a phone switching networks
    await until(() => ana.rooms.at(-1)!.players[1]!.connected === false, 'Ben shown offline');
    await reconnected;
    expect(ben.socket.recovered).toBe(true);
    await until(() => ana.rooms.at(-1)!.players[1]!.connected === true, 'Ben shown online after recovery');

    forced.push(2); // Ana can't move → Ben's turn; well within his clock, nothing skips it
    ok(await ana.socket.emitWithAck('game:roll', { round: 1, version: 0 }));
    await wait(TURN_MS / 4);
    expect(latest(ana).turn.color).toBe('green');
    forced.push(3);
    const benRoll = ok(await ben.socket.emitWithAck('game:roll', { round: 1, version: latest(ana).version }));
    expect(benRoll.events[0]).toMatchObject({ type: 'diceRolled', color: 'green' });
  });

  it('plays a full game over the network, then everyone gets the rematch', async () => {
    // Bots act ~1000× faster than people, so this game runs on its own server with
    // the per-socket game-action limit raised (the default limit is tested above).
    const dice = seededRandom(11);
    const fast = await startServer(
      { PORT: 0, CLIENT_ORIGIN: ['http://localhost:5173'] },
      {
        rooms: new RoomService({ rollDie: () => 1 + Math.floor(dice() * 6) }),
        gameActionLimit: { limit: 1_000_000, windowMs: 1_000 },
      },
    );
    try {
      const { players } = await table(['red', 'yellow'], fast);
      const random = seededRandom(7);
      const colorOf = (p: Player) => p.joined.room.players.find((x) => x.id === p.joined.playerId)!.color;

      for (let i = 0; i < 3_000 && players[0]!.rooms.at(-1)!.status === 'playing'; i++) {
        const g = latest(players[0]!);
        if (g.turn.phase === 'finished') break;
        const actor = players.find((p) => colorOf(p) === g.turn.color)!;
        const { round, version } = stateOf(players[0]!);
        const seen = players[0]!.updates.length;
        if (g.turn.phase === 'awaitingRoll') {
          ok(await actor.socket.emitWithAck('game:roll', { round, version }));
        } else {
          const moves = currentLegalMoves(g);
          const token = moves[Math.floor(random() * moves.length)]!.token;
          ok(await actor.socket.emitWithAck('game:move', { round, version, token }));
        }
        await until(() => players.every((p) => p.updates.length === seen + 1), 'broadcast');
      }

      await until(() => players.every((p) => p.rooms.at(-1)?.status === 'finished'), 'finished status');
      const final = latest(players[0]!);
      expect(final.winner).not.toBeNull();
      expect(latest(players[1]!)).toEqual(final);
      expect(players[0]!.updates.at(-1)!.events.at(-1)).toEqual({ type: 'gameWon', color: final.winner });

      const voted = ok(await players[1]!.socket.emitWithAck('room:rematch', { vote: true }));
      expect(voted.status).toBe('finished'); // waiting for the other vote
      await until(() => players[0]!.rooms.at(-1)?.rematchVotes.length === 1, 'vote broadcast');
      ok(await players[0]!.socket.emitWithAck('room:rematch', { vote: true }));
      await until(
        () => players.every((p) => p.rooms.at(-1)?.round === 2 && p.rooms.at(-1)?.status === 'playing'),
        'rematch',
      );
      expect(players[1]!.rooms.at(-1)!.game!.version).toBe(0);
    } finally {
      clients.splice(0).forEach((c) => c.disconnect());
      await fast.close();
    }
  });

  it('reactions reach everyone at the table, rate-limited and validated', async () => {
    const { players } = await table(['red', 'green']);
    const [ana, ben] = players as [Player, Player];
    const seen: unknown[] = [];
    ben.socket.on('room:reaction', (r) => seen.push(r));
    ok(await ana.socket.emitWithAck('room:react', { emoji: '🎉' }));
    await until(() => seen.length === 1, 'reaction');
    expect(seen[0]).toMatchObject({ playerId: ana.joined.playerId, emoji: '🎉' });
    const raw = ana.socket as unknown as Socket;
    expect(errorOf((await raw.emitWithAck('room:react', { emoji: '💩' })) as AckResult<unknown>)).toBe('VALIDATION_ERROR');
    const burst = await Promise.all(Array.from({ length: 8 }, () => ana.socket.emitWithAck('room:react', { emoji: '👍' })));
    expect(burst.map(errorOf)).toContain('RATE_LIMITED');
  });

  it('leaving mid-game keeps the board and skips the leaver from then on', async () => {
    const { players } = await table(['red', 'green', 'yellow']);
    const [ana, ben, cat] = players as [Player, Player, Player];
    ok(await ben.socket.emitWithAck('room:leave', {}));
    await until(() => cat.rooms.at(-1)!.players.find((p) => p.name === 'P1')?.left === true, 'Ben marked as left');
    forced.push(1);
    const update = ok(await ana.socket.emitWithAck('game:roll', { round: 1, version: 0 }));
    expect(update.game.turn.color).toBe('yellow');
    expect(update.events.map((e) => e.type)).toContain('turnSkipped');
    expect(errorOf(await ben.socket.emitWithAck('game:roll', { round: 1, version: update.game.version }))).toBe('NOT_IN_ROOM');
  });
});
