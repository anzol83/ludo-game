import cors from 'cors';
import express, { type ErrorRequestHandler, type Express } from 'express';
import helmet from 'helmet';
import { originMatcher } from '../config/env.ts';
import { getDatabaseStatus } from '../db/mongo.ts';
import { clientIp } from '../realtime/clientIp.ts';
import { errorMeta, logger } from '../logger.ts';
import { APP_VERSION } from '../version.ts';

export interface AppOptions {
  origins: readonly string[];
  /** Number of trusted proxy hops in front of the server (see TRUST_PROXY). */
  trustProxy?: number;
  /** Live numbers for the health endpoint. */
  stats?: () => { rooms: number; connections: number };
  /** Whether the server can serve traffic (e.g. database connected). */
  ready?: () => boolean;
  /** Game-serving state, reported by /health and /ready (e.g. waiting_for_lease, ready). */
  gameState?: () => string;
}

export function createApp({ origins, trustProxy = 0, stats, ready, gameState }: AppOptions): Express {
  const app = express();
  const allowed = originMatcher(origins);

  app.disable('x-powered-by');
  // Behind Render/Railway/Fly the proxy terminates TLS. A hop count (not `true`) makes
  // req.ip skip only our own proxies' entries — the same rule the socket limits use.
  if (trustProxy > 0) app.set('trust proxy', trustProxy);
  app.use(helmet());
  app.use(cors({ origin: (origin, cb) => cb(null, origin === undefined || allowed(origin)) }));
  app.use(express.json({ limit: '16kb' }));

  app.use((req, res, next) => {
    if (req.path === '/health' || req.path === '/ready') return next();
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'debug';
      logger[level]('http.request', { method: req.method, path: req.path, status: res.statusCode, ms: Math.round(ms) });
    });
    next();
  });

  /** Liveness: the process is up. Use this for the platform health check. */
  app.get('/health', (_req, res) => {
    res.set('Cache-Control', 'no-store').json({
      status: 'ok',
      version: APP_VERSION,
      uptimeSeconds: Math.round(process.uptime()),
      database: getDatabaseStatus(),
      ...(gameState ? { game: gameState() } : {}),
      ...(stats ? stats() : {}),
    });
  });

  /**
   * The caller's IP as the rate limits see it — for checking TRUST_PROXY after a
   * deploy (see docs/DEPLOYMENT.md). It only ever reveals the caller's own address.
   */
  app.get('/ip', (req, res) => {
    res.set('Cache-Control', 'no-store').json({ ip: clientIp(req.headers, req.socket.remoteAddress, trustProxy), trustedHops: trustProxy });
  });

  /**
   * Readiness: this instance can serve games — the database is up AND it owns the
   * lease with rooms restored. 503 otherwise. Don't use it as the platform health
   * check: a replacement instance is never ready while the old one still runs.
   */
  app.get('/ready', (_req, res) => {
    const ok = ready ? ready() : true;
    res
      .status(ok ? 200 : 503)
      .set('Cache-Control', 'no-store')
      .json({ ready: ok, database: getDatabaseStatus(), ...(gameState ? { game: gameState() } : {}) });
  });

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });

  const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    logger.error('http.unhandled_error', errorMeta(error));
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } });
  };
  app.use(errorHandler);

  return app;
}
