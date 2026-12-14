import type { PlayerColor } from '../types.ts';
import type { GameEvent } from './types.ts';

/** Per-player numbers for the end-of-game summary. Derived purely from engine events. */
export interface PlayerStats {
  readonly rolls: number;
  readonly sixes: number;
  /** Opponent tokens this player sent home. */
  readonly captures: number;
  /** Times this player's tokens were sent home. */
  readonly captured: number;
  readonly tokensHome: number;
  readonly turnsSkipped: number;
}

export type GameStats = Readonly<Partial<Record<PlayerColor, PlayerStats>>>;

const EMPTY: PlayerStats = { rolls: 0, sixes: 0, captures: 0, captured: 0, tokensHome: 0, turnsSkipped: 0 };

export function emptyStats(colors: readonly PlayerColor[]): GameStats {
  return Object.fromEntries(colors.map((color) => [color, EMPTY]));
}

/** Folds a batch of events into the stats. Pure: returns a new object. */
export function applyEventsToStats(stats: GameStats, events: readonly GameEvent[]): GameStats {
  const next: Partial<Record<PlayerColor, PlayerStats>> = { ...stats };
  const bump = (color: PlayerColor, key: keyof PlayerStats) => {
    const current = next[color] ?? EMPTY;
    next[color] = { ...current, [key]: current[key] + 1 };
  };
  for (const event of events) {
    switch (event.type) {
      case 'diceRolled':
        bump(event.color, 'rolls');
        if (event.value === 6) bump(event.color, 'sixes');
        break;
      case 'tokenCaptured':
        bump(event.by.color, 'captures');
        bump(event.captured.color, 'captured');
        break;
      case 'tokenReachedHome':
        bump(event.color, 'tokensHome');
        break;
      case 'turnSkipped':
        bump(event.color, 'turnsSkipped');
        break;
      default:
        break;
    }
  }
  return next;
}
