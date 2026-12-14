import { motion, type HTMLMotionProps } from 'framer-motion';
import type { ReactNode } from 'react';
import { sound } from '../audio/index.ts';

type Variant = 'primary' | 'secondary';

interface ButtonProps extends Omit<HTMLMotionProps<'button'>, 'children'> {
  variant?: Variant;
  children: ReactNode;
}

const base =
  'inline-flex min-h-12 items-center justify-center gap-2 rounded-2xl px-6 font-sans text-base font-extrabold tracking-tight transition-colors select-none disabled:cursor-not-allowed disabled:opacity-50';

const variants: Record<Variant, string> = {
  primary: 'bg-ink text-paper shadow-press',
  secondary: 'border-2 border-ink/90 bg-card text-ink shadow-press',
};

/** Tactile, board-game style button: sits on a hard shadow and presses down on tap. */
export function Button({ variant = 'primary', className = '', children, onClick, ...rest }: ButtonProps) {
  return (
    <motion.button
      type="button"
      {...(rest.disabled ? {} : { whileTap: { y: 3, boxShadow: '0 0 0 rgb(42 34 28 / 0.9)' } })}
      transition={{ type: 'spring', stiffness: 600, damping: 30 }}
      className={`${base} ${variants[variant]} ${className}`}
      onClick={(event) => {
        sound.tap();
        onClick?.(event);
      }}
      {...rest}
    >
      {children}
    </motion.button>
  );
}
