import { currentLegalMoves, seededRandom, type GuestProfile, type PlayerColor } from '@ludo/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { RoomService, type Seat, type ServiceResult } from '../src/rooms/roomService.ts';

const profile = (name: string, preferredColor: PlayerColor): GuestProfile => ({ name, avatar: '🐼', preferredColor });

function value<T>(result: ServiceResult<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
}
function code<T>(result: ServiceResult<T>): string {
  if (result.ok) throw new Error('Expected an error');
  return result.error.code;
}

let dice: number[];
let clock: number;
let rooms: RoomService;
beforeEach(() => {
  dice = [];
  clock = 1_000;
  rooms = new RoomService({
    now: () => clock,
    rollDie: () => {
      const next = dice.shift();
      if (next === undefined) throw new Error('Test ran out of dice');
      return next;
    },
  });
});

/** Host + guests seated in the given colours, everyone ready, game started. */
function started(colors: PlayerColor[]): { roomCode: string; seats: Seat[] } {
  const host = rooms.create(profile('P0', colors[0]!));
  const seats = [host];
  colors.slice(1).forEach((color, i) => seats.push(value(rooms.join(host.room.code, profile(`P${i + 1}`, color)))));
  seats.slice(1).forEach((s) => value(rooms.setReady(host.room.code, s.playerId, true)));
  value(rooms.start(host.room.code, host.playerId));
  return { roomCode: host.room.code, seats };
}

const game = (roomCode: string) => rooms.snapshotOf(roomCode)!.game!;
const at = (roomCode: string) => ({ round: rooms.snapshotOf(roomCode)!.round, version: game(roomCode).version });

describe('dice and turns are server-decided', () => {
  it('rolls with the server’s die and broadcasts the result', () => {
    const { roomCode, seats } = started(['red', 'green']);
    dice.push(4);
    const update = value(rooms.roll(roomCode, seats[0]!.playerId, 1, 0));
    expect(update.events[0]).toEqual({ type: 'diceRolled', color: 'red', value: 4 });
    expect(update.game.version).toBe(1);
    expect(update.game.turn.color).toBe('green'); // no token out, no move with a 4
    expect(update.round).toBe(1);
  });

  it('refuses to act out of turn, for strangers, or before a game exists', () => {
    const { roomCode, seats } = started(['red', 'green']);
    expect(code(rooms.roll(roomCode, seats[1]!.playerId, 1, 0))).toBe('NOT_YOUR_TURN');
    expect(code(rooms.roll(roomCode, 'not-a-player', 1, 0))).toBe('NOT_IN_ROOM');
    const lobby = rooms.create(profile('L', 'red'));
    expect(code(rooms.roll(lobby.room.code, lobby.playerId, 1, 0))).toBe('GAME_NOT_ACTIVE');
  });

  it('rejects stale and duplicate requests by version and round', () => {
    const { roomCode, seats } = started(['red', 'green']);
    const red = seats[0]!.playerId;
    dice.push(6);
    value(rooms.roll(roomCode, red, 1, 0));
    expect(code(rooms.roll(roomCode, red, 1, 0))).toBe('STALE_STATE'); // double tap
    expect(code(rooms.move(roomCode, red, 1, 0, 0))).toBe('STALE_STATE'); // decided on old state
    expect(code(rooms.move(roomCode, red, 2, 1, 0))).toBe('STALE_STATE'); // wrong round
    value(rooms.move(roomCode, red, 1, 1, 0));
    expect(code(rooms.move(roomCode, red, 1, 1, 0))).toBe('STALE_STATE'); // replayed move
  });
});

describe('moves are validated', () => {
  it('rejects moving before rolling, illegal tokens, and other players’ turns', () => {
    const { roomCode, seats } = started(['red', 'green']);
    const [red, green] = seats.map((s) => s.playerId) as [string, string];
    expect(code(rooms.move(roomCode, red, 1, 0, 0))).toBe('WRONG_PHASE');
    dice.push(6);
    value(rooms.roll(roomCode, red, 1, 0));
    expect(code(rooms.move(roomCode, green, 1, 1, 0))).toBe('NOT_YOUR_TURN'); // can't move red’s tokens
    const update = value(rooms.move(roomCode, red, 1, 1, 2));
    expect(update.game.players[0]!.tokens[2]).toEqual({ kind: 'track', progress: 0 });
    dice.push(3);
    value(rooms.roll(roomCode, red, 1, 2)); // extra roll after the six
    expect(code(rooms.move(roomCode, red, 1, 3, 0))).toBe('ILLEGAL_MOVE'); // token 0 still in yard
  });

  it('computes captures on the server', () => {
    const { roomCode, seats } = started(['red', 'green']);
    const [red, green] = seats.map((s) => s.playerId) as [string, string];
    // Green parks on square 14 (one past its safe start); red then lands on it.
    dice.push(6, 1); // red: out, then +1 → progress 1
    value(rooms.roll(roomCode, red, 1, 0));
    value(rooms.move(roomCode, red, 1, 1, 0));
    value(rooms.roll(roomCode, red, 1, 2));
    value(rooms.move(roomCode, red, 1, 3, 0));
    dice.push(6, 1); // green: out (abs 13), then +1 → abs 14
    value(rooms.roll(roomCode, green, 1, 4));
    value(rooms.move(roomCode, green, 1, 5, 0));
    value(rooms.roll(roomCode, green, 1, 6));
    value(rooms.move(roomCode, green, 1, 7, 0));
    dice.push(6, 6, 1); // red: 1 → 7 → 13 (safe, no capture) → 14 captures green
    value(rooms.roll(roomCode, red, 1, 8));
    value(rooms.move(roomCode, red, 1, 9, 0));
    value(rooms.roll(roomCode, red, 1, 10));
    value(rooms.move(roomCode, red, 1, 11, 0));
    value(rooms.roll(roomCode, red, 1, 12));
    const update = value(rooms.move(roomCode, red, 1, 13, 0));
    expect(update.events).toContainEqual({
      type: 'tokenCaptured',
      by: { color: 'red', token: 0 },
      captured: { color: 'green', token: 0 },
    });
    expect(update.game.players[1]!.tokens[0]).toEqual({ kind: 'yard' });
  });
});

describe('absent players', () => {
  it('a disconnected player’s turn runs out on the same clock as everyone else’s, once', () => {
    const { roomCode, seats } = started(['red', 'green', 'yellow']);
    rooms.setConnected(roomCode, seats[0]!.playerId, false);
    const deadline = rooms.turnDeadline(roomCode)!;
    expect(deadline).toMatchObject({ round: 1, version: 0 });
    clock += deadline.inMs;
    const result = rooms.expireTurn(roomCode, deadline.round, deadline.version)!;
    expect(result.update.events.map((e) => e.type)).toEqual(['turnSkipped', 'turnPassed']);
    expect(result.update.events[0]).toMatchObject({ reason: 'timeout' });
    expect(result.update.game.turn.color).toBe('green');
    expect(rooms.expireTurn(roomCode, deadline.round, deadline.version)).toBeNull(); // already handled
  });

  it('a player who comes back and acts in time is not skipped', () => {
    const { roomCode, seats } = started(['red', 'green']);
    rooms.setConnected(roomCode, seats[0]!.playerId, false);
    const deadline = rooms.turnDeadline(roomCode)!;
    value(rooms.join(roomCode, profile('P0', 'red'), seats[0]!.sessionToken));
    dice.push(3);
    value(rooms.roll(roomCode, seats[0]!.playerId, 1, 0));
    clock += deadline.inMs;
    expect(rooms.expireTurn(roomCode, deadline.round, deadline.version)).toBeNull();
  });

  it('keeps seats for the whole game so reconnecting restores the same seat and board', () => {
    const { roomCode, seats } = started(['red', 'green']);
    dice.push(6);
    value(rooms.roll(roomCode, seats[0]!.playerId, 1, 0));
    rooms.setConnected(roomCode, seats[1]!.playerId, false);
    clock += 10 * 60_000; // far past the lobby grace period
    expect(rooms.sweep().removed).toEqual([]);
    const back = value(rooms.join(roomCode, profile('P1', 'green'), seats[1]!.sessionToken));
    expect(back.resumed).toBe(true);
    expect(back.room.game?.version).toBe(1);
  });

  it('keeps a leaver’s seat, revokes their session, and skips their turns', () => {
    const { roomCode, seats } = started(['red', 'green', 'yellow']);
    const [red, green, yellow] = seats as [Seat, Seat, Seat];
    const { room, update } = value(rooms.leave(roomCode, green.playerId));
    expect(room?.players.find((p) => p.id === green.playerId)).toMatchObject({ left: true, connected: false });
    expect(update).toBeNull(); // not green's turn yet
    expect(code(rooms.join(roomCode, profile('P1', 'green'), green.sessionToken))).toBe('ROOM_IN_PROGRESS');

    dice.push(2); // red can't move → turn passes green (left, skipped) → yellow
    const rolled = value(rooms.roll(roomCode, red.playerId, 1, 0));
    expect(rolled.events.map((e) => e.type)).toEqual(['diceRolled', 'noLegalMoves', 'turnPassed', 'turnSkipped', 'turnPassed']);
    expect(rolled.game.turn.color).toBe('yellow');
    expect(code(rooms.roll(roomCode, green.playerId, 1, rolled.game.version))).toBe('NOT_IN_ROOM');
    expect(yellow).toBeDefined();
  });

  it('passes host on and ends the game when only one player remains', () => {
    const { roomCode, seats } = started(['red', 'green']);
    const { room } = value(rooms.leave(roomCode, seats[0]!.playerId));
    expect(room?.hostId).toBe(seats[1]!.playerId);
    expect(room?.status).toBe('finished');
    expect(room?.game?.winner).toBeNull(); // abandoned, not won
  });
});

describe('completion and rematch', () => {
  function playOut(roomCode: string, seats: Seat[], seed: number) {
    const random = seededRandom(seed);
    const byColor = new Map(seats.map((s) => [s.room.players.find((p) => p.id === s.playerId)!.color, s.playerId]));
    for (let i = 0; i < 5_000 && rooms.snapshotOf(roomCode)!.status === 'playing'; i++) {
      const g = game(roomCode);
      const actor = byColor.get(g.turn.color)!;
      const { round, version } = at(roomCode);
      if (g.turn.phase === 'awaitingRoll') {
        dice.push(1 + Math.floor(random() * 6));
        value(rooms.roll(roomCode, actor, round, version));
      } else {
        const moves = currentLegalMoves(g);
        value(rooms.move(roomCode, actor, round, version, moves[Math.floor(random() * moves.length)]!.token));
      }
    }
  }

  it('plays a 4-player game to the end with a summary, then everyone votes for a rematch', () => {
    const { roomCode, seats } = started(['red', 'green', 'yellow', 'blue']);
    playOut(roomCode, seats, 99);
    const done = rooms.snapshotOf(roomCode)!;
    expect(done.status).toBe('finished');
    expect(done.game?.winner).not.toBeNull();
    const winner = done.game!.players.find((p) => p.color === done.game!.winner)!;
    expect(winner.tokens.every((t) => t.kind === 'home')).toBe(true);
    expect(code(rooms.roll(roomCode, seats[0]!.playerId, 1, done.game!.version))).toBe('GAME_NOT_ACTIVE');

    // The summary agrees with the board.
    expect(done.summary?.endedAt).not.toBeNull();
    expect(done.summary?.players[done.game!.winner!]?.tokensHome).toBe(4);
    const totalCaptures = Object.values(done.summary!.players).reduce((n, p) => n + (p?.captures ?? 0), 0);
    const totalCaptured = Object.values(done.summary!.players).reduce((n, p) => n + (p?.captured ?? 0), 0);
    expect(totalCaptures).toBe(totalCaptured);

    // Rematch needs every connected player's vote.
    for (const seat of seats.slice(0, 3)) expect(value(rooms.rematch(roomCode, seat.playerId, true)).status).toBe('finished');
    expect(rooms.snapshotOf(roomCode)!.rematchVotes).toHaveLength(3);
    const again = value(rooms.rematch(roomCode, seats[3]!.playerId, true));
    expect(again).toMatchObject({ status: 'playing', round: 2, rematchVotes: [] });
    expect(again.summary?.endedAt).toBeNull();
    expect(again.game?.version).toBe(0);
    expect(again.game?.players.every((p) => p.tokens.every((t) => t.kind === 'yard'))).toBe(true);
    expect(code(rooms.roll(roomCode, seats[0]!.playerId, 1, 0))).toBe('STALE_STATE'); // old round
  });

  it('refuses a rematch vote mid-game', () => {
    const { roomCode, seats } = started(['red', 'green']);
    expect(code(rooms.rematch(roomCode, seats[0]!.playerId, true))).toBe('GAME_NOT_ACTIVE');
  });

  function finishedTable(colors: PlayerColor[]) {
    const t = started(colors);
    playOut(t.roomCode, t.seats, 3);
    expect(rooms.snapshotOf(t.roomCode)!.status).toBe('finished');
    return t;
  }

  it('lets players withdraw their vote', () => {
    const { roomCode, seats } = finishedTable(['red', 'green', 'yellow']);
    value(rooms.rematch(roomCode, seats[0]!.playerId, true));
    value(rooms.rematch(roomCode, seats[1]!.playerId, true));
    value(rooms.rematch(roomCode, seats[0]!.playerId, false));
    expect(rooms.snapshotOf(roomCode)!.rematchVotes).toEqual([seats[1]!.playerId]);
  });

  it('starts without players who went offline without voting', () => {
    const { roomCode, seats } = finishedTable(['red', 'green', 'yellow']);
    value(rooms.rematch(roomCode, seats[1]!.playerId, true));
    value(rooms.rematch(roomCode, seats[2]!.playerId, true));
    expect(rooms.snapshotOf(roomCode)!.status).toBe('finished'); // still waiting for the host
    const room = rooms.setConnected(roomCode, seats[0]!.playerId, false)!; // host drops out
    expect(room.status).toBe('playing');
    expect(room.players.map((p) => p.color)).toEqual(['green', 'yellow']);
    expect(room.hostId).toBe(seats[1]!.playerId);
  });

  it('starts when the last holdout leaves, and refuses with fewer than two players', () => {
    const { roomCode, seats } = finishedTable(['red', 'green', 'yellow']);
    value(rooms.rematch(roomCode, seats[0]!.playerId, true));
    value(rooms.rematch(roomCode, seats[1]!.playerId, true));
    const { room } = value(rooms.leave(roomCode, seats[2]!.playerId));
    expect(room).toMatchObject({ status: 'playing', round: 2 });

    const duo = finishedTable(['red', 'green']);
    value(rooms.leave(duo.roomCode, duo.seats[1]!.playerId));
    expect(code(rooms.rematch(duo.roomCode, duo.seats[0]!.playerId, true))).toBe('NOT_ENOUGH_PLAYERS');
  });
});

describe('reactions', () => {
  it('lets seated players react and nobody else', () => {
    const { roomCode, seats } = started(['red', 'green']);
    const reaction = value(rooms.react(roomCode, seats[1]!.playerId, '🔥'));
    expect(reaction).toMatchObject({ playerId: seats[1]!.playerId, emoji: '🔥' });
    expect(reaction.id).toMatch(/^[a-f0-9]{12}$/);
    expect(code(rooms.react(roomCode, 'stranger', '🔥'))).toBe('NOT_IN_ROOM');
    expect(code(rooms.react('ZZZZZZ', seats[1]!.playerId, '🔥'))).toBe('ROOM_NOT_FOUND');
  });
});

describe('summary', () => {
  it('tracks rolls, sixes and skips as the game is played', () => {
    const { roomCode, seats } = started(['red', 'green']);
    expect(rooms.snapshotOf(roomCode)!.summary?.players.red?.rolls).toBe(0);
    dice.push(6);
    value(rooms.roll(roomCode, seats[0]!.playerId, 1, 0));
    value(rooms.move(roomCode, seats[0]!.playerId, 1, 1, 0));
    dice.push(2);
    value(rooms.roll(roomCode, seats[0]!.playerId, 1, 2));
    rooms.setConnected(roomCode, seats[1]!.playerId, false);
    value(rooms.move(roomCode, seats[0]!.playerId, 1, 3, 0));
    const deadline = rooms.turnDeadline(roomCode)!;
    clock += deadline.inMs;
    rooms.expireTurn(roomCode, deadline.round, deadline.version);
    const summary = rooms.snapshotOf(roomCode)!.summary!;
    expect(summary.players.red).toMatchObject({ rolls: 2, sixes: 1 });
    expect(summary.players.green).toMatchObject({ turnsSkipped: 1 });
    expect(summary.endedAt).toBeNull();
  });
});
