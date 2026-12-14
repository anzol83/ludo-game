import {
  coordOf,
  positionFromProgress,
  progressOf,
  type PlayerColor,
  type TokenPosition,
} from '@ludo/shared';
import { toPoint, type Point } from './geometry.ts';
import { STEP_MS, YARD_EXIT_MS } from './timing.ts';

/**
 * The squares a token visibly passes through, from `from` to `to` inclusive.
 * Uses the engine's own progress → position → coordinate mapping, so the
 * animation can never disagree with the rules (wraps, lane turn, home).
 */
export function movePath(
  color: PlayerColor,
  token: number,
  from: TokenPosition,
  to: TokenPosition,
): Point[] {
  const start = progressOf(from);
  const end = progressOf(to);
  if (start === null || end === null) {
    return [toPoint(coordOf(color, token, from)), toPoint(coordOf(color, token, to))];
  }
  const points: Point[] = [];
  for (let p = start; p <= end; p++) {
    points.push(toPoint(coordOf(color, token, positionFromProgress(p))));
  }
  return points;
}

export function moveDurationMs(from: TokenPosition, pathLength: number): number {
  return from.kind === 'yard' ? YARD_EXIT_MS : Math.max(1, pathLength - 1) * STEP_MS;
}
