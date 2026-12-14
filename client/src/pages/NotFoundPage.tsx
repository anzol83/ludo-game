import { usePageTitle } from '../app/usePageTitle.ts';
import { Link } from 'react-router';

export function NotFoundPage() {
  usePageTitle('Page not found');
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-4 px-6 text-center">
      <h1 className="font-display text-4xl font-semibold">Off the board</h1>
      <p className="text-ink-soft">That page doesn’t exist.</p>
      <Link to="/" className="font-bold underline underline-offset-4">
        Back home
      </Link>
    </main>
  );
}
