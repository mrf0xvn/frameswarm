import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Mp4Writer } from '../src/mp4.js';

let folder;
before(async () => void (folder = await mkdtemp(join(tmpdir(), 'frameswarm-'))));
after(() => rm(folder, { recursive: true }));

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts']);

/** Reads boxes back: { name: [content, ...] }, containers one level inside the other. */
function boxes(data) {
  const found = {};
  for (let at = 0; at < data.length;) {
    let size = data.readUInt32BE(at);
    let header = 8;
    const type = data.toString('latin1', at + 4, at + 8);
    if (size === 1) {
      size = Number(data.readBigUInt64BE(at + 8));
      header = 16;
    }
    assert.ok(size >= header && at + size <= data.length, `box ${type} fits`);
    const content = data.subarray(at + header, at + size);
    (found[type] ??= []).push(CONTAINERS.has(type) ? boxes(content) : Object.assign(content, { at: at + header }));
    at += size;
  }
  return found;
}

const words = (data, from = 0) => Array.from({ length: Math.floor((data.length - from) / 4) }, (_, i) => data.readUInt32BE(from + i * 4));

/** Follows the tables of a track to its samples, as a player does. */
function samples(
  file,
  {
    mdia: [
      {
        minf: [
          {
            stbl: [table],
          },
        ],
      },
    ],
  },
) {
  const [, , count, ...sizes] = words(table.stsz[0]);
  const [, , ...offsets] = words(table.stco[0]);
  const map = words(table.stsc[0]).slice(2);
  const out = [];
  offsets.forEach((offset, chunk) => {
    let entry = 0;
    while (entry + 3 < map.length && map[entry + 3] <= chunk + 1) entry += 3;
    for (let i = 0; i < map[entry + 1]; i++) {
      const size = sizes[out.length];
      out.push(file.subarray(offset, offset + size));
      offset += size;
    }
  });
  assert.equal(out.length, count);
  return out;
}

const sample = (seed, length) => Buffer.from(Array.from({ length }, (_, i) => (seed * 7 + i) & 255));
const VIDEO = { format: 'avc1', description: Buffer.from('avcC!'), width: 1080, height: 1920, fps: { num: 30000, den: 1001 } };

test('every sample is where the index says, for groups and sound of uneven length', async () => {
  const path = join(folder, 'a.mp4');
  const groups = [60, 60, 60, 7].map((length, g) => Array.from({ length }, (_, i) => sample(g * 100 + i, 1 + ((i * 37) % 900))));
  const packets = Array.from({ length: 293 }, (_, i) => sample(i, 100 + (i % 50)));
  const audio = { description: Buffer.from([0x11, 0x90]), sampleRate: 48000, channels: 2, bitrate: 192000, priming: 1024, length: 292 * 1024 - 300, packets };
  const writer = await Mp4Writer.create(path, { frames: 187, groups: 4, audioPackets: 293 });
  let time = 0;
  for (const [g, group] of groups.entries()) {
    await writer.writeGroup(group);
    time += (group.length * 1001) / 30000;
    await writer.writeAudio(audio, g === 3 ? packets.length : Math.floor((1024 + time * 48000) / 1024));
  }
  assert.deepEqual(await writer.readGroup(130), groups[2].slice(0, 11));
  const size = await writer.finish(VIDEO, audio);
  await writer.close();

  const file = await readFile(path);
  assert.equal(file.length, size);
  const top = boxes(file);
  assert.deepEqual(Object.keys(top), ['ftyp', 'moov', 'free', 'mdat'], 'the index comes before the media');
  const [picture, sound] = top.moov[0].trak;
  assert.deepEqual(samples(file, picture), groups.flat());
  assert.deepEqual(samples(file, sound), packets);

  const table = picture.mdia[0].minf[0].stbl[0];
  assert.deepEqual(words(table.stss[0]).slice(1), [4, 1, 61, 121, 181], 'keyframes');
  assert.deepEqual(words(table.stts[0]), [0, 1, 187, 1001]);
  const [, , , timescale, duration] = words(picture.mdia[0].mdhd[0]);
  assert.equal(timescale, 30000);
  assert.equal(duration, 187 * 1001);
  assert.ok(table.stsd[0].includes(Buffer.from('nclx\0\x01\0\x01\0\x01\0', 'latin1')), 'BT.709, limited range');

  const [, entries, length, priming, rate] = words(sound.edts[0].elst[0]);
  assert.deepEqual([entries, priming, rate], [1, 1024, 0x10000]);
  assert.ok(length <= duration, 'the sound does not outlast the picture');
  assert.ok(Math.abs(length / timescale - Math.min(audio.length / 48000, duration / timescale)) < 1e-4);
});

test('sound that is longer than the picture is cut by the edit list', async () => {
  const path = join(folder, 'b.mp4');
  const audio = {
    description: Buffer.from([0x11, 0x90]),
    sampleRate: 48000,
    channels: 2,
    bitrate: 192000,
    priming: 2112,
    length: 480000,
    packets: [sample(1, 10)],
  };
  const writer = await Mp4Writer.create(path, { frames: 3, groups: 1, audioPackets: 1 });
  await writer.writeGroup([sample(1, 5), sample(2, 5), sample(3, 5)]);
  await writer.writeAudio(audio, 1);
  await writer.finish(VIDEO, audio);
  await writer.close();
  const [, sound] = boxes(await readFile(path)).moov[0].trak;
  assert.equal(words(sound.edts[0].elst[0])[2], 3 * 1001);
});

test('hours at a broken frame rate, with nothing but keyframes', async () => {
  const frames = 3 * 107892; // three hours
  const writes = [];
  const file = { write: async (data, _offset, _length, position) => void (data.length > 100 && writes.push([position, data])) };
  const writer = new Mp4Writer(file, 16 + 24 * frames + 4096);
  const nothing = Buffer.alloc(1);
  for (let i = 0; i < frames; i++) await writer.writeGroup([nothing]);
  await writer.finish(VIDEO, null);
  const [[position, head]] = writes;
  assert.equal(position, 0);
  const picture = boxes(head.subarray(0, head.lastIndexOf('free') - 4)).moov[0].trak[0].mdia[0];
  const [, , , timescale, duration] = words(picture.mdhd[0]);
  assert.equal(duration / timescale, (frames * 1001) / 30000);
  assert.equal(words(picture.minf[0].stbl[0].stss[0])[1], frames);
});
