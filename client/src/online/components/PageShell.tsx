import type { ReactNode } from 'react';
import { AudioSettingsButton } from '../../audio/AudioSettingsButton.tsx';
import { sound } from '../../audio/index.ts';
import { BackIcon } from '../../game/screens/icons.tsx';

interface PageShellProps {
  onBack?: () => void;
  backLabel?: string;
  title?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
}

/** Mobile-first page frame: a slim header and a single column. */
export function PageShell({ onBack, backLabel = 'Back', title, right, children }: PageShellProps) {
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-4 pt-[max(env(safe-area-inset-top),0.5rem)]">
      <header className="grid h-12 grid-cols-[5.25rem_1fr_5.25rem] items-center">
        {onBack ? (
          <button
            type="button"
            onClick={() => {
              sound.tap();
              onBack();
            }}
            aria-label={backLabel}
            className="-ml-1 grid size-10 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-deep hover:text-ink"
          >
            <BackIcon />
          </button>
        ) : (
          <span />
        )}
        <div className="truncate text-center text-sm font-extrabold uppercase tracking-[0.18em] text-ink-soft">{title}</div>
        <div className="flex items-center justify-end gap-1">
          {right}
          <AudioSettingsButton />
        </div>
      </header>
      <main className="flex flex-1 flex-col pb-4">{children}</main>
    </div>
  );
}
