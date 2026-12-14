import type { GuestProfile, PlayerColor } from '@ludo/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadEnv } from '../src/config/env.ts';
import { startInstance, type InstanceEnv } from '../src/instance.ts';
import { logger } from '../src/logger.ts';
import { MemoryRoomRepository, RoomPersistence, type RoomRepository } from '../src/rooms/persistence.ts';
import { parseRoomRecord, restoreRooms } from '../src/rooms/records.ts';
import { RoomService, type RoomRecord, type ServiceResult } from '../src/rooms/roomService.ts';

/**
 * Database restore and persistence reliability. All of this runs against an
 * in-memory repository: it checks our validation, isolation, backoff and
 * logging — not MongoDB itself, which hasn't been available to test against.
 */

const profile = (name: string, preferredColor: PlayerColor): GuestProfile => ({ name, avatar: '🐼', preferredColor });
function value<T>(result: ServiceResult<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
}

/** A real record: a two-player game in progress, exported the way persistence stores it. */
function liveRecord(now = 1_000_000) {
  const rooms = new RoomService({ now: () => now, rollDie: () => 6 });
  const host = rooms.create(profile('Ana', 'red'));
  const guest = value(rooms.join(host.room.code, profile('Ben', 'yellow')));
  value(rooms.setReady(host.room.code, guest.playerId, true));
  value(rooms.start(host.room.code, host.playerId));
  value(rooms.roll(host.room.code, host.playerId, 1, 0));
  value(rooms.move(host.room.code, host.playerId, 1, 1, 0));
  const record = JSON.parse(JSON.stringify(rooms.exportRoom(host.room.code))) as RoomRecord;
  return { record, host, guest };
}

/** The same room as the previous server version stored it (schema v1). */
function asV1(record: RoomRecord): Record<string, unknown> {
  const { schemaVersion: _v, endReason: _e, ...rest } = record;
  return { ...rest, members: record.members.map(({ timeouts: _t, away: _a, awaySince: _s, ...m }) => m) };
}
const reasonOf = (raw: unknown) => {
  const parsed = parseRoomRecord(raw);
  return parsed.ok ? 'OK' : parsed.reason;
};

describe('validating stored rooms', () => {
  it('accepts a current (v2) record unchanged', () => {
    const { record } = liveRecord();
    expect(parseRoomRecord(record)).toEqual({ ok: true, record, migratedFrom: null });
  });

  it('migrates an outdated v1 record (written before the turn timer)', () => {
    const { record } = liveRecord();
    const parsed = parseRoomRecord(asV1(record));
    expect(parsed.ok && parsed.migratedFrom).toBe(1);
    if (!parsed.ok) return;
    expect(parsed.record.schemaVersion).toBe(2);
    expect(parsed.record.members.every((m) => m.timeouts === 0 && !m.away && m.awaySince === null)).toBe(true);
    expect(parsed.record.endReason).toBeNull();
    expect(parsed.record.game).toEqual(record.game);
  });

  it('gives migrated finished games an end reason', () => {
    const { record } = liveRecord();
    const won = { ...asV1(record), status: 'finished', game: { ...record.game!, winner: 'red', turn: { ...record.game!.turn, phase: 'finished', dice: null } } };
    const left = { ...asV1(record), status: 'finished' };
    expect(parseRoomRecord(won)).toMatchObject({ ok: true, record: { endReason: 'won' } });
    expect(parseRoomRecord(left)).toMatchObject({ ok: true, record: { endReason: 'abandoned' } });
  });

  it('rejects records from a newer server, or of unknown version, with a reason', () => {
    const { record } = liveRecord();
    expect(reasonOf({ ...record, schemaVersion: 3 })).toMatch(/newer server/);
    expect(reasonOf({ ...record, schemaVersion: '2' })).toMatch(/unknown schema version/);
  });

  it('rejects damaged or inconsistent records', () => {
    const { record } = liveRecord();
    const game = record.game!;
    const cases: [string, unknown][] = [
      ['not an object', 'garbage'],
      ['null', null],
      ['missing members', { ...record, members: undefined }],
      ['token off the board', { ...record, game: { ...game, players: [{ ...game.players[0]!, tokens: [{ kind: 'track', progress: 99 }, ...game.players[0]!.tokens.slice(1)] }, game.players[1]] } }],
      ['three tokens', { ...record, game: { ...game, players: [{ ...game.players[0]!, tokens: game.players[0]!.tokens.slice(1) }, game.players[1]] } }],
      ['a playing room without a game', { ...record, game: null }],
      ['the host is not a member', { ...record, hostId: 'nobody' }],
      ['two members with one colour', { ...record, members: record.members.map((m) => ({ ...m, color: 'red' })) }],
      ['dice and phase disagree', { ...record, game: { ...game, turn: { ...game.turn, phase: 'awaitingMove', dice: null } } }],
      ['a bad token hash', { ...record, members: record.members.map((m) => ({ ...m, sessionTokenHash: 'plain-token' })) }],
      ['a negative version', { ...record, game: { ...game, version: -1 } }],
    ];
    for (const [label, raw] of cases) expect(reasonOf(raw), label).not.toBe('OK');
  });

  it('never throws, even on a record that blows up when read', () => {
    const hostile = {
      get schemaVersion(): number {
        throw new Error('boom');
      },
    };
    expect(parseRoomRecord(hostile)).toMatchObject({ ok: false, reason: expect.stringMatching(/unreadable record: boom/) });
  });
});

describe('restoring rooms one at a time', () => {
  it('restores the good rooms and skips the bad ones without failing', () => {
    const good = liveRecord().record;
    const old = asV1(liveRecord(2_000_000).record);
    const rooms = new RoomService();
    const report = restoreRooms(rooms, [good, { ...good, code: 'BROKEN', hostId: 'x' }, 'garbage', { ...good, schemaVersion: 9, code: 'FUTURE' }, old]);
    expect(report.restored).toBe(2);
    expect(report.migrated).toBe(1);
    expect(report.skipped.map((s) => s.code)).toEqual(['BROKEN', null, 'FUTURE']);
    expect(rooms.snapshotOf(good.code)?.game).toEqual(good.game);
  });

  it('an import that throws affects only its own room', () => {
    const a = liveRecord().record;
    const b = { ...liveRecord(3_000_000).record, code: 'SECOND' };
    const rooms = new RoomService();
    const original = rooms.importRoom.bind(rooms);
    rooms.importRoom = (record) => {
      if (record.code === a.code) throw new Error('unexpected');
      original(record);
    };
    const report = restoreRooms(rooms, [a, b]);
    expect(report).toMatchObject({ restored: 1, skipped: [{ code: a.code, reason: expect.stringMatching(/import failed/) }] });
    expect(rooms.snapshotOf('SECOND')).not.toBeNull();
  });
});

describe('restart with a damaged database', () => {
  const env: InstanceEnv = { ...loadEnv({ NODE_ENV: 'test', CLIENT_ORIGIN: 'https://ludo.example' }), PORT: 0 };

  it('boots, serves every valid room (with Away status and a fresh clock), and leaves bad rows alone', async () => {
    // A game where Ben has gone Away, saved by the previous instance.
    let now = 5_000_000;
    const before = new RoomService({ now: () => now, rollDie: () => 3, turnTimeoutMs: 1_000, turnGraceMs: 0 });
    const host = before.create(profile('Ana', 'red'));
    const guest = value(before.join(host.room.code, profile('Ben', 'yellow')));
    value(before.setReady(host.room.code, guest.playerId, true));
    value(before.start(host.room.code, host.playerId));
    for (let i = 0; i < 3; i++) {
      value(before.roll(host.room.code, host.playerId, 1, before.snapshotOf(host.room.code)!.game!.version)); // Ana plays (a 3: turn passes)
      const d = before.turnDeadline(host.room.code)!;
      now += d.inMs;
      before.expireTurn(host.room.code, d.round, d.version); // Ben times out
    }
    const saved = JSON.parse(JSON.stringify(before.exportRoom(host.room.code))) as RoomRecord;
    expect(saved.members.find((m) => m.id === guest.playerId)?.away).toBe(true);

    const repo = new MemoryRoomRepository();
    await repo.save(saved, new Date(Date.now() + 60_000));
    repo.putRaw('BROKEN', { ...saved, code: 'BROKEN', game: null });
    repo.putRaw('NEWER', { ...saved, code: 'NEWER', schemaVersion: 7 });
    repo.putRaw('OLD', { ...asV1(liveRecord().record), code: 'OLDONE' });
    const warn = vi.spyOn(logger, 'warn');

    const instance = await startInstance(env, { repo, lease: null, persistence: 'memory' });
    expect(instance).not.toBeNull();
    try {
      expect(instance!.restoredRooms).toBe(2);
      expect(instance!.skippedRooms).toBe(2);
      expect(warn.mock.calls.filter(([msg]) => msg === 'room.restore_skipped')).toHaveLength(2);
      const room = instance!.rooms.snapshotOf(host.room.code)!;
      expect(room.game).toEqual(saved.game);
      expect(room.players.find((p) => p.id === guest.playerId)?.away).toBe(true);
      expect(room.clock).toMatchObject({ version: saved.game!.version, color: 'red' }); // fresh clock after the restart…
      expect(room.clock!.startsInMs).toBeGreaterThan(2_900); // …with the full animation grace
      expect(room.clock!.durationMs).toBe(20_000);
      expect(instance!.rooms.snapshotOf('OLDONE')?.players.every((p) => !p.away)).toBe(true); // migrated
      // Bad rows are left in the database (to expire), not deleted.
      expect(repo.size).toBe(4);
    } finally {
      warn.mockRestore();
      await instance!.shutdown({ reason: 'test', persist: false });
    }
  });
});

describe('database outage: retries and logging', () => {
  afterEach(() => vi.useRealTimers());

  /** A repository whose saves fail until `up` is set. */
  function flakyRepo() {
    const calls: { code: string; at: number }[] = [];
    const repo: RoomRepository & { up: boolean } = {
      up: false,
      loadAll: async () => [],
      save: async (record) => {
        calls.push({ code: record.code, at: Date.now() });
        if (!repo.up) throw new Error('connection refused');
      },
      delete: async () => undefined,
    };
    return { repo, calls };
  }

  it('retries each room with exponential backoff (2 s, 4 s, 8 s … capped at 60 s) and resets after success', async () => {
    vi.useFakeTimers({ now: 0 });
    const { repo, calls } = flakyRepo();
    const persistence = new RoomPersistence(repo, (code) => ({ code, updatedAt: 0 }) as unknown as RoomRecord, {
      ttlMs: 60_000,
      debounceMs: 0,
      random: () => 0.5, // no jitter
    });
    persistence.changed('ROOM1');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    // (each gap also includes the 1 ms a zero-delay debounce timer takes)
    const gaps = calls.slice(1).map((c, i) => Math.round((c.at - calls[i]!.at) / 100) * 100);
    expect(gaps.slice(0, 7)).toEqual([2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
    expect(calls.length).toBeLessThan(20); // ~15 attempts in 10 minutes, not 300

    repo.up = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(persistence.degraded).toBe(false);
    // A later failure starts again from the short delay.
    repo.up = false;
    const before = calls.length;
    persistence.changed('ROOM1');
    await vi.advanceTimersByTimeAsync(2_100);
    expect(calls.length - before).toBe(2); // the failed write + its first (2 s) retry
  });

  it('jitter spreads retries so rooms don’t hammer the database in lockstep', () => {
    const { repo } = flakyRepo();
    let r = 0;
    const persistence = new RoomPersistence(repo, () => null, { ttlMs: 60_000, random: () => (r = (r + 0.37) % 1) });
    const delays = new Set(Array.from({ length: 10 }, () => persistence.retryDelay('ANY')));
    expect(delays.size).toBeGreaterThan(5);
    for (const d of delays) {
      expect(d).toBeGreaterThanOrEqual(1_600);
      expect(d).toBeLessThanOrEqual(2_400);
    }
  });

  it('a 10-minute outage across 50 rooms logs a handful of lines, not one per failure, then one recovery line', async () => {
    vi.useFakeTimers({ now: 0 });
    const { repo, calls } = flakyRepo();
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    try {
      const persistence = new RoomPersistence(repo, (code) => ({ code, updatedAt: 0 }) as unknown as RoomRecord, {
        ttlMs: 60_000,
        debounceMs: 10,
        summaryMs: 60_000,
      });
      for (let i = 0; i < 50; i++) persistence.changed(`ROOM${i}`);
      await vi.advanceTimersByTimeAsync(10 * 60_000);

      const failures = calls.length;
      expect(failures).toBeGreaterThan(300);
      const lines = error.mock.calls.map(([msg]) => msg);
      expect(lines.filter((m) => m === 'persistence.failing')).toHaveLength(1);
      expect(lines.filter((m) => m === 'persistence.still_failing').length).toBeLessThanOrEqual(10);
      expect(lines.length).toBeLessThanOrEqual(11);
      const summary = error.mock.calls.find(([msg]) => msg === 'persistence.still_failing')![1]!;
      expect(summary).toMatchObject({ roomsAffected: 50, lastError: 'connection refused' });

      repo.up = true;
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(info.mock.calls.filter(([msg]) => msg === 'persistence.recovered')).toHaveLength(1);
      expect(info.mock.calls.find(([msg]) => msg === 'persistence.recovered')![1]).toMatchObject({ failedAttempts: failures });
      expect(persistence.degraded).toBe(false);
    } finally {
      error.mockRestore();
      info.mockRestore();
    }
  });

  it('a graceful shutdown during an outage still makes one last attempt for rooms waiting to retry', async () => {
    const { repo, calls } = flakyRepo();
    const persistence = new RoomPersistence(repo, (code) => ({ code, updatedAt: 0 }) as unknown as RoomRecord, { ttlMs: 60_000, debounceMs: 0, retryMs: 60_000 });
    const quiet = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    try {
      persistence.changed('ROOM1');
      await new Promise((r) => setTimeout(r, 20));
      expect(calls).toHaveLength(1); // failed; next retry is a minute away
      repo.up = true;
      await persistence.flush();
      expect(calls).toHaveLength(2);
      expect(persistence.degraded).toBe(false);
    } finally {
      quiet.mockRestore();
      persistence.close();
    }
  });
});
