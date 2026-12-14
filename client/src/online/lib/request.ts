import type { AckResult, AppError, ClientToServerEvents } from '@ludo/shared';
import { socket } from '../../lib/socket.ts';

const TIMEOUT_MS = 6_000;

export const OFFLINE_ERROR: AppError = {
  code: 'INTERNAL_ERROR',
  message: 'Can’t reach the game server. Check your connection and try again.',
};

/**
 * Request/acknowledgement helper: emits with a timeout and always resolves to
 * an AckResult, so callers handle "server said no" and "no answer" the same way.
 */
/** The data type an event's acknowledgement carries, read from the shared contract. */
export type AckData<E extends keyof ClientToServerEvents> = ClientToServerEvents[E] extends (
  payload: never,
  ack: (result: AckResult<infer T>) => void,
) => void
  ? T
  : never;

export async function request<E extends keyof ClientToServerEvents>(
  event: E,
  payload: Parameters<ClientToServerEvents[E]>[0],
): Promise<AckResult<AckData<E>>> {
  type T = AckData<E>;
  if (!socket.connected && !socket.active) socket.connect();
  try {
    // The typed overloads don't accept a generic event name; the payload type
    // above still comes from ClientToServerEvents, and the server re-validates it.
    const timed = socket.timeout(TIMEOUT_MS) as unknown as {
      emitWithAck: (event: string, payload: unknown) => Promise<AckResult<T>>;
    };
    return await timed.emitWithAck(event, payload);
  } catch {
    return { ok: false, error: OFFLINE_ERROR };
  }
}
