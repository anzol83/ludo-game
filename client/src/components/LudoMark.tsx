import { motion } from 'framer-motion';
import type { PlayerColor } from '@ludo/shared';

const QUADRANTS: ReadonlyArray<{ color: PlayerColor; x: number; y: number }> = [
  { color: 'red', x: 0, y: 0 },
  { color: 'green', x: 1, y: 0 },
  { color: 'yellow', x: 1, y: 1 },
  { color: 'blue', x: 0, y: 1 },
];

/** Brand mark: four home yards around a centre, drawn in SVG like the board will be. */
export function LudoMark({ size = 120 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" role="img" aria-label="Ludo Social">
      <rect x="1" y="1" width="98" height="98" rx="22" className="fill-card stroke-line" strokeWidth="2" />
      {QUADRANTS.map(({ color, x, y }, i) => (
        <motion.g
          key={color}
          initial={{ scale: 0.4, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ delay: 0.08 * i, type: 'spring', stiffness: 380, damping: 20 }}
          style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
        >
          <rect
            x={9 + x * 46}
            y={9 + y * 46}
            width="36"
            height="36"
            rx="10"
            style={{ fill: `var(--color-player-${color})` }}
          />
          <circle cx={27 + x * 46} cy={27 + y * 46} r="7" className="fill-card" />
        </motion.g>
      ))}
    </svg>
  );
}
