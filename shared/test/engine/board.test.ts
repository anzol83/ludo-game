import { describe, expect, it } from 'vitest';
import {
  ARM_END,
  ARM_START,
  GRID_CENTER,
  GRID_SIZE,
  HOME_COORDS,
  HOME_LANE_COORDS,
  HOME_LANE_LENGTH,
  LAST_TRACK_PROGRESS,
  PLAYER_COLORS,
  SAFE_TRACK_INDICES,
  START_INDEX,
  TRACK_COORDS,
  TRACK_LENGTH,
  YARD_SLOT_COORDS,
  coordOf,
  homeEntryIndex,
  rotateClockwise,
  type BoardCoord,
  type PlayerColor,
} from '../../src/index.ts';
import { home, lane, track, yard } from './helpers.ts';

const key = ({ row, col }: BoardCoord) => `${row},${col}`;
const chebyshev = (a: BoardCoord, b: BoardCoord) => Math.max(Math.abs(a.row - b.row), Math.abs(a.col - b.col));
const inArm = ({ row, col }: BoardCoord) =>
  (row >= ARM_START && row <= ARM_END) !== (col >= ARM_START && col <= ARM_END);
const inCentre = ({ row, col }: BoardCoord) =>
  row >= ARM_START && row <= ARM_END && col >= ARM_START && col <= ARM_END;

/** Which corner yard a coordinate falls in. */
function yardQuadrant({ row, col }: BoardCoord): PlayerColor | null {
  if (row < ARM_START && col < ARM_START) return 'red';
  if (row < ARM_START && col > ARM_END) return 'green';
  if (row > ARM_END && col > ARM_END) return 'yellow';
  if (row > ARM_END && col < ARM_START) return 'blue';
  return null;
}

describe('rotateClockwise', () => {
  it('rotates about the centre and returns after four turns', () => {
    const cell = { row: 6, col: 1 };
    expect(rotateClockwise(cell)).toEqual({ row: 1, col: 8 });
    expect(rotateClockwise(cell, 4)).toEqual(cell);
    expect(rotateClockwise({ row: GRID_CENTER, col: GRID_CENTER })).toEqual({ row: GRID_CENTER, col: GRID_CENTER });
  });
});

describe('track geometry', () => {
  it('has 52 distinct squares, all on the arms of the grid', () => {
    expect(TRACK_COORDS).toHaveLength(TRACK_LENGTH);
    expect(new Set(TRACK_COORDS.map(key)).size).toBe(TRACK_LENGTH);
    for (const cell of TRACK_COORDS) {
      expect(cell.row).toBeGreaterThanOrEqual(0);
      expect(cell.row).toBeLessThan(GRID_SIZE);
      expect(cell.col).toBeGreaterThanOrEqual(0);
      expect(cell.col).toBeLessThan(GRID_SIZE);
      expect(inArm(cell)).toBe(true);
    }
  });

  it('forms a closed loop of neighbouring squares', () => {
    TRACK_COORDS.forEach((cell, i) => {
      const next = TRACK_COORDS[(i + 1) % TRACK_LENGTH]!;
      expect(chebyshev(cell, next), `squares ${i} → ${i + 1}`).toBe(1);
    });
  });

  it('runs clockwise (positive signed area in screen coordinates)', () => {
    let area = 0;
    TRACK_COORDS.forEach((a, i) => {
      const b = TRACK_COORDS[(i + 1) % TRACK_LENGTH]!;
      area += a.col * b.row - b.col * a.row;
    });
    expect(area).toBeGreaterThan(0);
  });

  it('is fourfold symmetric: rotating square i gives square i + 13', () => {
    TRACK_COORDS.forEach((cell, i) => {
      expect(rotateClockwise(cell)).toEqual(TRACK_COORDS[(i + 13) % TRACK_LENGTH]);
    });
  });

  it('places the standard start squares', () => {
    expect(TRACK_COORDS[START_INDEX.red]).toEqual({ row: 6, col: 1 });
    expect(TRACK_COORDS[START_INDEX.green]).toEqual({ row: 1, col: 8 });
    expect(TRACK_COORDS[START_INDEX.yellow]).toEqual({ row: 8, col: 13 });
    expect(TRACK_COORDS[START_INDEX.blue]).toEqual({ row: 13, col: 6 });
  });

  it('puts every safe square on the track', () => {
    for (const index of SAFE_TRACK_INDICES) expect(TRACK_COORDS[index]).toBeDefined();
  });
});

describe.each(PLAYER_COLORS)('%s geometry', (color) => {
  const lanes = HOME_LANE_COORDS[color];

  it('starts next to its own yard', () => {
    const start = TRACK_COORDS[START_INDEX[color]]!;
    const neighbours = [-1, 0, 1].flatMap((dr) =>
      [-1, 0, 1].map((dc) => ({ row: start.row + dr, col: start.col + dc })),
    );
    const touchedYards = new Set(neighbours.map(yardQuadrant).filter((q) => q !== null));
    expect([...touchedYards]).toEqual([color]);
  });

  it('has a straight 5-square home lane from its entry square to the centre', () => {
    const entry = TRACK_COORDS[homeEntryIndex(color)]!;
    expect(lanes).toHaveLength(HOME_LANE_LENGTH);
    expect(chebyshev(entry, lanes[0]!)).toBe(1);
    lanes.forEach((cell, i) => {
      expect(inArm(cell)).toBe(true);
      expect(cell.row === GRID_CENTER || cell.col === GRID_CENTER).toBe(true);
      if (i > 0) expect(chebyshev(lanes[i - 1]!, cell)).toBe(1);
    });
    expect(chebyshev(lanes[HOME_LANE_LENGTH - 1]!, HOME_COORDS[color])).toBe(1);
    expect(inCentre(HOME_COORDS[color])).toBe(true);
  });

  it('enters its lane from the middle square of its own arm', () => {
    const entry = TRACK_COORDS[homeEntryIndex(color)]!;
    expect(entry.row === GRID_CENTER || entry.col === GRID_CENTER).toBe(true);
    expect(entry.row === 0 || entry.row === GRID_SIZE - 1 || entry.col === 0 || entry.col === GRID_SIZE - 1).toBe(true);
  });

  it('never overlaps the track or another colour’s lane', () => {
    const trackKeys = new Set(TRACK_COORDS.map(key));
    for (const cell of lanes) expect(trackKeys.has(key(cell))).toBe(false);
    for (const other of PLAYER_COLORS.filter((c) => c !== color)) {
      const otherKeys = new Set(HOME_LANE_COORDS[other].map(key));
      for (const cell of lanes) expect(otherKeys.has(key(cell))).toBe(false);
    }
  });

  it('keeps four distinct yard slots inside its own yard', () => {
    const slots = YARD_SLOT_COORDS[color];
    expect(new Set(slots.map(key)).size).toBe(4);
    for (const slot of slots) expect(yardQuadrant(slot)).toBe(color);
  });

  it('maps every logical position to the expected coordinate', () => {
    expect(coordOf(color, 2, yard)).toEqual(YARD_SLOT_COORDS[color][2]);
    expect(coordOf(color, 0, track(0))).toEqual(TRACK_COORDS[START_INDEX[color]]);
    expect(coordOf(color, 0, track(LAST_TRACK_PROGRESS))).toEqual(TRACK_COORDS[homeEntryIndex(color)]);
    expect(coordOf(color, 0, lane(1))).toEqual(lanes[0]);
    expect(coordOf(color, 0, lane(5))).toEqual(lanes[4]);
    expect(coordOf(color, 0, home)).toEqual(HOME_COORDS[color]);
  });
});
