import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Scheduler } from '../src/scheduler.js';

/** Small deterministic generator, so that a failure can be repeated. */
function random(seed) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

/**
 * Plays a render: workers of different speeds deliver frames, steal from each other and sometimes die.
 * Returns how often each frame was delivered by a run that counts.
 */
function play({ total, workers, gop, longest, speeds, dies = () => false }) {
  const scheduler = new Scheduler({ total, workers, gop, longest });
  const delivered = new Array(total).fill(0);
  const active = new Map();
  const idle = new Set(speeds.keys());
  let nextId = speeds.length;
  let steals = 0;

  const assign = (worker) => {
    for (;;) {
      const work = scheduler.next(worker.id);
      if (!work) return false;
      if ('run' in work) {
        assert.equal(work.run.from % gop, 0, 'runs start on a keyframe');
        assert.ok(work.run.to - work.run.from <= (longest ?? Infinity) + gop, 'runs are not too long');
        active.set(worker.id, { ...work.run, next: work.run.from, worker });
        return true;
      }
      const { victim, at } = work.steal;
      assert.equal(at % gop, 0);
      const run = active.get(victim);
      assert.ok(run, 'only a running worker can be robbed');
      const started = Math.ceil((run.next + 1) / gop) * gop;
      run.to = Math.min(run.to, Math.max(at, started));
      steals++;
      scheduler.split(victim, run.to);
    }
  };

  const crew = speeds.map((speed, id) => ({ id, speed }));
  for (const worker of crew) if (assign(worker)) idle.delete(worker.id);
  for (let step = 0; active.size; step++) {
    assert.ok(step < total * 100, 'the render comes to an end');
    for (const [id, run] of [...active]) {
      const { worker } = run;
      for (let i = 0; i < worker.speed && run.next < run.to; i++) {
        delivered[run.next]++;
        scheduler.delivered(id, run.next++);
      }
      if (dies(step, id)) {
        active.delete(id);
        scheduler.failed(id, ({ from }) => from + Math.floor((run.next - from) / gop) * gop);
        for (let f = Math.floor(run.next / gop) * gop; f < run.next; f++) delivered[f]--;
        assign({ id: nextId++, speed: worker.speed });
      } else if (run.next >= run.to) {
        active.delete(id);
        scheduler.finished(id);
        assign(worker);
      }
    }
  }
  return { delivered, steals };
}

test('every frame is rendered exactly once, whatever the speeds', () => {
  const next = random(1);
  for (let round = 0; round < 300; round++) {
    const speeds = Array.from({ length: 1 + Math.floor(next() * 8) }, () => 1 + Math.floor(next() * 20));
    const total = 1 + Math.floor(next() * 3000);
    const gop = 1 + Math.floor(next() * 90);
    const { delivered } = play({ total, workers: speeds.length, gop, speeds, longest: next() < 0.5 ? undefined : gop * (1 + Math.floor(next() * 5)) });
    assert.ok(
      delivered.every((count) => count === 1),
      `round ${round}: ${JSON.stringify({ total, gop, speeds })}`,
    );
  }
});

test('nothing is lost when workers die', () => {
  const next = random(2);
  for (let round = 0; round < 200; round++) {
    const speeds = Array.from({ length: 1 + Math.floor(next() * 6) }, () => 1 + Math.floor(next() * 9));
    let deaths = 5;
    const { delivered } = play({ total: 1 + Math.floor(next() * 2000), workers: speeds.length, gop: 60, speeds, dies: () => next() < 0.02 && deaths-- > 0 });
    assert.ok(
      delivered.every((count) => count === 1),
      `round ${round}`,
    );
  }
});

test('a fast worker takes over from a slow one', () => {
  const { steals } = play({ total: 6000, workers: 2, gop: 60, speeds: [1, 10] });
  assert.ok(steals >= 3);
});

test('a video shorter than one group is one run', () => {
  const scheduler = new Scheduler({ total: 10, workers: 6, gop: 60 });
  assert.deepEqual(scheduler.next(0), { run: { from: 0, to: 10 } });
  assert.equal(scheduler.next(1), null);
});
