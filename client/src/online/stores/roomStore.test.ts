import type { AckResult, AppError, ErrorCode, RoomSnapshot } from '@ludo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Regression tests for audit finding C3: a temporary failure while reclaiming
 * a seat used to delete the saved session token, locking the player out of
 * their own game for good. The real store and guest storage run here; only
 * the network call and socket events are replaced.
 */

// ── localStorage (the guest store persists seats there; sessionStorage is the legacy place) ──
const storage = new Map<string, string>();
const fakeStorage = (map: Map<string, string>) => ({
  getItem: (k: string) => map.get(k) ?? null,
  setItem: (k: string, v: string) => void map.set(k, v),
  removeItem: (k: string) => void map.delete(k),
});
vi.stubGlobal('localStorage', fakeStorage(storage));
vi.stubGlobal('sessionStorage', fakeStorage(new Map()));

// ── socket: just an event emitter we can fire `connect` on ────────────────────
const handlers = new Map<string, ((...args: unknown[]) => void)[]>();
const fakeSocket = {
  recovered: false,
  on(event: string, fn: (...args: unknown[]) => void) {
    handlers.set(event, [...(handlers.get(event) ?? []), fn]);
    return fakeSocket;
  },
  fire(event: string, ...args: unknown[]) {
    for (const fn of handlers.get(event) ?? []) fn(...args);
  },
};
vi.mock('../../lib/socket.ts', () => ({ socket: fakeSocket }));

// ── request(): scripted server answers ────────────────────────────────────────
type Answer = AckResult<unknown>;
const sent: { event: string; payload: Record<string, unknown> }[] = [];
let answer: (event: string) => Answer;
vi.mock('../lib/request.ts', () => ({
  OFFLINE_ERROR: { code: 'INTERNAL_ERROR', message: 'Can’t reach the game server. Check your connection and try again.' },
  request: vi.fn(async (event: string, payload: Record<string, unknown>) => {
    sent.push({ event, payload });
    return answer(event);
  }),
}));

const { useRoom, RECLAIM_BACKOFF_MS } = await import('./roomStore.ts');
const { useGuest } = await import('./guestStore.ts');

const CODE = 'ABCDEF';
const TOKEN = 'a'.repeat(64);
const PROFILE = { name: 'Ben', avatar: '🐸', preferredColor: 'yellow' } as const;
const OFFLINE: AppError = { code: 'INTERNAL_ERROR', message: 'Can’t reach the game server. Check your connection and try again.' };

const room = (status: RoomSnapshot['status'] = 'playing'): RoomSnapshot => ({
  code: CODE,
  status,
  hostId: 'ana',
  players: [
    { id: 'ana', name: 'Ana', avatar: '🦊', color: 'red', ready: true, connected: true, left: false, away: false },
    { id: 'ben', name: 'Ben', avatar: '🐸', color: 'yellow', ready: true, connected: false, left: false, away: false },
  ],
  round: 1,
  game: null,
  summary: null,
  rematchVotes: [],
  clock: null,
  endReason: null,
  forfeit: null,
});
const fail = (code: ErrorCode, message: string = code): Answer => ({ ok: false, error: { code, message } });
const reclaimed = (): Answer => ({ ok: true, data: { room: room(), playerId: 'ben', sessionToken: TOKEN } });
const peekInProgress = (): Answer => ({
  ok: true,
  data: { code: CODE, status: 'playing', hostName: 'Ana', playerCount: 2, takenColors: ['red', 'yellow'], players: [] },
});

const storedSeats = () => JSON.parse(storage.get('ludo:seats') ?? '{}') as Record<string, { sessionToken: string }>;
const joins = () => sent.filter((s) => s.event === 'room:join');
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  storage.clear();
  sent.length = 0;
  useRoom.getState().reset();
  useGuest.getState().saveProfile(PROFILE);
  useGuest.getState().saveSeat(CODE, { playerId: 'ben', sessionToken: TOKEN });
  answer = () => fail('INTERNAL_ERROR', OFFLINE.message);
});
afterEach(() => {
  useRoom.getState().reset();
  vi.useRealTimers();
});

describe('reloading during a brief outage (audit scenario C3)', () => {
  it('keeps the seat token when the reclaim times out, and does not fall through to "game already started"', async () => {
    answer = () => fail('INTERNAL_ERROR', OFFLINE.message); // the request helper's timeout result
    await useRoom.getState().open(CODE);

    expect(useRoom.getState().phase).toBe('unavailable');
    expect(useRoom.getState().error?.code).toBe('INTERNAL_ERROR'); // "Can't connect" + Try again
    expect(useGuest.getState().seats[CODE]?.sessionToken).toBe(TOKEN);
    expect(storedSeats()[CODE]?.sessionToken).toBe(TOKEN); // survives another refresh too
    expect(sent.map((s) => s.event)).toEqual(['room:join']); // no peek → no "already started" screen
  });

  it('reclaims the same seat as soon as connectivity returns', async () => {
    await useRoom.getState().open(CODE);
    answer = () => reclaimed(); // server is back
    fakeSocket.fire('connect');
    await flush();

    expect(useRoom.getState().phase).toBe('inRoom');
    expect(useRoom.getState().playerId).toBe('ben');
    expect(joins().at(-1)?.payload.sessionToken).toBe(TOKEN);
  });

  it('keeps retrying with backoff even without a reconnect event', async () => {
    await useRoom.getState().open(CODE);
    expect(joins()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(RECLAIM_BACKOFF_MS[0]);
    expect(joins()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(RECLAIM_BACKOFF_MS[1] - 1);
    expect(joins()).toHaveLength(2); // the wait grows
    await vi.advanceTimersByTimeAsync(1);
    expect(joins()).toHaveLength(3);

    answer = () => reclaimed();
    await vi.advanceTimersByTimeAsync(RECLAIM_BACKOFF_MS[2]);
    expect(useRoom.getState().phase).toBe('inRoom');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(joins()).toHaveLength(4); // stops once back in
  });

  it.each(['INTERNAL_ERROR', 'RATE_LIMITED', 'SERVER_BUSY'] as const)('a temporary %s never deletes the seat', async (code) => {
    answer = () => fail(code);
    await useRoom.getState().open(CODE);
    expect(storedSeats()[CODE]?.sessionToken).toBe(TOKEN);
    expect(useRoom.getState().phase).toBe('unavailable');
  });

  it.each(['ROOM_NOT_FOUND', 'ROOM_IN_PROGRESS', 'ROOM_FULL', 'NOT_IN_ROOM'] as const)(
    'a definitive %s from the server does invalidate the seat',
    async (code) => {
      answer = (event) => (event === 'room:join' ? fail(code) : peekInProgress());
      await useRoom.getState().open(CODE);
      expect(useGuest.getState().seats[CODE]).toBeUndefined();
      expect(storedSeats()[CODE]).toBeUndefined();
      expect(sent.map((s) => s.event)).toEqual(['room:join', 'room:peek']);
    },
  );

  it('stops retrying when the tab moves to another room', async () => {
    await useRoom.getState().open(CODE);
    useRoom.getState().reset();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(joins()).toHaveLength(1);
  });

  it('a normal refresh reclaims the seat', async () => {
    answer = () => reclaimed();
    await useRoom.getState().open(CODE);
    expect(useRoom.getState().phase).toBe('inRoom');
    expect(joins()[0]?.payload.sessionToken).toBe(TOKEN);
  });
});

describe('resync while in a room', () => {
  async function inRoom() {
    answer = () => reclaimed();
    await useRoom.getState().open(CODE);
    sent.length = 0;
  }

  it('a temporary failure keeps the player at the table and retries until it succeeds', async () => {
    await inRoom();
    answer = () => fail('INTERNAL_ERROR', OFFLINE.message);
    await useRoom.getState().resync();
    expect(useRoom.getState().phase).toBe('inRoom');
    expect(storedSeats()[CODE]?.sessionToken).toBe(TOKEN);

    answer = () => reclaimed();
    await vi.advanceTimersByTimeAsync(RECLAIM_BACKOFF_MS[0]);
    expect(joins()).toHaveLength(2);
    expect(useRoom.getState().phase).toBe('inRoom');
  });

  it('a real reconnect (not a recovered session) reclaims the seat', async () => {
    await inRoom();
    fakeSocket.recovered = false;
    fakeSocket.fire('connect');
    await flush();
    expect(joins()).toHaveLength(1);
    expect(joins()[0]?.payload.sessionToken).toBe(TOKEN);
  });

  it('a definitive answer ends the seat', async () => {
    await inRoom();
    answer = () => fail('ROOM_IN_PROGRESS');
    await useRoom.getState().resync();
    expect(useRoom.getState().phase).toBe('left');
    expect(storedSeats()[CODE]).toBeUndefined();
  });

  it('runs one reclaim at a time', async () => {
    await inRoom();
    await Promise.all([useRoom.getState().resync(), useRoom.getState().resync(), useRoom.getState().resync()]);
    expect(joins()).toHaveLength(1);
  });

  it('NOT_IN_ROOM on a lobby action reclaims the seat instead of ejecting the player', async () => {
    answer = () => ({ ok: true, data: { room: room('lobby'), playerId: 'ben', sessionToken: TOKEN } });
    await useRoom.getState().open(CODE);
    sent.length = 0;
    answer = (event) => (event === 'room:setReady' ? fail('NOT_IN_ROOM') : { ok: true, data: { room: room('lobby'), playerId: 'ben', sessionToken: TOKEN } });
    await useRoom.getState().setReady(true);
    await flush();
    expect(sent.map((s) => s.event)).toEqual(['room:setReady', 'room:join']);
    expect(useRoom.getState().phase).toBe('inRoom');
    expect(storedSeats()[CODE]?.sessionToken).toBe(TOKEN);
  });
});
