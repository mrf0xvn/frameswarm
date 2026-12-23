/*
 * Runs inside the page being rendered, before any of its scripts. Puts 2D canvases into WebGL textures faster than Chrome.
 *
 * Captions and faces are often painted on a 2D canvas and put into a scene as a texture. Chrome keeps the canvas on the
 * graphics card. Copying it into a texture is quick there, but not if the texture is in sRGB, as three.js wants it for
 * pictures with colorSpace = SRGBColorSpace: then Chrome reads the canvas back, converts it and uploads it again. For a
 * full HD canvas that takes 73 ms.
 *
 * - A large canvas is copied into an ordinary texture, and from there drawn into the one in sRGB. That takes 2 ms.
 * - For a small one, this detour takes longer than the work itself. It moves to ordinary memory, where Chrome converts it
 *   quickly: twelve canvases of 256x256 take 5 ms instead of 32.
 *
 * The detour changes the state of the page's WebGL context and puts it back. If anything about the context, the texture
 * or the call is unusual, the canvas goes through memory, whatever its size.
 */
(() => {
  'use strict';
  const LARGE = 150_000; // pixels. At this size, both ways take equally long when several browsers are at work.
  const LIMIT = 2 ** 25; // pixels of the ordinary texture, 4 bytes each
  const READS = 3; // Chrome moves a canvas to ordinary memory for good when it has been read a few times.
  const SRGB8 = 0x8c41;
  const SRGB8_ALPHA8 = 0x8c43;
  const isSrgb = (format) => format === SRGB8_ALPHA8 || format === SRGB8;
  /** Chrome takes some canvases on the graphics card that it should refuse. In memory it does refuse them. */
  const isAllowed = (gl, internalFormat, format, type) => type === gl.UNSIGNED_BYTE && format === (internalFormat === SRGB8 ? gl.RGB : gl.RGBA);

  /** The 2D context of every canvas that has one. */
  const flat = new WeakMap();
  /** Canvases that have been moved to ordinary memory, and are still there. */
  const moved = new WeakSet();
  /**
   * The textures in sRGB, their size, and how many of their levels one can draw into.
   * @type {WeakMap<WebGLTexture, { format: number, width: number, height: number, levels: number, fixed: boolean, complete?: boolean }>}
   */
  const textures = new WeakMap();
  /** WebGL contexts with a kind of state that the detour does not put back. */
  const unusual = new WeakSet();
  /** What colorMask() was last called with. It is the only state here that Chrome has to ask the graphics process for. */
  const masks = new WeakMap();
  /** What each WebGL context needs for the detour: a program, a framebuffer and the ordinary texture. */
  const tools = new WeakMap();

  for (const { prototype } of [HTMLCanvasElement, OffscreenCanvas]) {
    const { getContext } = prototype;
    prototype.getContext = function (...args) {
      // A page that says `false` would keep Chrome from moving the canvas. That is the default, so nothing is lost without it.
      if (args[0] === '2d' && args[1]?.willReadFrequently === false) args[1] = { ...args[1], willReadFrequently: undefined };
      const context = getContext.apply(this, args);
      if (context && args[0] === '2d') flat.set(this, context);
      else if (context instanceof WebGL2RenderingContext && !masks.has(context)) {
        const forget = () => {
          masks.set(context, [true, true, true, true]);
          tools.delete(context);
          unusual.delete(context);
        };
        forget();
        this.addEventListener('webglcontextrestored', forget, { capture: true }); // before the listeners of the page
      }
      return context;
    };
    // A new size puts a canvas back on the graphics card, even if it is the old one.
    for (const side of ['width', 'height']) {
      const property = Object.getOwnPropertyDescriptor(prototype, side);
      const set = function (value) {
        property.set.call(this, value);
        moved.delete(this);
      };
      Object.defineProperty(prototype, side, { ...property, set });
    }
  }

  function moveToMemory(canvas) {
    if (moved.has(canvas)) return;
    moved.add(canvas);
    for (let i = 0; i < READS; i++) flat.get(canvas).getImageData(0, 0, 1, 1);
  }

  const { prototype } = WebGL2RenderingContext;
  const { beginTransformFeedback, colorMask, copyTexImage2D, getExtension, texImage2D, texStorage2D, texSubImage2D } = prototype;

  /** Notes what the bound texture has become. */
  function note(gl, target, format, levels, width, height, fixed = false) {
    const texture = target === gl.TEXTURE_2D && gl.getParameter(gl.TEXTURE_BINDING_2D);
    if (!texture) return;
    const old = textures.get(texture);
    if (old?.fixed || (!fixed && old?.format === format && old.width === width && old.height === height)) return;
    if (isSrgb(format)) textures.set(texture, { format, width, height, levels: format === SRGB8_ALPHA8 ? levels : 0, fixed });
    else textures.delete(texture);
  }

  function prepare(gl) {
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, 'void main() { gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0.0, 1.0); }'],
      // The graphics card turns linear colours into sRGB when it writes them, so undo that beforehand.
      [
        gl.FRAGMENT_SHADER,
        `precision highp float;
        uniform highp sampler2D copy;
        uniform ivec2 corner;
        out vec4 colour;
        void main() {
          colour = texelFetch(copy, ivec2(gl_FragCoord.xy) - corner, 0);
          colour.rgb = mix(colour.rgb / 12.92, pow((colour.rgb + 0.055) / 1.055, vec3(2.4)), step(0.04045, colour.rgb));
        }`,
      ],
    ]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, `#version 300 es\n${source}`);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) unusual.add(gl);
    return {
      program,
      copy: gl.getUniformLocation(program, 'copy'),
      corner: gl.getUniformLocation(program, 'corner'),
      framebuffer: gl.createFramebuffer(),
      vertices: gl.createVertexArray(),
      texture: null,
      width: 0,
      height: 0,
    };
  }

  /** Whether the detour is quicker and safe for this canvas, texture and context. */
  function suits(gl, known, level, x, y, { width, height }) {
    const own = tools.get(gl);
    const program = gl.getParameter(gl.CURRENT_PROGRAM);
    return (
      width * height >= LARGE &&
      Math.max(width, own?.width ?? 0) * Math.max(height, own?.height ?? 0) <= LIMIT &&
      level < known.levels &&
      known.complete !== false &&
      Math.min(x, y) >= 0 &&
      x + width <= known.width >> level &&
      y + height <= known.height >> level &&
      !unusual.has(gl) &&
      !gl.getParameter(gl.PIXEL_UNPACK_BUFFER_BINDING) &&
      !(program && gl.getProgramParameter(program, gl.DELETE_STATUS)) // it would be gone as soon as it is not in use
    );
  }

  /** Copies the canvas into the bound texture without leaving the graphics card. Returns false if that is not possible. */
  function takeDetour(gl, known, level, x, y, canvas) {
    if (!tools.has(gl)) tools.set(gl, prepare(gl));
    if (unusual.has(gl)) return false;
    const own = tools.get(gl);
    const { width, height } = canvas;
    const texture = gl.getParameter(gl.TEXTURE_BINDING_2D);

    if (own.width < width || own.height < height) {
      gl.deleteTexture(own.texture);
      Object.assign(own, { texture: gl.createTexture(), width: Math.max(own.width, width), height: Math.max(own.height, height) });
      gl.bindTexture(gl.TEXTURE_2D, own.texture);
      texStorage2D.call(gl, gl.TEXTURE_2D, 1, gl.RGBA8, own.width, own.height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    }
    gl.bindTexture(gl.TEXTURE_2D, own.texture);
    try {
      texSubImage2D.call(gl, gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    } catch (error) {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      throw error; // the page may not read this canvas
    }

    const before = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, own.framebuffer);
    gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, level);
    // Chrome has to ask the graphics process for this too. In a texture that is not fixed, the page can change it at any time.
    if (!known.fixed || known.complete === undefined) known.complete = gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    if (known.complete) {
      const unit = gl.getParameter(gl.ACTIVE_TEXTURE) - gl.TEXTURE0;
      const [program, vertices, sampler, viewport] = [gl.CURRENT_PROGRAM, gl.VERTEX_ARRAY_BINDING, gl.SAMPLER_BINDING, gl.VIEWPORT].map((name) =>
        gl.getParameter(name),
      );
      const on = [
        gl.BLEND,
        gl.CULL_FACE,
        gl.DEPTH_TEST,
        gl.STENCIL_TEST,
        gl.SCISSOR_TEST,
        gl.RASTERIZER_DISCARD,
        gl.SAMPLE_COVERAGE,
        gl.SAMPLE_ALPHA_TO_COVERAGE,
      ].filter((name) => gl.isEnabled(name));

      for (const name of on) gl.disable(name);
      gl.bindSampler(unit, null);
      colorMask.call(gl, true, true, true, true);
      gl.viewport(x, y, width, height);
      gl.useProgram(own.program);
      gl.uniform1i(own.copy, unit);
      gl.uniform2i(own.corner, x, y);
      gl.bindVertexArray(own.vertices);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.bindVertexArray(vertices);
      gl.useProgram(program);
      gl.viewport(...viewport);
      colorMask.apply(gl, masks.get(gl));
      gl.bindSampler(unit, sampler);
      for (const name of on) gl.enable(name);
    }
    gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, before);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    return known.complete;
  }

  Object.assign(prototype, {
    texStorage2D(target, levels, format, width, height) {
      note(this, target, format, levels, width, height, true);
      return texStorage2D.call(this, target, levels, format, width, height);
    },
    texImage2D(...args) {
      const [target, level, internalFormat] = args;
      const [format, type, source] = args.slice(-3);
      const [width, height, border] = args.length > 6 ? args.slice(3, 6) : [source?.width, source?.height, 0];
      if (level === 0) note(this, target, internalFormat, 1, width, height);
      if (flat.has(source) && isSrgb(internalFormat) && isAllowed(this, internalFormat, format, type)) {
        const known = target === this.TEXTURE_2D && textures.get(this.getParameter(this.TEXTURE_BINDING_2D));
        const whole = width === source.width && height === source.height && border === 0;
        if (known && !known.fixed && whole && suits(this, known, level, 0, 0, source)) {
          texImage2D.call(this, target, level, internalFormat, width, height, 0, format, type, null); // the place, then the picture
          if (takeDetour(this, known, level, 0, 0, source)) return;
        }
        moveToMemory(source);
      }
      return texImage2D.apply(this, args);
    },
    texSubImage2D(...args) {
      const [target, level, x, y] = args;
      const [format, type, source] = args.slice(-3);
      const known = flat.has(source) && target === this.TEXTURE_2D && textures.get(this.getParameter(this.TEXTURE_BINDING_2D));
      if (known && isAllowed(this, known.format, format, type)) {
        const whole = args.length === 7 || (args[4] === source.width && args[5] === source.height);
        if (whole && suits(this, known, level, x, y, source) && takeDetour(this, known, level, x, y, source)) return;
        moveToMemory(source);
      }
      return texSubImage2D.apply(this, args);
    },
    copyTexImage2D(target, level, format, x, y, width, height, border) {
      if (level === 0) note(this, target, format, 1, width, height);
      return copyTexImage2D.call(this, target, level, format, x, y, width, height, border);
    },
    colorMask(...args) {
      masks.set(this, args);
      return colorMask.apply(this, args);
    },
    beginTransformFeedback(mode) {
      unusual.add(this);
      return beginTransformFeedback.call(this, mode);
    },
    getExtension(name) {
      const extension = getExtension.call(this, name);
      for (const change of ['enableiOES', 'disableiOES', 'colorMaskiOES', 'polygonModeWEBGL']) {
        if (!extension?.[change] || Object.hasOwn(extension, change)) continue;
        const original = extension[change];
        extension[change] = (...args) => {
          unusual.add(this);
          return original.apply(extension, args);
        };
      }
      return extension;
    },
  });
})();
