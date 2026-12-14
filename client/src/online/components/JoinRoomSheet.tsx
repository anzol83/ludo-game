import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from '@ludo/shared';
import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '../../components/Button.tsx';

/** Accepts a bare code or a pasted invite link, and keeps only valid characters. */
export function extractRoomCode(input: string): string {
  const fromLink = /\/room\/([A-Za-z0-9]+)/.exec(input)?.[1];
  const source = (fromLink ?? input).toUpperCase();
  return [...source].filter((char) => ROOM_CODE_ALPHABET.includes(char)).join('').slice(0, ROOM_CODE_LENGTH);
}

interface JoinRoomSheetProps {
  open: boolean;
  onClose: () => void;
  onJoin: (code: string) => void;
}

export function JoinRoomSheet({ open, onClose, onJoin }: JoinRoomSheetProps) {
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const complete = value.length === ROOM_CODE_LENGTH;

  useEffect(() => {
    if (!open) return;
    setValue('');
    const focus = setTimeout(() => inputRef.current?.focus(), 120);
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(focus);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (complete) onJoin(value);
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-40 grid place-items-end bg-ink/30 sm:place-items-center sm:p-4"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          <motion.form
            role="dialog"
            aria-modal="true"
            aria-labelledby="join-title"
            onSubmit={submit}
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-md rounded-t-[1.75rem] bg-card px-5 pb-[max(env(safe-area-inset-bottom),1.25rem)] pt-3 shadow-card sm:rounded-[1.75rem] sm:pt-5"
            initial={{ y: 60, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 60, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 420, damping: 36 }}
          >
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-line sm:hidden" aria-hidden />
            <h2 id="join-title" className="font-display text-2xl font-semibold">
              Join a room
            </h2>
            <p className="mt-1 text-sm text-ink-soft">Type the 6-character code, or paste the invite link.</p>

            <label className="relative mt-4 block">
              <span className="sr-only">Room code</span>
              <input
                ref={inputRef}
                value={value}
                onChange={(event) => setValue(extractRoomCode(event.target.value))}
                onPaste={(event) => {
                  event.preventDefault();
                  setValue(extractRoomCode(event.clipboardData.getData('text')));
                }}
                inputMode="text"
                autoCapitalize="characters"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="go"
                className="absolute inset-0 opacity-0"
                aria-describedby="join-hint"
                data-testid="join-code"
              />
              <div className="grid grid-cols-6 gap-1.5" aria-hidden onClick={() => inputRef.current?.focus()}>
                {Array.from({ length: ROOM_CODE_LENGTH }, (_, i) => {
                  const char = value[i];
                  const caret = i === value.length;
                  return (
                    <span
                      key={i}
                      className={`grid h-14 place-items-center rounded-xl border-2 font-display text-2xl font-semibold transition-colors ${
                        char ? 'border-ink bg-card shadow-[0_3px_0_var(--color-ink)]' : caret ? 'border-ink/60 bg-paper' : 'border-line bg-paper'
                      }`}
                    >
                      {char ?? ''}
                    </span>
                  );
                })}
              </div>
            </label>
            <p id="join-hint" className="mt-2 text-xs text-ink-faint">
              Codes never use 0, O, 1, I or L, so there’s nothing to mix up.
            </p>

            <div className="mt-5 grid grid-cols-[auto_1fr] gap-3">
              <Button type="button" variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={!complete}>
                Join
              </Button>
            </div>
          </motion.form>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
