import { createHash } from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const TEXT = 1;
const BINARY = 2;
const CLOSE = 8;
const PING = 9;
const PONG = 10;

/**
 * Completes the opening handshake on an HTTP `upgrade` event.
 * @param {import('node:http').IncomingMessage} request
 * @param {import('node:stream').Duplex} socket
 * @param {Buffer} head
 */
export function acceptWebSocket(request, socket, head) {
  const key = request.headers['sec-websocket-key'];
  const accept = createHash('sha1')
    .update(key + GUID)
    .digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  return new WebSocketConnection(socket, head);
}

/**
 * Server end of one RFC 6455 connection. Covers what a page we launched ourselves can send: text and binary
 * messages of any size, fragmentation, ping and close. No extensions.
 *
 * Why a WebSocket at all: from Chrome to Node on Windows, `fetch` uploads crawl at about 18 MB/s and a CDP
 * binding at 26 MB/s, while this moves 70 MB/s.
 */
export class WebSocketConnection {
  /** @type {Buffer[]} */
  #chunks = [];
  #have = 0;
  /** @type {{ final: boolean, opcode: number, header: number, size: number, key: Buffer } | null} */
  #frame = null;
  /** @type {Buffer[]} */
  #fragments = [];
  #fragmentOpcode = 0;
  #socket;

  /** @type {(data: Buffer) => void} */
  onbinary = () => {};
  /** @type {(text: string) => void} */
  ontext = () => {};
  /** @type {() => void} */
  onclose = () => {};

  /**
   * @param {import('node:stream').Duplex} socket
   * @param {Buffer} head bytes that arrived together with the handshake
   */
  constructor(socket, head) {
    this.#socket = socket;
    if (/** @type {any} */ (socket).setNoDelay) /** @type {any} */ (socket).setNoDelay(true);
    socket.on('data', (chunk) => this.#feed(chunk));
    socket.on('error', () => socket.destroy());
    socket.on('close', () => this.onclose());
    if (head.length) this.#feed(head);
  }

  /** @param {string | Uint8Array} data */
  send(data) {
    if (this.#socket.destroyed) return;
    if (typeof data === 'string') this.#write(TEXT, Buffer.from(data));
    else this.#write(BINARY, data);
  }

  close() {
    this.#socket.destroy();
  }

  /**
   * @param {number} opcode
   * @param {Uint8Array} payload
   */
  #write(opcode, payload) {
    const n = payload.length;
    const header = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10);
    header[0] = 0x80 | opcode;
    if (n < 126) header[1] = n;
    else if (n < 65536) {
      header[1] = 126;
      header.writeUInt16BE(n, 2);
    } else {
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(n), 2);
    }
    this.#socket.write(header);
    this.#socket.write(payload);
  }

  /** @param {Buffer} chunk */
  #feed(chunk) {
    this.#chunks.push(chunk);
    this.#have += chunk.length;
    while (this.#parse());
  }

  /** Consumes one frame if it has arrived completely. */
  #parse() {
    if (!this.#frame) {
      if (this.#have < 2) return false;
      const start = this.#peek(14);
      const short = start[1] & 0x7f;
      const lengthEnd = short === 126 ? 4 : short === 127 ? 10 : 2;
      const header = lengthEnd + 4;
      if (start.length < header) return false;
      if (!(start[1] & 0x80)) {
        this.close(); // clients must mask
        return false;
      }
      const length = short === 126 ? start.readUInt16BE(2) : short === 127 ? Number(start.readBigUInt64BE(2)) : short;
      this.#frame = {
        final: (start[0] & 0x80) !== 0,
        opcode: start[0] & 0x0f,
        header,
        size: header + length,
        key: Buffer.from(start.subarray(lengthEnd, header)),
      };
    }
    const frame = this.#frame;
    if (this.#have < frame.size) return false;
    this.#frame = null;
    const payload = this.#take(frame.size, frame.header);
    unmask(payload, frame.key);
    this.#handle(frame.final, frame.opcode, payload);
    return true;
  }

  /**
   * @param {boolean} final
   * @param {number} opcode
   * @param {Buffer} payload
   */
  #handle(final, opcode, payload) {
    if (opcode === PING) return this.#write(PONG, payload);
    if (opcode === CLOSE) return this.close();
    if (opcode === PONG) return;
    if (opcode !== 0) this.#fragmentOpcode = opcode;
    if (!final || this.#fragments.length) this.#fragments.push(payload);
    if (!final) return;
    const message = this.#fragments.length ? Buffer.concat(this.#fragments) : payload;
    this.#fragments = [];
    if (this.#fragmentOpcode === TEXT) this.ontext(message.toString('utf8'));
    else this.onbinary(message);
  }

  /**
   * The next bytes without consuming them (at most `n`).
   * @param {number} n
   */
  #peek(n) {
    if (this.#chunks[0].length >= n || this.#chunks.length === 1) return this.#chunks[0].subarray(0, n);
    this.#chunks = [Buffer.concat(this.#chunks)];
    return this.#chunks[0].subarray(0, n);
  }

  /**
   * Removes `size` bytes and returns a private, 4-byte aligned copy of them without the first `skip`.
   * @param {number} size
   * @param {number} skip
   */
  #take(size, skip) {
    const out = Buffer.from(new ArrayBuffer(size - skip));
    let at = -skip;
    let left = size;
    while (left > 0) {
      const chunk = this.#chunks[0];
      const n = Math.min(left, chunk.length);
      if (at + n > 0) chunk.copy(out, Math.max(at, 0), Math.max(-at, 0), n);
      at += n;
      left -= n;
      if (n === chunk.length) this.#chunks.shift();
      else this.#chunks[0] = chunk.subarray(n);
    }
    this.#have -= size;
    return out;
  }
}

/**
 * @param {Buffer} payload starts at a 4-byte boundary
 * @param {Buffer} key
 */
function unmask(payload, key) {
  const words = new Uint32Array(payload.buffer, payload.byteOffset, payload.length >>> 2);
  const word = new Uint32Array(new Uint8Array(key).buffer)[0];
  for (let i = 0; i < words.length; i++) words[i] ^= word;
  for (let i = words.length * 4; i < payload.length; i++) payload[i] ^= key[i & 3];
}
