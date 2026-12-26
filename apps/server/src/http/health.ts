import type { HealthResponse } from '@domino/protocol';
import type { FastifyInstance } from 'fastify';

export interface HealthMetricsProvider {
  getRoomsCount(): number | Promise<number>;
  getConnectionsCount(): number | Promise<number>;
}

export interface HealthStatusResponse extends HealthResponse {
  status: 'ok';
  uptimeSec: number;
  rooms: number;
  connections: number;
}

const defaultMetricsProvider: HealthMetricsProvider = {
  getRoomsCount: () => 0,
  getConnectionsCount: () => 0,
};

/** Registers the GET /api/health endpoint. */
export function registerHealthRoutes(
  app: FastifyInstance,
  metrics: HealthMetricsProvider = defaultMetricsProvider,
): void {
  app.get('/api/health', async (): Promise<HealthStatusResponse> => {
    return {
      ok: true,
      status: 'ok',
      uptimeSec: Math.floor(process.uptime()),
      rooms: await metrics.getRoomsCount(),
      connections: await metrics.getConnectionsCount(),
    };
  });
}
