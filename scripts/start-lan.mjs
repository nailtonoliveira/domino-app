import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..');
const webDistIndex = path.join(rootDir, 'apps', 'web', 'dist', 'index.html');
const serverDistDir = path.join(rootDir, 'apps', 'server', 'dist');
const serverEntrypoint = path.join(serverDistDir, 'main.js');

function ensureBuilt() {
  if (fs.existsSync(webDistIndex) && fs.existsSync(serverEntrypoint)) {
    return;
  }
  console.log('Build artifacts missing. Running `npm run build`...');
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const result = spawnSync(npmCmd, ['run', 'build'], {
    cwd: rootDir,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function getLanIpv4Addresses() {
  const interfaces = os.networkInterfaces();
  const ips = new Set();
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal) {
        ips.add(entry.address);
      }
    }
  }
  return [...ips];
}

function buildAllowedOrigins(port, lanIps, existingRaw) {
  const origins = new Set([`http://localhost:${port}`, `http://127.0.0.1:${port}`]);
  for (const ip of lanIps) {
    origins.add(`http://${ip}:${port}`);
  }
  if (existingRaw) {
    for (const item of existingRaw.split(',')) {
      const trimmed = item.trim();
      if (trimmed) {
        origins.add(trimmed);
      }
    }
  }
  return [...origins].join(',');
}

ensureBuilt();

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST?.trim() || '0.0.0.0';
const lanIps = getLanIpv4Addresses();
const lanUrls = lanIps.map((ip) => `http://${ip}:${port}`);
const allowedOrigins = buildAllowedOrigins(port, lanIps, process.env.ALLOWED_ORIGINS);

console.log('');
console.log('==============================================');
console.log('  Domino LAN Server');
console.log('==============================================');
console.log(`  Local:   http://localhost:${port}`);
if (lanUrls.length > 0) {
  for (const url of lanUrls) {
    console.log(`  LAN:     ${url}`);
  }
} else {
  console.log('  LAN:     (no non-internal IPv4 interface detected)');
}
console.log('');
console.log(`  Firewall tip (Linux UFW): sudo ufw allow ${port}/tcp`);
console.log('  Make sure phones are on the same Wi-Fi (no client isolation / guest network).');
console.log('==============================================');
console.log('');

const child = spawn(process.execPath, [serverEntrypoint], {
  cwd: rootDir,
  stdio: 'inherit',
  env: {
    ...process.env,
    HOST: host,
    PORT: String(port),
    ALLOWED_ORIGINS: allowedOrigins,
  },
});

let forwardingSignal = false;

function forwardSignal(signal) {
  if (forwardingSignal) return;
  forwardingSignal = true;
  if (!child.killed) {
    child.kill(signal);
  }
}

process.on('SIGINT', () => forwardSignal('SIGINT'));
process.on('SIGTERM', () => forwardSignal('SIGTERM'));

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
