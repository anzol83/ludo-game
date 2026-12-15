import { PLAYER_COLORS, seatIndex, type PlayerColor } from '@ludo/shared';
import { rotatePoint, type Point } from './geometry.ts';

/**
 * Player-relative view. The engine's board is fixed (red's yard top-left, then
 * green, yellow, blue clockwise). Each online player sees it turned by whole
 * quarter turns so their own yard is at the bottom-left.
 *
 * Only presentation changes: every drawn point goes through `viewPoint`, so
 * token positions, paths, captures and tap targets all use the same transform.
 * A rotation (never a mirror) keeps movement clockwise on screen.
 */
export type QuarterTurns = 0 | 1 | 2 | 3;

/** Board corners in clockwise order; seat `s` owns corner `s` when unrotated. */
type Corner = 'topLeft' | 'topRight' | 'bottomRight' | 'bottomLeft';
const CORNERS: readonly Corner[] = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'];

/** Quarter turns (clockwise) that bring `color`'s yard to the bottom-left. Null viewer → unrotated. */
export function viewTurnsFor(color: PlayerColor | null): QuarterTurns {
  if (color === null) return 0;
  return ((3 - seatIndex(color) + 4) % 4) as QuarterTurns;
}

/** A board point (SVG units) as it appears in the rotated view. */
export function viewPoint(point: Point, turns: QuarterTurns): Point {
  return turns === 0 ? point : rotatePoint(point, turns);
}

/** Which screen corner a colour's yard occupies in the rotated view. */
export function cornerOf(color: PlayerColor, turns: QuarterTurns): Corner {
  return CORNERS[(seatIndex(color) + turns) % 4]!;
}

/** The colour shown in each screen corner, for placing player cards next to their yards. */
export function seatLayout(turns: QuarterTurns): {
  top: readonly [PlayerColor, PlayerColor];
  bottom: readonly [PlayerColor, PlayerColor];
} {
  const at = (corner: Corner) => PLAYER_COLORS.find((color) => cornerOf(color, turns) === corner)!;
  return { top: [at('topLeft'), at('topRight')], bottom: [at('bottomLeft'), at('bottomRight')] };
}
