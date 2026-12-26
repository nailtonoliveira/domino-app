import os from 'node:os';

const WILDCARD_HOSTS = new Set(['0.0.0.0', '::', '']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

/** Lists IPv4 LAN URLs (`http://<ip>:<port>`) reachable for the configured bind host. */
export function getLanUrls(
  port: number,
  host = '0.0.0.0',
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): string[] {
  const normalizedHost = host.trim();

  if (LOOPBACK_HOSTS.has(normalizedHost.toLowerCase())) {
    return [];
  }

  if (!WILDCARD_HOSTS.has(normalizedHost)) {
    return [`http://${normalizedHost}:${port}`];
  }

  const urls = new Set<string>();
  for (const entries of Object.values(interfaces)) {
    if (!entries) {
      continue;
    }
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal) {
        urls.add(`http://${entry.address}:${port}`);
      }
    }
  }

  return [...urls];
}
