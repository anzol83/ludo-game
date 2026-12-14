import type { BoardCoord } from '@ludo/shared';

/** A point in SVG user units. The board's viewBox is 0 0 15 15 — one unit per cell. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

export const BOARD_UNITS = 15;
const MID = BOARD_UNITS / 2;

/** Engine coordinates are cell centres (integers); SVG cell `c` spans [c, c+1]. */
export function toPoint({ row, col }: BoardCoord): Point {
  return { x: col + 0.5, y: row + 0.5 };
}

/** Rotates an SVG point 90° clockwise about the board centre — mirrors the engine's rotateClockwise. */
export function rotatePoint({ x, y }: Point, quarterTurns: number): Point {
  let px = x;
  let py = y;
  const turns = ((quarterTurns % 4) + 4) % 4;
  for (let i = 0; i < turns; i++) [px, py] = [BOARD_UNITS - py, px];
  return { x: px, y: py };
}

export function pointsAttr(points: readonly Point[]): string {
  return points.map((p) => `${p.x},${p.y}`).join(' ');
}

export const BOARD_MID = MID;
