import { useEffect } from 'react';

const SITE = 'Ludo Social';

/** Sets the browser tab title for a page (and restores the default on leave). */
export function usePageTitle(title: string | null): void {
  useEffect(() => {
    const previous = document.title;
    document.title = title ? `${title} · ${SITE}` : previous;
    return () => {
      document.title = previous;
    };
  }, [title]);
}
