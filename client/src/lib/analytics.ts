import type { BeforeSendEvent } from '@vercel/analytics/react';

/**
 * A room code is the key to a room: anyone holding it can join an open lobby.
 * It must never reach an analytics service, so room URLs are reported as one
 * page, and query strings and fragments (where invite details could ride
 * along) are dropped from every event.
 */
export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/^\/room\/[^/]+/i, '/room/[code]');
    return `${parsed.origin}${path}`;
  } catch {
    return url.replace(/\/room\/[^/?#]+/i, '/room/[code]').replace(/[?#].*$/, '');
  }
}

export function redactAnalyticsEvent(event: BeforeSendEvent): BeforeSendEvent {
  return { ...event, url: redactUrl(event.url) };
}
