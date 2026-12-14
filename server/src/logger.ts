/**
 * Structured logger.
 *   production (or LOG_FORMAT=json): one JSON object per line — what log
 *     platforms (Render, Railway, Datadog, …) index and search.
 *   development: readable single lines.
 * Messages are short event names ("room.created"); details go in fields.
 * Never log session tokens or player-chosen names.
 */
type Level = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const env = process.env;
const isProduction = env.NODE_ENV === 'production';
const format: 'json' | 'pretty' = env.LOG_FORMAT === 'json' || env.LOG_FORMAT === 'pretty' ? env.LOG_FORMAT : isProduction ? 'json' : 'pretty';
const configured = env.LOG_LEVEL as Level | undefined;
const minLevel: Level =
  configured && configured in LEVEL_ORDER ? configured : env.NODE_ENV === 'test' ? 'warn' : isProduction ? 'info' : 'debug';

type Fields = Record<string, unknown>;

function write(level: Level, msg: string, fields?: Fields): void {
  if (LEVEL_ORDER[level] < LEVEL_ORDER[minLevel]) return;
  const out = level === 'error' ? process.stderr : process.stdout;
  if (format === 'json') {
    out.write(`${JSON.stringify({ time: new Date().toISOString(), level, msg, ...fields })}\n`);
    return;
  }
  const extra = fields && Object.keys(fields).length > 0 ? ` ${JSON.stringify(fields)}` : '';
  out.write(`[${new Date().toISOString()}] ${level.toUpperCase().padEnd(5)} ${msg}${extra}\n`);
}

export const logger = {
  debug: (msg: string, fields?: Fields) => write('debug', msg, fields),
  info: (msg: string, fields?: Fields) => write('info', msg, fields),
  warn: (msg: string, fields?: Fields) => write('warn', msg, fields),
  error: (msg: string, fields?: Fields) => write('error', msg, fields),
};

export function errorMeta(error: unknown): Fields {
  return error instanceof Error ? { error: error.message, stack: error.stack } : { error: String(error) };
}
