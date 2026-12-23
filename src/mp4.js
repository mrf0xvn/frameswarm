import { open } from 'node:fs/promises';

/**
 * @typedef {object} VideoTrack
 * @property {'avc1' | 'hvc1'} format
 * @property {Buffer} description contents of the `avcC` or `hvcC` box
 * @property {number} width
 * @property {number} height
 * @property {{ num: number, den: number }} fps
 */

/**
 * @typedef {object} AudioTrack
 * @property {Buffer} description AudioSpecificConfig
 * @property {number} sampleRate
 * @property {number} channels
 * @property {number} bitrate
 * @property {number} priming samples the encoder put in front of the sound
 * @property {number} length samples of sound, without priming and padding
 * @property {Buffer[]} packets
 */

const AAC_FRAME = 1024;
/**
 * The clock of the file ticks at least this often per second. The same choice as ffmpeg: 15360 at 30 fps, 30000 at 29.97.
 * A much faster one would run out of its 32 bits within minutes.
 */
const TICKS_PER_SECOND = 10000;
const FIXED_BOXES = 4096; // room for every box whose size does not grow with the video
const MDAT_HEADER = 16;

/**
 * Writes an MP4 with one H.264 or HEVC track and at most one AAC track.
 *
 * The index (`moov`) sits in front of the media, where players and upload services want it. It can only be
 * written last, but its size has an upper bound that is known from the start, so the space is set aside and the
 * file never has to be rewritten. Groups of frames are appended in order, each followed by its stretch of sound.
 */
export class Mp4Writer {
  /** @type {number[]} */
  #sizes = [];
  /** @type {{ offset: number, samples: number }[]} */
  #videoChunks = [];
  /** @type {{ offset: number, samples: number }[]} */
  #audioChunks = [];
  #audioWritten = 0;
  #position;
  #indexEnd;
  #file;

  /**
   * @param {import('node:fs/promises').FileHandle} file
   * @param {number} indexSpace
   */
  constructor(file, indexSpace) {
    this.#file = file;
    this.#indexEnd = FILE_TYPE.length + indexSpace;
    this.#position = this.#indexEnd + MDAT_HEADER;
  }

  /**
   * @param {string} path
   * @param {{ frames: number, groups: number, audioPackets: number }} limits the most this file will hold
   */
  static async create(path, { frames, groups, audioPackets }) {
    const perGroup = 4 + 2 * (12 + 8); // sync sample, and chunk map and offset for both tracks
    return new Mp4Writer(await open(path, 'w+'), FIXED_BOXES + 4 * (frames + audioPackets) + perGroup * (groups + 1));
  }

  /**
   * Appends one group: a keyframe and the frames that depend on it.
   * @param {Buffer[]} samples
   */
  async writeGroup(samples) {
    this.#videoChunks.push({ offset: this.#position, samples: samples.length });
    for (const sample of samples) this.#sizes.push(sample.length);
    await this.#append(samples);
  }

  /**
   * Appends sound up to packet number `end`.
   * @param {AudioTrack} audio
   * @param {number} end
   */
  async writeAudio(audio, end) {
    const packets = audio.packets.slice(this.#audioWritten, end);
    if (!packets.length) return;
    this.#audioChunks.push({ offset: this.#position, samples: packets.length });
    this.#audioWritten += packets.length;
    await this.#append(packets);
  }

  /**
   * The video samples from the keyframe of `frame`'s group up to `frame`, read back from the file.
   * @param {number} frame
   */
  async readGroup(frame) {
    let first = 0;
    for (const chunk of this.#videoChunks) {
      if (frame < first + chunk.samples) {
        const sizes = this.#sizes.slice(first, frame + 1);
        const bytes = Buffer.alloc(sizes.reduce((a, b) => a + b, 0));
        await this.#file.read(bytes, 0, bytes.length, chunk.offset);
        let at = 0;
        return sizes.map((size) => bytes.subarray(at, (at += size)));
      }
      first += chunk.samples;
    }
    throw new RangeError(`Frame ${frame} is not in the file`);
  }

  /**
   * Writes the index and returns the size of the file.
   * @param {VideoTrack} video
   * @param {AudioTrack | null} audio
   */
  async finish(video, audio) {
    const index = this.#index(video, audio);
    const spare = this.#indexEnd - FILE_TYPE.length - index.length;
    if (spare < 8) throw new Error('The MP4 index outgrew the space set aside for it');
    const filler = Buffer.alloc(8);
    filler.writeUInt32BE(spare, 0);
    filler.write('free', 4, 'latin1');
    await this.#file.write(Buffer.concat([FILE_TYPE, index, filler]), 0, undefined, 0);
    await this.#file.write(mediaHeader(this.#position - this.#indexEnd - MDAT_HEADER), 0, undefined, this.#indexEnd);
    return this.#position;
  }

  close() {
    return this.#file.close();
  }

  /** @param {Buffer[]} buffers */
  async #append(buffers) {
    const bytes = Buffer.concat(buffers);
    await this.#file.write(bytes, 0, bytes.length, this.#position);
    this.#position += bytes.length;
  }

  /**
   * @param {VideoTrack} video
   * @param {AudioTrack | null} audio
   */
  #index(video, audio) {
    const frames = this.#sizes.length;
    let ticks = 1;
    while (video.fps.num * ticks < TICKS_PER_SECOND) ticks *= 2;
    const timescale = video.fps.num * ticks;
    const delta = video.fps.den * ticks;
    const duration = frames * delta;
    let keyframe = 1;
    const keyframes = this.#videoChunks.map((chunk) => (keyframe += chunk.samples) - chunk.samples);

    const tracks = [
      track({
        id: 1,
        duration,
        size: [video.width, video.height],
        media: { timescale, duration, handler: 'vide', name: 'VideoHandler', header: full('vmhd', 0, 1, u16(0, 0, 0, 0)) },
        entry: videoEntry(video),
        timing: u32(1, frames, delta),
        keyframes,
        sizes: this.#sizes,
        chunks: this.#videoChunks,
      }),
    ];
    if (audio) {
      const sounding = Math.min(Math.round((audio.length / audio.sampleRate) * timescale), duration);
      const packets = this.#audioWritten;
      tracks.push(
        track({
          id: 2,
          duration: sounding,
          edit: u32(1, sounding, audio.priming, 0x10000), // skip the priming, never outlast the picture
          media: {
            timescale: audio.sampleRate,
            duration: packets * AAC_FRAME,
            handler: 'soun',
            name: 'SoundHandler',
            header: full('smhd', 0, 0, u16(0, 0)),
          },
          entry: audioEntry(audio),
          timing: u32(1, packets, AAC_FRAME),
          sizes: audio.packets.slice(0, packets).map((packet) => packet.length),
          chunks: this.#audioChunks,
        }),
      );
    }
    const movie = full('mvhd', 0, 0, u32(0, 0, timescale, duration, 0x10000), u16(0x100, 0), u32(0, 0), MATRIX, zeros(24), u32(tracks.length + 1));
    return box('moov', movie, ...tracks);
  }
}

const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);
const FILE_TYPE = box('ftyp', ascii('isom'), u32(0x200), ascii('isomiso2avc1mp41'));

/**
 * The 16 bytes in front of the media: a filler and a 32-bit `mdat`, or one 64-bit `mdat` when it is too large.
 * @param {number} size
 */
function mediaHeader(size) {
  if (size + 8 < 2 ** 32) return Buffer.concat([box('free'), u32(size + 8), ascii('mdat')]);
  const long = Buffer.alloc(8);
  long.writeBigUInt64BE(BigInt(size + MDAT_HEADER));
  return Buffer.concat([u32(1), ascii('mdat'), long]);
}

/**
 * @param {{
 *   id: number, duration: number, size?: [number, number], edit?: Buffer,
 *   media: { timescale: number, duration: number, handler: string, name: string, header: Buffer },
 *   entry: Buffer, timing: Buffer, keyframes?: number[], sizes: number[], chunks: { offset: number, samples: number }[],
 * }} t
 */
function track(t) {
  const [width, height] = t.size ?? [0, 0];
  const isVideo = t.size !== undefined;
  // prettier-ignore
  const header = full('tkhd', 0, 3, u32(0, 0, t.id, 0, t.duration, 0, 0), u16(0, isVideo ? 0 : 1, isVideo ? 0 : 0x100, 0), MATRIX, u32(width * 65536, height * 65536));
  const undetermined = 0x55c4; // language "und"
  const media = box(
    'mdia',
    full('mdhd', 0, 0, u32(0, 0, t.media.timescale, t.media.duration), u16(undetermined, 0)),
    full('hdlr', 0, 0, u32(0), ascii(t.media.handler), zeros(12), ascii(t.media.name + '\0')),
    box('minf', t.media.header, box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))), sampleTable(t)),
  );
  return t.edit ? box('trak', header, box('edts', full('elst', 0, 0, t.edit)), media) : box('trak', header, media);
}

/** @param {Parameters<typeof track>[0]} t */
function sampleTable({ entry, timing, keyframes, sizes, chunks }) {
  // Consecutive chunks of the same length share an entry.
  const map = [];
  for (let i = 0; i < chunks.length; i++) {
    if (i === 0 || chunks[i].samples !== chunks[i - 1].samples) map.push(i + 1, chunks[i].samples, 1);
  }
  const offsets = chunks.map((chunk) => chunk.offset);
  const long = offsets.some((offset) => offset >= 2 ** 32);
  return box(
    'stbl',
    full('stsd', 0, 0, u32(1), entry),
    full('stts', 0, 0, timing),
    ...(keyframes ? [full('stss', 0, 0, u32(keyframes.length), list32(keyframes))] : []),
    full('stsc', 0, 0, u32(map.length / 3), list32(map)),
    full('stsz', 0, 0, u32(0, sizes.length), list32(sizes)),
    long ? full('co64', 0, 0, u32(offsets.length), list64(offsets)) : full('stco', 0, 0, u32(offsets.length), list32(offsets)),
  );
}

/** @param {VideoTrack} video */
function videoEntry({ format, description, width, height }) {
  const resolution = 72 * 65536;
  return box(
    format,
    zeros(6),
    u16(1),
    zeros(16),
    u16(width, height),
    u32(resolution, resolution, 0),
    u16(1),
    zeros(32),
    u16(24, 0xffff),
    box(format === 'avc1' ? 'avcC' : 'hvcC', description),
    box('colr', ascii('nclx'), u16(1, 1, 1), zeros(1)), // BT.709 primaries, transfer and matrix, limited range
  );
}

/** @param {AudioTrack} audio */
function audioEntry({ description, sampleRate, channels, bitrate }) {
  const AAC = 0x40;
  const AUDIO_STREAM = 0x15;
  const decoder = descriptor(4, Buffer.from([AAC, AUDIO_STREAM, 0, 0, 0]), u32(bitrate, bitrate), descriptor(5, description));
  const elementary = descriptor(3, u16(2), zeros(1), decoder, descriptor(6, Buffer.from([2])));
  return box('mp4a', zeros(6), u16(1), zeros(8), u16(channels, 16, 0, 0), u32(sampleRate * 65536), full('esds', 0, 0, elementary));
}

/**
 * @param {number} tag
 * @param {...Buffer} parts
 */
function descriptor(tag, ...parts) {
  const body = Buffer.concat(parts);
  if (body.length > 127) throw new RangeError('Audio descriptor too long');
  return Buffer.concat([Buffer.from([tag, body.length]), body]);
}

/**
 * @param {string} type
 * @param {...Buffer} parts
 */
function box(type, ...parts) {
  const size = parts.reduce((sum, part) => sum + part.length, 8);
  return Buffer.concat([u32(size), ascii(type), ...parts], size);
}

/**
 * A box with a version and flags.
 * @param {string} type
 * @param {number} version
 * @param {number} flags
 * @param {...Buffer} parts
 */
function full(type, version, flags, ...parts) {
  return box(type, u32(version * 2 ** 24 + flags), ...parts);
}

/** @param {string} text */
function ascii(text) {
  return Buffer.from(text, 'latin1');
}

/** @param {number} count */
function zeros(count) {
  return Buffer.alloc(count);
}

/** @param {...number} values */
function u16(...values) {
  const out = Buffer.alloc(values.length * 2);
  values.forEach((value, i) => out.writeUInt16BE(value, i * 2));
  return out;
}

/** @param {...number} values */
function u32(...values) {
  return list32(values);
}

/** @param {number[]} values */
function list32(values) {
  const out = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => out.writeUInt32BE(value, i * 4));
  return out;
}

/** @param {number[]} values */
function list64(values) {
  const out = Buffer.alloc(values.length * 8);
  values.forEach((value, i) => out.writeBigUInt64BE(BigInt(value), i * 8));
  return out;
}
