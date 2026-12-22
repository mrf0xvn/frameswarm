import assert from 'node:assert/strict';
import { Duplex } from 'node:stream';
import { test } from 'node:test';
import { WebSocketConnection } from '../src/websocket.js';

const TEXT = 1;
const BINARY = 2;
const CONTINUATION = 0;
const PING = 9;

/** A frame as a browser sends it. */
function frame(opcode, payload, { final = true, key = [0x12, 0x34, 0x56, 0x78] } = {}) {
  const n = payload.length;
  const header = [(final ? 0x80 : 0) | opcode];
  if (n < 126) header.push(0x80 | n);
  else if (n < 65536) header.push(0x80 | 126, n >> 8, n & 255);
  else header.push(0x80 | 127, 0, 0, 0, 0, (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
  return Buffer.concat([Buffer.from([...header, ...key]), Buffer.from(payload.map((byte, i) => byte ^ key[i & 3]))]);
}

/** A socket whose incoming side is fed by hand. */
function connect(head = Buffer.alloc(0)) {
  const sent = [];
  const socket = new Duplex({
    read() {},
    write(chunk, _, done) {
      sent.push(chunk);
      done();
    },
  });
  const received = [];
  const connection = new WebSocketConnection(socket, Buffer.alloc(0));
  connection.ontext = (text) => received.push(text);
  connection.onbinary = (data) => received.push(data);
  if (head.length) socket.push(head);
  return { socket, connection, received, sent };
}

const bytes = (length) => Buffer.from(Array.from({ length }, (_, i) => (i * 31 + (i >> 8)) & 255));
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('messages of every length class arrive, however the network cuts them up', async () => {
  for (const size of [0, 1, 125, 126, 127, 65535, 65536, 200001]) {
    for (const cut of [1, 7, 1000, 1 << 20]) {
      if (size > 70000 && cut < 1000) continue;
      const { socket, received } = connect();
      const wire = Buffer.concat([frame(BINARY, bytes(size)), frame(TEXT, Buffer.from('end'))]);
      for (let at = 0; at < wire.length; at += cut) socket.push(wire.subarray(at, at + cut));
      for (let i = 0; i < 50 && received.length < 2; i++) await settle();
      assert.equal(received.length, 2, `${size} bytes cut every ${cut}`);
      assert.ok(received[0].equals(bytes(size)));
      assert.equal(received[1], 'end');
    }
  }
});

test('fragments are put together, with a ping in between', async () => {
  const { socket, received, sent } = connect();
  const whole = bytes(1001);
  socket.push(frame(BINARY, whole.subarray(0, 333), { final: false }));
  socket.push(frame(CONTINUATION, whole.subarray(333, 400), { final: false }));
  socket.push(frame(PING, Buffer.from('hi')));
  socket.push(frame(CONTINUATION, whole.subarray(400)));
  await settle();
  assert.equal(received.length, 1);
  assert.ok(received[0].equals(whole));
  assert.deepEqual(Buffer.concat(sent), Buffer.from([0x8a, 2, ...Buffer.from('hi')]));
});

test('what is sent has the right header', async () => {
  const { connection, sent } = connect();
  connection.send('hello');
  connection.send(bytes(300));
  connection.send(bytes(70000));
  const wire = Buffer.concat(sent);
  assert.deepEqual(wire.subarray(0, 7), Buffer.from([0x81, 5, ...Buffer.from('hello')]));
  assert.deepEqual(wire.subarray(7, 11), Buffer.from([0x82, 126, 1, 44]));
  assert.ok(wire.subarray(11, 311).equals(bytes(300)));
  assert.deepEqual(wire.subarray(311, 321), Buffer.from([0x82, 127, 0, 0, 0, 0, 0, 1, 0x11, 0x70]));
});

test('a client that does not mask is dropped', async () => {
  const { socket, received } = connect();
  socket.push(Buffer.from([0x82, 6, 1, 2, 3, 4, 5, 6]));
  await settle();
  assert.equal(received.length, 0);
  assert.ok(socket.destroyed);
});
