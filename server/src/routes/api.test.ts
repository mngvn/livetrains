import { connect, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { TransitService } from '../service.js';
import { registerApi } from './api.js';

const MAX_STREAMS = 2;

/** Just enough of the service for the vehicle routes, with updates sent by hand. */
async function start(vehicleCount = 1) {
  const listeners = new Set<() => void>();
  const vehicles = new Map(
    Array.from({ length: vehicleCount }, (_, i) => [`v${i}`, { id: `v${i}`, routeId: 'a', lat: 0, lon: 0 }]),
  );
  const service = {
    config: {
      agency: { id: 'test', bbox: [-1, -1, 1, 1] },
      planeFeeds: [],
      mock: true,
      rateLimitPerMinute: 0,
      planRateLimitPerMinute: 0,
      maxStreamsPerClient: MAX_STREAMS,
    },
    realtime: { vehicles, tripUpdateVersion: 0, lastVehicleUpdate: 0, alerts: [] },
    onVehiclesUpdated(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as TransitService;

  const app = Fastify({ forceCloseConnections: true });
  await registerApi(app, service);
  await app.listen({ port: 0, host: '127.0.0.1' });
  apps.push(app);
  const { port } = app.server.address() as AddressInfo;
  return { port, listeners, update: () => listeners.forEach((listener) => listener()) };
}

const apps: FastifyInstance[] = [];
const sockets: Socket[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  for (const app of apps.splice(0)) await app.close();
});

describe('query parameters', () => {
  it('refuses one given twice, and leaves no stream slot taken behind it', async () => {
    const { port, listeners } = await start();
    const url = (path: string) => `http://127.0.0.1:${port}${path}`;
    expect((await fetch(url('/api/vehicles?routeId=a&routeId=b'))).status).toBe(400);
    for (let i = 0; i < MAX_STREAMS + 1; i++) {
      const refused = await fetch(url('/api/vehicles/stream?routeId=a&routeId=b'), { signal: AbortSignal.timeout(2_000) });
      expect(refused.status).toBe(400);
      await refused.text();
    }
    const stream = await fetch(url('/api/vehicles/stream?routeId=a'));
    expect(stream.status).toBe(200);
    expect(listeners.size).toBe(1);
    await stream.body!.cancel();
  });
});

describe('vehicle stream', () => {
  it('drops a client that stops reading instead of queueing updates for it', async () => {
    const { port, listeners, update } = await start(5_000);
    const socket = connect(port, '127.0.0.1');
    sockets.push(socket);
    socket.on('error', () => {});
    socket.pause();
    socket.write('GET /api/vehicles/stream HTTP/1.1\r\nHost: test\r\n\r\n');
    await expect.poll(() => listeners.size).toBe(1);
    for (let i = 0; i < 200 && listeners.size > 0; i++) {
      update();
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(listeners.size).toBe(0);
  });
});
