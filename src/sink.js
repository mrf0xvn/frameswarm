import { tagAvcColour } from './h264.js';
import { Mp4Writer } from './mp4.js';

/**
 * Takes the frames the browsers encoded, in any order between workers, and writes them to an MP4 in the right one.
 */
export class Mp4Sink {
  /** @type {{ samples: Buffer[], missing: number }[]} */
  #groups = [];
  /** @type {{ codec: string, description: Buffer } | null} */
  #stream = null;
  #written = 0;
  /** @type {Promise<void>} */
  #writing = Promise.resolve();
  /** @type {Error | null} */
  #failure = null;
  #closed = false;

  /**
   * @param {Mp4Writer} writer
   * @param {{ total: number, gop: number, codec: 'h264' | 'hevc', fps: { num: number, den: number }, width: number, height: number, audio: Promise<import('./mp4.js').AudioTrack | null> }} options
   */
  constructor(writer, options) {
    this.writer = writer;
    this.options = options;
    const { total, gop } = options;
    for (let from = 0; from < total; from += gop) this.#groups.push({ samples: [], missing: Math.min(gop, total - from) });
  }

  /**
   * @param {{ out: string, audioPackets: number } & ConstructorParameters<typeof Mp4Sink>[1]} options
   */
  static async create({ out, audioPackets, ...options }) {
    const groups = Math.ceil(options.total / options.gop);
    return new Mp4Sink(await Mp4Writer.create(out, { frames: options.total, groups, audioPackets }), options);
  }

  begin() {}

  /**
   * A worker has delivered its run. The file has one set of stream parameters, so all encoders have to agree.
   * @param {number} _worker
   * @param {{ codec: string, record: Buffer } | null} stream `record` is the content of the future `avcC` or `hvcC` box
   */
  end(_worker, stream) {
    if (!stream) throw new Error('The browser did not describe its video stream');
    const { codec, record } = stream;
    const description = this.options.codec === 'h264' ? tagAvcColour(record) : record;
    this.#stream ??= { codec, description };
    if (!this.#stream.description.equals(description)) throw new Error('The browsers produced video streams that do not fit together');
  }

  /**
   * @param {number} _worker
   * @param {number} frame
   * @param {Buffer} data
   */
  write(_worker, frame, data) {
    if (this.#failure) throw this.#failure;
    const { gop } = this.options;
    const group = this.#groups[Math.floor(frame / gop)];
    if (!group.samples[frame % gop]) group.missing--;
    group.samples[frame % gop] = data; // a frame can come twice when a worker died and its group was started over
    if (group.missing === 0) {
      this.#writing = this.#writing.then(() => this.#flush()).catch((error) => void (this.#failure ??= error));
    }
  }

  /**
   * Where to take up the run of a dead worker again: at the first group that is not complete.
   * @param {number} _worker
   * @param {{ from: number, to: number }} run
   */
  abandon(_worker, { from, to }) {
    const { gop } = this.options;
    let group = Math.floor(from / gop);
    while (group * gop < to && this.#groups[group].missing === 0) group++;
    return group * gop;
  }

  async #flush() {
    if (this.#closed) return;
    const { total, gop, fps } = this.options;
    const audio = await this.options.audio;
    for (let group; (group = this.#groups[this.#written])?.missing === 0; ) {
      this.#written++;
      await this.writer.writeGroup(group.samples);
      group.samples = [];
      if (!audio) continue;
      const seconds = (Math.min(this.#written * gop, total) * fps.den) / fps.num;
      const last = this.#written === this.#groups.length;
      await this.writer.writeAudio(audio, last ? audio.packets.length : Math.floor((audio.priming + seconds * audio.sampleRate) / 1024));
    }
  }

  /**
   * Writes the index and returns the size of the file.
   * @param {object} [_sound] for ffmpeg, which adds the sound at the end
   */
  async finish(_sound) {
    await this.#writing;
    if (this.#failure) throw this.#failure;
    if (this.#written < this.#groups.length || !this.#stream) {
      throw new Error(`Only ${this.#written} of ${this.#groups.length} groups of frames arrived`);
    }
    const { codec, width, height, fps, audio } = this.options;
    const { description } = this.#stream;
    return this.writer.finish({ format: codec === 'hevc' ? 'hvc1' : 'avc1', description, width, height, fps }, await audio);
  }

  /**
   * Whether everything needed to decode a frame has arrived.
   * @param {number} frame
   */
  has(frame) {
    return this.#stream !== null && this.#groups[Math.floor(frame / this.options.gop)].missing === 0;
  }

  /**
   * The encoded frames needed to decode `frame`, and the stream parameters that go with them.
   * @param {number} frame
   */
  async excerpt(frame) {
    if (!this.#stream) throw new Error('Nothing has been encoded');
    const { gop } = this.options;
    const { samples } = this.#groups[Math.floor(frame / gop)];
    return { ...this.#stream, samples: samples.length ? samples.slice(0, (frame % gop) + 1) : await this.writer.readGroup(frame) };
  }

  async close() {
    this.#closed = true;
    await this.#writing;
    await this.writer.close();
  }
}
