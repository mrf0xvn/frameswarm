/** What all commands that open a page have in common. */
export interface PageOptions {
  /** An HTML file, with a query string if you like, a folder with an `index.html`, or an http(s) URL. */
  page: string;
  /** Size of the browser window, 1920 x 1080 by default. The picture has the size of the canvas. */
  size?: { width: number; height: number };
  /** Expression for the function that draws a frame. `window.seek` or `window.frame` by default. */
  seek?: string;
  /** For a page without such a function: runs its own `requestAnimationFrame` loop, one turn for every frame. */
  loop?: boolean;
  /** CSS selector. By default the largest canvas in the document, or `window.canvas`. */
  canvas?: string;
  /** Folder to serve. The current folder if the page is inside it, else the folder of the page. */
  root?: string;
  /** Seconds to wait for a server or a page that does not answer, 120 by default. */
  timeout?: number;
  /** Browser executable. */
  chrome?: string;
  /** ANGLE backend, for example `vulkan` or `swiftshader`. */
  angle?: string;
  /** More command line switches for the browser. */
  chromeArgs?: string[];
  /** Console messages and errors of the page, and warnings of frameswarm. */
  onlog?: (level: string, text: string) => void;
}

export interface RenderOptions extends PageOptions {
  /** The MP4 to write. */
  out: string;
  /** 30 by default. `'24000/1001'` works, and 29.97 means 30000/1001. */
  fps?: number | string;
  /** Seconds, `window.duration` of the page by default. */
  duration?: number;
  /** First second to render, 0 by default. */
  from?: number;
  codec?: 'h264' | 'hevc';
  /** Constant quantizer, 0 to 51. Lower values look better and make larger files. 20 by default. */
  qp?: number;
  /** Frames from one keyframe to the next, two seconds by default. */
  gop?: number;
  /** Browsers to run side by side. By default as many as the length of the video is worth, up to six. */
  workers?: number;
  /** Sound file to add, in any format that Chrome or ffmpeg can read. It belongs to the whole video: with `from`, it starts there too. */
  audio?: string;
  /** Bits per second, 192000 by default. */
  audioBitrate?: number;
  /** `auto`, `browser`, `ffmpeg`, or the name of an ffmpeg encoder, which also decides the codec. */
  encoder?: string;
  /**
   * How many frames of the finished file to decode and compare with the page. One per browser by default, but none for
   * a loop in a single browser: that is for pages where every frame builds on the one before.
   */
  verify?: number;
  /** Stops the render when it is aborted, and removes what has been written so far. */
  signal?: AbortSignal;
  /** Called for every frame. `seconds` is the time since the start of the render. */
  onprogress?: (progress: { frames: number; total: number; seconds: number }) => void;
}

export interface RenderResult {
  /** Absolute path of the file. */
  out: string;
  width: number;
  height: number;
  frames: number;
  fps: number;
  /** Length of the video in seconds. */
  duration: number;
  bytes: number;
  encoder: string;
  /** Browsers that took part. Fewer than asked for if the graphics card does not encode that many videos at a time. */
  workers: number;
  /** Seconds from the call to the finished file. */
  elapsed: number;
  /** Seconds of that until the first page could draw. */
  startup: number;
  verified: Verified[];
}

/** A frame of the finished file, compared with what the page draws. */
export interface Verified {
  frame: number;
  /** Peak signal-to-noise ratio of the brightness, in dB. Higher is better. */
  psnr: number;
  /** The same for the square of 32 x 32 pixels that stands out most, and where it is. */
  worst: { psnr: number; x: number; y: number };
  /** How far the average brightness or colour is off, of 255. */
  shift: number;
  /** False if the frame in the file does not match the page. */
  same: boolean;
}

/** Renders a page to an MP4. */
export function render(options: RenderOptions): Promise<RenderResult>;

export interface StillsOptions extends PageOptions {
  /** The moments to save, in seconds. */
  times: number[];
  /** Folder for the pictures. */
  out: string;
  /** `png` by default. */
  format?: 'png' | 'jpg' | 'webp';
  /** Frame rate that decides which frame number `seek` gets, 30 by default. */
  fps?: number | string;
  /** Browsers to run side by side. By default one for every four pictures. */
  workers?: number;
}

/**
 * Saves single frames as pictures: for a poster, a contact sheet, or a look at a moment without rendering a video.
 * Resolves with the files, in the order of `times`.
 */
export function stills(options: StillsOptions): Promise<string[]>;

export interface CheckOptions extends PageOptions {
  /** Size of the sample, 100 by default. */
  frames?: number;
  fps?: number | string;
  /** Seconds, `window.duration` of the page by default. */
  duration?: number;
}

/** A frame that did not look the same in two browsers. */
export interface Difference {
  frame: number;
  seconds: number;
  /** The largest one in a colour channel, of 255. */
  difference: number;
  /** Around all differences, in pixels of the canvas. */
  box: { left: number; top: number; right: number; bottom: number };
}

/**
 * Looks for frames that do not look the same every time. Draws a sample in two browsers: in one as in a video, each
 * frame after the one before it, and in the other out of order. Then compares the pictures. If one frame moves an
 * object and the others do not put it back, that shows up here.
 */
export function check(options: CheckOptions): Promise<{ frames: number; different: Difference[] }>;

export interface Machine {
  node: string;
  system: string;
  chrome: string;
  browser: string;
  /** What WebGL runs on, or null without WebGL. */
  gpu: string | null;
  /** Whether the browser has a hardware encoder with constant quality. */
  h264: boolean;
  hevc: boolean;
  /** Whether the browser can encode sound. */
  aac: boolean;
  /** The best H.264 encoder of ffmpeg, or null without ffmpeg. */
  ffmpeg: string | null;
  /** Folder with the browser profiles. */
  profiles: string;
}

/** What this machine can do. The output belongs in every bug report. */
export function doctor(options?: Pick<PageOptions, 'chrome' | 'angle' | 'chromeArgs'>): Promise<Machine>;
