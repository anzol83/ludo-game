import { FORFEIT_AFTER_MS, TURN_TIMEOUT_MS } from '@ludo/shared';
import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

/**
 * Allowed browser origins. Exact origins, or a `*` inside the hostname for
 * preview deployments (e.g. `https://ludo-social-*-team.vercel.app`). The `*`
 * only ever matches letters, digits and dashes within one label, so it can't
 * be stretched to another domain.
 */
const originList = z
  .string()
  .transform((value) => normalizeOrigins(value))
  .pipe(
    z
      .array(
        z
          .string()
          .regex(/^https?:\/\/[a-z0-9*.-]+(:\d+)?$/i, 'Each origin must look like https://example.com (no path)')
          .refine((o) => o !== '*' && !/^https?:\/\/\*/.test(o) && !/\*\.\*/.test(o), 'Wildcards are only allowed inside a hostname label'),
      )
      .min(1),
  );

/**
 * Splits and normalizes CLIENT_ORIGIN the one way every check uses: entries are
 * trimmed, wrapping quotes pasted from a .env file are removed, trailing slashes
 * dropped, scheme and host lowercased (browsers send them lowercase), duplicates removed.
 */
export function normalizeOrigins(value: string): string[] {
  const origins = value
    .split(',')
    .map((origin) =>
      origin
        .trim()
        .replace(/^(['"])(.*)\1$/, '$2')
        .trim()
        .replace(/\/+$/, '')
        .toLowerCase(),
    )
    .filter((origin) => origin.length > 0);
  return [...new Set(origins)];
}

const DEV_CLIENT_ORIGIN = ['http://localhost:5173'];

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    /** Required in production; development and tests fall back to the Vite dev server. */
    CLIENT_ORIGIN: originList.optional(),
    MONGODB_URI: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value === '' ? undefined : value)),
    /**
     * Time for each decision (roll, then move) before the turn is skipped —
     * for every player, connected or not. AWAY_TURN_MS is the old name and is
     * still read if TURN_TIMEOUT_MS isn't set.
     */
    TURN_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(2 * 60_000).optional(),
    AWAY_TURN_MS: z.coerce.number().int().min(1_000).max(2 * 60_000).optional(),
    /** Two-player games: how long the opponent must be Away before a forfeit may be claimed. */
    FORFEIT_AFTER_MS: z.coerce.number().int().min(1_000).max(60 * 60_000).default(FORFEIT_AFTER_MS),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).optional(),
    LOG_FORMAT: z.enum(['json', 'pretty']).optional(),
    /**
     * How many proxies sit in front of the server (Render, Railway, Fly: 1).
     * The client IP is read that many entries from the right of X-Forwarded-For;
     * entries further left are client-supplied and ignored. 0 ignores the header.
     * `true`/`false` are accepted as 1/0.
     */
    TRUST_PROXY: z
      .union([bool.transform((v) => (v ? 1 : 0)), z.coerce.number().int().min(0).max(5)])
      .default(0),
    /** Refuse new rooms beyond this many open rooms (protects memory). */
    MAX_ROOMS: z.coerce.number().int().min(1).default(5_000),
    MAX_CONNECTIONS_PER_IP: z.coerce.number().int().min(1).default(20),
    /** Rooms one IP may create per 10 minutes. */
    ROOM_CREATES_PER_IP: z.coerce.number().int().min(1).default(20),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
    if (env.MONGODB_URI === undefined) {
      ctx.addIssue({ code: 'custom', path: ['MONGODB_URI'], message: 'MONGODB_URI is required in production' });
    }
    // No silent fallback: a production server must be told which site may connect.
    if (env.CLIENT_ORIGIN === undefined) {
      ctx.addIssue({ code: 'custom', path: ['CLIENT_ORIGIN'], message: 'CLIENT_ORIGIN is required in production (e.g. https://your-site.vercel.app)' });
      return;
    }
    for (const origin of env.CLIENT_ORIGIN) {
      if (!origin.startsWith('https://')) {
        ctx.addIssue({ code: 'custom', path: ['CLIENT_ORIGIN'], message: `Production origins must use https: ${origin}` });
      }
    }
  })
  .transform(({ AWAY_TURN_MS, TURN_TIMEOUT_MS: turnTimeout, CLIENT_ORIGIN, ...env }) => ({
    ...env,
    CLIENT_ORIGIN: CLIENT_ORIGIN ?? DEV_CLIENT_ORIGIN,
    TURN_TIMEOUT_MS: turnTimeout ?? AWAY_TURN_MS ?? TURN_TIMEOUT_MS,
  }));

export type Env = z.infer<typeof envSchema>;

/** Parses and validates process env. Throws a readable error listing every problem. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new Error(`Invalid environment configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

/** Builds an origin check from CLIENT_ORIGIN entries (exact or single-label wildcard). */
export function originMatcher(origins: readonly string[]): (origin: string | undefined) => boolean {
  const exact = new Set(origins.filter((o) => !o.includes('*')).map((o) => o.toLowerCase()));
  const patterns = origins
    .filter((o) => o.includes('*'))
    .map((o) => new RegExp(`^${o.toLowerCase().replace(/[.+?^${}()|[\]\\/]/g, '\\$&').replace(/\*/g, '[a-z0-9-]+')}$`));
  return (origin) => {
    if (!origin) return false;
    const value = origin.toLowerCase();
    return exact.has(value) || patterns.some((re) => re.test(value));
  };
}
