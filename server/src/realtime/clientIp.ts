import type { IncomingHttpHeaders } from 'node:http';

/**
 * The caller's IP, for per-IP limits.
 *
 * Every proxy *appends* the address it received the request from to
 * X-Forwarded-For, and a client can put anything it likes in front:
 *
 *     X-Forwarded-For: <anything the client sent>, <client IP as seen by our proxy>
 *     socket peer:     <our proxy>
 *
 * So only the last `trustedHops` addresses of [...X-Forwarded-For, peer] were
 * written by proxies we run behind. With one trusted proxy (Render, Railway,
 * Fly) the client is the last header entry; everything to its left is
 * unverified and ignored. With 0 trusted hops the header is ignored entirely.
 * This is the same rule as Express's numeric `trust proxy` setting, which the
 * HTTP app uses, so HTTP and sockets always agree.
 */
export function clientIp(headers: IncomingHttpHeaders, remoteAddress: string | undefined, trustedHops: number): string {
  const peer = normalize(remoteAddress) ?? 'unknown';
  if (trustedHops <= 0) return peer;
  const header = headers['x-forwarded-for'];
  const forwarded = (Array.isArray(header) ? header : [header])
    .flatMap((value) => (value ?? '').split(','))
    .map((entry) => normalize(entry.trim()))
    .filter((entry): entry is string => entry !== null);
  const chain = [...forwarded, peer];
  // chain.at(-1) is our nearest proxy; each trusted hop vouches for the address one step further left.
  return chain[Math.max(chain.length - 1 - trustedHops, 0)]!;
}

/** "::ffff:1.2.3.4" → "1.2.3.4", so one client never counts as two. Empty → null. */
function normalize(address: string | undefined): string | null {
  if (!address) return null;
  return address.startsWith('::ffff:') && address.includes('.') ? address.slice(7) : address;
}

/** Sliding-window counter per key (e.g. room creations per IP). */
export class KeyedRateLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  allow(key: string): boolean {
    const now = this.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }

  /** Drops keys with no recent hits (call periodically). */
  prune(): void {
    const now = this.now();
    for (const [key, times] of this.hits) {
      if (times.every((t) => now - t >= this.windowMs)) this.hits.delete(key);
    }
  }
}
