import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function isApiOrWsPath(pathname: string): boolean {
  return (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/ws' ||
    pathname.startsWith('/ws/')
  );
}

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] ?? 'application/octet-stream';
}

function isWithinRoot(rootDir: string, candidatePath: string): boolean {
  return candidatePath === rootDir || candidatePath.startsWith(`${rootDir}${path.sep}`);
}

async function tryStatFile(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

async function sendStaticFile(
  reply: FastifyReply,
  rootDir: string,
  filePath: string,
): Promise<FastifyReply> {
  // Resolve symlinks when checking the target file so links cannot escape staticDir.
  const [realRoot, realFile] = await Promise.all([
    fs.realpath(rootDir),
    fs.realpath(filePath),
  ]);
  if (!isWithinRoot(realRoot, realFile)) {
    return reply.code(403).send({
      error: { code: 'FORBIDDEN', message: 'Forbidden' },
    });
  }

  const content = await fs.readFile(realFile);
  reply.header('Content-Type', getMimeType(realFile));
  if (path.extname(realFile).toLowerCase() === '.html') {
    reply.header('Cache-Control', 'no-cache');
  }
  return reply.code(200).send(content);
}

/** Registers static asset serving and SPA fallback for built frontend files. */
export function registerStaticRoutes(app: FastifyInstance, staticDir: string): void {
  const rootDir = path.resolve(staticDir);

  app.setNotFoundHandler(async (request, reply) => {
    const rawPathname = request.url.split('?')[0] ?? '/';

    let decodedPathname: string;
    try {
      decodedPathname = decodeURIComponent(rawPathname);
    } catch {
      return reply.code(400).send({
        error: { code: 'INVALID_PATH', message: 'Malformed request path' },
      });
    }

    if (decodedPathname.includes('\0') || decodedPathname.includes('\\')) {
      return reply.code(400).send({
        error: { code: 'INVALID_PATH', message: 'Malformed request path' },
      });
    }

    if (isApiOrWsPath(decodedPathname) || (request.method !== 'GET' && request.method !== 'HEAD')) {
      return reply.code(404).send({
        error: { code: 'NOT_FOUND', message: 'Not found' },
      });
    }

    const relativePath = decodedPathname.replace(/^\/+/, '');
    const targetPath = path.resolve(rootDir, relativePath || 'index.html');

    if (!isWithinRoot(rootDir, targetPath)) {
      return reply.code(403).send({
        error: { code: 'FORBIDDEN', message: 'Forbidden' },
      });
    }

    if (await tryStatFile(targetPath)) {
      return sendStaticFile(reply, rootDir, targetPath);
    }

    const indexPath = path.join(rootDir, 'index.html');
    if (await tryStatFile(indexPath)) {
      return sendStaticFile(reply, rootDir, indexPath);
    }

    return reply.code(404).send({
      error: { code: 'NOT_FOUND', message: 'Not found' },
    });
  });
}
