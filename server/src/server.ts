import { createServer, type Server as HttpServer } from 'node:http';
import type { Env } from './config/env.ts';
import { createApp } from './http/app.ts';
import { createSocketServer, type GameServer, type SocketServerOptions } from './realtime/socket.ts';
import type { RoomService } from './rooms/roomService.ts';

export interface RunningServer {
  http: HttpServer;
  io: GameServer;
  rooms: RoomService;
  sweep: () => void;
  resumeRooms: () => void;
  /** Stop accepting connections and requests (see SocketServerHandle.drain). */
  drain: () => void;
  port: number;
  close: () => Promise<void>;
}

export interface StartOptions extends SocketServerOptions {
  /** Readiness check for /ready (e.g. database connected and game ready). */
  ready?: () => boolean;
  /** Game-serving state for /health and /ready. */
  gameState?: () => string;
}

/** Builds and starts HTTP + Socket.IO. Used by the entrypoint and by tests (port 0). */
export async function startServer(
  env: Pick<Env, 'CLIENT_ORIGIN' | 'PORT'> & Partial<Pick<Env, 'TRUST_PROXY'>>,
  options: StartOptions = {},
): Promise<RunningServer> {
  let socketHandle: ReturnType<typeof createSocketServer> | null = null;
  const app = createApp({
    origins: env.CLIENT_ORIGIN,
    trustProxy: env.TRUST_PROXY ?? 0,
    stats: () => ({ rooms: socketHandle?.rooms.size ?? 0, connections: socketHandle?.connections() ?? 0 }),
    ...(options.ready ? { ready: options.ready } : {}),
    ...(options.gameState ? { gameState: options.gameState } : {}),
  });
  const http = createServer(app);
  socketHandle = createSocketServer(http, env.CLIENT_ORIGIN, options);
  const { io, rooms, sweep, resumeRooms, drain } = socketHandle;

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(env.PORT, () => {
      http.off('error', reject);
      resolve();
    });
  }).catch((error: unknown) => {
    // Never leave a half-built server behind (sweep timer, engine) if listen fails.
    void io.close();
    throw error;
  });

  const address = http.address();
  const port = typeof address === 'object' && address !== null ? address.port : env.PORT;

  return {
    http,
    io,
    rooms,
    sweep,
    resumeRooms,
    drain,
    port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        // io.close() disconnects every socket and closes the underlying HTTP server.
        void io.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
