import { readFile } from 'node:fs/promises';
import { Chrome, describeException, SetupError } from './chrome.js';
import { acquireProfile } from './profile.js';

const RUNTIME = await readFile(new URL('./page/runtime.js', import.meta.url), 'utf8');
const VIDEO = 1;
const RAW = 2;
const STILL = 3;
const HEADER = 8;

/** The page itself is at fault. It would fail again in any other browser, so the render ends here. */
export class PageError extends Error {}

/** The browser, its GPU process or its encoder died. Another browser may well finish the job. */
export class CrashError extends Error {}

/**
 * @typedef {object} Measured a frame of the finished file, compared with what the page draws
 * @property {number} psnr of the luma, in dB
 * @property {{ psnr: number, x: number, y: number }} worst the same for the worst square of 32 x 32 pixels, and where it is
 * @property {number} shift how far the average Y, U or V is off, of 255
 */

/**
 * @typedef {object} PageInfo what a page reports once it can draw
 * @property {number} width
 * @property {number} height
 * @property {number | null} duration
 * @property {boolean} raw the browser cannot encode and will send raw frames
 */

/**
 * One browser with the page open, and the conversation with the runtime inside that page.
 *
 * Every worker is a whole browser process tree instead of a tab. Tabs share one GPU process, which draws for one
 * page at a time, and that is the bottleneck: two tabs are hardly faster than one, two browsers nearly twice as fast.
 */
export class Worker {
  /** @type {import('./websocket.js').WebSocketConnection | null} */
  #socket = null;
  /** @type {Map<string, { resolve: (value: any) => void, reject: (error: Error) => void }>} */
  #replies = new Map();
  /** @type {Error | null} */
  #error = null;
  /** @type {NodeJS.Timeout | undefined} */
  #watchdog;
  /** @type {string[]} */
  #complaints = [];
  /** @type {ReturnType<typeof launch> | undefined} */
  #browser;
  #run = 0;
  /** Parameters of the video this browser encodes, known before the first frame arrives. @type {{ codec: string, record: Buffer } | null} */
  stream = null;
  /** @type {Promise<void> | undefined} */
  #closing;

  /** @type {(frame: number, data: Buffer) => void} */
  onframe = () => {};
  /** @type {(level: string, text: string) => void} */
  onlog = () => {};
  /** @type {(chrome: Chrome) => void} called as soon as the browser is running, long before the page is ready */
  onbrowser = () => {};

  /**
   * @param {number} id
   * @param {{ url: string, socketUrl: string, viewport: { width: number, height: number }, timeout: number, page: object, chrome: string, slot: number, angle?: string, chromeArgs?: string[] }} options
   *   `page` is handed to the runtime, `slot` chooses the browser profile
   */
  constructor(id, options) {
    this.id = id;
    this.options = options;
  }

  /**
   * Starts a browser, opens the page and waits until it can draw.
   * @returns {Promise<PageInfo>}
   */
  async start() {
    const { url, socketUrl, viewport, timeout, page: config, chrome: executable, slot, angle, chromeArgs } = this.options;
    this.#browser = launch({ executable, slot, angle, args: chromeArgs });
    const ready = this.#expect('ready');
    ready.catch(() => {}); // may fail before anyone waits for it
    const { chrome } = await this.#browser;
    this.onbrowser(chrome);
    chrome.cdp.on('disconnected', () => this.#fail(new CrashError('The browser exited')));
    const page = await chrome.firstPage(viewport);
    page.on('Inspector.targetCrashed', () => this.#fail(new CrashError('The page crashed')));
    page.on('Runtime.exceptionThrown', ({ exceptionDetails }) => this.#complain(describeException(exceptionDetails)));
    page.on('Log.entryAdded', ({ entry }) => entry.level === 'error' && this.#complain(`${entry.text} ${entry.url ?? ''}`.trim()));
    page.on('Runtime.consoleAPICalled', ({ type, args }) => this.onlog(type, args.map(describeArgument).join(' ')));
    const start = `window.__frameswarm.start(${JSON.stringify({ ...config, socket: socketUrl + this.id, loadTimeout: timeout })})`;
    await Promise.all([
      page.send('Log.enable'),
      page.send('Page.setBypassCSP', { enabled: true }), // a strict policy would forbid the socket
      page.send('Page.addScriptToEvaluateOnNewDocument', { source: `if (window === top) { ${RUNTIME}\n${start}; }` }),
    ]);
    const { errorText } = await page.send('Page.navigate', { url });
    if (errorText) throw new PageError(`Could not open ${url}: ${errorText}`);
    return ready;
  }

  /** @param {import('./websocket.js').WebSocketConnection} socket */
  attach(socket) {
    this.#socket = socket;
    socket.ontext = (text) => this.#receive(JSON.parse(text));
    socket.onbinary = (data) => this.#receiveBinary(data);
    socket.onclose = () => {
      if (this.#socket === socket) this.#fail(new CrashError('The page went away'));
    };
  }

  /**
   * Draws and encodes a run of frames. They arrive through `onframe`, all of them before this resolves.
   * @param {{ from: number, to: number, squeeze: boolean }} run `squeeze` prepares the colours for the encoder
   */
  render({ from, to, squeeze }) {
    return this.#request('done', { type: 'render', run: ++this.#run, from, to, squeeze });
  }

  /**
   * Asks for the current run to end before frame `at`. Resolves with the frame it will really end before, or null
   * when that run is already over.
   * @param {number} at
   * @returns {Promise<number | null>}
   */
  stopBefore(at) {
    return this.#request('limited', { type: 'limit', run: this.#run, at });
  }

  /**
   * Allows the page to send more raw frames.
   * @param {number} frames
   */
  allow(frames) {
    this.#socket?.send(JSON.stringify({ type: 'credit', frames }));
  }

  /**
   * @param {number} seconds
   * @param {{ mime: string, quality?: number }} format
   * @returns {Promise<Buffer>}
   */
  still(seconds, { mime, quality }) {
    return this.#request('still', { type: 'still', seconds, mime, quality });
  }

  /**
   * Draws a frame and returns the picture as RGBA.
   * @param {number} frame
   * @param {{ width: number, height: number, lead: number }} options size of the picture, and how many of the frames before
   *   it to draw first
   * @returns {Promise<Buffer>}
   */
  glance(frame, { width, height, lead }) {
    return this.#request('still', { type: 'glance', frame, width, height, lead });
  }

  /**
   * Decodes the last of `samples` and compares it with a fresh drawing of `frame`.
   * @param {number} frame
   * @param {{ codec: string, description: Buffer, samples: Buffer[] }} video
   * @returns {Promise<Measured>}
   */
  verify(frame, { codec, description, samples }) {
    const chunks = samples.map((sample) => sample.toString('base64'));
    return this.#request('verified', { type: 'verify', frame, codec, description: description.toString('base64'), chunks });
  }

  /** Lets the browser exit on its own terms, because that is when it saves the shaders it compiled. */
  close() {
    this.#closing ??= (async () => {
      clearTimeout(this.#watchdog);
      const browser = await this.#browser?.catch(() => null);
      await browser?.chrome.close();
      await browser?.profile.release();
    })();
    return this.#closing;
  }

  /**
   * @param {string} reply
   * @returns {Promise<any>}
   */
  #expect(reply) {
    if (this.#error) return Promise.reject(this.#error);
    this.#watchdog ??= setTimeout(() => {
      const seconds = Math.round(this.options.timeout / 1000);
      if (this.#replies.size) this.#fail(new CrashError(`No sign of life from the page for ${seconds} s`));
    }, this.options.timeout + 5000).unref();
    this.#watchdog.refresh();
    return new Promise((resolve, reject) => this.#replies.set(reply, { resolve, reject }));
  }

  /**
   * @param {string} reply
   * @param {object} message
   */
  #request(reply, message) {
    const answer = this.#expect(reply);
    this.#socket?.send(JSON.stringify(message));
    return answer;
  }

  /**
   * @param {string} reply
   * @param {any} value
   */
  #answer(reply, value) {
    this.#replies.get(reply)?.resolve(value);
    this.#replies.delete(reply);
  }

  /** @param {any} message */
  #receive(message) {
    if (this.#error || this.#closing) return;
    this.#watchdog?.refresh();
    switch (message.type) {
      case 'ready':
      case 'done':
        return this.#answer(message.type, message);
      case 'limited':
        return this.#answer('limited', message.at);
      case 'verified':
        return this.#answer('verified', { psnr: message.psnr, worst: message.worst, shift: message.shift });
      case 'codec':
        this.stream = { codec: message.codec, record: Buffer.from(message.description, 'base64') };
        return;
      case 'crashed':
        return this.#fail(new CrashError(message.message));
      case 'failed':
        return this.#fail(new PageError([message.message, ...this.#complaints].join('\n')));
    }
  }

  /** @param {Buffer} data */
  #receiveBinary(data) {
    if (this.#error || this.#closing) return;
    this.#watchdog?.refresh();
    const kind = data[0];
    const number = data.readUInt32LE(4);
    const payload = data.subarray(HEADER);
    if (kind === VIDEO || kind === RAW) this.#guard(() => this.onframe(number, payload));
    else if (kind === STILL) this.#answer('still', payload);
  }

  /** @param {() => void} callback */
  #guard(callback) {
    try {
      callback();
    } catch (error) {
      this.#fail(/** @type {Error} */ (error));
    }
  }

  /** @param {string} text */
  #complain(text) {
    if (this.#complaints.length < 5) this.#complaints.push(text);
    this.onlog('error', text);
  }

  /** @param {Error} error */
  #fail(error) {
    if (this.#error || this.#closing) return;
    this.#error = error;
    clearTimeout(this.#watchdog);
    for (const { reject } of this.#replies.values()) reject(error);
    this.#replies.clear();
  }
}

/** @param {{ executable: string, slot: number, angle?: string, args?: string[] }} options */
async function launch({ executable, slot, angle, args }) {
  const profile = await acquireProfile('page', slot);
  try {
    return { profile, chrome: await Chrome.launch({ executable, profile: profile.dir, angle, args }) };
  } catch (error) {
    if (error instanceof SetupError) throw error;
    // Most likely a stray browser still uses this profile. Keep it locked, so that the next attempt takes another one.
    throw new CrashError(/** @type {Error} */ (error).message);
  }
}

/** @param {any} argument CDP `Runtime.RemoteObject` */
function describeArgument(argument) {
  return argument.value !== undefined ? String(argument.value) : (argument.description ?? argument.type);
}
