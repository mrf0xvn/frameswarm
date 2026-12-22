/*
 * Runs in a blank page of its own: decodes a sound file of any format the browser knows and encodes it as AAC.
 * `from` is where in the sound the video starts.
 */
async function encodeAudio({ url, from, seconds, bitrate }) {
  const RATE = 48000;
  const PACKET = 1024;
  // Silence in front of the sound. The encoder of Windows swallows the first 10 ms of what it gets.
  const LEAD = 2 * PACKET;

  const response = await fetch(url);
  if (!response.ok) throw new Error(`Audio: HTTP ${response.status}`);
  const decoded = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(await response.arrayBuffer()).catch(() => {
    throw new Error('Audio: the browser cannot decode this file');
  });
  const sound = decoded.numberOfChannels > 2 ? await mixDown(decoded) : decoded;
  const channels = Math.min(2, sound.numberOfChannels);
  const start = Math.round(from * RATE);
  const available = Math.min(sound.length - start, Math.ceil(seconds * RATE));
  const length = Math.max(available, PACKET); // if the sound ends before the video starts, a moment of silence
  const config = { codec: 'mp4a.40.2', sampleRate: RATE, numberOfChannels: channels, bitrate, aac: { format: 'aac' } };
  const support = await AudioEncoder.isConfigSupported(config).catch(() => ({ supported: false }));
  if (!support.supported) return null;

  /** Makes stereo out of surround sound, and turns it down if the sum of the channels is too loud. */
  async function mixDown(surround) {
    const context = new OfflineAudioContext(2, surround.length, RATE);
    const source = new AudioBufferSourceNode(context, { buffer: surround });
    source.connect(context.destination);
    source.start();
    const stereo = await context.startRendering();
    const sides = [stereo.getChannelData(0), stereo.getChannelData(1)];
    let peak = 1;
    for (const side of sides) for (const value of side) peak = Math.max(peak, Math.abs(value));
    if (peak > 1) for (const side of sides) for (let i = 0; i < side.length; i++) side[i] /= peak;
    return stereo;
  }

  /** Encodes the lead, `read(channel, at, target)` until `length` samples, and as much silence as it takes to get all of them out. */
  async function encode(length, read) {
    const packets = [];
    let description = null;
    let failure = null;
    const encoder = new AudioEncoder({
      output(chunk, metadata) {
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        packets.push(bytes);
        const found = metadata?.decoderConfig?.description;
        if (found) description = ArrayBuffer.isView(found) ? new Uint8Array(found.buffer, found.byteOffset, found.byteLength) : new Uint8Array(found);
      },
      error: (error) => (failure = error),
    });
    encoder.configure(config);
    const tail = 4 * PACKET;
    for (let at = -LEAD; at < length + tail; at += PACKET) {
      const data = new Float32Array(PACKET * channels);
      for (let c = 0; c < channels; c++) read(c, at, data.subarray(c * PACKET, (c + 1) * PACKET));
      const block = new AudioData({
        format: 'f32-planar',
        sampleRate: RATE,
        numberOfFrames: PACKET,
        numberOfChannels: channels,
        timestamp: Math.round(((at + LEAD) * 1e6) / RATE),
        data,
      });
      encoder.encode(block);
      block.close();
    }
    await encoder.flush();
    encoder.close();
    if (failure) throw failure;
    return { packets, description };
  }

  /** How many samples there are in front of the sound: the lead, and what the encoder adds. That differs, so encode a click and look for it. */
  async function measurePriming() {
    const CLICK = 6000;
    const { packets, description } = await encode(12000, (c, at, target) => {
      if (CLICK >= at && CLICK < at + target.length) target[CLICK - at] = 0.9;
    });
    let position = 0;
    let best = { value: 0, at: CLICK };
    const decoder = new AudioDecoder({
      output(block) {
        const samples = new Float32Array(block.numberOfFrames);
        block.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
        samples.forEach((value, i) => {
          if (Math.abs(value) > best.value) best = { value: Math.abs(value), at: position + i };
        });
        position += block.numberOfFrames;
        block.close();
      },
      error() {},
    });
    decoder.configure({ codec: config.codec, sampleRate: RATE, numberOfChannels: channels, description });
    packets.forEach((data, i) => decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: i * 21333, data })));
    await decoder.flush();
    decoder.close();
    return best.at - CLICK;
  }

  const priming = await measurePriming();
  const { packets, description } = await encode(length, (c, at, target) => {
    if (at >= 0 && at < available) target.set(sound.getChannelData(c).subarray(start + at, start + Math.min(at + target.length, available)));
  });
  const needed = Math.ceil((priming + length) / PACKET);
  const text = (bytes) => {
    let out = '';
    for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(out);
  };
  return { sampleRate: RATE, channels, bitrate, priming, length, description: text(description), packets: packets.slice(0, needed).map(text) };
}
