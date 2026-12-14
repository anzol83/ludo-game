import {
  HOME_LANE_COORDS,
  HOME_PROGRESS,
  PLAYER_COLORS,
  TRACK_COORDS,
  createGame,
  positionFromProgress,
  type GameState,
  type TokenPosition,
} from '@ludo/shared';
import { describe, expect, it } from 'vitest';
import { rotatePoint, toPoint, type Point } from './geometry.ts';
import { placeTokens } from './layout.ts';
import { moveDurationMs, movePath } from './paths.ts';
import { STEP_MS, YARD_EXIT_MS } from './timing.ts';

const yard: TokenPosition = { kind: 'yard' };
const chebyshev = (a: Point, b: Point) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

describe('rotatePoint', () => {
  it('matches the engine geometry (red start → green start)', () => {
    expect(rotatePoint(toPoint(TRACK_COORDS[0]!), 1)).toEqual(toPoint(TRACK_COORDS[13]!));
  });
});

describe('movePath', () => {
  it.each(PLAYER_COLORS)('%s: walking start → home never skips a square', (color) => {
    const path = movePath(color, 0, positionFromProgress(0), positionFromProgress(HOME_PROGRESS));
    expect(path).toHaveLength(HOME_PROGRESS + 1);
    path.slice(1).forEach((point, i) => expect(chebyshev(path[i]!, point)).toBe(1));
  });

  it('turns into the correct home lane', () => {
    const path = movePath('blue', 0, positionFromProgress(48), positionFromProgress(52));
    expect(path).toHaveLength(5);
    expect(path.at(-1)).toEqual(toPoint(HOME_LANE_COORDS.blue[1]!));
  });

  it('wraps across square 51 → 0', () => {
    const path = movePath('green', 0, positionFromProgress(37), positionFromProgress(41));
    expect(path).toEqual([50, 51, 0, 1, 2].map((i) => toPoint(TRACK_COORDS[i]!)));
  });

  it('jumps straight from the yard to the start square', () => {
    const path = movePath('yellow', 2, yard, positionFromProgress(0));
    expect(path).toHaveLength(2);
    expect(path[1]).toEqual(toPoint(TRACK_COORDS[26]!));
  });

  it('times moves by squares travelled', () => {
    expect(moveDurationMs(yard, 2)).toBe(YARD_EXIT_MS);
    expect(moveDurationMs(positionFromProgress(3), 5)).toBe(4 * STEP_MS);
  });
});

describe('placeTokens', () => {
  const withTokens = (red: TokenPosition[], green: TokenPosition[] = []): GameState => {
    const game = createGame({ playerCount: 2, colors: ['red', 'green'] });
    return {
      ...game,
      players: game.players.map((p) => ({
        ...p,
        tokens: p.tokens.map((t, i) => (p.color === 'red' ? red[i] : green[i]) ?? t),
      })),
    };
  };

  it('gives all 16 yard tokens their own slot at full size', () => {
    const placements = placeTokens(createGame());
    expect(placements).toHaveLength(16);
    expect(new Set(placements.map((p) => `${p.point.x},${p.point.y}`)).size).toBe(16);
    expect(placements.every((p) => p.scale === 1)).toBe(true);
  });

  it('fans out and shrinks stacked tokens', () => {
    const t = positionFromProgress(5);
    const placements = placeTokens(withTokens([t, t, t])).filter((p) => p.color === 'red' && p.token < 3);
    expect(new Set(placements.map((p) => `${p.point.x},${p.point.y}`)).size).toBe(3);
    expect(placements.every((p) => p.scale < 1)).toBe(true);
  });

  it('separates different colours sharing a safe square', () => {
    // Square 13 is green's start (safe); red reaches it at progress 13.
    const placements = placeTokens(withTokens([positionFromProgress(13)], [positionFromProgress(0)]));
    const red = placements.find((p) => p.color === 'red' && p.token === 0)!;
    const green = placements.find((p) => p.color === 'green' && p.token === 0)!;
    expect(red.point).not.toEqual(green.point);
  });

  it('fans out finished tokens at home', () => {
    const home: TokenPosition = { kind: 'home' };
    const placements = placeTokens(withTokens([home, home, home, home])).filter((p) => p.color === 'red');
    expect(new Set(placements.map((p) => `${p.point.x},${p.point.y}`)).size).toBe(4);
  });
});
