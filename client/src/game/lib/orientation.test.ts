import {
  PLAYER_COLORS,
  TRACK_COORDS,
  YARD_SLOT_COORDS,
  coordOf,
  createGame,
  positionFromProgress,
  type GameState,
  type PlayerColor,
} from '@ludo/shared';
import { describe, expect, it } from 'vitest';
import { BOARD_MID, toPoint, type Point } from './geometry.ts';
import { placeTokens } from './layout.ts';
import { cornerOf, seatLayout, viewPoint, viewTurnsFor } from './orientation.ts';
import { movePath } from './paths.ts';

const inBottomLeft = (p: Point) => p.x < BOARD_MID && p.y > BOARD_MID;
const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** Signed area of a closed polygon in screen coordinates (y down): > 0 means clockwise on screen. */
function signedArea(points: readonly Point[]): number {
  let sum = 0;
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length]!;
    sum += p.x * q.y - q.x * p.y;
  });
  return sum / 2;
}

describe.each(PLAYER_COLORS)('viewed by %s', (viewer) => {
  const turns = viewTurnsFor(viewer);

  it('shows the viewer’s own yard at the bottom-left', () => {
    expect(cornerOf(viewer, turns)).toBe('bottomLeft');
    for (const slot of YARD_SLOT_COORDS[viewer]) expect(inBottomLeft(viewPoint(toPoint(slot), turns))).toBe(true);
  });

  it('puts the viewer’s card bottom-left and every seat beside its own yard', () => {
    const { top, bottom } = seatLayout(turns);
    expect(bottom[0]).toBe(viewer);
    expect(new Set([...top, ...bottom]).size).toBe(4);
    expect(cornerOf(top[0], turns)).toBe('topLeft');
    expect(cornerOf(top[1], turns)).toBe('topRight');
    expect(cornerOf(bottom[1], turns)).toBe('bottomRight');
  });

  it('keeps the track running clockwise on screen (a rotation, never a mirror)', () => {
    const track = TRACK_COORDS.map((c) => viewPoint(toPoint(c), turns));
    expect(signedArea(track)).toBeGreaterThan(0);
    expect(signedArea(track)).toBeCloseTo(signedArea(TRACK_COORDS.map(toPoint)));
  });

  it.each(PLAYER_COLORS)('animates a full %s journey one square at a time, ending in the centre', (color) => {
    const path = movePath(color, 0, positionFromProgress(0), positionFromProgress(56)).map((p) => viewPoint(p, turns));
    expect(path).toHaveLength(57);
    for (let i = 1; i < path.length - 1; i++) expect(dist(path[i - 1]!, path[i]!)).toBeLessThanOrEqual(Math.SQRT2 + 1e-9);
    expect(dist(path.at(-1)!, { x: BOARD_MID, y: BOARD_MID })).toBeLessThan(1.6);
  });

  it('draws every token exactly where the engine says it is, rotated', () => {
    const base = createGame();
    const game: GameState = {
      ...base,
      players: base.players.map((p, i) => ({
        ...p,
        tokens: [positionFromProgress(i * 3 + 1), p.tokens[1]!, p.tokens[2]!, p.tokens[3]!],
      })),
    };
    const placed = placeTokens(game, turns);
    for (const player of game.players) {
      player.tokens.forEach((position, token) => {
        const expected = viewPoint(toPoint(coordOf(player.color, token, position)), turns);
        const got = placed.find((p) => p.color === player.color && p.token === token)!;
        expect(dist(got.point, expected)).toBeLessThan(1e-9); // these test tokens never share a cell
      });
    }
  });

  it('fans out stacked tokens the same way on every screen', () => {
    const base = createGame();
    const red: PlayerColor = 'red';
    const game: GameState = {
      ...base,
      players: base.players.map((p) => (p.color === red ? { ...p, tokens: [positionFromProgress(5), positionFromProgress(5), p.tokens[2]!, p.tokens[3]!] } : p)),
    };
    const [a, b] = placeTokens(game, turns).filter((p) => p.color === red && p.token < 2);
    expect(b!.point.x - a!.point.x).toBeCloseTo(0.36); // screen-aligned offsets, not rotated with the board
  });
});

describe('pass-and-play and spectators', () => {
  it('leaves the board unrotated without a seat of one’s own', () => {
    expect(viewTurnsFor(null)).toBe(0);
    expect(seatLayout(0)).toEqual({ top: ['red', 'green'], bottom: ['blue', 'yellow'] });
  });
});
