/**
 * Decides which worker renders which frames.
 *
 * Every worker starts with one contiguous run. Neighbouring frames use the same shaders, textures and
 * geometry, and those are what a browser pays for the first time it meets them, so a run that stays inside
 * a few scenes is much cheaper than frames dealt out in turn. A worker that runs dry takes the second half
 * of the largest run left.
 *
 * Runs always start on a keyframe position (a multiple of `gop`), so the video has the same structure for
 * any number of workers. `longest` caps a run: frames can only be written in order, so what the other
 * workers finish in the meantime has to wait in memory.
 */
export class Scheduler {
  /** @type {Map<number, { from: number, next: number, to: number, whole: boolean }>} */
  #runs = new Map();
  /** @type {{ from: number, to: number }[]} */
  #queue = [];
  #gop;

  /**
   * @param {{ total: number, workers: number, gop: number, longest?: number }} plan
   */
  constructor({ total, workers, gop, longest = Infinity }) {
    this.#gop = gop;
    const groups = Math.ceil(total / gop);
    const parts = Math.max(Math.min(workers, groups), Math.ceil(total / longest));
    for (let i = 0; i < parts; i++) {
      const from = Math.floor((i * groups) / parts) * gop;
      const to = Math.min(Math.floor(((i + 1) * groups) / parts) * gop, total);
      if (from < to) this.#queue.push({ from, to });
    }
  }

  /**
   * Work for an idle worker: a run to start now, a run to take from another worker, or nothing.
   * After a `steal`, ask the victim where it can really stop and pass the answer to `split`.
   * @param {number} worker
   * @returns {{ run: { from: number, to: number } } | { steal: { victim: number, at: number } } | null}
   */
  next(worker) {
    const run = this.#queue.shift();
    if (run) {
      this.#runs.set(worker, { ...run, next: run.from, whole: false });
      return { run };
    }
    /** @type {{ victim: number, at: number } | null} */
    let steal = null;
    let most = this.#gop; // the group a victim is working on stays with it
    for (const [victim, { next, to, whole }] of this.#runs) {
      if (whole || to - next <= most) continue;
      most = to - next;
      const middle = Math.round((next + most / 2) / this.#gop);
      const last = Math.ceil(to / this.#gop) - 1;
      steal = { victim, at: Math.min(middle, last) * this.#gop };
    }
    return steal && { steal };
  }

  /**
   * The victim stops before frame `at` (null: it had already moved on). The rest of its run goes to the front of
   * the queue. When nothing is left to take, the victim is not asked again during this run.
   * @param {number} victim
   * @param {number | null} at
   */
  split(victim, at) {
    const run = this.#runs.get(victim);
    if (!run) return;
    if (at === null || at >= run.to) {
      run.whole = true;
      return;
    }
    this.#queue.unshift({ from: at, to: run.to });
    run.to = at;
  }

  /**
   * @param {number} worker
   * @param {number} frame last frame the worker delivered
   */
  delivered(worker, frame) {
    const run = this.#runs.get(worker);
    if (run) run.next = frame + 1;
  }

  /** @param {number} worker */
  finished(worker) {
    this.#runs.delete(worker);
  }

  /**
   * A worker died. Its run goes back, starting at the frame that `restart` picks.
   * @param {number} worker
   * @param {(run: { from: number, to: number }) => number} restart
   */
  failed(worker, restart) {
    const run = this.#runs.get(worker);
    this.#runs.delete(worker);
    if (!run) return;
    const from = restart(run);
    if (from < run.to) this.#queue.unshift({ from, to: run.to });
  }
}
