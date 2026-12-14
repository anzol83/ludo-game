import type { AckResult } from '@ludo/shared';
import { z } from 'zod';

export type Validated<T> = { ok: true; data: T } | { ok: false; failure: AckResult<never> };

/**
 * Validates an untrusted client payload. Every client → server event goes
 * through this before any handler logic runs.
 */
export function validatePayload<S extends z.ZodType>(
  schema: S,
  payload: unknown,
): Validated<z.output<S>> {
  const result = schema.safeParse(payload);
  if (result.success) return { ok: true, data: result.data };
  return {
    ok: false,
    failure: {
      ok: false,
      error: { code: 'VALIDATION_ERROR', message: z.prettifyError(result.error) },
    },
  };
}

/** Guards against clients emitting without an ack callback. */
export function isAck(value: unknown): value is (result: AckResult<unknown>) => void {
  return typeof value === 'function';
}
