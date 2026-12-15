import {
  HOME_LANE_COORDS,
  PLAYER_COLORS,
  SAFE_TRACK_INDICES,
  START_INDEX,
  TRACK_COORDS,
  YARD_SLOT_COORDS,
  seatIndex,
  type PlayerColor,
} from '@ludo/shared';
import { memo } from 'react';
import { BOARD_MID, pointsAttr, rotatePoint, toPoint, type Point } from '../lib/geometry.ts';
import { viewPoint, type QuarterTurns } from '../lib/orientation.ts';
import { colorVar } from '../lib/players.ts';
import { markPath } from '../players/marks.tsx';

const CELL_INSET = 0.035;

const START_COLOR_BY_INDEX = new Map<number, PlayerColor>(
  PLAYER_COLORS.map((color) => [START_INDEX[color], color]),
);

/** Five-point star centred on 0,0. */
function starPoints(outer: number, inner: number): string {
  const points: Point[] = [];
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    points.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
  }
  return pointsAttr(points);
}
const STAR = starPoints(0.3, 0.13);

function Cell({ at, fill, stroke = 'var(--color-line)' }: { at: Point; fill: string; stroke?: string }) {
  return (
    <rect
      x={at.x - 0.5 + CELL_INSET}
      y={at.y - 0.5 + CELL_INSET}
      width={1 - CELL_INSET * 2}
      height={1 - CELL_INSET * 2}
      rx={0.14}
      fill={fill}
      stroke={stroke}
      strokeWidth={0.03}
    />
  );
}

/** The 52 shared squares. Start squares take their colour; all safe squares carry a star. */
export const TrackSquares = memo(function TrackSquares({ turns }: { turns: QuarterTurns }) {
  return (
    <g>
      {TRACK_COORDS.map((coord, index) => {
        const at = viewPoint(toPoint(coord), turns);
        const startColor = START_COLOR_BY_INDEX.get(index);
        const safe = SAFE_TRACK_INDICES.has(index);
        return (
          <g key={index} data-track-index={index}>
            <Cell at={at} fill={startColor ? colorVar(startColor) : 'var(--color-card)'} />
            {safe && (
              <polygon
                points={STAR}
                transform={`translate(${at.x} ${at.y})`}
                fill={startColor ? 'rgb(255 255 255 / 0.85)' : 'var(--color-ink-faint)'}
                opacity={startColor ? 1 : 0.55}
              />
            )}
          </g>
        );
      })}
    </g>
  );
});

/** Each colour's private five-square run into the centre. */
export const HomeLanes = memo(function HomeLanes({ turns }: { turns: QuarterTurns }) {
  return (
    <g>
      {PLAYER_COLORS.map((color) =>
        HOME_LANE_COORDS[color].map((coord, i) => (
          <Cell key={`${color}-${i}`} at={viewPoint(toPoint(coord), turns)} fill={colorVar(color)} stroke="rgb(255 255 255 / 0.35)" />
        )),
      )}
    </g>
  );
});

// Red's yard is the top-left 6×6 square; the others are rotations of it.
const RED_YARD: readonly Point[] = [
  { x: 0, y: 0 },
  { x: 6, y: 6 },
];

function yardRect(color: PlayerColor, turns: QuarterTurns) {
  const [a, b] = RED_YARD.map((p) => rotatePoint(p, seatIndex(color) + turns)) as [Point, Point];
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), size: Math.abs(a.x - b.x) };
}

export const Yards = memo(function Yards({ active, turns }: { active: PlayerColor | null; turns: QuarterTurns }) {
  return (
    <g>
      {PLAYER_COLORS.map((color) => {
        const { x, y, size } = yardRect(color, turns);
        const inset = 0.8;
        return (
          <g key={color}>
            <rect x={x + 0.12} y={y + 0.12} width={size - 0.24} height={size - 0.24} rx={0.55} fill={colorVar(color)} />
            <rect
              x={x + inset}
              y={y + inset}
              width={size - inset * 2}
              height={size - inset * 2}
              rx={0.5}
              fill="var(--color-card)"
            />
            {active === color && (
              <rect
                x={x + 0.12}
                y={y + 0.12}
                width={size - 0.24}
                height={size - 0.24}
                rx={0.55}
                fill="none"
                stroke="var(--color-ink)"
                strokeWidth={0.12}
                className="yard-active"
              />
            )}
            <path
              d={markPath(color, 0.62)}
              transform={`translate(${x + size / 2} ${y + size / 2})`}
              fill={colorVar(color, 'soft')}
              aria-hidden
            />
            {YARD_SLOT_COORDS[color].map((slot, i) => {
              const at = viewPoint(toPoint(slot), turns);
              return (
                <circle key={i} cx={at.x} cy={at.y} r={0.52} fill={colorVar(color, 'soft')} stroke={colorVar(color)} strokeWidth={0.06} />
              );
            })}
          </g>
        );
      })}
    </g>
  );
});

// Red's triangle points from the left edge of the centre square to the middle.
const RED_TRIANGLE: readonly Point[] = [
  { x: 6, y: 6 },
  { x: BOARD_MID, y: BOARD_MID },
  { x: 6, y: 9 },
];

/** The finish: four triangles meeting in the middle, each on its lane's side. */
export const HomeCentre = memo(function HomeCentre({ turns }: { turns: QuarterTurns }) {
  return (
    <g>
      {PLAYER_COLORS.map((color) => (
        <polygon
          key={color}
          points={pointsAttr(RED_TRIANGLE.map((p) => rotatePoint(p, seatIndex(color) + turns)))}
          fill={colorVar(color)}
          stroke="var(--color-card)"
          strokeWidth={0.06}
          strokeLinejoin="round"
        />
      ))}
      <circle cx={BOARD_MID} cy={BOARD_MID} r={0.32} fill="var(--color-card)" />
    </g>
  );
});
