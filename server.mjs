import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const host = '127.0.0.1';
const portText = process.argv[2] ?? '8000';
const port = Number(portText);
if (!/^\d+$/.test(portText) || port > 65535) {
  console.error('Port must be an integer from 0 to 65535 (0 selects a free port).');
  process.exit(1);
}

const publicRoot = join(await realpath(fileURLToPath(new URL('.', import.meta.url))), 'app');
if ((await realpath(publicRoot)) !== publicRoot) throw new Error('The app directory must not be a symlink.');

const types = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
]);

function assetPath(target) {
  // Check raw segments before URL or filesystem canonicalization can hide traversal.
  const path = target.split('?', 1)[0];
  if (path === '/') return join(publicRoot, 'index.html');
  if (!path.startsWith('/')) return;
  let segments;
  try {
    segments = path.slice(1).split('/').map(decodeURIComponent);
  } catch {
    return;
  }
  if (
    segments.some(
      (part) =>
        !part ||
        part.startsWith('.') ||
        /[/\\:]/.test(part) ||
        [...part].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127),
    )
  )
    return;
  return join(publicRoot, ...segments);
}

const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  const send = (status, type, body) => {
    response.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) });
    response.end(request.method === 'HEAD' ? undefined : body);
  };
  const plain = 'text/plain; charset=utf-8';
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD');
    return send(405, plain, 'Method not allowed\n');
  }
  const file = assetPath(request.url);
  if (!file) return send(404, plain, 'Not found\n');
  let body;
  let length;
  try {
    // This loopback server assumes a trusted app tree. The check and open are separate,
    // so no process may swap directories in the asset path between them.
    if ((await realpath(file)) !== file) return send(404, plain, 'Not found\n');
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile()) return send(404, plain, 'Not found\n');
      if (request.method !== 'HEAD') body = await handle.readFile();
      length = body?.length ?? info.size;
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return send(404, plain, 'Not found\n');
    return send(500, plain, 'Unable to read asset\n');
  }
  response.writeHead(200, {
    'Content-Type': types.get(extname(file).toLowerCase()) ?? 'application/octet-stream',
    'Content-Length': length,
  });
  response.end(body);
});

server.on('error', (error) => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${port} is already in use on ${host}.` : error.message);
  process.exitCode = 1;
});
server.listen(port, host, () => console.log(`Serving at http://${host}:${server.address().port}/`));
