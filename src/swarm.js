import { stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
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
  /** How often each line has been said by each browser, and how often it has been passed on. @type {Map<string, { times: number, by: Map<number, number> }>} */
  #said = new Map();
  /** @type {(chrome: import('./chrome.js').Chrome) => void} */
  #meet = () => {};
  /** @type {(reason: Error) => void} */
  #forget = () => {};

  /**
   * @param {SwarmOptions & { chrome: string }} options
   * @param {Awaited<ReturnType<typeof startServer>>} server
   * @param {string} url
   */
  constructor(options, server, url) {
    this.options = options;
    this.server = server;
    this.url = url;
    this.chrome = options.chrome;
    /** What the calendar says to every page. */
    this.epoch = Date.now();
    /** What the browsers run on, known once the first one is up. @type {Promise<string>} */
    this.identity = new Promise((resolve, reject) => {
      this.#meet = (chrome) => void chrome.identity().then(resolve, () => {}); // if it has died already, there will be another one
      this.#forget = reject;
    });
    this.identity.catch(() => {});
  }

  /** @param {SwarmOptions} options */
  static async open(options) {
    const chrome = findChrome(options.chrome);
    const { root, path } = await locate(options.page, options.root);
    // Chrome has no encoder for pages from other machines without https, unless it is told to trust them.
    const trust = root === null ? [`--unsafely-treat-insecure-origin-as-secure=${new URL(path).origin}`] : [];
    const chromeArgs = [...trust, ...(options.chromeArgs ?? [])];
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
    swarm = new Swarm({ ...options, chrome, chromeArgs }, server, root === null ? path : server.origin + path);
    return swarm;
  }

  /**
   * Starts a browser and opens the page. When the browser dies on the way, another one takes its place.
   * @param {object} page configuration for the runtime inside the page
   * @param {number} slot which of the browser profiles to prefer
   */
  async launch(page, slot) {
    for (;;) {
      if (this.#closed) throw new Error('The render has ended');
      const id = this.#nextId++;
      const { size: viewport, timeout, angle, chromeArgs } = this.options;
      const { url, chrome } = this;
      const worker = new Worker(id, {
        url,
        forget: !url.startsWith(this.server.origin), // our own server has a new address every time
        socketUrl: this.server.socketUrl,
        viewport,
        timeout,
        page: { ...page, epoch: this.epoch },
        chrome,
        slot,
        angle,
        chromeArgs,
      });
      worker.onlog = (level, text) => this.#hear(id, level, text);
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
   * All browsers run the same page, and most of what they say is the same. A line is passed on when one of them says it
   * more often than any other has before.
   * @param {number} id
   * @param {string} level
   * @param {string} text
   */
  #hear(id, level, text) {
    const line = `${level} ${text}`;
    const said = this.#said.get(line) ?? { times: 0, by: new Map() };
    this.#said.set(line, said);
    const times = (said.by.get(id) ?? 0) + 1;
    said.by.set(id, times);
    if (times <= said.times) return;
    said.times = times;
    this.options.log(level, text);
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
    this.#forget(new Error('The render has ended'));
    await Promise.all([...this.#workers.values()].map((worker) => this.retire(worker)));
    this.server.close();
  }
}

/** @param {string} page */
export const isUrl = (page) => /^https?:\/\//i.test(page);

/**
 * Finds the file in "scene.html?theme=dark". The names of files and folders may contain # and ? themselves, so the longest
 * part that exists counts.
 * @param {string} page a file, or a folder with an index.html
 * @returns {Promise<{ file: string, query: string }>}
 */
export async function findPage(page) {
  const ends = Array.from(page.matchAll(/[?#]|$/g), ({ index }) => index);
  for (const end of ends.reverse()) {
    const name = resolve(page.slice(0, end));
    for (const file of [name, join(name, 'index.html')]) {
      if ((await stat(file).catch(() => null))?.isFile()) return { file, query: page.slice(end) };
    }
  }
  throw new Error(`No such page: ${resolve(page.slice(0, ends.at(-1)))}`);
}

/**
 * @param {string} page
 * @param {string} [root]
 * @returns {Promise<{ root: string | null, path: string }>} the folder to serve and the URL path in it, or the page's own URL
 */
async function locate(page, root) {
  if (isUrl(page)) return { root: null, path: page };
  const { file, query } = await findPage(page);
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
