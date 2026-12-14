import { motion } from 'framer-motion';
import type { ReactNode } from 'react';
import { PageShell } from '../components/PageShell.tsx';

interface RoomMessageProps {
  emoji: string;
  title: string;
  body: string;
  actions: ReactNode;
  onBack?: () => void;
}

/** Friendly full-screen state: loading, unavailable rooms, lost seats. */
export function RoomMessage({ emoji, title, body, actions, onBack }: RoomMessageProps) {
  return (
    <PageShell {...(onBack ? { onBack } : {})}>
      <div className="flex flex-1 flex-col items-center justify-center pb-10 text-center">
        <motion.div
          initial={{ scale: 0.6, rotate: -10, opacity: 0 }}
          animate={{ scale: 1, rotate: 0, opacity: 1 }}
          transition={{ type: 'spring', stiffness: 380, damping: 18 }}
          className="grid size-24 place-items-center rounded-[1.75rem] border-2 border-line bg-card text-5xl shadow-card"
          aria-hidden
        >
          {emoji}
        </motion.div>
        <h1 className="mt-6 font-display text-3xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-2 max-w-xs text-ink-soft">{body}</p>
        <div className="mt-8 grid w-full max-w-xs gap-3">{actions}</div>
      </div>
    </PageShell>
  );
}

export function RoomLoading({ label }: { label: string }) {
  return (
    <PageShell>
      <div className="flex flex-1 flex-col items-center justify-center gap-4 pb-10" role="status" aria-live="polite">
        <motion.div
          className="size-14 rounded-2xl border-[3px] border-ink bg-card shadow-[0_3px_0_var(--color-ink)]"
          animate={{ rotate: [0, 90, 180, 270, 360] }}
          transition={{ duration: 1.4, repeat: Infinity, ease: 'easeInOut' }}
          aria-hidden
        />
        <p className="font-bold text-ink-soft">{label}</p>
      </div>
    </PageShell>
  );
}
