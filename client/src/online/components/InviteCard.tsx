import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, useRef, useState } from 'react';

export function inviteLink(code: string): string {
  return `${window.location.origin}/room/${code}`;
}

async function copyText(text: string, fallbackInput: HTMLInputElement | null): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  if (!fallbackInput) return false;
  fallbackInput.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  }
}

/** The code as chunky tiles — easy to read out loud across a room. */
export function RoomCodeTiles({ code }: { code: string }) {
  return (
    <div className="flex justify-center gap-1.5" aria-label={`Room code ${code.split('').join(' ')}`} data-testid="room-code">
      {code.split('').map((char, i) => (
        <motion.span
          key={`${char}-${i}`}
          initial={{ y: 10, opacity: 0, rotate: -6 }}
          animate={{ y: 0, opacity: 1, rotate: 0 }}
          transition={{ delay: i * 0.04, type: 'spring', stiffness: 500, damping: 26 }}
          className="grid h-12 w-10 place-items-center rounded-xl border-2 border-ink bg-card font-display text-2xl font-semibold shadow-[0_3px_0_var(--color-ink)] sm:h-14 sm:w-12 sm:text-3xl"
          aria-hidden
        >
          {char}
        </motion.span>
      ))}
    </div>
  );
}

export function InviteCard({ code }: { code: string }) {
  const link = inviteLink(code);
  const inputRef = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(null), 2000);
    return () => clearTimeout(id);
  }, [copied]);

  const copy = async () => setCopied((await copyText(link, inputRef.current)) ? 'ok' : 'fail');

  const share = async () => {
    try {
      await navigator.share({ title: 'Ludo Social', text: 'Join my Ludo game!', url: link });
    } catch {
      /* user cancelled */
    }
  };

  return (
    <div className="rounded-card border-2 border-line bg-card p-3">
      <label className="block px-1 text-xs font-extrabold uppercase tracking-wider text-ink-soft" htmlFor="invite-link">
        Invite link
      </label>
      <div className="mt-1.5 flex items-center gap-2">
        <input
          id="invite-link"
          ref={inputRef}
          readOnly
          value={link}
          onFocus={(event) => event.currentTarget.select()}
          className="min-w-0 flex-1 rounded-xl bg-paper px-3 py-2.5 font-mono text-sm text-ink-soft outline-none"
          data-testid="invite-link"
        />
        <button
          type="button"
          onClick={() => void copy()}
          className="relative h-11 min-w-[5.5rem] overflow-hidden rounded-xl bg-ink px-4 text-sm font-extrabold text-paper transition-transform active:scale-95"
          aria-live="polite"
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.span
              key={copied ?? 'idle'}
              initial={{ y: 12, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: -12, opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="block"
            >
              {copied === 'ok' ? 'Copied!' : copied === 'fail' ? 'Select & copy' : 'Copy link'}
            </motion.span>
          </AnimatePresence>
        </button>
      </div>
      {canShare && (
        <button
          type="button"
          onClick={() => void share()}
          className="mt-2 w-full rounded-xl border-2 border-line py-2.5 text-sm font-extrabold text-ink transition-colors hover:border-ink"
        >
          Share invite…
        </button>
      )}
    </div>
  );
}
