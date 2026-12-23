import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { pipeline } from 'node:stream';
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
  const used = new Set();
  for (const file of Object.values(files)) used.add(identify(await stat(file, { bigint: true }), file));

  let host = '';
  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   */
  async function answer(request, response) {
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
    const info = file ? await stat(file, { bigint: true }).catch(() => null) : null;
    if (!file || !info?.isFile()) {
      response.writeHead(path === '/favicon.ico' ? 204 : 404).end(); // browsers ask for an icon on their own
      return;
    }
    used.add(identify(info, file));
    const headers = {
      'Content-Type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store', // the port is a new one every time, so a cached copy would never be used again
    };
    const size = Number(info.size);
    const [, first, last] = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '') ?? [];
    const isRange = first !== undefined && !(last && Number(last) < Number(first)); // "5-4" counts as not asked for
    const start = isRange ? Number(first) : 0;
    const end = isRange && last ? Math.min(Number(last), size - 1) : size - 1;
    if (isRange && start >= size) {
      response.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
      return;
    }
    response.writeHead(isRange ? 206 : 200, {
      ...headers,
      'Content-Length': size ? end - start + 1 : 0,
      ...(isRange && { 'Content-Range': `bytes ${start}-${end}/${size}` }),
    });
    if (request.method === 'HEAD' || !size) response.end();
    else pipeline(createReadStream(file, { start, end }), response, () => {}); // closes the file, too, when the browser has seen enough
  }
  const server = createServer((request, response) => void answer(request, response).catch(() => response.destroy()));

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
    /** Whether the page has loaded this file. @param {string} file */
    uses: async (file) => {
      const info = await stat(file, { bigint: true }).catch(() => null);
      return info !== null && used.has(identify(info, file));
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/**
 * A file can have many names, through links and through upper and lower case, but only one number on its disk. Some network
 * drives have no such numbers.
 * @param {import('node:fs').BigIntStats} info
 * @param {string} file
 */
const identify = ({ dev, ino }, file) => (ino ? `${dev}:${ino}` : resolve(file).toLowerCase());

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
