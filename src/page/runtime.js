/*
 * Runs inside the page being rendered. Finds the page's seek function and canvas, draws the frames it is
 * asked for, and hands each canvas straight to the browser's hardware video encoder. Only compressed video
 * leaves the browser.
 *
 * Injected before any page script, so that it sees every canvas the page creates.
 */
(() => {
  'use strict';
  if (window.__frameswarm) return;

  // Binary messages: kind (1 byte), flags (1 byte), 2 unused, number (uint32 LE), payload.
  const HEADER = 8;
  const VIDEO = 1;
  const RAW = 2;
  const STILL = 3;
  const READY_POLL_MS = 10;
  // After this time, the renderer hears what the page is still missing.
  const PATIENCE_MS = 5000;
  // Frames handed to the encoder and not yet encoded. Enough to keep it busy, few enough to spare video memory.
  const ENCODER_DEPTH = 4;
  // An encoder that has said nothing for this long is holding frames back and has to be flushed.
  const ENCODER_SILENCE_MS = 500;
  const FLUSH_TIMEOUT_MS = 5000;
  const MAX_UNSENT_BYTES = 64 << 20;
  // A finished frame is compared with the page in squares of this size, or a small object in the wrong place would not
  // show in the average of the whole picture.
  const BLOCK = 32;

  /** @type {WebSocket} */
  let socket;
  let config;
  let seek;
  let canvas = null;
  let returned = null; // the canvas whose toDataURL() the frame function called last
  let seeking = false;
  let encoder = null;
  let rawCredit = 0;
  let wakeRaw = null;
  /** The frames being rendered: `next` is the first one not finished, `to` may move closer while it runs. */
  let run = { id: 0, next: 0, to: 0 };

  // Pages written for a screenshot loop return canvas.toDataURL() from their frame function. That encode is the
  // slowest part of such a loop and nothing here needs it: take note of the canvas and skip the work.
  const { toDataURL } = HTMLCanvasElement.prototype;
  HTMLCanvasElement.prototype.toDataURL = function (...args) {
    if (!seeking) return toDataURL.apply(this, args);
    returned = this;
    return 'data:,';
  };

  // When the graphics driver gives up, WebGL and WebGPU keep "working" and draw nothing. Report it, so that the frames are
  // rendered again elsewhere. Pages also throw contexts away themselves, for example after trying out what WebGL can do.
  const watched = new WeakSet();
  const discarded = new WeakSet();
  /** The 2D context of every canvas that has one. */
  const flat = new WeakMap();
  for (const { prototype } of [HTMLCanvasElement, OffscreenCanvas]) {
    const { getContext } = prototype;
    prototype.getContext = function (...args) {
      const context = getContext.apply(this, args);
      if (context && args[0] === '2d') flat.set(this, context);
      if (context && /^webgl/.test(args[0]) && !watched.has(this)) {
        watched.add(this);
        this.addEventListener('webglcontextlost', () => discarded.has(this) || tell({ type: 'crashed', message: 'WebGL context lost' }));
      }
      return context;
    };
  }
  for (const { prototype } of [WebGLRenderingContext, WebGL2RenderingContext]) {
    const { getExtension } = prototype;
    prototype.getExtension = function (name) {
      const extension = getExtension.call(this, name);
      if (extension?.loseContext && !Object.hasOwn(extension, 'loseContext')) {
        const { loseContext } = extension;
        extension.loseContext = () => {
          discarded.add(this.canvas);
          loseContext.call(extension);
        };
      }
      return extension;
    };
  }
  if (typeof GPUAdapter !== 'undefined') {
    const { requestDevice } = GPUAdapter.prototype;
    GPUAdapter.prototype.requestDevice = async function (...args) {
      const device = await requestDevice.apply(this, args);
      device.lost.then(({ reason }) => reason === 'destroyed' || tell({ type: 'crashed', message: 'WebGPU device lost' }));
      return device;
    };
  }

  // ---------- 2D canvases as textures ----------

  // Faces and captions are often painted on a small 2D canvas and put into a scene as a texture. Chrome keeps the canvas
  // on the graphics card. Copying it into a texture is quick there, but not if the texture is in sRGB, as pictures are in
  // three.js: then Chrome reads the canvas back, converts it and uploads it again, 10 ms for 512 x 512 pixels. From
  // ordinary memory it takes 2 ms. Chrome moves a canvas there for good when it has been read a few times.
  const SRGB8 = 0x8c41;
  const SRGB8_ALPHA8 = 0x8c43;
  const READS = 3;
  const srgb = new WeakSet();
  const moved = new WeakSet();
  function moveToMemory(source) {
    const context = flat.get(source);
    if (!context || moved.has(source)) return;
    moved.add(source);
    for (let i = 0; i < READS; i++) context.getImageData(0, 0, 1, 1);
  }
  const isSrgb = (format) => format === SRGB8_ALPHA8 || format === SRGB8;
  const { texStorage2D, texImage2D, texSubImage2D } = WebGL2RenderingContext.prototype;
  Object.assign(WebGL2RenderingContext.prototype, {
    texStorage2D(target, levels, format, ...size) {
      if (target === this.TEXTURE_2D && isSrgb(format)) srgb.add(this.getParameter(this.TEXTURE_BINDING_2D));
      return texStorage2D.call(this, target, levels, format, ...size);
    },
    texImage2D(...args) {
      if (isSrgb(args[2])) moveToMemory(args.at(-1));
      return texImage2D.apply(this, args);
    },
    texSubImage2D(...args) {
      const source = args.at(-1);
      if (flat.has(source) && args[0] === this.TEXTURE_2D && srgb.has(this.getParameter(this.TEXTURE_BINDING_2D))) moveToMemory(source);
      return texSubImage2D.apply(this, args);
    },
  });

  // ---------- time and chance ----------

  // Several browsers draw one video, each of them faster than it plays, so the clock of the machine means nothing to the
  // page. It gets one of its own, which stands at the start while the page loads and then always at the frame being drawn.
  // Only timers stay real, because pages wait for things with them.
  const machine = {
    now: performance.now.bind(performance),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
  };
  /** A microsecond instead of zero, because many pages take zero for "not started yet": `if (!start) start = performance.now()` */
  const START = 0.001;
  /** Milliseconds since the start of the video. */
  let time = START;
  /** The date at the start of the video, the same in every browser. */
  let epoch = 0;

  /** Every look at the clock takes a microsecond, so that a loop that waits for time to pass comes to an end. */
  function now() {
    const value = time;
    time += 0.001;
    return value;
  }
  Performance.prototype.now = now;
  Object.defineProperty(Performance.prototype, 'timeOrigin', { get: () => epoch });
  Object.defineProperty(AnimationTimeline.prototype, 'currentTime', { get: () => time });
  Date.now = () => Math.floor(epoch + now());
  window.Date = new Proxy(Date, {
    construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [target.now()], newTarget),
    apply: (target) => new target(target.now()).toString(),
  });
  Date.prototype.constructor = Date;

  /** What the page wants to do in its next animation frame, by handle. */
  const callbacks = new Map();
  let handle = 0;
  let loading = true;
  /** Between two frames the page has nothing to animate. Its loop, if it has one for people to watch, would only be in the way. */
  let resting = false;
  let waking = false;
  window.requestAnimationFrame = (callback) => {
    callbacks.set(++handle, callback);
    wakeLoop();
    return handle;
  };
  window.cancelAnimationFrame = (which) => void callbacks.delete(which);
  function wakeLoop() {
    if (resting || waking) return;
    waking = true;
    const wake = () => {
      waking = false;
      if (!resting) animate();
    };
    if (loading) machine.requestAnimationFrame(wake);
    else nextTask().then(wake); // no need to keep pace with the screen any more
  }

  /** One turn of the page's animation loop. Returns what its callbacks returned. */
  function animate() {
    const start = time;
    const before = random;
    const results = [...callbacks].map(([which, callback]) => (callbacks.delete(which) ? callback(start) : undefined));
    // How often a loop turns while the page loads is up to chance. It must not use up the random numbers of what comes later.
    if (loading) random = before;
    return results;
  }

  /** With --loop this takes the place of the seek function. */
  function turnLoop() {
    if (!callbacks.size) throw new Error('The animation loop of the page has ended');
    const results = animate();
    return results.some(isPromise) ? Promise.all(results) : undefined;
  }

  const isPromise = (value) => typeof value?.then === 'function';

  // The same goes for random numbers, or the stars of a page would jump wherever another browser takes over. There is one
  // sequence for the loading of the page and one for each frame. (The generator is mulberry32.)
  const SEED = 0x2f6e2b1;
  let random = SEED;
  Math.random = () => {
    random = (random + 0x6d2b79f5) | 0;
    let bits = Math.imul(random ^ (random >>> 15), random | 1);
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61);
    return ((bits ^ (bits >>> 14)) >>> 0) / 2 ** 32;
  };

  // ---------- finding the way around the page ----------

  /** Resolves in a new task without the 4 ms clamp of setTimeout, so that encoder and socket events get their turn. */
  const nextTask = (() => {
    const { port1, port2 } = new MessageChannel();
    let waiting = [];
    port1.onmessage = () => {
      const run = waiting;
      waiting = [];
      for (const resolve of run) resolve();
    };
    return () =>
      new Promise((resolve) => {
        waiting.push(resolve);
        port2.postMessage(0);
      });
  })();

  function tell(message) {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }

  function packet(kind, flags, number, size) {
    const bytes = new Uint8Array(HEADER + size);
    bytes[0] = kind;
    bytes[1] = flags;
    new DataView(bytes.buffer).setUint32(4, number, true);
    return bytes;
  }

  /** `--seek` is an expression such as `window.film.drawAt`. It may not exist until the page has loaded. */
  function findSeek() {
    if (config.loop) return document.readyState === 'complete' && callbacks.size ? turnLoop : null;
    if (config.seek) {
      try {
        const found = (0, eval)(config.seek);
        if (typeof found !== 'function') return null;
        const owner = /^([\w$.]+)\.[\w$]+$/.exec(config.seek)?.[1]; // a method such as `film.drawAt` needs its object
        return owner ? found.bind((0, eval)(owner)) : found;
      } catch {
        return null;
      }
    }
    for (const name of ['seek', 'frame']) if (typeof window[name] === 'function') return window[name].bind(window);
    return null;
  }

  function findCanvas() {
    if (config.canvas) {
      const found = document.querySelector(config.canvas);
      if (!isCanvas(found)) throw new Error(`--canvas "${config.canvas}" does not select a canvas`);
      return found;
    }
    if (returned) return returned;
    if (isCanvas(window.canvas)) return window.canvas;
    const all = [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height);
    if (!all.length) throw new Error('No canvas found. Add it to the document, set window.canvas, or pass --canvas.');
    return all[0];
  }

  function isCanvas(value) {
    return value instanceof HTMLCanvasElement || (typeof OffscreenCanvas !== 'undefined' && value instanceof OffscreenCanvas);
  }

  /** Whether a script of the page has failed. Pictures and the like that are missing do not count. */
  let broken = false;
  const noticeFailure = ({ error, target }) => (broken ||= Boolean(error) || target instanceof HTMLScriptElement);
  addEventListener('error', noticeFailure, true);
  addEventListener('unhandledrejection', () => (broken = true));

  /** The page is ready once `window.ready`, if it has one, is truthy or resolved, and there is a seek function. */
  async function waitUntilReady() {
    let missing;
    const late = () => new Error(`The page was not ready after ${config.loadTimeout / 1000} s: ${missing}`);
    let patient = true;
    const patience = setTimeout(() => {
      patient = false;
      tell({ type: 'waiting', message: missing });
    }, PATIENCE_MS);
    const deadline = machine.now() + config.loadTimeout;
    for (;;) {
      const { ready } = window;
      if (isPromise(ready)) {
        missing = 'window.ready is still pending';
        await Promise.race([ready, new Promise((_, fail) => setTimeout(() => fail(late()), config.loadTimeout))]);
      }
      seek = findSeek(); // only now: the page may have put the real one in place while it was getting ready
      const pending = ready !== undefined && !ready;
      if (seek && !pending) return clearTimeout(patience);
      if (seek) missing = 'window.ready is still false';
      else if (config.loop) missing = 'it does not call requestAnimationFrame()';
      else
        missing = config.seek ? `${config.seek} is not a function` : 'no seek function. Define window.seek = (seconds) => { draw }, or pass --seek or --loop.';
      if (machine.now() > deadline) throw late();
      // Nothing is on its way any more that could still bring the function.
      if (!seek && broken && !patient && ready === undefined && document.readyState === 'complete')
        throw new Error(`The page is not ready, and one of its scripts has failed: ${missing}`);
      await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS));
    }
  }

  /**
   * Draws a frame. A page may start its own clock with the first frame it draws, or scatter its stars. So for `rehearsal`,
   * the first drawing of a browser, which nobody sees, time and chance are the same in every browser.
   */
  async function draw(index, rehearsal = false) {
    const frame = config.base + index;
    const seconds = (frame * config.fps.den) / config.fps.num;
    time = rehearsal ? START : START + (seconds + loopDelay()) * 1000;
    random = rehearsal ? SEED : Math.imul(Math.round(frame) + 1, 0x9e3779b1); // far away from the sequences of the frames around it
    loading = false;
    seeking = resting = true;
    try {
      const result = seek(seconds, Math.round(frame)); // a still may lie between two frames
      if (isPromise(result)) {
        resting = Boolean(config.loop); // a seek function may be waiting for an animation frame
        if (callbacks.size) wakeLoop();
        await result;
      }
    } catch (error) {
      throw new Error(`Frame ${index}: ${error?.stack || error}`);
    } finally {
      seeking = false;
      resting = true;
    }
  }

  /** The first animation frame of a page comes a little after it has loaded. p5.js draws nothing before that. */
  const loopDelay = () => (config.loop ? config.fps.den / config.fps.num : 0);

  // ---------- one pass over the canvas on the GPU ----------

  /** Draws `source` into `target` size with a fragment shader that reads the canvas through `at(x, y)`, row 0 at the top. */
  class CanvasPass {
    constructor(canvas, attributes, fragment) {
      const gl = (this.gl = canvas.getContext('webgl2', { antialias: false, depth: false, stencil: false, ...attributes }));
      if (!gl) throw new Error('WebGL2 is not available');
      this.canvas = canvas;
      const vertex = `#version 300 es
        void main() {
          vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
          gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
        }`;
      const header = `#version 300 es
        precision highp float;
        precision highp int;
        uniform sampler2D source;
        out vec4 color;
        vec3 at(int x, int y) { return texelFetch(source, clamp(ivec2(x, y), ivec2(0), textureSize(source, 0) - 1), 0).rgb; }`;
      const program = gl.createProgram();
      for (const [type, text] of [
        [gl.VERTEX_SHADER, vertex],
        [gl.FRAGMENT_SHADER, header + fragment],
      ]) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, text);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`Shader: ${gl.getProgramInfoLog(program)}`);
      gl.useProgram(program);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.NEAREST);
      for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, name, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true); // see-through parts of a canvas are shown on black
    }

    apply(source) {
      const { gl } = this;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return this.canvas;
    }
  }

  /**
   * Some encoders turn RGB into YUV with the full range of values, where video uses 16 to 235 for black to white.
   * Squeezing the colours into that range first gives exactly the values a correct conversion would.
   */
  class Squeezer extends CanvasPass {
    constructor(width, height) {
      super(
        new OffscreenCanvas(width, height),
        { alpha: false },
        `
        void main() {
          int top = textureSize(source, 0).y - 1;
          color = vec4((16.0 + 219.0 * at(int(gl_FragCoord.x), top - int(gl_FragCoord.y))) / 255.0, 1.0);
        }`,
      );
    }
  }
  let squeezer = null;

  // ---------- hardware encoder in the browser ----------

  // Smallest level that allows the frame size and rate: [level, macroblocks per frame, macroblocks per second]
  // prettier-ignore
  const H264_LEVELS = [[31, 3600, 108000], [32, 5120, 216000], [40, 8192, 245760], [42, 8704, 522240], [50, 22080, 589824], [51, 36864, 983040],
    [52, 36864, 2073600], [60, 139264, 4177920], [61, 139264, 8355840], [62, 139264, 16711680]];
  // [level x 30, luma samples per frame, luma samples per second]
  // prettier-ignore
  const HEVC_LEVELS = [[93, 983040, 33177600], [120, 2228224, 66846720], [123, 2228224, 133693440], [150, 8912896, 267386880],
    [153, 8912896, 534773760], [156, 8912896, 1069547520], [180, 35651584, 1069547520], [183, 35651584, 2139095040], [186, 35651584, 4278190080]];

  function encoderConfig({ width, height }) {
    const fps = config.fps.num / config.fps.den;
    const pick = (levels, size) => (levels.find(([, frame, second]) => size <= frame && size * fps <= second) ?? levels.at(-1))[0];
    const codec =
      config.codec === 'hevc'
        ? `hvc1.1.6.L${pick(HEVC_LEVELS, width * height)}.B0`
        : `avc1.6400${pick(H264_LEVELS, Math.ceil(width / 16) * Math.ceil(height / 16)).toString(16)}`;
    return {
      codec,
      width,
      height,
      framerate: fps,
      hardwareAcceleration: 'prefer-hardware',
      bitrateMode: 'quantizer',
      latencyMode: 'quality',
      ...(config.codec === 'hevc' ? { hevc: { format: 'hevc' } } : { avc: { format: 'avc' } }),
    };
  }

  /**
   * Frames inside the encoder, by timestamp. Encoders expect time to move forward, but a worker may well be sent back
   * to an earlier part of the video, so timestamps just count and this is where the frame numbers are.
   */
  const inside = new Map();
  let clock = 0;
  const WARM_UP = -1;

  function openEncoder(size) {
    encoder = new VideoEncoder({
      output(chunk, metadata) {
        const description = metadata?.decoderConfig?.description;
        if (description) {
          const view = ArrayBuffer.isView(description)
            ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
            : new Uint8Array(description);
          tell({ type: 'codec', codec: metadata.decoderConfig.codec, description: btoa(String.fromCharCode(...view)) });
        }
        const index = inside.get(chunk.timestamp);
        inside.delete(chunk.timestamp);
        wakeEncoder();
        if (index === WARM_UP) return;
        const bytes = packet(VIDEO, chunk.type === 'key' ? 1 : 0, index, chunk.byteLength);
        chunk.copyTo(bytes.subarray(HEADER));
        socket.send(bytes);
      },
      error(error) {
        tell({ type: 'crashed', message: `Video encoder: ${error.message}` });
      },
    });
    encoder.configure(encoderConfig(size));
  }

  /**
   * An encoder takes a second to get going, most of it in other processes. So send it a black picture while the page is
   * still loading, and hope that the canvas will have the size of the window.
   */
  function warmUp() {
    const blank = new OffscreenCanvas(innerWidth, innerHeight);
    blank.getContext('2d', { alpha: false });
    openEncoder(blank);
    encode(blank, WARM_UP, true);
  }

  function encode(source, index, keyFrame) {
    const duration = (1e6 * config.fps.den) / config.fps.num;
    const timestamp = Math.round(clock++ * duration);
    const frame = new VideoFrame(source, { timestamp, duration: Math.round(duration), alpha: 'discard' });
    const quantizer = { quantizer: config.qp };
    inside.set(timestamp, index);
    encoder.encode(frame, { keyFrame, avc: quantizer, hevc: quantizer });
    frame.close();
  }

  let wakeEncoder = () => {};
  /** Resolves with true after the next encoded frame, or with false when the encoder stays silent. */
  const encoderOutput = () =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ENCODER_SILENCE_MS, false);
      wakeEncoder = () => {
        clearTimeout(timer);
        resolve(true);
      };
    });

  async function encodeFrame(index, first) {
    if (config.squeeze) squeezer ??= new Squeezer(canvas.width, canvas.height);
    encode(squeezer ? squeezer.apply(canvas) : canvas, index, first || index % config.gop === 0);
    while (inside.size > ENCODER_DEPTH && (await encoderOutput()));
  }

  /**
   * Waits until every frame has left the encoder. Calling flush() straight away is not safe: Chrome can lose the last
   * frames when their textures are still on the way to the encoder. Hardware encoders hand out each frame anyway.
   */
  async function emptyEncoder() {
    while (inside.size && (await encoderOutput()));
    if (inside.size) await Promise.race([encoder.flush(), new Promise((resolve) => setTimeout(resolve, FLUSH_TIMEOUT_MS))]);
    if (inside.size) throw new EncoderError(`The video encoder lost ${inside.size} frames`);
  }

  class EncoderError extends Error {}

  // ---------- raw NV12 frames for an encoder outside the browser ----------

  // BT.709 limited range. Four bytes of the NV12 image go into each RGBA pixel: rows of luma, then rows of interleaved
  // chroma. A chroma sample sits level with the left pixel of its four, between the two rows, where H.264 and HEVC expect it.
  const NV12 = `
    const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
    float luma(int x, int y) { return (16.0 + 219.0 * dot(at(x, y), LUMA)) / 255.0; }
    vec2 chroma(int x, int y) {
      vec3 c = (at(x - 1, y) + at(x + 1, y) + at(x - 1, y + 1) + at(x + 1, y + 1) + 2.0 * (at(x, y) + at(x, y + 1))) / 8.0;
      float l = dot(c, LUMA);
      return (128.0 + 224.0 * vec2((c.b - l) / 1.8556, (c.r - l) / 1.5748)) / 255.0;
    }
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy);
      int x = p.x * 4;
      int height = textureSize(source, 0).y;
      if (p.y < height) {
        color = vec4(luma(x, p.y), luma(x + 1, p.y), luma(x + 2, p.y), luma(x + 3, p.y));
      } else {
        int y = (p.y - height) * 2;
        color = vec4(chroma(x, y), chroma(x + 2, y));
      }
    }`;

  class Nv12Reader extends CanvasPass {
    constructor(width, height) {
      super(new OffscreenCanvas(1, 1), {}, NV12);
      const { gl } = this;
      this.width = Math.ceil(width / 4); // in RGBA pixels of four bytes, so rows are padded to a multiple of 4
      this.height = (height * 3) / 2;
      this.size = this.width * 4 * this.height;
      this.buffers = [];
      gl.bindRenderbuffer(gl.RENDERBUFFER, gl.createRenderbuffer());
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, this.width, this.height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, gl.getParameter(gl.RENDERBUFFER_BINDING));
      gl.viewport(0, 0, this.width, this.height);
    }

    /** Converts the canvas and starts copying the result out of the GPU. */
    start(source, index) {
      const { gl } = this;
      this.apply(source);
      let buffer = this.buffers.pop();
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer ?? (buffer = gl.createBuffer()));
      if (!buffer.sized) {
        gl.bufferData(gl.PIXEL_PACK_BUFFER, this.size, gl.STREAM_READ);
        buffer.sized = true;
      }
      gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      return { index, buffer, fence };
    }

    async finish({ index, buffer, fence }) {
      const { gl } = this;
      while (gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) await nextTask();
      gl.deleteSync(fence);
      const bytes = packet(RAW, 0, index, this.size);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, bytes, HEADER);
      this.buffers.push(buffer);
      return bytes;
    }
  }

  let reader = null;
  const reading = [];

  async function readFrame(index) {
    reader ??= new Nv12Reader(canvas.width, canvas.height);
    reading.push(reader.start(canvas, index));
    if (reading.length >= 3) await sendRaw();
  }

  async function sendRaw() {
    while (rawCredit <= 0) await new Promise((resolve) => (wakeRaw = resolve));
    rawCredit--;
    socket.send(await reader.finish(reading.shift()));
  }

  // ---------- commands from the renderer ----------

  async function render({ run: id, from, to, squeeze }) {
    run = { id, next: from, to };
    config.squeeze = squeeze;
    while (run.next < run.to) {
      const index = run.next;
      await draw(index);
      if (encoder) await encodeFrame(index, index === from);
      else await readFrame(index);
      run.next = index + 1;
      await nextTask();
      while (socket.bufferedAmount > MAX_UNSENT_BYTES) await new Promise((resolve) => setTimeout(resolve, 1));
    }
    while (reading.length) await sendRaw();
    if (encoder) await emptyEncoder();
    tell({ type: 'done', run: id });
  }

  /** Asked to stop a run early. The answer is where it really stops: a group that has been started is finished. */
  function stopEarly({ run: id, at }) {
    if (id !== run.id) return tell({ type: 'limited', run: id, at: null });
    const started = Math.ceil((run.next + 1) / config.gop) * config.gop;
    run.to = Math.min(run.to, Math.max(at, started));
    return tell({ type: 'limited', run: id, at: run.to });
  }

  async function still({ seconds, mime: type, quality }) {
    await draw((seconds * config.fps.num) / config.fps.den);
    canvas = findCanvas();
    const blob = canvas.convertToBlob ? await canvas.convertToBlob({ type, quality }) : await new Promise((resolve) => canvas.toBlob(resolve, type, quality));
    const bytes = packet(STILL, 0, 0, blob.size);
    bytes.set(new Uint8Array(await blob.arrayBuffer()), HEADER);
    socket.send(bytes);
  }

  /** Draws a frame, if asked to after another one, and sends a small copy of the picture. */
  async function glance({ frame, after, width, height }) {
    if (after !== undefined) {
      await draw(after);
      await nextTask(); // as in a render, where no two frames are drawn in one go
    }
    await draw(frame);
    canvas = findCanvas();
    const bytes = packet(STILL, 0, 0, width * height * 4);
    bytes.set(readPixels(width, height), HEADER);
    socket.send(bytes);
  }

  /** The canvas as RGBA, on black where it is see-through. */
  function readPixels(width, height) {
    const context = new OffscreenCanvas(width, height).getContext('2d', { alpha: false, willReadFrequently: true });
    context.imageSmoothingQuality = 'medium'; // a smaller picture is an average of all pixels, not every fourth one
    context.drawImage(canvas, 0, 0, width, height);
    return context.getImageData(0, 0, width, height).data;
  }

  /** Decodes part of a group of the finished video and returns its last frame. */
  function decode({ codec, description, chunks }) {
    return new Promise((resolve, reject) => {
      let last = null;
      const decoder = new VideoDecoder({
        output(decoded) {
          last?.close();
          last = decoded;
        },
        error: reject,
      });
      const hardwareAcceleration = codec.startsWith('avc') ? 'prefer-software' : 'no-preference';
      decoder.configure({ codec, description: fromBase64(description), hardwareAcceleration });
      chunks.forEach((data, i) => decoder.decode(new EncodedVideoChunk({ type: i ? 'delta' : 'key', timestamp: i, data: fromBase64(data) })));
      decoder.flush().then(() => {
        decoder.close();
        resolve(last);
      }, reject);
    });
  }

  /**
   * Measures a frame of the finished video, encoded or already decoded, against a fresh drawing of that frame. Compares in
   * YUV, where averages are not bent by colours that do not fit into RGB.
   */
  async function verify({ frame, picture, ...encoded }) {
    const { bytes, planes } = picture ? i420(fromBase64(picture)) : await readYuv(await decode(encoded));
    await draw(frame);
    canvas = findCanvas();
    const { width, height } = canvas;
    const data = readPixels(width, height);
    let [red, green, blue] = [0, 0, 0];
    const across = Math.ceil(width / BLOCK);
    const blocks = new Float64Array(across * Math.ceil(height / BLOCK)); // sums of squared errors
    for (let y = 0, i = 0; y < height; y++) {
      const row = Math.floor(y / BLOCK) * across;
      let at = planes[0].offset + y * planes[0].stride;
      for (let x = 0; x < width; x++, i += 4, at++) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        red += r;
        green += g;
        blue += b;
        const error = bytes[at] - 16 - (219 / 255) * (0.2126 * r + 0.7152 * g + 0.0722 * b);
        blocks[row + ((x / BLOCK) | 0)] += error * error;
      }
    }
    const count = width * height;
    const wanted = toYuv(red / count, green / count, blue / count); // the conversion is linear, so averages may go through it
    const averages = planes.map(({ offset, stride, step }, k) => {
      const [columns, rows] = k ? [width / 2, height / 2] : [width, height];
      let sum = 0;
      for (let y = 0; y < rows; y++) for (let x = 0, at = offset + y * stride; x < columns; x++, at += step) sum += bytes[at];
      return sum / (columns * rows);
    });
    const decibels = (squares, pixels) => Math.min(99, 10 * Math.log10((255 * 255 * pixels) / Math.max(squares, 1e-9)));
    const worst = blocks.indexOf(blocks.reduce((a, b) => Math.max(a, b)));
    tell({
      type: 'verified',
      psnr: decibels(
        blocks.reduce((a, b) => a + b),
        count,
      ),
      worst: { psnr: decibels(blocks[worst], BLOCK * BLOCK), x: (worst % across) * BLOCK, y: Math.floor(worst / across) * BLOCK },
      shift: Math.max(...averages.map((average, k) => Math.abs(average - wanted[k]))),
    });
  }

  /** BT.709, limited range, 8 bits, not rounded. */
  function toYuv(r, g, b) {
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return [16 + (219 / 255) * l, 128 + (224 / 255 / 1.8556) * (b - l), 128 + (224 / 255 / 1.5748) * (r - l)];
  }

  /** Where to find Y, U and V in a picture of the size of the canvas that ffmpeg has decoded. */
  function i420(bytes) {
    const { width, height } = canvas;
    const size = width * height;
    return {
      bytes,
      planes: [
        { offset: 0, stride: width, step: 1 },
        { offset: size, stride: width / 2, step: 1 },
        { offset: size * 1.25, stride: width / 2, step: 1 },
      ],
    };
  }

  /** Copies a decoded picture out of the browser: its bytes, and where to find Y, U and V in them. */
  async function readYuv(picture) {
    const { format } = picture;
    if (format !== 'I420' && format !== 'NV12') throw new Error(`Cannot read ${format} pictures`);
    const bytes = new Uint8Array(picture.allocationSize());
    const layout = await picture.copyTo(bytes);
    picture.close();
    const [y, u, v = { offset: u.offset + 1, stride: u.stride }] = layout;
    const step = format === 'NV12' ? 2 : 1;
    return {
      bytes,
      planes: [
        { ...y, step: 1 },
        { ...u, step },
        { ...v, step },
      ],
    };
  }

  // ---------- does the encoder get the colours right? ----------

  const PATCH = 32;
  const PATCHES_PER_ROW = 16;
  /** Largest error allowed in a patch, in steps of 8-bit video. Rounding alone makes up to 1. */
  const COLOUR_TOLERANCE = 1.5;

  /** The corners and the inside of the RGB cube, 5 x 5 x 5 colours, and three greys to fill the last row. */
  function patchColours() {
    const steps = [0, 64, 128, 192, 255];
    const cube = steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => [r, g, b])));
    return [...cube, [32, 32, 32], [96, 96, 96], [224, 224, 224]];
  }

  /**
   * Encodes a chart of colours, decodes it and compares the YUV values with BT.709 limited range. Returns whether the
   * colours have to be squeezed to come out right, or null when this encoder cannot be used.
   */
  async function probe({ fps, codec }) {
    config = { fps, codec };
    const colours = patchColours();
    const chart = new OffscreenCanvas(PATCHES_PER_ROW * PATCH, (colours.length / PATCHES_PER_ROW) * PATCH);
    const context = chart.getContext('2d', { alpha: false });
    colours.forEach((colour, i) => {
      context.fillStyle = `rgb(${colour})`;
      context.fillRect((i % PATCHES_PER_ROW) * PATCH, Math.floor(i / PATCHES_PER_ROW) * PATCH, PATCH, PATCH);
    });
    for (const squeeze of [false, true]) {
      const error = await colourError(squeeze ? new Squeezer(chart.width, chart.height).apply(chart) : chart, colours).catch(() => Infinity);
      if (error <= COLOUR_TOLERANCE) return { squeeze, error };
    }
    return null;
  }

  async function colourError(source, colours) {
    const settings = encoderConfig(source);
    if (!(await VideoEncoder.isConfigSupported(settings)).supported) return Infinity;
    const picture = await new Promise((resolve, reject) => {
      setTimeout(reject, FLUSH_TIMEOUT_MS, new Error('The encoder does not answer'));
      const decoder = new VideoDecoder({ output: resolve, error: reject });
      const coder = new VideoEncoder({
        output(chunk, metadata) {
          if (metadata?.decoderConfig) decoder.configure(metadata.decoderConfig);
          decoder.decode(chunk);
          decoder.flush().catch(reject);
        },
        error: reject,
      });
      coder.configure(settings);
      const frame = new VideoFrame(source, { timestamp: 0, alpha: 'discard' });
      const quantizer = { quantizer: 4 };
      coder.encode(frame, { keyFrame: true, avc: quantizer, hevc: quantizer });
      frame.close();
    });
    const { bytes, planes } = await readYuv(picture);
    let worst = 0;
    colours.forEach((colour, i) => {
      const x = ((i % PATCHES_PER_ROW) + 0.5) * PATCH;
      const y = (Math.floor(i / PATCHES_PER_ROW) + 0.5) * PATCH;
      toYuv(...colour).forEach((want, k) => {
        const { offset, stride, step } = planes[k];
        const scale = k ? 2 : 1;
        let sum = 0;
        for (let dy = -2; dy < 2; dy++) for (let dx = -2; dx < 2; dx++) sum += bytes[offset + (y / scale + dy) * stride + (x / scale + dx) * step];
        worst = Math.max(worst, Math.abs(sum / 16 - want));
      });
    });
    return worst;
  }

  function fromBase64(text) {
    const characters = atob(text);
    const bytes = new Uint8Array(characters.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = characters.charCodeAt(i);
    return bytes;
  }

  /** Runs a command and turns an exception into a message. A page's own error is final, it would only repeat. */
  function attempt(work) {
    Promise.resolve()
      .then(work)
      .catch((error) => tell({ type: error instanceof EncoderError ? 'crashed' : 'failed', message: error?.message || String(error) }));
  }

  function command(message) {
    switch (message.type) {
      case 'render':
        return attempt(() => render(message));
      case 'limit':
        return stopEarly(message);
      case 'credit':
        rawCredit += message.frames;
        wakeRaw?.();
        return undefined;
      case 'still':
        return attempt(() => still(message));
      case 'glance':
        return attempt(() => glance(message));
      case 'verify':
        return attempt(() => verify(message));
    }
  }

  async function start(options) {
    config = options;
    epoch = config.epoch;
    socket = new WebSocket(config.socket);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = () => reject(new Error('Could not connect to the renderer'));
    });
    socket.onmessage = (event) => command(JSON.parse(event.data));
    if (!config.raw) warmUp();
    await waitUntilReady();
    // The first drawing finds the canvas. Draw where this worker is going to start, so that nothing is compiled for nothing.
    const duration = pageDuration();
    const seconds = config.duration ?? duration;
    const frames = seconds ? Math.max(0, (seconds * config.fps.num) / config.fps.den - (config.duration ? 0 : config.base)) : 0;
    await draw(Math.floor((config.share * frames) / config.gop) * config.gop, true);
    canvas = findCanvas();
    if (!config.pictures && (canvas.width % 2 || canvas.height % 2))
      throw new Error(`The canvas is ${canvas.width}x${canvas.height}. Video needs an even width and height.`);
    if (!config.raw && (canvas.width !== innerWidth || canvas.height !== innerHeight || encoder.state !== 'configured')) {
      const { supported } = await VideoEncoder.isConfigSupported(encoderConfig(canvas)).catch(() => ({ supported: false }));
      config.raw = !supported;
      if (supported) openEncoder(canvas);
    }
    tell({ type: 'ready', width: canvas.width, height: canvas.height, duration, raw: config.raw });
  }

  function pageDuration() {
    for (const name of ['duration', 'DUR']) if (Number.isFinite(window[name]) && window[name] > 0) return window[name];
    return null;
  }

  Object.defineProperty(window, '__frameswarm', { value: { start: (options) => attempt(() => start(options)), probe } });
})();
