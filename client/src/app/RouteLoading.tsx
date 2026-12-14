/** Shown while a page's code downloads (usually a fraction of a second). */
export function RouteLoading() {
  return (
    <div className="flex min-h-dvh items-center justify-center" role="status" aria-live="polite">
      <div className="size-12 animate-spin rounded-2xl border-[3px] border-ink bg-card shadow-[0_3px_0_var(--color-ink)] [animation-duration:1.4s]" aria-hidden />
      <span className="sr-only">Loading…</span>
    </div>
  );
}
