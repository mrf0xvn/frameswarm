import { stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { findChrome } from './chrome.js';
import { startServer } from './server.js';
import { CrashError, Worker } from './worker.js';

const MAX_CRASHES = 4;

/**
 * @typedef {object} SwarmOptions
 * @property {string} page an HTML file, optionally with a query string, or an http(s) URL
 * @property {string} [root] folder to serve; the current folder when the page is inside it, else the page's own
 * @property {{ width: number, height: number }} size browser window
 * @property {number} timeout milliseconds until a silent page is given up on
 * @property {string} [chrome] browser executable
 * @property {string} [angle] ANGLE backend
 * @property {string[]} [chromeArgs] more switches for the browser
 * @property {Record<string, string>} [files] served next to the page, see `startServer`
 * @property {(level: string, text: string) => void} log
 */

/** A server with the page's files, and the browsers that have the page open. */
export class Swarm {
  /** @type {Map<number, Worker>} */
  #workers = new Map();
  #nextId = 0;
  #crashes = 0;
  #closed = false;
  /** @type {(chrome: import('./chrome.js').Chrome) => void} */
  #meet = () => {};

  /**
   * @param {SwarmOptions} options
   * @param {Awaited<ReturnType<typeof startServer>>} server
   * @param {string} url
   */
  constructor(options, server, url) {
    this.options = options;
    this.server = server;
    this.url = url;
    this.chrome = options.chrome ?? findChrome();
    /** What the calendar says to every page. */
    this.epoch = Date.now();
    /** What the browsers run on, known once the first one is up. @type {Promise<string>} */
    this.identity = new Promise((resolve) => (this.#meet = (chrome) => void chrome.identity().then(resolve, () => {})));
  }

  /** @param {SwarmOptions} options */
  static async open(options) {
    const { root, path } = await locate(options.page, options.root);
    /** @type {Swarm} */
    let swarm;
    const server = await startServer({
      root,
      files: options.files,
      onsocket: (id, socket) => {
        const worker = swarm.#workers.get(Number(id));
        if (worker) worker.attach(socket);
        else socket.close();
      },
    });
    swarm = new Swarm(options, server, root === null ? path : server.origin + path);
    return swarm;
  }

  /**
   * Starts a browser and opens the page. When the browser dies on the way, another one takes its place.
   * @param {object} page configuration for the runtime inside the page
   * @param {number} slot which of the browser profiles to prefer
   */
  async launch(page, slot) {
    for (;;) {
      const id = this.#nextId++;
      const { size: viewport, timeout, angle, chromeArgs, log } = this.options;
      const { url, chrome } = this;
      const worker = new Worker(id, { url, socketUrl: this.server.socketUrl, viewport, timeout, page: { ...page, epoch: this.epoch }, chrome, slot, angle, chromeArgs });
      if (id === 0) worker.onlog = log; // they all run the same page and would say the same things
      worker.onbrowser = this.#meet;
      this.#workers.set(id, worker);
      try {
        return { worker, info: await worker.start() };
      } catch (error) {
        await this.retire(worker);
        if (this.#closed) throw error;
        this.excuse(error);
      }
    }
  }

  /**
   * Lets a few crashes pass. Throws the error when it is something else, or when there have been too many.
   * @param {unknown} error
   */
  excuse(error) {
    if (!(error instanceof CrashError)) throw error;
    if (++this.#crashes > MAX_CRASHES) {
      throw new Error(`The browsers keep dying (${error.message}). If memory or video memory is short, use fewer workers.`);
    }
    this.options.log('warning', `${error.message.replace(/\.$/, '')}. Starting another browser.`);
  }

  /** @param {Worker} worker */
  async retire(worker) {
    await worker.close();
    this.#workers.delete(worker.id);
  }

  async close() {
    this.#closed = true;
    await Promise.all([...this.#workers.values()].map((worker) => this.retire(worker)));
    this.server.close();
  }
}

/**
 * @param {string} page
 * @param {string} [root]
 * @returns {Promise<{ root: string | null, path: string }>} the folder to serve and the URL path in it, or the page's own URL
 */
async function locate(page, root) {
  if (/^https?:\/\//.test(page)) return { root: null, path: page };
  const [, name, query] = /** @type {RegExpExecArray} */ (/^([^?#]*)(.*)$/s.exec(page));
  let file = resolve(name);
  const info = await stat(file).catch(() => null);
  if (!info) throw new Error(`No such page: ${file}`);
  if (info.isDirectory()) file = resolve(file, 'index.html');
  const folder = root ? resolve(root) : isInside(process.cwd(), file) ? process.cwd() : dirname(file);
  if (!isInside(folder, file)) throw new Error(`${basename(file)} is outside of the root folder ${folder}`);
  return { root: folder, path: '/' + relative(folder, file).split(sep).map(encodeURIComponent).join('/') + query };
}

/**
 * @param {string} folder
 * @param {string} file
 */
function isInside(folder, file) {
  const path = relative(folder, file);
  return !path.startsWith('..') && !isAbsolute(path);
}
