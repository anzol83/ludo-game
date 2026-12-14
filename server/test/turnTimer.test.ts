import type { AckResult, ClientToServerEvents, GameUpdate, GuestProfile, PlayerColor, RoomSnapshot, ServerToClientEvents } from '@ludo/shared';
import { io as connect, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RoomService, type Seat, type ServiceResult } from '../src/rooms/roomService.ts';
import { startServer, type RunningServer } from '../src/server.ts';

/**
 * The server-owned turn clock: timeouts for both decisions, stale-timer
 * protection, Away after repeated timeouts, "I'm back", forfeit and the
 * all-Away end. RoomService takes an injected clock, so every deadline here
 * is exact; the last block checks the real timers end to end.
 */

const TURN = 20_000;
const GRACE = 3_000;
const AWAY_SKIP = 5_000;
const FORFEIT = 5 * 60_000;

const profile = (name: string, preferredColor: PlayerColor): GuestProfile => ({ name, avatar: '🐼', preferredColor });
function value<T>(result: ServiceResult<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
}
const errorCode = <T>(result: ServiceResult<T>) => (result.ok ? 'OK' : result.error.code);

let now: number;
let dice: number[];
let rooms: RoomService;
beforeEach(() => {
  now = 1_000_000;
  dice = [];
  rooms = new RoomService({
    now: () => now,
    rollDie: () => dice.shift() ?? 3,
    turnTimeoutMs: TURN,
    turnGraceMs: GRACE,
    awaySkipMs: AWAY_SKIP,
    forfeitAfterMs: FORFEIT,
  });
});

function started(colors: PlayerColor[]): { code: string; seats: Seat[] } {
  const host = rooms.create(profile('P0', colors[0]!));
  const seats = [host];
  colors.slice(1).forEach((color, i) => seats.push(value(rooms.join(host.room.code, profile(`P${i + 1}`, color)))));
  seats.slice(1).forEach((s) => value(rooms.setReady(host.room.code, s.playerId, true)));
  value(rooms.start(host.room.code, host.playerId));
  return { code: host.room.code, seats };
}
const snap = (code: string) => rooms.snapshotOf(code)!;
const game = (code: string) => snap(code).game!;
const player = (code: string, id: string) => snap(code).players.find((p) => p.id === id)!;

/** Lets the current clock run out and expires it, as the room's timer would. */
function timeOut(code: string) {
  const deadline = rooms.turnDeadline(code)!;
  now += deadline.inMs;
  const result = rooms.expireTurn(code, deadline.round, deadline.version);
  if (!result) throw new Error('expected the turn to time out');
  return result;
}

describe('turn clock', () => {
  it('dice-roll timeout: the clock starts after the animation grace and skips the turn when it runs out', () => {
    const { code } = started(['red', 'green']);
    expect(snap(code).clock).toEqual({ round: 1, version: 0, color: 'red', startsInMs: GRACE, durationMs: TURN, totalMs: TURN, away: false });
    expect(rooms.turnDeadline(code)).toEqual({ round: 1, version: 0, inMs: GRACE + TURN });

    now += GRACE + TURN - 1_000; // not yet
    expect(rooms.expireTurn(code, 1, 0)).toBeNull();
    expect(snap(code).clock).toMatchObject({ startsInMs: 0, durationMs: 1_000, totalMs: TURN }); // a late joiner sees the remaining time

    now += 1_000;
    const { update } = rooms.expireTurn(code, 1, 0)!;
    expect(update.events).toEqual([
      { type: 'turnSkipped', color: 'red', reason: 'timeout' },
      { type: 'turnPassed', from: 'red', to: 'green' },
    ]);
    expect(update.game.turn).toMatchObject({ color: 'green', phase: 'awaitingRoll' });
    expect(update.clock).toMatchObject({ color: 'green', version: 1, startsInMs: GRACE, durationMs: TURN });
    expect(snap(code).summary?.players.red?.turnsSkipped).toBe(1);
  });

  it('token-move timeout: a rolled-but-unmoved turn is skipped and the die discarded', () => {
    const { code, seats } = started(['red', 'green']);
    dice.push(6);
    const rolled = value(rooms.roll(code, seats[0]!.playerId, 1, 0));
    expect(rolled.game.turn).toMatchObject({ color: 'red', phase: 'awaitingMove', dice: 6 });
    expect(rolled.clock).toMatchObject({ version: 1, color: 'red', startsInMs: GRACE, durationMs: TURN });

    const { update } = timeOut(code);
    expect(update.events[0]).toEqual({ type: 'turnSkipped', color: 'red', reason: 'timeout' });
    expect(update.game.turn).toMatchObject({ color: 'green', phase: 'awaitingRoll', dice: null });
    expect(update.game.players[0]!.tokens.every((t) => t.kind === 'yard')).toBe(true);
  });

  it('cancellation: an action moves the clock to the new state; the old one can no longer fire', () => {
    const { code, seats } = started(['red', 'green']);
    const before = rooms.turnDeadline(code)!;
    now += 5_000;
    value(rooms.roll(code, seats[0]!.playerId, 1, 0)); // a 3: no move, turn passes
    const after = rooms.turnDeadline(code)!;
    expect(after.version).toBe(1);
    expect(after.inMs).toBe(GRACE + TURN);

    now += 60_000; // long past the old deadline
    expect(rooms.expireTurn(code, before.round, before.version)).toBeNull();
    expect(game(code).version).toBe(1);
  });

  it('stale timers never touch a newer turn: wrong version or a timer from a previous game', () => {
    const { code } = started(['red', 'green']);
    now += GRACE + TURN;
    expect(rooms.expireTurn(code, 1, 7)).toBeNull(); // wrong version
    expect(rooms.expireTurn(code, 0, 0)).toBeNull(); // previous round
    expect(game(code).version).toBe(0);
    expect(rooms.expireTurn(code, 1, 0)).not.toBeNull(); // the real one still works
  });

  it('a re-armed clock (after "I’m back") outlives the old deadline', () => {
    const { code, seats } = started(['red', 'green']);
    const red = seats[0]!.playerId;
    const green = seats[1]!.playerId;
    // Red times out 3 times (green plays in between) → Away.
    for (let i = 0; i < 3; i++) {
      timeOut(code);
      value(rooms.roll(code, green, 1, game(code).version)); // green's 3 passes the turn back
    }
    expect(player(code, red).away).toBe(true);
    const awayDeadline = rooms.turnDeadline(code)!;
    expect(awayDeadline.inMs).toBe(AWAY_SKIP);

    value(rooms.back(code, red));
    const fresh = rooms.turnDeadline(code)!;
    expect(fresh.version).toBe(awayDeadline.version);
    expect(fresh.inMs).toBe(TURN); // full time, no grace: nothing to animate

    now += awayDeadline.inMs;
    expect(rooms.expireTurn(code, awayDeadline.round, awayDeadline.version)).toBeNull(); // not due any more
    expect(game(code).turn.color).toBe('red');
  });

  it('disconnected players follow the same clock (no second timer, no different length)', () => {
    const { code, seats } = started(['red', 'green']);
    const before = rooms.turnDeadline(code);
    rooms.setConnected(code, seats[0]!.playerId, false);
    expect(rooms.turnDeadline(code)).toEqual(before);
    const { update } = timeOut(code);
    expect(update.events[0]).toMatchObject({ reason: 'timeout' });
  });
});

describe('repeated timeouts and Away', () => {
  it('three consecutive timeouts mark a player Away; their turns are then skipped after 5 s', () => {
    const { code, seats } = started(['red', 'green', 'yellow']);
    const [red, green, yellow] = seats.map((s) => s.playerId) as [string, string, string];
    for (let i = 1; i <= 3; i++) {
      timeOut(code); // red
      expect(player(code, red).away).toBe(i === 3);
      value(rooms.roll(code, green, 1, game(code).version));
      value(rooms.roll(code, yellow, 1, game(code).version));
    }
    const room = snap(code);
    expect(room.players.find((p) => p.id === red)).toMatchObject({ away: true });
    expect(room.clock).toMatchObject({ color: 'red', away: true, startsInMs: 0, durationMs: AWAY_SKIP });

    const { update, room: after } = timeOut(code);
    expect(update.events[0]).toEqual({ type: 'turnSkipped', color: 'red', reason: 'away' });
    expect(after.players.find((p) => p.id === red)!.away).toBe(true);
    // Nobody else is affected.
    expect(after.players.filter((p) => p.away).map((p) => p.id)).toEqual([red]);
  });

  it('never Away (or forfeited) for a single missed turn, and any action resets the count', () => {
    const { code, seats } = started(['red', 'green']);
    const [red, green] = seats.map((s) => s.playerId) as [string, string];
    for (let round = 0; round < 4; round++) {
      timeOut(code); // red misses
      value(rooms.roll(code, green, 1, game(code).version));
      timeOut(code); // …and misses again
      value(rooms.roll(code, green, 1, game(code).version));
      value(rooms.roll(code, red, 1, game(code).version)); // then plays: count resets
      value(rooms.roll(code, green, 1, game(code).version));
    }
    expect(player(code, red).away).toBe(false);
    expect(snap(code).status).toBe('playing');
    expect(snap(code).forfeit).toBeNull();
  });

  it('"I’m back" clears Away; so does taking an action', () => {
    const { code, seats } = started(['red', 'green', 'yellow']);
    const [red, green, yellow] = seats.map((s) => s.playerId) as [string, string, string];
    for (let i = 0; i < 3; i++) {
      timeOut(code);
      value(rooms.roll(code, green, 1, game(code).version));
      value(rooms.roll(code, yellow, 1, game(code).version));
    }
    expect(player(code, red).away).toBe(true);
    expect(value(rooms.back(code, red)).players.find((p) => p.id === red)!.away).toBe(false);
    // The count starts again from zero: two more misses don't make them Away.
    timeOut(code);
    value(rooms.roll(code, green, 1, game(code).version));
    value(rooms.roll(code, yellow, 1, game(code).version));
    timeOut(code);
    expect(player(code, red).away).toBe(false);

    // A third miss in a row: Away again. Then acting (rolling within the 5 s) also brings them back.
    value(rooms.roll(code, green, 1, game(code).version));
    value(rooms.roll(code, yellow, 1, game(code).version));
    timeOut(code);
    value(rooms.roll(code, green, 1, game(code).version));
    value(rooms.roll(code, yellow, 1, game(code).version));
    expect(player(code, red).away).toBe(true);
    value(rooms.roll(code, red, 1, game(code).version));
    expect(player(code, red).away).toBe(false);
  });

  it('only seated players can say they’re back', () => {
    const { code } = started(['red', 'green']);
    expect(errorCode(rooms.back(code, 'stranger'))).toBe('NOT_IN_ROOM');
  });
});

describe('forfeit (two-player games)', () => {
  /** Green goes Away (3 timeouts) while red keeps playing. */
  function greenAway() {
    const { code, seats } = started(['red', 'green']);
    const [red, green] = seats.map((s) => s.playerId) as [string, string];
    for (let i = 0; i < 3; i++) {
      value(rooms.roll(code, red, 1, game(code).version));
      timeOut(code);
    }
    expect(player(code, green).away).toBe(true);
    return { code, red, green };
  }

  it('becomes available 5 minutes after the opponent went Away — not before', () => {
    const { code, red } = greenAway();
    expect(snap(code).forfeit).toEqual({ awayPlayerId: player(code, snap(code).players[1]!.id).id, availableInMs: FORFEIT });
    expect(errorCode(rooms.claimForfeit(code, red))).toBe('FORFEIT_NOT_ALLOWED');

    now += FORFEIT - 1;
    expect(snap(code).forfeit?.availableInMs).toBe(1);
    expect(errorCode(rooms.claimForfeit(code, red))).toBe('FORFEIT_NOT_ALLOWED');

    now += 1;
    const { room, update } = value(rooms.claimForfeit(code, red));
    expect(update.events).toEqual([
      { type: 'gameForfeited', color: 'green' },
      { type: 'gameWon', color: 'red' },
    ]);
    expect(update.game).toMatchObject({ winner: 'red', turn: { phase: 'finished' } });
    expect(update.clock).toBeNull();
    expect(room).toMatchObject({ status: 'finished', endReason: 'forfeit', clock: null, forfeit: null });
    expect(room.summary?.endedAt).toBe(now);
  });

  it('is never automatic, never for the Away player, and resets if they come back', () => {
    const { code, red, green } = greenAway();
    now += FORFEIT * 3;
    expect(snap(code).status).toBe('playing'); // nothing happens on its own
    expect(errorCode(rooms.claimForfeit(code, green))).toBe('FORFEIT_NOT_ALLOWED'); // the Away player can't claim

    value(rooms.back(code, green));
    expect(snap(code).forfeit).toBeNull();
    expect(errorCode(rooms.claimForfeit(code, red))).toBe('FORFEIT_NOT_ALLOWED');
  });

  it('is not offered in games of three or more', () => {
    const { code, seats } = started(['red', 'green', 'yellow']);
    const [, green, yellow] = seats.map((s) => s.playerId) as [string, string, string];
    for (let i = 0; i < 3; i++) {
      timeOut(code);
      value(rooms.roll(code, green, 1, game(code).version));
      value(rooms.roll(code, yellow, 1, game(code).version));
    }
    now += FORFEIT;
    expect(snap(code).forfeit).toBeNull();
    expect(errorCode(rooms.claimForfeit(code, green))).toBe('FORFEIT_NOT_ALLOWED');
  });
});

describe('everyone Away', () => {
  it('ends the game safely when every remaining player is Away', () => {
    const { code } = started(['red', 'green']);
    let last = timeOut(code);
    for (let i = 0; i < 5; i++) last = timeOut(code); // red, green alternate: 3 each
    expect(last.room).toMatchObject({ status: 'finished', endReason: 'allAway', clock: null });
    expect(last.update.game.winner).toBeNull();
    expect(rooms.turnDeadline(code)).toBeNull(); // no timer left running
    expect(snap(code).players.every((p) => p.away)).toBe(true);
  });

  it('players who left don’t count; the room can be rematched afterwards with fresh clocks', () => {
    const { code, seats } = started(['red', 'green', 'yellow']);
    const [red, green, yellow] = seats.map((s) => s.playerId) as [string, string, string];
    value(rooms.leave(code, yellow));
    for (let i = 0; i < 6; i++) timeOut(code);
    expect(snap(code).endReason).toBe('allAway');

    value(rooms.rematch(code, red, true));
    value(rooms.rematch(code, green, true));
    const next = snap(code);
    expect(next).toMatchObject({ status: 'playing', round: 2, endReason: null });
    expect(next.players.every((p) => !p.away)).toBe(true);
    expect(next.clock).toMatchObject({ round: 2, version: 0, startsInMs: GRACE, durationMs: TURN });
  });
});

describe('restart recovery', () => {
  it('Away status and timeout counts survive a restart; the current turn gets a fresh clock', () => {
    const { code, seats } = started(['red', 'green', 'yellow']);
    const [red, green, yellow] = seats.map((s) => s.playerId) as [string, string, string];
    for (let i = 0; i < 3; i++) {
      timeOut(code);
      value(rooms.roll(code, green, 1, game(code).version));
      value(rooms.roll(code, yellow, 1, game(code).version));
    }
    timeOut(code); // red (Away) skipped quickly
    timeOut(code); // green misses once
    const record = JSON.parse(JSON.stringify(rooms.exportRoom(code)));

    now += 90_000; // the server was down for a while
    const restored = new RoomService({ now: () => now, turnTimeoutMs: TURN, turnGraceMs: GRACE, awaySkipMs: AWAY_SKIP });
    restored.importRoom(record);
    const room = restored.snapshotOf(code)!;
    expect(room.players.find((p) => p.id === red)!.away).toBe(true);
    expect(room.game).toEqual(game(code));
    expect(room.clock).toMatchObject({ color: 'yellow', version: game(code).version, startsInMs: GRACE, durationMs: TURN });
    // Green's single miss is remembered: two more and they're Away.
    const exported = restored.exportRoom(code)!;
    expect(exported.members.find((m) => m.id === green)).toMatchObject({ timeouts: 1, away: false });
  });
});

// ── End to end: the real timers, broadcasts and requests ─────────────────────

type Client = Socket<ServerToClientEvents, ClientToServerEvents>;
interface Seen {
  rooms: RoomSnapshot[];
  updates: GameUpdate[];
}

describe('turn timer over Socket.IO', () => {
  let server: RunningServer;
  const clients: Client[] = [];
  afterEach(async () => {
    clients.splice(0).forEach((c) => c.disconnect());
    await server?.close();
  });

  async function table(options: ConstructorParameters<typeof RoomService>[0]) {
    server = await startServer({ PORT: 0, CLIENT_ORIGIN: ['http://localhost:5173'] }, { rooms: new RoomService(options), sweepIntervalMs: 60_000 });
    const join = async () => {
      const socket: Client = connect(`http://localhost:${server.port}`, { transports: ['websocket'], forceNew: true });
      clients.push(socket);
      const seen: Seen = { rooms: [], updates: [] };
      socket.on('room:updated', (r) => seen.rooms.push(r));
      socket.on('game:updated', (u) => seen.updates.push(u));
      await new Promise<void>((resolve) => socket.once('connect', () => resolve()));
      return { socket, seen };
    };
    const ana = await join();
    const ben = await join();
    const created = ok(await ana.socket.emitWithAck('room:create', { profile: profile('Ana', 'red') }));
    const joined = ok(await ben.socket.emitWithAck('room:join', { code: created.room.code, profile: profile('Ben', 'green') }));
    ok(await ben.socket.emitWithAck('room:setReady', { ready: true }));
    ok(await ana.socket.emitWithAck('room:start', {}));
    return { ana, ben, anaId: created.playerId, benId: joined.playerId };
  }
  function ok<T>(result: AckResult<T>): T {
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    return result.data;
  }
  async function until(check: () => boolean, label: string, ms = 5_000) {
    const start = Date.now();
    while (!check()) {
      if (Date.now() - start > ms) throw new Error(`Timed out: ${label}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  it('idle players time out, become Away, and when everyone is Away the room ends — all broadcast with clocks', async () => {
    const { ana } = await table({ rollDie: () => 3, turnTimeoutMs: 150, turnGraceMs: 30, awaySkipMs: 60 });
    await until(() => ana.seen.rooms.at(-1)?.endReason === 'allAway', 'game ends with everyone away');
    const skips = ana.seen.updates.flatMap((u) => u.events.filter((e) => e.type === 'turnSkipped'));
    expect(skips.length).toBeGreaterThanOrEqual(6);
    expect(skips.slice(0, 5).every((e) => e.type === 'turnSkipped' && e.reason === 'timeout')).toBe(true);
    // Every update carries the clock for the state it produced (until the end).
    for (const u of ana.seen.updates.slice(0, -1)) expect(u.clock).toMatchObject({ version: u.game.version, color: u.game.turn.color });
    expect(ana.seen.updates.at(-1)!.clock).toBeNull();
    expect(ana.seen.rooms.at(-1)!.players.every((p) => p.away)).toBe(true);
  });

  it('an Away opponent: "I’m back" works over the socket, and a forfeit can be claimed when due', async () => {
    const { ana, ben, benId } = await table({ rollDie: () => 3, turnTimeoutMs: 150, turnGraceMs: 20, awaySkipMs: 60, forfeitAfterMs: 300 });
    // Ana plays every turn; Ben never does.
    let playing = true;
    const bot = (async () => {
      while (playing) {
        const g = ana.seen.updates.at(-1)?.game ?? ana.seen.rooms.at(-1)?.game;
        const round = ana.seen.rooms.at(-1)?.round ?? 1;
        if (g && g.turn.color === 'red' && g.turn.phase === 'awaitingRoll') await ana.socket.emitWithAck('game:roll', { round, version: g.version });
        await new Promise((r) => setTimeout(r, 15));
      }
    })();
    await until(() => ana.seen.rooms.at(-1)?.players.find((p) => p.id === benId)?.away === true, 'Ben marked Away');

    // Ben says he's back…
    const back = ok(await ben.socket.emitWithAck('room:back', {}));
    expect(back.players.find((p) => p.id === benId)!.away).toBe(false);
    await until(() => ana.seen.rooms.at(-1)?.players.find((p) => p.id === benId)?.away === false, 'others see Ben back');
    // …then drifts off again.
    await until(() => ana.seen.rooms.at(-1)?.forfeit !== null && ana.seen.rooms.at(-1)?.forfeit !== undefined, 'forfeit offered');
    const early = await ana.socket.emitWithAck('room:forfeit', {});
    expect(early.ok ? 'OK' : early.error.code).toBe('FORFEIT_NOT_ALLOWED');
    expect((await ben.socket.emitWithAck('room:forfeit', {})).ok).toBe(false); // the Away player can't
    await new Promise((r) => setTimeout(r, 350));
    playing = false;
    await bot;
    const ended = ok(await ana.socket.emitWithAck('room:forfeit', {}));
    expect(ended).toMatchObject({ status: 'finished', endReason: 'forfeit' });
    await until(() => ben.seen.updates.at(-1)?.game.winner === 'red', 'Ben sees the result');
    expect(ben.seen.updates.at(-1)!.events.map((e) => e.type)).toEqual(['gameForfeited', 'gameWon']);
  });
});
