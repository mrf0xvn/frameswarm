import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseFps } from '../src/fps.js';

test('frame rates', () => {
  assert.deepEqual(parseFps(30), { num: 30, den: 1 });
  assert.deepEqual(parseFps('60'), { num: 60, den: 1 });
  assert.deepEqual(parseFps(12.5), { num: 25, den: 2 });
  assert.deepEqual(parseFps('30000/1001'), { num: 30000, den: 1001 });
  assert.deepEqual(parseFps('60/2'), { num: 30, den: 1 });
});

test('rounded NTSC rates mean the exact ones', () => {
  assert.deepEqual(parseFps(29.97), { num: 30000, den: 1001 });
  assert.deepEqual(parseFps('23.976'), { num: 24000, den: 1001 });
  assert.deepEqual(parseFps('23.98'), { num: 24000, den: 1001 });
  assert.deepEqual(parseFps(59.94), { num: 60000, den: 1001 });
});

test('nonsense is refused', () => {
  for (const value of ['', 'fast', 0, -1, '30/0', '0/1', 1e9]) assert.throws(() => parseFps(value), RangeError);
});
