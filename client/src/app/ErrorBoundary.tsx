import { Component, type ErrorInfo, type ReactNode } from 'react';

interface State {
  error: Error | null;
}

/** True when a lazy chunk failed to load — usually a new deploy replaced the old files. */
function isChunkLoadError(error: Error): boolean {
  return /dynamically imported module|Importing a module script failed|Failed to fetch|Loading chunk/i.test(error.message);
}

/**
 * Last line of defence: an unexpected render error shows a friendly screen
 * with a way out, instead of a blank page.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // Surfaces in the browser console and any error monitoring hooked onto console.error.
    console.error('Ludo Social crashed', error, info.componentStack);
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const stale = isChunkLoadError(error);
    return (
      <main className="mx-auto flex min-h-dvh max-w-sm flex-col items-center justify-center gap-4 px-6 text-center" role="alert">
        <div className="text-5xl" aria-hidden>
          {stale ? '✨' : '🎲'}
        </div>
        <h1 className="font-display text-3xl font-semibold">{stale ? 'A new version is ready' : 'Something went wrong'}</h1>
        <p className="text-ink-soft">
          {stale
            ? 'Ludo Social was just updated. Reload to get the latest version — your seat in any game is kept.'
            : 'Sorry about that. Reloading usually fixes it, and you’ll rejoin your room automatically.'}
        </p>
        <div className="mt-2 grid w-full gap-3">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="h-12 rounded-2xl bg-ink font-extrabold text-paper shadow-press"
          >
            Reload
          </button>
          <a href="/" className="h-12 rounded-2xl border-2 border-ink/90 bg-card font-extrabold leading-[2.75rem] shadow-press">
            Back to home
          </a>
        </div>
      </main>
    );
  }
}
