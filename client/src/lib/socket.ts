import type { ClientToServerEvents, ServerToClientEvents } from '@ludo/shared';
import { io, type Socket } from 'socket.io-client';

export type GameSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

/**
 * Single typed socket for the app. In development VITE_SERVER_URL is unset and
 * the socket is same-origin (proxied by Vite); in production it points at the
 * game server. The client never decides game outcomes — it only sends intents
 * and renders server state.
 */
const serverUrl = import.meta.env.VITE_SERVER_URL;

export const socket: GameSocket = serverUrl
  ? io(serverUrl, { autoConnect: false, transports: ['websocket', 'polling'] })
  : io({ autoConnect: false, transports: ['websocket', 'polling'] });

if (import.meta.env.DEV && typeof window !== 'undefined') {
  // Exposed for browser-driven tests (e.g. trying to cheat from devtools); stripped from production.
  (window as unknown as { __ludoSocket?: GameSocket }).__ludoSocket = socket;
}
