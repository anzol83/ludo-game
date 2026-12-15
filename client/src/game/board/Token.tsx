import type { PlayerColor } from '@ludo/shared';
import { motion, type Transition } from 'framer-motion';
import { memo, useMemo } from 'react';
import type { Point } from '../lib/geometry.ts';
import { colorVar } from '../lib/players.ts';
import { markPath } from '../players/marks.tsx';

export interface TokenProps {
  color: PlayerColor;
  token: number;
  point: Point;
  scale: number;
  /** Squares to hop through (when this token is the one moving). */
  path: readonly Point[] | null;
  motionId: number | null;
  durationMs: number;
  /** Set when this token was just captured: wait for the attacker, then fly home. */
  captureDelayMs: number | null;
  movable: boolean;
  dimmed: boolean;
  label: string;
  onSelect: (token: number) => void;
  onPreview: (token: number | null) => void;
}

const SPRING: Transition = { type: 'spring', stiffness: 320, damping: 30 };

function TokenView({
  color,
  token,
  point,
  scale,
  path,
  motionId,
  durationMs,
  captureDelayMs,
  movable,
  dimmed,
  label,
  onSelect,
  onPreview,
}: TokenProps) {
  // Build hop keyframes once per move (keyed by motionId) so re-renders don't restart them.
  const hop = useMemo(() => {
    if (!path || path.length < 2) return null;
    const points = [...path.slice(0, -1), point];
    const times = points.map((_, i) => i / (points.length - 1));
    const lift = points.map((_, i) => (i === 0 || i === points.length - 1 ? 0 : -0.22));
    return { xs: points.map((p) => p.x), ys: points.map((p) => p.y), times, lift };
  }, [motionId]); // intentionally keyed to the move, not to every render

  const seconds = durationMs / 1000;
  const animate = hop ? { x: hop.xs, y: hop.ys } : { x: point.x, y: point.y };
  const transition: Transition = hop
    ? { duration: seconds, times: hop.times, ease: 'linear' }
    : captureDelayMs !== null
      ? { delay: captureDelayMs / 1000 + 0.08, duration: 0.45, ease: [0.5, 0, 0.75, 0] }
      : SPRING;

  return (
    <motion.g
      initial={false}
      animate={animate}
      transition={transition}
      data-token={`${color}-${token}`}
      data-movable={movable || undefined}
      role={movable ? 'button' : undefined}
      tabIndex={movable ? 0 : -1}
      aria-label={label}
      aria-disabled={!movable}
      onClick={movable ? () => onSelect(token) : undefined}
      onKeyDown={
        movable
          ? (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onSelect(token);
              }
            }
          : undefined
      }
      onPointerEnter={movable ? () => onPreview(token) : undefined}
      onPointerLeave={movable ? () => onPreview(null) : undefined}
      onFocus={movable ? () => onPreview(token) : undefined}
      onBlur={movable ? () => onPreview(null) : undefined}
      style={{ cursor: movable ? 'pointer' : 'default', outline: 'none' }}
      className="token"
    >
      {/* Hop: lifts between squares while travelling; spin while being captured. */}
      <motion.g
        style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
        // Selection feedback: the token squashes under your finger.
        {...(movable ? { whileTap: { scale: 0.8 }, whileHover: { scale: 1.08 } } : {})}
        initial={false}
        animate={
          hop
            ? { y: hop.lift }
            : captureDelayMs !== null
              ? { rotate: [0, 0, 360], scale: [1, 1.25, 1] }
              : { y: 0, rotate: 0, scale: 1 }
        }
        transition={
          hop
            ? { duration: seconds, times: hop.times, ease: 'easeOut' }
            : captureDelayMs !== null
              ? { duration: 0.5 + captureDelayMs / 1000, times: [0, captureDelayMs / (captureDelayMs + 500), 1] }
              : { duration: 0.2 }
        }
      >
        <motion.g
          initial={false}
          animate={movable ? { scale, opacity: 1, y: [0, -0.1, 0] } : { scale, opacity: dimmed ? 0.5 : 1, y: 0 }}
          transition={movable ? { y: { duration: 1.1, repeat: Infinity, ease: 'easeInOut' }, default: { duration: 0.2 } } : { duration: 0.2 }}
          style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
        >
          <ellipse cx={0} cy={0.27} rx={0.3} ry={0.1} fill="rgb(42 34 28 / 0.28)" />
          {movable && (
            <>
              <motion.circle
                r={0.5}
                fill={colorVar(color)}
                initial={{ opacity: 0.35, scale: 0.8 }}
                animate={{ opacity: [0.45, 0.12, 0.45], scale: [0.85, 1.25, 0.85] }}
                transition={{ duration: 1.1, repeat: Infinity, ease: 'easeInOut' }}
                style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
              />
              <circle r={0.45} fill="none" stroke="var(--color-ink)" strokeWidth={0.075} />
            </>
          )}
          <circle r={0.34} cy={0.04} fill={colorVar(color, 'deep')} />
          <circle r={0.31} cy={-0.02} fill={colorVar(color)} stroke="rgb(255 255 255 / 0.9)" strokeWidth={0.05} />
          <path d={markPath(color, 0.115)} transform="translate(0 -0.02)" fill="rgb(255 255 255 / 0.94)" />
          <ellipse cx={-0.1} cy={-0.15} rx={0.09} ry={0.05} fill="rgb(255 255 255 / 0.45)" />
        </motion.g>
      </motion.g>
      {/* Generous, stationary hit target (the visual bobs; the tap area doesn't). */}
      {movable && <circle r={0.62} fill="transparent" data-hit />}
    </motion.g>
  );
}

export const Token = memo(TokenView);
