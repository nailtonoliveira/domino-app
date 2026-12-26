import { buildApp } from './app.js';

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '0.0.0.0';
const logLevel = process.env.LOG_LEVEL || 'info';

const app = await buildApp({ logger: { level: logLevel } });

const shutdown = async (): Promise<void> => {
  await app.close();
  process.exit(0);
};

process.on('SIGINT', () => {
  void shutdown();
});
process.on('SIGTERM', () => {
  void shutdown();
});

await app.listen({ port, host });
