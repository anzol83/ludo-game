/**
 * Board geometry: maps logical positions (./rules.ts) to grid coordinates
 * for rendering. Pure data — no rendering code lives here.
 *
 * The board is a 15 × 15 grid; `row` grows downwards, `col` rightwards, and an
 * integer coordinate is the centre of that cell. Yards sit in the corners
 * (red top-left, green top-right, yellow bottom-right, blue bottom-left), the
 * three-wide arms carry the track, and the 3 × 3 centre is home.
 *
 * Only red's quarter of the track is described (as a walk). Every other
 * colour's geometry is that quarter rotated 90° clockwise about the centre,
 * which is exactly the board's symmetry, so all four colours are consistent
 * by construction.
 */
import { PLAYER_COLORS, TOKENS_PER_PLAYER } from '../constants.ts';
import type { PlayerColor } from '../types.ts';
import {
  HOME_LANE_LENGTH,
  QUARTER_LENGTH,
  SEAT_COUNT,
  TRACK_LENGTH,
  homeEntryIndex,
  seatIndex,
  trackIndexOf,
} from './rules.ts';
import type { TokenPosition } from './types.ts';

export interface BoardCoord {
  readonly row: number;
  readonly col: number;
}

export const GRID_SIZE = 15;
export const GRID_CENTER = (GRID_SIZE - 1) / 2; // 7
/** Each corner yard is ARM_START × ARM_START cells; arms are 3 cells wide. */
export const ARM_START = 6;
export const ARM_END = GRID_SIZE - ARM_START - 1; // 8

/** Rotates a coordinate 90° clockwise about the board centre. */
export function rotateClockwise({ row, col }: BoardCoord, quarterTurns = 1): BoardCoord {
  let r = row;
  let c = col;
  const turns = ((quarterTurns % 4) + 4) % 4;
  for (let i = 0; i < turns; i++) {
    [r, c] = [c, GRID_SIZE - 1 - r];
  }
  return { row: r, col: c };
}

type Step = readonly [dRow: number, dCol: number, count: number];

/**
 * Red's 13-square quarter, starting at red's start square on the left arm and
 * walking clockwise: right along the top row of the left arm, round the inner
 * corner, up the left column of the top arm, then across the top.
 */
const RED_QUARTER_START: BoardCoord = { row: ARM_START, col: 1 };
const RED_QUARTER_WALK: readonly Step[] = [
  [0, 1, 4], // (6,1) → (6,5)
  [-1, 1, 1], // inner corner → (5,6)
  [-1, 0, 5], // up to (0,6)
  [0, 1, 2], // across the top → (0,8)
];

function walk(start: BoardCoord, steps: readonly Step[]): BoardCoord[] {
  const cells = [start];
  let current = start;
  for (const [dRow, dCol, count] of steps) {
    for (let i = 0; i < count; i++) {
      current = { row: current.row + dRow, col: current.col + dCol };
      cells.push(current);
    }
  }
  return cells;
}

const RED_QUARTER = walk(RED_QUARTER_START, RED_QUARTER_WALK);
if (RED_QUARTER.length !== QUARTER_LENGTH) {
  throw new Error(`Board quarter must have ${QUARTER_LENGTH} squares, got ${RED_QUARTER.length}`);
}

/** Grid coordinate of every absolute track index 0..51. */
export const TRACK_COORDS: readonly BoardCoord[] = Array.from({ length: SEAT_COUNT }, (_, seat) =>
  RED_QUARTER.map((cell) => rotateClockwise(cell, seat)),
).flat();

if (TRACK_COORDS.length !== TRACK_LENGTH) {
  throw new Error(`Track must have ${TRACK_LENGTH} squares`);
}

function unitTowardsCentre(cell: BoardCoord): BoardCoord {
  return {
    row: Math.sign(GRID_CENTER - cell.row),
    col: Math.sign(GRID_CENTER - cell.col),
  };
}

function trackCoord(index: number): BoardCoord {
  const coord = TRACK_COORDS[index];
  if (coord === undefined) throw new RangeError(`No track square ${index}`);
  return coord;
}

/**
 * Each colour's home lane runs from its home-entry square straight towards
 * the centre; home is the next cell after the lane (the colour's side of the
 * centre triangle).
 */
function laneFor(color: PlayerColor): { lane: BoardCoord[]; home: BoardCoord } {
  const entry = trackCoord(homeEntryIndex(color));
  const dir = unitTowardsCentre(entry);
  const at = (k: number): BoardCoord => ({ row: entry.row + dir.row * k, col: entry.col + dir.col * k });
  return {
    lane: Array.from({ length: HOME_LANE_LENGTH }, (_, i) => at(i + 1)),
    home: at(HOME_LANE_LENGTH + 1),
  };
}

const LANES = Object.fromEntries(PLAYER_COLORS.map((color) => [color, laneFor(color)])) as Record<
  PlayerColor,
  { lane: BoardCoord[]; home: BoardCoord }
>;

/** Home-lane squares per colour, step 1..5 at indices 0..4. */
export const HOME_LANE_COORDS: Readonly<Record<PlayerColor, readonly BoardCoord[]>> =
  Object.fromEntries(PLAYER_COLORS.map((color) => [color, LANES[color].lane])) as Record<
    PlayerColor,
    BoardCoord[]
  >;

/** Where finished tokens are drawn: the colour's edge of the centre. */
export const HOME_COORDS: Readonly<Record<PlayerColor, BoardCoord>> = Object.fromEntries(
  PLAYER_COLORS.map((color) => [color, LANES[color].home]),
) as Record<PlayerColor, BoardCoord>;

/** Four token slots inside red's yard, arranged around the yard's centre. */
const RED_YARD_CENTER = (ARM_START - 1) / 2; // 2.5
const RED_YARD_SLOTS: readonly BoardCoord[] = [
  { row: RED_YARD_CENTER - 1, col: RED_YARD_CENTER - 1 },
  { row: RED_YARD_CENTER - 1, col: RED_YARD_CENTER + 1 },
  { row: RED_YARD_CENTER + 1, col: RED_YARD_CENTER + 1 },
  { row: RED_YARD_CENTER + 1, col: RED_YARD_CENTER - 1 },
];
if (RED_YARD_SLOTS.length !== TOKENS_PER_PLAYER) throw new Error('One yard slot per token');

export const YARD_SLOT_COORDS: Readonly<Record<PlayerColor, readonly BoardCoord[]>> =
  Object.fromEntries(
    PLAYER_COLORS.map((color) => [
      color,
      RED_YARD_SLOTS.map((slot) => rotateClockwise(slot, seatIndex(color))),
    ]),
  ) as Record<PlayerColor, BoardCoord[]>;

/** Grid coordinate of a specific token. Stacked tokens share a coordinate; the UI offsets them. */
export function coordOf(color: PlayerColor, token: number, position: TokenPosition): BoardCoord {
  switch (position.kind) {
    case 'yard': {
      const slot = YARD_SLOT_COORDS[color][token];
      if (slot === undefined) throw new RangeError(`No yard slot for token ${token}`);
      return slot;
    }
    case 'track':
      return trackCoord(trackIndexOf(color, position) ?? 0);
    case 'lane': {
      const cell = HOME_LANE_COORDS[color][position.step - 1];
      if (cell === undefined) throw new RangeError(`No lane step ${position.step}`);
      return cell;
    }
    case 'home':
      return HOME_COORDS[color];
  }
}
