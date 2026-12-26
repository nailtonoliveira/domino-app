import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HealthResponse } from '@domino/protocol';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';

export interface BuildAppOptions {
  logger?: boolean | { level: string };
}

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const defaultWebDistDir = path.resolve(currentDir, '../../web/dist');

function isApiOrWsPath(url: string): boolean {
  const pathname = url.split('?')[0] ?? url;
  return (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/ws' ||
    pathname.startsWith('/ws/')
  );
}

/** Builds and configures the Fastify application instance. */
export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? false,
  });

  await app.register(fastifyWebsocket);

  app.get('/api/health', async (): Promise<HealthResponse> => {
    return { ok: true };
  });

  if (fs.existsSync(defaultWebDistDir)) {
    await app.register(fastifyStatic, {
      root: defaultWebDistDir,
      prefix: '/',
    });

    app.setNotFoundHandler(async (request, reply) => {
      if (request.method === 'GET' && !isApiOrWsPath(request.url)) {
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({
        error: {
          code: 'NOT_FOUND',
          message: 'Not found',
        },
      });
    });
  }

  return app;
}
