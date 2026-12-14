import type { TurnClock } from '@ludo/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/socket.ts', () => ({ socket: { on: () => undefined } }));
const { useTurnClock } = await import('./turnClockStore.ts');

const clock = (version: number, extra: Partial<TurnClock> = {}): TurnClock => ({
  round: 1,
  version,
  color: 'red',
  startsInMs: 3_000,
  durationMs: 20_000,
  totalMs: 20_000,
  away: false,
  ...extra,
});
const apply = (round: number, version: number, c: TurnClock | null, at: number) => useTurnClock.getState().apply(round, version, c, at);

beforeEach(() => useTurnClock.getState().reset());

describe('turn clock display', () => {
  it('anchors the server’s relative times to when the message arrived (device clock is irrelevant)', () => {
    apply(1, 4, clock(4), 10_000);
    expect(useTurnClock.getState().clock).toMatchObject({ version: 4, startsAt: 13_000, endsAt: 33_000, totalMs: 20_000 });
  });

  it('a clock that is already running shows only the time left', () => {
    apply(1, 4, clock(4, { startsInMs: 0, durationMs: 7_000 }), 50_000);
    expect(useTurnClock.getState().clock).toMatchObject({ startsAt: 50_000, endsAt: 57_000, totalMs: 20_000 });
  });

  it('ignores messages about older game states (a stale clock never replaces a newer one)', () => {
    apply(1, 5, clock(5), 1_000);
    apply(1, 4, clock(4), 2_000); // a late room snapshot about version 4
    expect(useTurnClock.getState().clock?.version).toBe(5);
    apply(0, 9, clock(9), 3_000); // previous round
    expect(useTurnClock.getState().clock?.version).toBe(5);
  });

  it('a re-armed clock for the same state replaces the old one ("I’m back")', () => {
    apply(1, 5, clock(5, { away: true, startsInMs: 0, durationMs: 5_000, totalMs: 5_000 }), 1_000);
    apply(1, 5, clock(5, { startsInMs: 0, durationMs: 20_000 }), 2_000);
    expect(useTurnClock.getState().clock).toMatchObject({ away: false, endsAt: 22_000 });
  });

  it('clears when the game ends, and a new round starts fresh', () => {
    apply(1, 5, clock(5), 1_000);
    apply(1, 6, null, 2_000);
    expect(useTurnClock.getState().clock).toBeNull();
    apply(2, 0, clock(0, { round: 2 }), 3_000);
    expect(useTurnClock.getState().clock).toMatchObject({ round: 2, version: 0 });
  });
});
