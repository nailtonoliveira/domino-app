import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './app.js';
import { loadConfig } from './config.js';
import { getLanUrls } from './infra/network.js';

function rawHttpGet(
  port: number,
  rawPath: string,
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'GET',
        path: rawPath,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('B1 server skeleton', () => {
  describe('loadConfig', () => {
    it('loads default values when env is empty', () => {
      const config = loadConfig({});

      expect(config.port).toBe(3000);
      expect(config.host).toBe('0.0.0.0');
      expect(config.dbPath).toBe('./data/domino.sqlite');
      expect(config.allowedOrigins).toEqual([]);
      expect(config.reconnectGraceSeconds).toBe(60);
      expect(config.hostMigrateSeconds).toBe(15);
      expect(config.roomRetentionHours).toBe(24);
      expect(config.logLevel).toBe('info');
      expect(config.trustProxy).toBe(false);
      expect(config.staticDir).toMatch(/apps\/web\/dist$/);
    });

    it('parses custom environment overrides', () => {
      const config = loadConfig({
        PORT: '8080',
        HOST: '127.0.0.1',
        DB_PATH: '',
        ALLOWED_ORIGINS: 'http://localhost:5173, https://domino.example.com/path',
        RECONNECT_GRACE_SECONDS: '90',
        HOST_MIGRATE_SECONDS: '20',
        ROOM_RETENTION_HOURS: '12',
        LOG_LEVEL: 'debug',
        TRUST_PROXY: 'true',
        STATIC_DIR: '/tmp/custom-dist',
      });

      expect(config.port).toBe(8080);
      expect(config.host).toBe('127.0.0.1');
      expect(config.dbPath).toBe('');
      expect(config.allowedOrigins).toEqual([
        'http://localhost:5173',
        'https://domino.example.com',
      ]);
      expect(config.reconnectGraceSeconds).toBe(90);
      expect(config.hostMigrateSeconds).toBe(20);
      expect(config.roomRetentionHours).toBe(12);
      expect(config.logLevel).toBe('debug');
      expect(config.trustProxy).toBe(true);
      expect(config.staticDir).toBe(path.resolve('/tmp/custom-dist'));
    });

    it.each(['abc', '0', '-1', '65536', '3000.5'])('rejects invalid PORT %s', (badPort) => {
      expect(() => loadConfig({ PORT: badPort })).toThrow(/Invalid PORT/);
    });

    it('rejects invalid LOG_LEVEL and TRUST_PROXY', () => {
      expect(() => loadConfig({ LOG_LEVEL: 'verbose' })).toThrow(/Invalid LOG_LEVEL/);
      expect(() => loadConfig({ TRUST_PROXY: 'maybe' })).toThrow(/Invalid TRUST_PROXY/);
      expect(() => loadConfig({ ALLOWED_ORIGINS: 'not-a-url' })).toThrow(/Invalid ALLOWED_ORIGINS/);
    });
  });

  describe('getLanUrls', () => {
    const mockInterfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = {
      lo: [
        {
          address: '127.0.0.1',
          netmask: '255.0.0.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:00',
          internal: true,
          cidr: '127.0.0.1/8',
        },
      ],
      eth0: [
        {
          address: 'fe80::1',
          netmask: 'ffff:ffff:ffff:ffff::',
          family: 'IPv6',
          mac: '00:11:22:33:44:55',
          internal: false,
          cidr: 'fe80::1/64',
          scopeid: 0,
        },
        {
          address: '192.168.1.42',
          netmask: '255.255.255.0',
          family: 'IPv4',
          mac: '00:11:22:33:44:55',
          internal: false,
          cidr: '192.168.1.42/24',
        },
      ],
      wlan0: [
        {
          address: '10.0.0.15',
          netmask: '255.255.255.0',
          family: 'IPv4',
          mac: '66:77:88:99:aa:bb',
          internal: false,
          cidr: '10.0.0.15/24',
        },
      ],
    };

    it('formats IPv4 non-internal addresses when bound to wildcard host', () => {
      expect(getLanUrls(3000, '0.0.0.0', mockInterfaces)).toEqual([
        'http://192.168.1.42:3000',
        'http://10.0.0.15:3000',
      ]);
    });

    it('returns empty list for loopback host and direct URL for explicit IP', () => {
      expect(getLanUrls(3000, '127.0.0.1', mockInterfaces)).toEqual([]);
      expect(getLanUrls(4000, '192.168.1.99', mockInterfaces)).toEqual([
        'http://192.168.1.99:4000',
      ]);
    });
  });

  describe('HTTP routes, security headers, static serving, and logging redaction', () => {
    let tempParentDir = '';
    let staticDir = '';

    beforeAll(async () => {
      tempParentDir = await fs.mkdtemp(path.join(os.tmpdir(), 'domino-b1-'));
      staticDir = path.join(tempParentDir, 'dist');
      await fs.mkdir(path.join(staticDir, 'assets'), { recursive: true });
      await fs.writeFile(path.join(tempParentDir, 'secret.txt'), 'TOP_SECRET_OUTSIDE');
      await fs.writeFile(path.join(staticDir, 'index.html'), '<!doctype html><html><body>Domino</body></html>');
      await fs.writeFile(path.join(staticDir, 'assets', 'app.js'), 'console.log("ok");');
    });

    afterAll(async () => {
      if (tempParentDir) {
        await fs.rm(tempParentDir, { recursive: true, force: true });
      }
    });

    it('serves GET /api/health with security headers', async () => {
      const config = loadConfig({ STATIC_DIR: staticDir });
      const app = await buildServer(config, {
        logger: false,
        metrics: { getRoomsCount: () => 2, getConnectionsCount: () => 5 },
      });

      try {
        const res = await app.inject({ method: 'GET', url: '/api/health' });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({
          ok: true,
          status: 'ok',
          uptimeSec: expect.any(Number),
          rooms: 2,
          connections: 5,
        });

        expect(res.headers['content-security-policy']).toContain("script-src 'self'");
        expect(res.headers['content-security-policy']).not.toMatch(/script-src[^;]*'unsafe-inline'/);
        expect(res.headers['x-content-type-options']).toBe('nosniff');
        expect(res.headers['referrer-policy']).toBe('no-referrer');
        expect(res.headers['x-frame-options']).toBe('DENY');
      } finally {
        await app.close();
      }
    });

    it('serves static assets, SPA fallback for /room/ABC, and blocks path traversal', async () => {
      const config = loadConfig({ STATIC_DIR: staticDir });
      const app = await buildServer(config, { logger: false });

      try {
        const rootRes = await app.inject({ method: 'GET', url: '/' });
        expect(rootRes.statusCode).toBe(200);
        expect(rootRes.headers['content-type']).toContain('text/html');
        expect(rootRes.body).toContain('Domino');

        const jsRes = await app.inject({ method: 'GET', url: '/assets/app.js' });
        expect(jsRes.statusCode).toBe(200);
        expect(jsRes.headers['content-type']).toContain('application/javascript');
        expect(jsRes.body).toContain('console.log("ok")');

        const spaRes = await app.inject({ method: 'GET', url: '/room/ABC' });
        expect(spaRes.statusCode).toBe(200);
        expect(spaRes.headers['content-type']).toContain('text/html');
        expect(spaRes.body).toContain('Domino');

        const apiMiss = await app.inject({ method: 'GET', url: '/api/missing' });
        expect(apiMiss.statusCode).toBe(404);

        const wsMiss = await app.inject({ method: 'GET', url: '/ws/missing' });
        expect(wsMiss.statusCode).toBe(404);

        const encodedTraversal = await app.inject({
          method: 'GET',
          url: '/%2e%2e%2fsecret.txt',
        });
        expect(encodedTraversal.statusCode).toBe(403);
        expect(encodedTraversal.body).not.toContain('TOP_SECRET_OUTSIDE');
        expect(encodedTraversal.body).not.toContain('Domino');

        const address = await app.listen({ port: 0, host: '127.0.0.1' });
        const listeningPort = Number(new URL(address).port);

        for (const traversalUrl of [
          '/../secret.txt',
          '/%2e%2e/secret.txt',
          '/assets/../../secret.txt',
        ]) {
          const res = await rawHttpGet(listeningPort, traversalUrl);
          expect(res.statusCode).toBe(403);
          expect(res.body).not.toContain('TOP_SECRET_OUTSIDE');
          expect(res.body).not.toContain('Domino');
        }
      } finally {
        await app.close();
      }
    });

    it('returns 404 cleanly when staticDir does not exist', async () => {
      const config = loadConfig({ STATIC_DIR: path.join(tempParentDir, 'non-existent-dist') });
      const app = await buildServer(config, { logger: false });

      try {
        const res = await app.inject({ method: 'GET', url: '/room/ABC' });
        expect(res.statusCode).toBe(404);
        expect(res.headers['x-content-type-options']).toBe('nosniff');
      } finally {
        await app.close();
      }
    });

    it('redacts secrets and hands in structured pino logs', async () => {
      const chunks: string[] = [];
      const stream = new PassThrough();
      stream.on('data', (chunk: Buffer) => {
        chunks.push(chunk.toString('utf8'));
      });

      const config = loadConfig({ STATIC_DIR: staticDir, LOG_LEVEL: 'info' });
      const app = await buildServer(config, {
        logger: { level: 'info', stream },
      });

      try {
        app.log.info(
          {
            password: 'my-room-password',
            token: 'secret-player-token',
            authorization: 'Bearer xyz',
            cookie: 'session=abc',
            player: {
              token: 'nested-token',
              hand: ['6-6', '5-5'],
              tiles: ['4-4'],
            },
          },
          'sensitive payload test',
        );
      } finally {
        await app.close();
      }

      const output = chunks.join('');
      expect(output).toContain('sensitive payload test');
      expect(output).toContain('[REDACTED]');
      expect(output).not.toContain('my-room-password');
      expect(output).not.toContain('secret-player-token');
      expect(output).not.toContain('Bearer xyz');
      expect(output).not.toContain('session=abc');
      expect(output).not.toContain('nested-token');
      expect(output).not.toContain('6-6');
      expect(output).not.toContain('4-4');
    });
  });
});
