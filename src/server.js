import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { acceptWebSocket } from './websocket.js';

/** @type {Record<string, string>} */
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.gltf': 'model/gltf+json',
  '.glb': 'model/gltf-binary',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

/**
 * Serves the page's folder on 127.0.0.1 and takes the frames back over WebSockets.
 *
 * What does not belong to the page (the sockets and `files`) lives under a random path, so that no other page open
 * on this machine can feed frames into a render or read the soundtrack.
 *
 * @param {{ root: string | null, files?: Record<string, string>, onsocket: (id: string, socket: import('./websocket.js').WebSocketConnection) => void }} options
 *   `files` maps a name to an absolute path served as `<secret>/<name>`
 */
export async function startServer({ root, files = {}, onsocket }) {
  const secret = `/__frameswarm-${randomBytes(16).toString('hex')}`;
  /** Every file that has been asked for. */
  const used = new Set(Object.values(files).map(nameOf));

  let host = '';
  const server = createServer(async (request, response) => {
    if (request.headers.host !== host) {
      response.writeHead(403).end(); // another site whose name was pointed at this address
      return;
    }
    if (request.url === `${secret}/`) {
      response.writeHead(200, { 'Content-Type': TYPES['.html'] }).end('<!doctype html><title>frameswarm</title>');
      return;
    }
    const path = pathOf(request.url);
    const own = path?.startsWith(secret + '/') ? files[path.slice(secret.length + 1)] : undefined;
    const file = own ?? (root && path && inside(root, path));
    const info = file ? await stat(file).catch(() => null) : null;
    if (!file || !info?.isFile()) {
      response.writeHead(path === '/favicon.ico' ? 204 : 404).end(); // browsers ask for an icon on their own
      return;
    }
    used.add(nameOf(file));
    const headers = {
      'Content-Type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store', // the port is a new one every time, so a cached copy would never be used again
    };
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range || '');
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1;
    if (range && start >= info.size) {
      response.writeHead(416, { 'Content-Range': `bytes */${info.size}` }).end();
      return;
    }
    response.writeHead(range ? 206 : 200, {
      ...headers,
      'Content-Length': info.size ? end - start + 1 : 0,
      ...(range && { 'Content-Range': `bytes ${start}-${end}/${info.size}` }),
    });
    if (request.method === 'HEAD' || !info.size) response.end();
    else
      createReadStream(file, { start, end })
        .on('error', () => response.destroy())
        .pipe(response);
  });

  server.on('upgrade', (request, socket, head) => {
    const path = request.url || '';
    if (!path.startsWith(secret + '/ws/')) {
      socket.destroy();
      return;
    }
    onsocket(path.slice(secret.length + 4), acceptWebSocket(request, socket, head));
  });

  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => done(undefined));
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  host = `127.0.0.1:${port}`;
  return {
    origin: `http://${host}`,
    /** An empty page of the same origin, and the folder `files` are served from. */
    blank: `http://${host}${secret}/`,
    socketUrl: `ws://${host}${secret}/ws/`,
    /** Whether the page has loaded this file. @param {string} file an absolute path */
    uses: (file) => used.has(nameOf(file)),
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** Windows and macOS do not tell upper and lower case apart in file names. @param {string} file */
const nameOf = (file) => (process.platform === 'linux' ? file : file.toLowerCase());

/**
 * The decoded path of a request, or null when it is malformed.
 * @param {string} [url]
 */
function pathOf(url = '/') {
  try {
    return decodeURIComponent(new URL(url, 'http://localhost').pathname);
  } catch {
    return null;
  }
}

/**
 * The file a URL path points to, or null when it leaves `root`.
 * @param {string} root
 * @param {string} path
 */
function inside(root, path) {
  const file = resolve(join(root, path));
  const tail = relative(root, file);
  return tail.startsWith('..') || isAbsolute(tail) ? null : file;
}
