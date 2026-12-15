import type { PlayerColor } from '@ludo/shared';
import { motion, useAnimationControls } from 'framer-motion';
import { useEffect, useState } from 'react';
import { colorVar } from '../lib/players.ts';

// Pip positions on a 3 × 3 grid (0..2), per face value.
const PIPS: Readonly<Record<number, readonly (readonly [number, number])[]>> = {
  1: [[1, 1]],
  2: [[0, 0], [2, 2]],
  3: [[0, 0], [1, 1], [2, 2]],
  4: [[0, 0], [2, 0], [0, 2], [2, 2]],
  5: [[0, 0], [2, 0], [1, 1], [0, 2], [2, 2]],
  6: [[0, 0], [2, 0], [0, 1], [2, 1], [0, 2], [2, 2]],
};

function Face({ value, color }: { value: number | null; color: PlayerColor }) {
  const pips = value === null ? [] : (PIPS[value] ?? []);
  return (
    <svg viewBox="0 0 30 30" className="h-full w-full" aria-hidden>
      {value === null ? (
        // Not rolled yet: a resting die, its pips pressed faintly into the face.
        (PIPS[5] ?? []).map(([cx, cy]) => (
          <circle key={`${cx}${cy}`} cx={7 + cx * 8} cy={7 + cy * 8} r={2.9} fill={colorVar(color, 'deep')} opacity={0.2} />
        ))
      ) : (
        pips.map(([cx, cy]) => (
          <circle key={`${cx}${cy}`} cx={7 + cx * 8} cy={7 + cy * 8} r={2.9} fill={value === 6 ? colorVar(color, 'deep') : 'var(--color-ink)'} />
        ))
      )}
    </svg>
  );
}

interface DiceProps {
  value: number | null;
  rolling: boolean;
  rollId: number;
  color: PlayerColor;
  canRoll: boolean;
  onRoll: () => void;
}

/** Tactile die: tumbles through random faces while rolling, then lands with a bounce. */
export function Dice({ value, rolling, rollId, color, canRoll, onRoll }: DiceProps) {
  const [face, setFace] = useState<number | null>(value);
  const controls = useAnimationControls();

  useEffect(() => {
    if (!rolling) {
      setFace(value);
      return;
    }
    const id = setInterval(() => setFace(1 + Math.floor(Math.random() * 6)), 70);
    return () => clearInterval(id);
  }, [rolling, value]);

  useEffect(() => {
    if (rollId === 0) return;
    if (rolling) {
      void controls.start({
        rotate: [0, -25, 200, 340, 360],
        y: [0, -14, -6, -10, 0],
        transition: { duration: 0.62, ease: 'easeOut' },
      });
    } else {
      void controls.start({ scale: [1.18, 0.94, 1], transition: { duration: 0.32 } });
    }
  }, [rolling, rollId, controls]);

  return (
    <motion.button
      type="button"
      onClick={onRoll}
      disabled={!canRoll}
      aria-label={canRoll ? 'Roll the dice' : value ? `Dice shows ${value}` : 'Dice'}
      data-testid="dice"
      className="relative grid size-[4.25rem] shrink-0 place-items-center rounded-[1.1rem] border-[3px] bg-card p-2 shadow-card transition-colors disabled:cursor-default sm:size-[4.75rem] wide:size-20"
      style={{ borderColor: colorVar(color), boxShadow: `0 4px 0 ${colorVar(color, 'deep')}` }}
      animate={controls}
      {...(canRoll ? { whileTap: { y: 3, boxShadow: `0 1px 0 ${colorVar(color, 'deep')}` } } : {})}
    >
      <Face value={face} color={color} />
      {canRoll && (
        <motion.span
          aria-hidden
          className="pointer-events-none absolute -inset-1.5 rounded-[1.35rem] border-2"
          style={{ borderColor: colorVar(color) }}
          animate={{ opacity: [0.9, 0.15, 0.9], scale: [1, 1.08, 1] }}
          transition={{ duration: 1.3, repeat: Infinity, ease: 'easeInOut' }}
        />
      )}
    </motion.button>
  );
}
