import { coordOf, type GameState, type PlayerColor } from '@ludo/shared';
import { toPoint, type Point } from './geometry.ts';
import { viewPoint, type QuarterTurns } from './orientation.ts';

export interface TokenPlacement {
  readonly color: PlayerColor;
  readonly token: number;
  readonly point: Point;
  readonly scale: number;
}

/** Offsets (in cells) for 1–4+ tokens sharing a cell, so stacked tokens stay visible and tappable. */
const STACK_OFFSETS: readonly (readonly Point[])[] = [
  [{ x: 0, y: 0 }],
  [
    { x: -0.18, y: -0.06 },
    { x: 0.18, y: 0.06 },
  ],
  [
    { x: 0, y: -0.2 },
    { x: -0.2, y: 0.14 },
    { x: 0.2, y: 0.14 },
  ],
  [
    { x: -0.2, y: -0.2 },
    { x: 0.2, y: -0.2 },
    { x: -0.2, y: 0.2 },
    { x: 0.2, y: 0.2 },
  ],
];

const STACK_SCALE = [1, 0.78, 0.68, 0.62] as const;

/**
 * Where to draw every token. Tokens sharing a cell (own stacks, mixed colours
 * on safe squares, finished tokens at home) are fanned out and shrunk.
 */
export function placeTokens(state: GameState, turns: QuarterTurns = 0): TokenPlacement[] {
  const groups = new Map<string, { color: PlayerColor; token: number; base: Point }[]>();

  for (const player of state.players) {
    player.tokens.forEach((position, token) => {
      // Rotate before fanning out, so stacks spread the same way on every player's screen.
      const base = viewPoint(toPoint(coordOf(player.color, token, position)), turns);
      const key = `${base.x},${base.y}`;
      const group = groups.get(key) ?? [];
      group.push({ color: player.color, token, base });
      groups.set(key, group);
    });
  }

  const placements: TokenPlacement[] = [];
  for (const group of groups.values()) {
    const index = Math.min(group.length, STACK_OFFSETS.length) - 1;
    const offsets = STACK_OFFSETS[index] ?? STACK_OFFSETS[0]!;
    const scale = STACK_SCALE[index] ?? STACK_SCALE[3];
    group.forEach((entry, i) => {
      const offset = offsets[i % offsets.length]!;
      placements.push({
        color: entry.color,
        token: entry.token,
        point: { x: entry.base.x + offset.x, y: entry.base.y + offset.y },
        scale,
      });
    });
  }
  return placements;
}
