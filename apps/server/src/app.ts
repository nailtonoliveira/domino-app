import fastifyWebsocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { loadConfig, type ServerConfig } from './config.js';
import { registerHealthRoutes, type HealthMetricsProvider } from './http/health.js';
import { registerSecurityHeaders } from './http/security.js';
import { registerStaticRoutes } from './http/static.js';

export const LOG_REDACT_PATHS: string[] = [
  'password',
  'token',
  'authorization',
  'cookie',
  'req.headers.authorization',
  'req.headers.cookie',
  '*.password',
  '*.token',
  '*.hand',
  '*.tiles',
];

export interface BuildServerOptions {
  logger?: boolean | { level: string; stream?: NodeJS.WritableStream };
  metrics?: HealthMetricsProvider;
}

export interface BuildAppOptions {
  logger?: boolean | { level: string; stream?: NodeJS.WritableStream };
}

/** Builds and configures the Fastify server instance from a validated ServerConfig. */
export async function buildServer(
  config: ServerConfig,
  options: BuildServerOptions = {},
): Promise<FastifyInstance> {
  const loggerConfig =
    options.logger === false
      ? false
      : {
          level:
            typeof options.logger === 'object' ? options.logger.level : config.logLevel,
          ...(typeof options.logger === 'object' && options.logger.stream
            ? { stream: options.logger.stream }
            : {}),
          redact: {
            paths: LOG_REDACT_PATHS,
            censor: '[REDACTED]',
          },
        };

  const app = Fastify({
    logger: loggerConfig,
    trustProxy: config.trustProxy,
  });

  await app.register(fastifyWebsocket);

  registerSecurityHeaders(app);
  registerHealthRoutes(app, options.metrics);
  registerStaticRoutes(app, config.staticDir);

  return app;
}

/** Convenience wrapper that loads default config and builds the server. */
export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const config = loadConfig();
  return buildServer(config, options);
}
