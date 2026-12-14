import type { GuestProfile, PlayerColor } from '@ludo/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { RoomService, type Seat, type ServiceResult } from '../src/rooms/roomService.ts';

const profile = (name: string, preferredColor: PlayerColor = 'red'): GuestProfile => ({
  name,
  avatar: '🦊',
  preferredColor,
});

function value<T>(result: ServiceResult<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
}
function errorCode<T>(result: ServiceResult<T>): string {
  if (result.ok) throw new Error('Expected an error');
  return result.error.code;
}

let clock = 0;
let rooms: RoomService;
beforeEach(() => {
  clock = 1_000;
  rooms = new RoomService({ now: () => clock, graceMs: 1_000, idleTtlMs: 10_000 });
});

/** Creates a room hosted by Ana and returns her seat. */
const hostRoom = (color: PlayerColor = 'red') => rooms.create(profile('Ana', color));
const joinAs = (code: string, name: string, color?: PlayerColor): Seat => value(rooms.join(code, profile(name, color)));

describe('creating and joining', () => {
  it('creates a lobby with the host in their preferred colour', () => {
    const seat = hostRoom('blue');
    expect(seat.room.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(seat.room.status).toBe('lobby');
    expect(seat.room.hostId).toBe(seat.playerId);
    expect(seat.room.players).toEqual([
      { id: seat.playerId, name: 'Ana', avatar: '🦊', color: 'blue', ready: false, connected: true, left: false, away: false },
    ]);
    expect(seat.sessionToken).toMatch(/^[a-f0-9]{64}$/);
  });

  it('never exposes session tokens in snapshots or previews', () => {
    const seat = hostRoom();
    expect(JSON.stringify(seat.room)).not.toContain(seat.sessionToken);
    expect(JSON.stringify(value(rooms.peek(seat.room.code)))).not.toContain(seat.sessionToken);
  });

  it('previews a room for invite links', () => {
    const { room } = hostRoom('green');
    joinAs(room.code, 'Ben', 'yellow');
    expect(value(rooms.peek(room.code))).toEqual({
      code: room.code,
      status: 'lobby',
      hostName: 'Ana',
      playerCount: 2,
      takenColors: ['green', 'yellow'],
      players: [
        { name: 'Ana', avatar: '🦊', color: 'green' },
        { name: 'Ben', avatar: '🦊', color: 'yellow' },
      ],
    });
  });

  it('reports unknown rooms', () => {
    expect(errorCode(rooms.peek('ZZZZZZ'))).toBe('ROOM_NOT_FOUND');
    expect(errorCode(rooms.join('ZZZZZZ', profile('Ben')))).toBe('ROOM_NOT_FOUND');
  });

  it('gives a joiner the first free colour when theirs is taken', () => {
    const { room } = hostRoom('red');
    expect(joinAs(room.code, 'Ben', 'red').room.players[1]?.color).toBe('green');
    expect(joinAs(room.code, 'Cat', 'blue').room.players[2]?.color).toBe('blue');
    expect(joinAs(room.code, 'Dev', 'green').room.players[3]?.color).toBe('yellow');
  });

  it('refuses a fifth player', () => {
    const { room } = hostRoom();
    ['Ben', 'Cat', 'Dev'].forEach((name) => joinAs(room.code, name));
    expect(errorCode(rooms.join(room.code, profile('Eve')))).toBe('ROOM_FULL');
  });

  it('allocates unique codes even when the generator collides', () => {
    const codes = ['AAAAAA', 'AAAAAA', 'BBBBBB'];
    const service = new RoomService({ newCode: () => codes.shift() ?? 'CCCCCC' });
    expect(service.create(profile('A')).room.code).toBe('AAAAAA');
    expect(service.create(profile('B')).room.code).toBe('BBBBBB');
  });
});

describe('reclaiming a seat', () => {
  it('resumes with the session token instead of taking a new seat', () => {
    const host = hostRoom();
    rooms.setConnected(host.room.code, host.playerId, false);
    const again = value(rooms.join(host.room.code, profile('Ana B'), host.sessionToken));
    expect(again.resumed).toBe(true);
    expect(again.playerId).toBe(host.playerId);
    expect(again.room.players).toHaveLength(1);
    expect(again.room.players[0]).toMatchObject({ name: 'Ana B', connected: true });
  });

  it('treats an unknown token as a new player', () => {
    const host = hostRoom();
    const seat = value(rooms.join(host.room.code, profile('Ben'), 'f'.repeat(64)));
    expect(seat.resumed).toBe(false);
    expect(seat.room.players).toHaveLength(2);
  });

  it('lets a player reclaim their seat after the game started, but nobody new can join', () => {
    const host = hostRoom();
    const ben = joinAs(host.room.code, 'Ben');
    value(rooms.setReady(host.room.code, ben.playerId, true));
    value(rooms.start(host.room.code, host.playerId));
    expect(errorCode(rooms.join(host.room.code, profile('Cat')))).toBe('ROOM_IN_PROGRESS');
    expect(value(rooms.join(host.room.code, profile('Ben'), ben.sessionToken)).resumed).toBe(true);
  });
});

describe('colours', () => {
  it('lets a player switch to a free colour', () => {
    const host = hostRoom('red');
    const room = value(rooms.setColor(host.room.code, host.playerId, 'yellow'));
    expect(room.players[0]?.color).toBe('yellow');
  });

  it('prevents duplicate colours', () => {
    const host = hostRoom('red');
    const ben = joinAs(host.room.code, 'Ben', 'green');
    expect(errorCode(rooms.setColor(host.room.code, ben.playerId, 'red'))).toBe('COLOR_TAKEN');
    expect(value(rooms.setColor(host.room.code, ben.playerId, 'green')).players[1]?.color).toBe('green');
  });

  it('rejects changes from strangers', () => {
    const host = hostRoom();
    expect(errorCode(rooms.setColor(host.room.code, 'nobody', 'blue'))).toBe('NOT_IN_ROOM');
  });
});

describe('starting', () => {
  it('needs at least two players', () => {
    const host = hostRoom();
    expect(errorCode(rooms.start(host.room.code, host.playerId))).toBe('NOT_ENOUGH_PLAYERS');
  });

  it('only the host can start', () => {
    const host = hostRoom();
    const ben = joinAs(host.room.code, 'Ben');
    expect(errorCode(rooms.start(host.room.code, ben.playerId))).toBe('NOT_HOST');
  });

  it('waits until every other player is ready', () => {
    const host = hostRoom();
    const ben = joinAs(host.room.code, 'Ben');
    joinAs(host.room.code, 'Cat');
    const result = rooms.start(host.room.code, host.playerId);
    expect(errorCode(result)).toBe('PLAYERS_NOT_READY');
    if (!result.ok) expect(result.error.message).toContain('Ben, Cat');
    value(rooms.setReady(host.room.code, ben.playerId, true));
    expect(errorCode(rooms.start(host.room.code, host.playerId))).toBe('PLAYERS_NOT_READY');
  });

  it('starts a real engine game with the chosen colours in seat order', () => {
    const host = hostRoom('blue');
    const ben = joinAs(host.room.code, 'Ben', 'green');
    value(rooms.setReady(host.room.code, ben.playerId, true));
    const room = value(rooms.start(host.room.code, host.playerId));
    expect(room.status).toBe('playing');
    expect(room.game?.players.map((p) => p.color)).toEqual(['green', 'blue']);
    expect(room.game?.turn.phase).toBe('awaitingRoll');
  });

  it('freezes the lobby once playing', () => {
    const host = hostRoom();
    const ben = joinAs(host.room.code, 'Ben');
    value(rooms.setReady(host.room.code, ben.playerId, true));
    value(rooms.start(host.room.code, host.playerId));
    expect(errorCode(rooms.setColor(host.room.code, ben.playerId, 'blue'))).toBe('ROOM_IN_PROGRESS');
    expect(errorCode(rooms.start(host.room.code, host.playerId))).toBe('ROOM_IN_PROGRESS');
  });
});

describe('leaving', () => {
  it('passes the host role to the next connected player', () => {
    const host = hostRoom();
    const ben = joinAs(host.room.code, 'Ben');
    const cat = joinAs(host.room.code, 'Cat');
    rooms.setConnected(host.room.code, ben.playerId, false);
    const { room } = value(rooms.leave(host.room.code, host.playerId));
    expect(room?.hostId).toBe(cat.playerId);
    expect(room?.players.map((p) => p.name)).toEqual(['Ben', 'Cat']);
  });

  it('closes the room when the last player leaves', () => {
    const host = hostRoom();
    expect(value(rooms.leave(host.room.code, host.playerId)).room).toBeNull();
    expect(errorCode(rooms.peek(host.room.code))).toBe('ROOM_NOT_FOUND');
  });

  it('frees the colour for others', () => {
    const host = hostRoom('red');
    const ben = joinAs(host.room.code, 'Ben', 'green');
    value(rooms.leave(host.room.code, ben.playerId));
    expect(joinAs(host.room.code, 'Cat', 'green').room.players[1]?.color).toBe('green');
  });
});

describe('sweeping', () => {
  it('keeps disconnected lobby players during the grace period, then removes them', () => {
    const host = hostRoom();
    const ben = joinAs(host.room.code, 'Ben');
    rooms.setConnected(host.room.code, ben.playerId, false);
    clock += 999;
    expect(rooms.sweep().removed).toEqual([]);
    clock += 1;
    const result = rooms.sweep();
    expect(result.removed).toEqual([{ code: host.room.code, playerId: ben.playerId }]);
    expect(result.changed[0]?.players.map((p) => p.name)).toEqual(['Ana']);
  });

  it('expires idle rooms so old links stop working', () => {
    const host = hostRoom();
    clock += 10_000;
    expect(rooms.sweep().expired).toEqual([host.room.code]);
    expect(errorCode(rooms.peek(host.room.code))).toBe('ROOM_NOT_FOUND');
  });

  it('closes a lobby whose only player went away', () => {
    const host = hostRoom();
    rooms.setConnected(host.room.code, host.playerId, false);
    clock += 1_000;
    const result = rooms.sweep();
    expect(result.expired).toEqual([host.room.code]);
    expect(rooms.size).toBe(0);
  });
});
