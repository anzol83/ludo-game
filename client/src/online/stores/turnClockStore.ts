import type { PlayerColor, TurnClock } from '@ludo/shared';
import { create } from 'zustand';
import { socket } from '../../lib/socket.ts';

/**
 * The server's turn countdown, translated into this browser's clock.
 *
 * The server sends times *relative to when it sent them* (starts in N ms, runs
 * for M ms), so this device's clock setting doesn't matter: we anchor them to
 * the moment the message arrived. The server alone decides when a turn runs
 * out; this is only for display.
 */
export interface ShownClock {
  readonly round: number;
  readonly version: number;
  readonly color: PlayerColor;
  /** performance.now() times. */
  readonly startsAt: number;
  readonly endsAt: number;
  readonly totalMs: number;
  readonly away: boolean;
}

interface TurnClockStore {
  clock: ShownClock | null;
  /** Applies a clock from any server message; older game states never replace newer ones. */
  apply: (round: number, version: number, clock: TurnClock | null, receivedAt?: number) => void;
  reset: () => void;
}

/** (round, version) of the newest game state we've heard about, clock or not. */
let latest: { round: number; version: number } | null = null;

export const useTurnClock = create<TurnClockStore>()((set) => ({
  clock: null,

  apply: (round, version, clock, receivedAt = performance.now()) => {
    if (latest && (round < latest.round || (round === latest.round && version < latest.version))) return; // stale message
    latest = { round, version };
    if (!clock) {
      set({ clock: null });
      return;
    }
    const startsAt = receivedAt + clock.startsInMs;
    set({
      clock: {
        round: clock.round,
        version: clock.version,
        color: clock.color,
        startsAt,
        endsAt: startsAt + clock.durationMs,
        totalMs: clock.totalMs,
        away: clock.away,
      },
    });
  },

  reset: () => {
    latest = null;
    set({ clock: null });
  },
}));

// A room snapshot and a game update can both carry the clock; whichever is newest wins.
socket.on('game:updated', (update) => useTurnClock.getState().apply(update.round, update.game.version, update.clock));
socket.on('room:updated', (room) => {
  if (room.game) useTurnClock.getState().apply(room.round, room.game.version, room.clock);
  else useTurnClock.getState().apply(room.round, 0, null);
});
