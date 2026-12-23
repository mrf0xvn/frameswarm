import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { startServer } from '../src/server.js';

let folder;
let server;

before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'frameswarm-'));
  await mkdir(join(folder, 'site'));
  await writeFile(join(folder, 'site', 'page one.html'), '<p>page');
  await writeFile(join(folder, 'site', 'data.bin'), '0123456789');
  await writeFile(join(folder, 'secret.txt'), 'secret');
  server = await startServer({ root: join(folder, 'site'), files: { audio: join(folder, 'secret.txt') }, onsocket: (_, socket) => socket.close() });
});

after(async () => {
  server.close();
  await rm(folder, { recursive: true });
});

/** fetch() cleans up paths and sets Host itself, so ask by hand. */
function get(path, headers = {}) {
  const { hostname, port } = new URL(server.origin);
  return new Promise((resolve, reject) => {
    request({ hostname, port, path, headers }, (response) => {
      let body = '';
      response.on('data', (chunk) => (body += chunk)).on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }));
    })
      .on('error', reject)
      .end();
  });
}

test('serves files with their type', async () => {
  const page = await get('/page%20one.html?w=1&h=2');
  assert.equal(page.status, 200);
  assert.equal(page.body, '<p>page');
  assert.match(page.headers['content-type'], /^text\/html/);
});

test('serves ranges, for media elements', async () => {
  const part = await get('/data.bin', { Range: 'bytes=2-4' });
  assert.equal(part.status, 206);
  assert.equal(part.body, '234');
  assert.equal(part.headers['content-range'], 'bytes 2-4/10');
  assert.equal((await get('/data.bin', { Range: 'bytes=99-' })).status, 416);
  const all = await get('/data.bin', { Range: 'bytes=5-4' });
  assert.deepEqual([all.status, all.body], [200, '0123456789'], 'a range that ends before it starts is none');
});

test('keeps to its folder', async () => {
  for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%5csecret.txt', '/..%2fsecret.txt', '//secret.txt']) {
    assert.equal((await get(path)).status, 404, path);
  }
});

test('survives malformed paths', async () => {
  for (const path of ['/%zz', '/%c0%80', '//', '/%00']) assert.equal((await get(path)).status, 404, path);
});

test('answers only to its own name', async () => {
  assert.equal((await get('/data.bin', { Host: 'evil.example' })).status, 403);
});

test('knows which files have been used, under any name', async () => {
  const link = join(folder, 'link');
  await symlink(join(folder, 'site'), link, 'junction');
  assert.equal(await server.uses(join(link, 'page two.html')), false, 'not there');
  await writeFile(join(folder, 'site', 'page two.html'), '<p>page');
  assert.equal(await server.uses(join(link, 'page two.html')), false, 'not asked for');
  await get('/page%20two.html');
  assert.equal(await server.uses(join(link, 'page two.html')), true);
  assert.equal(await server.uses(join(folder, 'secret.txt')), true, 'the sound file counts from the start');
});

test('extra files need the secret path', async () => {
  assert.equal((await get('/audio')).status, 404);
  assert.equal((await get(`${new URL(server.blank).pathname}audio`)).body, 'secret');
});
