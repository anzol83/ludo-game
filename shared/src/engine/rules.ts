/**
 * Logical board model. Every rule-relevant number is defined here once and
 * everything else is derived from it.
 *
 * ── The shared track ───────────────────────────────────────────────────────
 * 52 squares indexed 0..51 in clockwise order. Index 0 is red's start square.
 * The track divides into four identical quarters of 13 squares, one per seat,
 * so each colour's start square is `seat × 13`:
 *
 *     red 0 · green 13 · yellow 26 · blue 39
 *
 * ── Progress (per token, relative to its own colour) ───────────────────────
 *     0            the colour's start square (where a token enters from the yard)
 *     1..50        further along the shared track; 50 is the last track square,
 *                  one square *before* the start square (start + 51 is never
 *                  visited by the owner — it turns off into its lane instead)
 *     51..55       the five private home-lane squares (lane step 1..5)
 *     56           home (finished)
 *
 *   absolute track index = (startIndex(color) + progress) mod 52
 *
 * ── Safe squares ───────────────────────────────────────────────────────────
 * Each quarter has two safe squares: the start square (offset 0) and the star
 * square (offset 8). Tokens of different colours can share a safe square and
 * nothing can be captured there. Home-lane squares are private, so captures
 * can never happen there either.
 */
import { PLAYER_COLORS } from '../constants.ts';
import type { PlayerColor } from '../types.ts';
import type { TokenPosition } from './types.ts';

export const TRACK_LENGTH = 52;
export const SEAT_COUNT = PLAYER_COLORS.length;
export const QUARTER_LENGTH = TRACK_LENGTH / SEAT_COUNT; // 13
export const HOME_LANE_LENGTH = 5;

/** Offsets within a quarter (relative to that quarter's start square). */
export const START_OFFSET = 0;
export const STAR_OFFSET = 8;
export const SAFE_OFFSETS = [START_OFFSET, STAR_OFFSET] as const;

/** Progress milestones, all derived from the lengths above. */
export const START_PROGRESS = 0;
export const LAST_TRACK_PROGRESS = TRACK_LENGTH - 2; // 50
export const FIRST_LANE_PROGRESS = LAST_TRACK_PROGRESS + 1; // 51
export const HOME_PROGRESS = LAST_TRACK_PROGRESS + HOME_LANE_LENGTH + 1; // 56

export const ROLL_TO_LEAVE_YARD = 6;
export const BONUS_ROLL_VALUE = 6;
export const MAX_CONSECUTIVE_SIXES = 3;

export function seatIndex(color: PlayerColor): number {
  return PLAYER_COLORS.indexOf(color);
}

/** Absolute track index of a colour's start square. */
export function startIndex(color: PlayerColor): number {
  return seatIndex(color) * QUARTER_LENGTH;
}

export const START_INDEX: Readonly<Record<PlayerColor, number>> = Object.fromEntries(
  PLAYER_COLORS.map((color) => [color, startIndex(color)]),
) as Record<PlayerColor, number>;

/** Absolute index of the last shared-track square before a colour turns into its lane. */
export function homeEntryIndex(color: PlayerColor): number {
  return toTrackIndex(color, LAST_TRACK_PROGRESS);
}

/** All safe absolute track indices: start and star square of every quarter. */
export const SAFE_TRACK_INDICES: ReadonlySet<number> = new Set(
  PLAYER_COLORS.flatMap((color) => SAFE_OFFSETS.map((offset) => startIndex(color) + offset)),
);

export function isSafeTrackIndex(index: number): boolean {
  return SAFE_TRACK_INDICES.has(index);
}

/** Converts a colour-relative track progress (0..50) to an absolute track index. */
export function toTrackIndex(color: PlayerColor, progress: number): number {
  if (!Number.isInteger(progress) || progress < START_PROGRESS || progress > LAST_TRACK_PROGRESS) {
    throw new RangeError(`Track progress out of range: ${progress}`);
  }
  return (startIndex(color) + progress) % TRACK_LENGTH;
}

/** Progress of a token, or null while it is in the yard. */
export function progressOf(position: TokenPosition): number | null {
  switch (position.kind) {
    case 'yard':
      return null;
    case 'track':
      return position.progress;
    case 'lane':
      return LAST_TRACK_PROGRESS + position.step;
    case 'home':
      return HOME_PROGRESS;
  }
}

/** Inverse of progressOf. */
export function positionFromProgress(progress: number): TokenPosition {
  if (!Number.isInteger(progress) || progress < START_PROGRESS || progress > HOME_PROGRESS) {
    throw new RangeError(`Progress out of range: ${progress}`);
  }
  if (progress <= LAST_TRACK_PROGRESS) return { kind: 'track', progress };
  if (progress < HOME_PROGRESS) return { kind: 'lane', step: progress - LAST_TRACK_PROGRESS };
  return { kind: 'home' };
}

/** Absolute track index for a token on the shared track, otherwise null. */
export function trackIndexOf(color: PlayerColor, position: TokenPosition): number | null {
  return position.kind === 'track' ? toTrackIndex(color, position.progress) : null;
}

export const YARD: TokenPosition = { kind: 'yard' };
export const HOME: TokenPosition = { kind: 'home' };

/** Default seats for each player count: 2 players sit opposite each other. */
export const DEFAULT_COLORS_BY_PLAYER_COUNT: Readonly<Record<2 | 3 | 4, readonly PlayerColor[]>> = {
  2: ['red', 'yellow'],
  3: ['red', 'green', 'yellow'],
  4: ['red', 'green', 'yellow', 'blue'],
};
