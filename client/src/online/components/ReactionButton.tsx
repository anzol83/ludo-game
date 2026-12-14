import { REACTIONS } from '@ludo/shared';
import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, useRef, useState } from 'react';
import { sound } from '../../audio/index.ts';
import { useReactions } from '../stores/reactionStore.ts';

/** Header button that opens a one-row emoji tray. */
export function ReactionButton() {
  const [open, setOpen] = useState(false);
  const send = useReactions((s) => s.send);
  const coolingDown = useReactions((s) => s.coolingDown);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label="Send a reaction"
        aria-expanded={open}
        onClick={() => {
          setOpen((o) => !o);
          sound.tap();
        }}
        className={`grid size-10 place-items-center rounded-full text-xl transition-colors hover:bg-paper-deep active:scale-95 ${open ? 'bg-paper-deep' : ''}`}
      >
        <span aria-hidden>😊</span>
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            role="menu"
            aria-label="Reactions"
            className="absolute right-0 top-12 z-30 grid w-max grid-cols-4 gap-1 rounded-2xl border border-line bg-card p-1.5 shadow-card min-[380px]:grid-cols-8"
            initial={{ opacity: 0, y: -6, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.96 }}
            transition={{ duration: 0.14 }}
            style={{ transformOrigin: 'top right' }}
          >
            {REACTIONS.map((emoji) => (
              <motion.button
                key={emoji}
                type="button"
                role="menuitem"
                aria-label={`React ${emoji}`}
                disabled={coolingDown}
                whileTap={{ scale: 0.8 }}
                onClick={() => {
                  send(emoji);
                  setOpen(false);
                }}
                className="grid size-11 place-items-center rounded-xl text-2xl transition-colors hover:bg-paper-deep disabled:opacity-40 min-[380px]:size-9 min-[380px]:text-xl"
              >
                {emoji}
              </motion.button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
