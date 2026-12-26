import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';

describe('@domino/server', () => {
  const appPromise = buildApp({ logger: false });

  afterAll(async () => {
    const app = await appPromise;
    await app.close();
  });

  it('GET /api/health returns 200 and health payload', async () => {
    const app = await appPromise;
    const response = await app.inject({
      method: 'GET',
      url: '/api/health',
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      ok: true,
      status: 'ok',
      uptimeSec: expect.any(Number),
      rooms: 0,
      connections: 0,
    });
  });
});
