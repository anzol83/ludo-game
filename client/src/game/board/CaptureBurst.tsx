import type { PlayerColor } from '@ludo/shared';
import { motion } from 'framer-motion';
import type { Point } from '../lib/geometry.ts';
import { colorVar } from '../lib/players.ts';

const SPARKS = Array.from({ length: 8 }, (_, i) => (i / 8) * Math.PI * 2);

/** Ring + sparks at the square where a capture happens, timed to the attacker's arrival. */
export function CaptureBurst({ at, color, delayMs }: { at: Point; color: PlayerColor; delayMs: number }) {
  const delay = delayMs / 1000;
  return (
    <g transform={`translate(${at.x} ${at.y})`} pointerEvents="none">
      <motion.circle
        r={0.5}
        fill="none"
        stroke={colorVar(color)}
        strokeWidth={0.12}
        initial={{ scale: 0.3, opacity: 0 }}
        animate={{ scale: [0.3, 1.6], opacity: [0, 1, 0] }}
        transition={{ delay, duration: 0.5, ease: 'easeOut' }}
        style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
      />
      {SPARKS.map((angle) => (
        <motion.circle
          key={angle}
          r={0.08}
          fill={colorVar(color)}
          initial={{ cx: 0, cy: 0, opacity: 0 }}
          animate={{ cx: Math.cos(angle) * 0.9, cy: Math.sin(angle) * 0.9, opacity: [0, 1, 0] }}
          transition={{ delay, duration: 0.45, ease: 'easeOut' }}
        />
      ))}
    </g>
  );
}
