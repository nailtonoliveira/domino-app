import { buildServer } from './app.js';
import { loadConfig } from './config.js';
import { getLanUrls } from './infra/network.js';

const config = loadConfig();
const app = await buildServer(config);

let shuttingDown = false;

const shutdown = async (signal: string): Promise<void> => {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  app.log.info({ signal }, 'Shutting down server');
  try {
    await app.close();
    process.exit(0);
  } catch (err) {
    app.log.error({ err }, 'Error during server shutdown');
    process.exit(1);
  }
};

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

await app.listen({ host: config.host, port: config.port });

const lanUrls = getLanUrls(config.port, config.host);
console.log(`Domino server listening on http://localhost:${config.port}`);
for (const url of lanUrls) {
  console.log(`  LAN: ${url}`);
}
