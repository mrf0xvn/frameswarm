import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tagAvcColour } from '../src/h264.js';

const hex = (text) => Buffer.from(text.replaceAll(' ', ''), 'hex');

// Decoder configuration records as three encoders wrote them, and what they have to look like afterwards.
// The expected ones were checked with the `trace_headers` filter of ffmpeg.
const RECORDS = {
  'Chrome on NVENC: no colour description, 1080 columns, timing and reordering kept': [
    '01640028ffe1 0019 67640028ac2b402201e3cbe022000007d00001d4c01e385540 01000468ee3cb0 fdf8f800',
    '01640028ffe1 001d 67640028ac2b402201e3cbe02d40404069400000fa00003a9803c70aa8 01000468ee3cb0 fdf8f800',
  ],
  'x264: emulation prevention bytes move': [
    '01640028ffe1 001b 67640028acd940780227e5c044000003000400000300f03c60c658 01000668ebe3cb22c0 fdf8f800',
    '01640028ffe1 001e 67640028acd940780227e5c05a808080d280000003008000001e078c18cb 01000668ebe3cb22c0 fdf8f800',
  ],
  'ffmpeg on NVENC: a bit rate model behind the colours': [
    '01640028ffe1 0026 67640028ac2b200f0044fcb808800001f4000075307000000b71b00003d0905de511f1c2a480 01000468eb8f2c fdf8f800',
    '01640028ffe1 002b 67640028ac2b200f0044fcb80b5010101a5000003e80000ea60e000003016e3600007a120bbca23e385490 01000468eb8f2c fdf8f800',
  ],
};

for (const [name, [before, after]] of Object.entries(RECORDS)) {
  test(`${name}`, () => {
    assert.equal(tagAvcColour(hex(before)).toString('hex'), hex(after).toString('hex'));
  });

  test(`tagging twice changes nothing (${name.split(':')[0]})`, () => {
    assert.equal(tagAvcColour(hex(after)).toString('hex'), hex(after).toString('hex'));
  });
}
