import type { AckResult, ClientToServerEvents, PongData, ServerToClientEvents } from '@ludo/shared';
import { io as connect, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config/env.ts';
import { startServer, type RunningServer } from '../src/server.ts';

type ClientSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

let server: RunningServer;
let client: ClientSocket;

beforeAll(async () => {
  server = await startServer({ PORT: 0, CLIENT_ORIGIN: ['http://localhost:5173'] });
  client = connect(`http://localhost:${server.port}`, { transports: ['websocket'] });
  await new Promise<void>((resolve, reject) => {
    client.once('connect', resolve);
    client.once('connect_error', reject);
  });
});

afterAll(async () => {
  client.disconnect();
  await server.close();
});

describe('HTTP', () => {
  it('reports health', async () => {
    const res = await request(server.http).get('/health').expect(200);
    expect(res.body).toMatchObject({ status: 'ok', database: 'disabled' });
  });

  it('returns a JSON 404 for unknown routes', async () => {
    const res = await request(server.http).get('/nope').expect(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

describe('Socket.IO', () => {
  it('answers a valid ping', async () => {
    const result = await client.timeout(2000).emitWithAck('system:ping', { sentAt: 123 });
    expect(result).toMatchObject({ ok: true, data: { sentAt: 123 } });
  });

  it('rejects an invalid payload with a validation error', async () => {
    // Deliberately bypass the typed contract to simulate a malicious client.
    const raw = client as unknown as Socket;
    const result = (await raw.timeout(2000).emitWithAck('system:ping', {
      sentAt: 'nope',
    })) as AckResult<PongData>;
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('env', () => {
  it('requires MONGODB_URI in production', () => {
    expect(() => loadEnv({ NODE_ENV: 'production' })).toThrow(/MONGODB_URI/);
  });

  it('parses comma-separated origins', () => {
    const env = loadEnv({ CLIENT_ORIGIN: 'http://a.test, http://b.test' });
    expect(env.CLIENT_ORIGIN).toEqual(['http://a.test', 'http://b.test']);
  });
});
