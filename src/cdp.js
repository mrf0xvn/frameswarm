import { EventEmitter } from 'node:events';

/**
 * Chrome DevTools Protocol client over `--remote-debugging-pipe`: NUL-separated JSON on two pipes.
 * A pipe needs no port and no WebSocket library, and Chrome exits on its own when the pipe closes,
 * so a killed render never leaves browsers behind.
 *
 * Events are emitted as `method` with `(params, sessionId)`.
 */
export class Cdp extends EventEmitter {
  #nextId = 0;
  /** @type {Map<number, { method: string, resolve: (v: any) => void, reject: (e: Error) => void }>} */
  #pending = new Map();
  /** @type {Buffer[]} */
  #partial = [];
  /** @type {Error | null} */
  #closed = null;
  #out;

  /**
   * @param {import('node:stream').Writable} out
   * @param {import('node:stream').Readable} input
   */
  constructor(out, input) {
    super();
    this.setMaxListeners(0);
    this.#out = out;
    input.on('data', (chunk) => this.#feed(chunk));
    input.on('close', () => this.#fail(new Error('Chrome closed the DevTools pipe')));
    input.on('error', (error) => this.#fail(error));
    out.on('error', (error) => this.#fail(error));
  }

  /**
   * @param {string} method
   * @param {object} [params]
   * @param {string} [sessionId]
   * @returns {Promise<any>}
   */
  send(method, params = {}, sessionId) {
    if (this.#closed) return Promise.reject(this.#closed);
    const id = ++this.#nextId;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { method, resolve, reject });
      this.#out.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  }

  /** @param {Buffer} chunk */
  #feed(chunk) {
    let start = 0;
    for (let end; (end = chunk.indexOf(0, start)) !== -1; start = end + 1) {
      this.#partial.push(chunk.subarray(start, end));
      const text = Buffer.concat(this.#partial).toString('utf8');
      this.#partial = [];
      this.#dispatch(JSON.parse(text));
    }
    if (start < chunk.length) this.#partial.push(chunk.subarray(start));
  }

  /** @param {any} message */
  #dispatch(message) {
    if (message.id === undefined) {
      this.emit(message.method, message.params, message.sessionId);
      return;
    }
    const call = this.#pending.get(message.id);
    if (!call) return;
    this.#pending.delete(message.id);
    if (message.error) call.reject(new Error(`${call.method}: ${message.error.message}`));
    else call.resolve(message.result);
  }

  /** @param {Error} error */
  #fail(error) {
    if (this.#closed) return;
    this.#closed = error;
    for (const call of this.#pending.values()) call.reject(error);
    this.#pending.clear();
    this.emit('disconnected', error);
  }
}
