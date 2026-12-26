import { buildServer } from './app.js';
import { loadConfig } from './config.js';
import { InMemoryRepository } from './infra/memory.js';
import { getLanUrls } from './infra/network.js';
import { SqliteRepository } from './infra/sqlite.js';

const config = loadConfig();
const sqliteRepo = config.dbPath ? new SqliteRepository(config.dbPath) : null;
const repo = sqliteRepo ?? new InMemoryRepository();

let app: Awaited<ReturnType<typeof buildServer>>;
try {
  app = await buildServer(config, { repo });
} catch (err) {
  sqliteRepo?.close();
  throw err;
}

let shuttingDown = false;

const shutdown = async (signal: string): Promise<void> => {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  app.log.info({ signal }, 'Shutting down server');
  try {
    await app.close();
    sqliteRepo?.close();
    process.exit(0);
  } catch (err) {
    app.log.error({ err }, 'Error during server shutdown');
    sqliteRepo?.close();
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
