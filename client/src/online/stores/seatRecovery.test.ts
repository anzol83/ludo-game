import type { AckResult, RoomPreview, RoomSnapshot } from '@ludo/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Reopening the game: seat tokens live in localStorage (per room), so a new
 * tab — or the invite link opened again after closing the tab — reclaims the
 * same seat. Each "tab" here is a fresh import of the stores sharing one
 * localStorage, exactly like separate tabs of one browser.
 */

const local = new Map<string, string>();
const session = new Map<string, string>();
const fake = (map: Map<string, string>) => ({
  getItem: (k: string) => map.get(k) ?? null,
  setItem: (k: string, v: string) => void map.set(k, v),
  removeItem: (k: string) => void map.delete(k),
});
vi.stubGlobal('localStorage', fake(local));
vi.stubGlobal('sessionStorage', fake(session));

vi.mock('../../lib/socket.ts', () => ({ socket: { on: () => undefined, recovered: false } }));

const sent: { event: string; payload: Record<string, unknown> }[] = [];
let server: (event: string, payload: Record<string, unknown>) => Promise<AckResult<unknown>> | AckResult<unknown>;
vi.mock('../lib/request.ts', () => ({
  OFFLINE_ERROR: { code: 'INTERNAL_ERROR', message: 'offline' },
  request: vi.fn(async (event: string, payload: Record<string, unknown>) => {
    sent.push({ event, payload });
    return server(event, payload);
  }),
}));

const CODE = 'ABCDEF';
const TOKEN_A = 'a'.repeat(64);
const TOKEN_B = 'b'.repeat(64);
const PROFILE = { name: 'Ben', avatar: '🐸', preferredColor: 'yellow' } as const;

const snapshot = (status: RoomSnapshot['status']): RoomSnapshot => ({
  code: CODE,
  status,
  hostId: 'ana',
  players: [
    { id: 'ana', name: 'Ana', avatar: '🦊', color: 'red', ready: true, connected: true, left: false, away: false },
    { id: 'ben', name: 'Ben', avatar: '🐸', color: 'yellow', ready: true, connected: true, left: false, away: false },
  ],
  round: status === 'lobby' ? 0 : 1,
  game: null,
  summary: null,
  rematchVotes: [],
  clock: null,
  endReason: null,
  forfeit: null,
});
const preview = (status: RoomSnapshot['status']): RoomPreview => ({
  code: CODE,
  status,
  hostName: 'Ana',
  playerCount: 2,
  takenColors: ['red', 'yellow'],
  players: [],
});
const joined = (playerId: string, sessionToken: string, status: RoomSnapshot['status'] = 'playing'): AckResult<unknown> => ({
  ok: true,
  data: { room: snapshot(status), playerId, sessionToken },
});
const refuse = (code: string): AckResult<unknown> => ({ ok: false, error: { code: code as never, message: code } });

/** Opens a new "tab": fresh store modules over the same browser storage. */
async function newTab() {
  vi.resetModules();
  const { useRoom } = await import('./roomStore.ts');
  const { useGuest } = await import('./guestStore.ts');
  return { useRoom, useGuest };
}
/** The join form is showing for CODE (what open() leaves behind for a visitor without a seat). */
function onJoinForm(tab: Awaited<ReturnType<typeof newTab>>) {
  tab.useRoom.setState({ code: CODE, phase: 'joinable', preview: preview('lobby') });
  return tab;
}
const stored = () => JSON.parse(local.get('ludo:seats') ?? '{}') as Record<string, { sessionToken: string; savedAt: number }>;

beforeEach(() => {
  local.clear();
  session.clear();
  sent.length = 0;
  local.set('ludo:guest', JSON.stringify(PROFILE));
});

describe('reopening the invite link', () => {
  it('a new tab reclaims the seat the closed tab had (same player, same token, no new seat)', async () => {
    // Tab 1 joins the game…
    const first = onJoinForm(await newTab());
    server = () => joined('ben', TOKEN_A, 'lobby');
    expect(await first.useRoom.getState().join(CODE, PROFILE)).toBe(true);
    expect(stored()[CODE]?.sessionToken).toBe(TOKEN_A);

    // …the tab is closed; later the invite link is opened again in a new tab, mid-game.
    sent.length = 0;
    const second = await newTab();
    server = (event, payload) => (event === 'room:join' && payload.sessionToken === TOKEN_A ? joined('ben', TOKEN_A) : refuse('ROOM_IN_PROGRESS'));
    await second.useRoom.getState().open(CODE);
    expect(second.useRoom.getState()).toMatchObject({ phase: 'inRoom', playerId: 'ben' });
    expect(sent).toEqual([{ event: 'room:join', payload: { code: CODE, profile: PROFILE, sessionToken: TOKEN_A } }]);
  });

  it('picks up a seat saved per-tab by the previous version (sessionStorage) once', async () => {
    local.delete('ludo:guest');
    session.set('ludo:guest', JSON.stringify(PROFILE));
    session.set('ludo:seats', JSON.stringify({ [CODE]: { playerId: 'ben', sessionToken: TOKEN_A } }));
    const tab = await newTab();
    server = () => joined('ben', TOKEN_A);
    await tab.useRoom.getState().open(CODE);
    expect(tab.useRoom.getState().phase).toBe('inRoom');
    expect(sent[0]?.payload.sessionToken).toBe(TOKEN_A);
  });
});

describe('expired, invalid and revoked tokens', () => {
  it('an expired saved seat is dropped without being sent', async () => {
    const { SEAT_TTL_MS } = await import('./guestStore.ts');
    local.set('ludo:seats', JSON.stringify({ [CODE]: { playerId: 'ben', sessionToken: TOKEN_A, savedAt: Date.now() - SEAT_TTL_MS - 1 } }));
    const tab = await newTab();
    server = () => ({ ok: true, data: preview('lobby') });
    await tab.useRoom.getState().open(CODE);
    expect(sent.map((s) => s.event)).toEqual(['room:peek']);
    expect(tab.useRoom.getState().phase).toBe('joinable');
  });

  it('a tampered or malformed saved seat is ignored', async () => {
    local.set('ludo:seats', JSON.stringify({ [CODE]: { playerId: 'ben', sessionToken: 'not-a-token' } }));
    const tab = await newTab();
    server = () => ({ ok: true, data: preview('lobby') });
    await tab.useRoom.getState().open(CODE);
    expect(sent.map((s) => s.event)).toEqual(['room:peek']);
  });

  it('a revoked seat (closed when the player left mid-game) is removed and explained', async () => {
    local.set('ludo:seats', JSON.stringify({ [CODE]: { playerId: 'ben', sessionToken: TOKEN_A, savedAt: Date.now() } }));
    const tab = await newTab();
    server = (event) => (event === 'room:join' ? refuse('ROOM_IN_PROGRESS') : { ok: true, data: preview('playing') });
    await tab.useRoom.getState().open(CODE);
    expect(tab.useRoom.getState()).toMatchObject({ phase: 'unavailable', seatClosed: true, error: { code: 'ROOM_IN_PROGRESS' } });
    expect(stored()[CODE]).toBeUndefined();
  });

  it('a seat in a room that has expired is removed', async () => {
    local.set('ludo:seats', JSON.stringify({ [CODE]: { playerId: 'ben', sessionToken: TOKEN_A, savedAt: Date.now() } }));
    const tab = await newTab();
    server = () => refuse('ROOM_NOT_FOUND');
    await tab.useRoom.getState().open(CODE);
    expect(tab.useRoom.getState()).toMatchObject({ phase: 'unavailable', error: { code: 'ROOM_NOT_FOUND' } });
    expect(stored()[CODE]).toBeUndefined();
  });

  it('a network failure still never removes it (the 2A protection holds with localStorage)', async () => {
    local.set('ludo:seats', JSON.stringify({ [CODE]: { playerId: 'ben', sessionToken: TOKEN_A, savedAt: Date.now() } }));
    const tab = await newTab();
    server = () => refuse('INTERNAL_ERROR');
    await tab.useRoom.getState().open(CODE);
    expect(stored()[CODE]?.sessionToken).toBe(TOKEN_A);
    tab.useRoom.getState().reset();
  });
});

describe('several tabs', () => {
  it('a tab still showing the join form reclaims the seat another tab took, instead of taking a second one', async () => {
    const tabA = onJoinForm(await newTab());
    const tabB = onJoinForm(await newTab()); // opened before A joined: its memory has no seat
    expect(tabB.useGuest.getState().seats[CODE]).toBeUndefined();

    server = () => joined('ben', TOKEN_A, 'lobby');
    await tabA.useRoom.getState().join(CODE, PROFILE);
    sent.length = 0;

    server = (_event, payload) => (payload.sessionToken === TOKEN_A ? joined('ben', TOKEN_A, 'lobby') : joined('ben-2', TOKEN_B, 'lobby'));
    expect(await tabB.useRoom.getState().join(CODE, PROFILE)).toBe(true);
    expect(sent[0]?.payload.sessionToken).toBe(TOKEN_A);
    expect(tabB.useRoom.getState().playerId).toBe('ben');
  });

  it('two tabs joining at the same moment are serialised: one seat, shared by both', async () => {
    // A minimal Web Locks API: one holder per name at a time.
    const queues = new Map<string, Promise<unknown>>();
    vi.stubGlobal('navigator', {
      locks: {
        request: (name: string, fn: () => Promise<unknown>) => {
          const run = (queues.get(name) ?? Promise.resolve()).then(fn);
          queues.set(name, run.catch(() => undefined));
          return run;
        },
      },
    });
    const tabA = onJoinForm(await newTab());
    const tabB = onJoinForm(await newTab());
    let seats = 0;
    server = async (_event, payload) => {
      await new Promise((r) => setTimeout(r, 20)); // the server takes a moment
      if (payload.sessionToken === TOKEN_A) return joined('ben', TOKEN_A, 'lobby');
      seats++;
      return joined('ben', TOKEN_A, 'lobby');
    };
    const [a, b] = await Promise.all([tabA.useRoom.getState().join(CODE, PROFILE), tabB.useRoom.getState().join(CODE, PROFILE)]);
    expect([a, b]).toEqual([true, true]);
    expect(seats).toBe(1); // only the first took a seat; the second reclaimed it
    expect(sent.filter((s) => s.payload.sessionToken === undefined)).toHaveLength(1);
    vi.stubGlobal('navigator', undefined);
  });

  it('a seat given up in one tab disappears from the others', async () => {
    local.set('ludo:seats', JSON.stringify({ [CODE]: { playerId: 'ben', sessionToken: TOKEN_A, savedAt: Date.now() } }));
    const tabA = await newTab();
    const tabB = await newTab();
    expect(tabB.useGuest.getState().seats[CODE]).toBeDefined();
    tabA.useGuest.getState().forgetSeat(CODE);
    tabB.useGuest.getState().refresh(); // what the 'storage' event triggers in a browser
    expect(tabB.useGuest.getState().seats[CODE]).toBeUndefined();
  });
});
