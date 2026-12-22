/*
 * Hardware encoders behind WebCodecs leave the colour description out of the H.264 bitstream. Players then guess,
 * and some guess BT.601, which shifts every colour. This writes BT.709 limited range into the sequence parameter
 * set (ITU-T H.264, 7.3.2.1.1 and E.1.1).
 */

const BT709 = 1;
const VIDEO_FORMAT_UNSPECIFIED = 5;
const CHROMA_CENTER = 1; // Chrome averages each 2x2 block, so a chroma sample sits in the middle of it
const HIGH_PROFILES = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128]);
const EXTENDED_SAR = 255;

/**
 * Returns the decoder configuration record (`avcC`) with the colour description added to every SPS.
 * @param {Buffer} record
 */
export function tagAvcColour(record) {
  const parts = [record.subarray(0, 5)];
  let at = 5;
  const count = record[at] & 0x1f;
  parts.push(record.subarray(at, ++at));
  for (let i = 0; i < count; i++) {
    const length = record.readUInt16BE(at);
    const sps = tagSpsColour(record.subarray(at + 2, at + 2 + length));
    const size = Buffer.alloc(2);
    size.writeUInt16BE(sps.length);
    parts.push(size, sps);
    at += 2 + length;
  }
  parts.push(record.subarray(at));
  return Buffer.concat(parts);
}

/** @param {Buffer} nal an SPS NAL unit, header byte included */
export function tagSpsColour(nal) {
  const bits = new BitReader(unescape(nal.subarray(1)));
  const profile = bits.read(8);
  bits.skip(16); // constraint flags, level
  bits.golomb(); // seq_parameter_set_id
  if (HIGH_PROFILES.has(profile)) {
    const chroma = bits.golomb();
    if (chroma === 3) bits.skip(1);
    bits.golomb(); // bit_depth_luma_minus8
    bits.golomb(); // bit_depth_chroma_minus8
    bits.skip(1); // qpprime_y_zero_transform_bypass_flag
    if (bits.read(1)) for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) if (bits.read(1)) skipScalingList(bits, i < 6 ? 16 : 64);
  }
  bits.golomb(); // log2_max_frame_num_minus4
  const order = bits.golomb();
  if (order === 0) bits.golomb();
  else if (order === 1) {
    bits.skip(1);
    bits.golomb();
    bits.golomb();
    for (let n = bits.golomb(); n > 0; n--) bits.golomb();
  }
  bits.golomb(); // max_num_ref_frames
  bits.skip(1); // gaps_in_frame_num_value_allowed_flag
  bits.golomb(); // pic_width_in_mbs_minus1
  bits.golomb(); // pic_height_in_map_units_minus1
  if (!bits.read(1)) bits.skip(1); // frame_mbs_only_flag, mb_adaptive_frame_field_flag
  bits.skip(1); // direct_8x8_inference_flag
  if (bits.read(1)) for (let i = 0; i < 4; i++) bits.golomb(); // cropping

  const out = new BitWriter();
  out.copy(bits.bytes, 0, bits.at);
  out.write(1, 1); // vui_parameters_present_flag
  const hadVui = bits.read(1) === 1;
  if (hadVui) {
    const start = bits.at;
    if (bits.read(1) && bits.read(8) === EXTENDED_SAR) bits.skip(32);
    if (bits.read(1)) bits.skip(1); // overscan
    out.copy(bits.bytes, start, bits.at);
    if (bits.read(1)) {
      bits.skip(4); // video_format, video_full_range_flag
      if (bits.read(1)) bits.skip(24);
    }
    if (bits.read(1)) {
      bits.golomb();
      bits.golomb();
    }
  } else {
    out.write(0, 2); // no aspect ratio, no overscan
  }
  out.write(1, 1); // video_signal_type_present_flag
  out.write(VIDEO_FORMAT_UNSPECIFIED, 3);
  out.write(0, 1); // limited range
  out.write(1, 1); // colour_description_present_flag
  for (let i = 0; i < 3; i++) out.write(BT709, 8); // primaries, transfer, matrix
  out.write(1, 1); // chroma_loc_info_present_flag
  out.golomb(CHROMA_CENTER);
  out.golomb(CHROMA_CENTER);
  if (hadVui) out.copy(bits.bytes, bits.at, bits.end);
  else out.write(0, 5); // no timing, no HRD (2 flags), no pic_struct, no bitstream restriction
  out.write(1, 1); // rbsp_stop_one_bit
  return Buffer.concat([nal.subarray(0, 1), escape(out.finish())]);
}

/**
 * @param {BitReader} bits
 * @param {number} size
 */
function skipScalingList(bits, size) {
  let last = 8;
  let next = 8;
  for (let i = 0; i < size; i++) {
    if (next !== 0) next = (last + bits.signedGolomb() + 256) % 256;
    last = next === 0 ? last : next;
  }
}

/**
 * Removes emulation prevention bytes: 00 00 03 → 00 00.
 * @param {Buffer} data
 */
function unescape(data) {
  const out = [];
  for (let i = 0; i < data.length; i++) {
    if (i >= 2 && data[i] === 3 && data[i - 1] === 0 && data[i - 2] === 0) continue;
    out.push(data[i]);
  }
  return Buffer.from(out);
}

/**
 * Inserts emulation prevention bytes.
 * @param {Buffer} data
 */
function escape(data) {
  const out = [];
  let zeros = 0;
  for (const byte of data) {
    if (zeros === 2 && byte <= 3) {
      out.push(3);
      zeros = 0;
    }
    out.push(byte);
    zeros = byte === 0 ? zeros + 1 : 0;
  }
  return Buffer.from(out);
}

class BitReader {
  /** @param {Buffer} bytes a raw byte sequence payload, trailing bits included */
  constructor(bytes) {
    this.bytes = bytes;
    this.at = 0;
    let last = bytes.length - 1;
    while (bytes[last] === 0) last--;
    /** Position of the stop bit, the first bit that is not payload. */
    this.end = last * 8 + 7 - Math.log2(bytes[last] & -bytes[last]);
  }

  /** @param {number} count */
  read(count) {
    let value = 0;
    for (; count > 0; count--, this.at++) value = value * 2 + ((this.bytes[this.at >> 3] >> (7 - (this.at & 7))) & 1);
    return value;
  }

  /** @param {number} count */
  skip(count) {
    this.at += count;
  }

  golomb() {
    let zeros = 0;
    while (this.read(1) === 0) if (++zeros > 32) throw new Error('Malformed H.264 sequence parameter set');
    return 2 ** zeros - 1 + this.read(zeros);
  }

  signedGolomb() {
    const code = this.golomb();
    return code % 2 ? (code + 1) / 2 : -code / 2;
  }
}

class BitWriter {
  /** @type {number[]} */
  #bits = [];

  /**
   * @param {number} value
   * @param {number} count
   */
  write(value, count) {
    for (let i = count - 1; i >= 0; i--) this.#bits.push((value >> i) & 1);
  }

  /** @param {number} value */
  golomb(value) {
    const length = 32 - Math.clz32(value + 1);
    this.write(0, length - 1);
    this.write(value + 1, length);
  }

  /**
   * @param {Buffer} bytes
   * @param {number} from bit position
   * @param {number} to bit position
   */
  copy(bytes, from, to) {
    for (let i = from; i < to; i++) this.#bits.push((bytes[i >> 3] >> (7 - (i & 7))) & 1);
  }

  finish() {
    while (this.#bits.length % 8) this.#bits.push(0);
    const out = Buffer.alloc(this.#bits.length / 8);
    this.#bits.forEach((bit, i) => {
      out[i >> 3] |= bit << (7 - (i & 7));
    });
    return out;
  }
}
