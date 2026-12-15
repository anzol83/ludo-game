import { coordOf, currentLegalMoves, type GameState, type Move, type PlayerColor } from '@ludo/shared';
import { motion } from 'framer-motion';
import { useCallback, useMemo, useState } from 'react';
import { BOARD_UNITS, toPoint } from '../lib/geometry.ts';
import { placeTokens } from '../lib/layout.ts';
import { viewPoint, type QuarterTurns } from '../lib/orientation.ts';
import { COLOR_LABEL, colorVar } from '../lib/players.ts';
import type { CaptureFx, TokenMotion } from '../store/localGameStore.ts';
import { HomeCentre, HomeLanes, TrackSquares, Yards } from './BoardSquares.tsx';
import { CaptureBurst } from './CaptureBurst.tsx';
import { Token } from './Token.tsx';

interface LudoBoardProps {
  game: GameState;
  /** Whose turn to show (the mover stays highlighted while their token travels). */
  activeColor: PlayerColor;
  /** Input is accepted only when the controller is idle. */
  interactive: boolean;
  motion: TokenMotion | null;
  capture: CaptureFx | null;
  onMove: (token: number) => void;
  /** Player-relative view: quarter turns that put the viewer's yard bottom-left (0 = unrotated). */
  turns?: QuarterTurns;
}

function describe(move: Move): string {
  if (move.from.kind === 'yard') return 'leave the yard';
  if (move.to.kind === 'home') return 'reach home';
  if (move.captures.length > 0) return 'capture';
  return `move ${move.to.kind === 'lane' ? 'into the home lane' : 'forward'}`;
}

/**
 * The whole board as one responsive SVG (viewBox = 15 × 15 cells). Purely a
 * view of engine state: legal moves come from the engine, never computed here.
 */
export function LudoBoard({ game, activeColor, interactive, motion: tokenMotion, capture, onMove, turns = 0 }: LudoBoardProps) {
  // Preview is tied to a game version so a stale hover never points at a new turn's move.
  const [preview, setPreviewState] = useState<{ token: number; version: number } | null>(null);
  const setPreview = useCallback(
    (token: number | null) => setPreviewState(token === null ? null : { token, version: game.version }),
    [game.version],
  );
  const placements = useMemo(() => placeTokens(game, turns), [game, turns]);
  // Stores keep paths in board units; the view turns them like everything else.
  const motionPath = useMemo(() => tokenMotion?.path.map((p) => viewPoint(p, turns)) ?? null, [tokenMotion, turns]);

  const active = game.turn.color;
  const legal = useMemo(() => (interactive ? currentLegalMoves(game) : []), [game, interactive]);
  const legalByToken = useMemo(() => new Map(legal.map((m) => [m.token, m])), [legal]);
  const waitingForMove = legal.length > 0;

  const captured = useMemo(
    () => new Set(capture?.refs.map((ref) => `${ref.color}-${ref.token}`) ?? []),
    [capture],
  );

  // Draw the active player's tokens last so they sit on top of shared squares.
  const ordered = useMemo(
    () => [...placements].sort((a, b) => Number(a.color === activeColor) - Number(b.color === activeColor)),
    [placements, activeColor],
  );

  const previewMove = preview?.version === game.version ? legalByToken.get(preview.token) : undefined;
  const previewPoint = previewMove ? viewPoint(toPoint(coordOf(active, previewMove.token, previewMove.to)), turns) : null;

  return (
    <svg
      viewBox={`0 0 ${BOARD_UNITS} ${BOARD_UNITS}`}
      className="block h-full w-full touch-manipulation select-none"
      role="group"
      aria-label={`Ludo board. ${COLOR_LABEL[activeColor]} to play.`}
    >
      <rect x={0} y={0} width={BOARD_UNITS} height={BOARD_UNITS} rx={0.6} fill="var(--color-paper-deep)" />
      <Yards active={game.turn.phase === 'finished' ? null : activeColor} turns={turns} />
      <TrackSquares turns={turns} />
      <HomeLanes turns={turns} />
      <HomeCentre turns={turns} />

      {previewPoint && (
        <motion.circle
          key={`${previewPoint.x},${previewPoint.y}`}
          cx={previewPoint.x}
          cy={previewPoint.y}
          r={0.36}
          fill="none"
          stroke={colorVar(active, 'deep')}
          strokeWidth={0.08}
          strokeDasharray="0.14 0.1"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          pointerEvents="none"
        />
      )}

      {ordered.map(({ color, token, point, scale }) => {
        const key = `${color}-${token}`;
        const isMoving = tokenMotion?.color === color && tokenMotion.token === token;
        const move = color === active ? legalByToken.get(token) : undefined;
        return (
          <Token
            key={key}
            color={color}
            token={token}
            point={point}
            scale={scale}
            path={isMoving ? motionPath : null}
            motionId={isMoving ? tokenMotion.id : null}
            durationMs={isMoving ? tokenMotion.durationMs : 0}
            captureDelayMs={captured.has(key) && capture ? capture.delayMs : null}
            movable={move !== undefined}
            dimmed={waitingForMove && color === active && move === undefined}
            label={`${COLOR_LABEL[color]} token ${token + 1}${move ? `, can ${describe(move)}` : ''}`}
            onSelect={onMove}
            onPreview={setPreview}
          />
        );
      })}

      {capture && <CaptureBurst key={capture.id} at={viewPoint(capture.at, turns)} color={capture.color} delayMs={capture.delayMs} />}
    </svg>
  );
}
