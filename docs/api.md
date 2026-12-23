[Documentation](README.md)

# Node API

```js
import { check, doctor, render, stills } from 'frameswarm';
```

Install it in your project with `npm install github:mrf0xvn/frameswarm`. The package is an ES module, so use it in a `.mjs` file or set `"type": "module"` in your `package.json`. TypeScript types are included.

All four functions return promises, and reject with an `Error` that says what went wrong. The [command line reference](cli.md) describes the options in more detail.

## render(options)

Renders a page to an MP4.

```js
const result = await render({
  page: 'scene.html?theme=dark',
  out: 'video.mp4',
  fps: 60,
  audio: 'music.wav',
  onprogress: ({ frames, total }) => console.log(`${frames} of ${total}`),
});
console.log(`${result.frames} frames in ${result.elapsed.toFixed(1)} s`);
```

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `page` | `string` | required | An HTML file, with a query string if you like, a folder with an `index.html`, or a URL. |
| `out` | `string` | required | The MP4 to write. Its folder is created if necessary. |
| `fps` | `number \| string` | `30` | `60`, `29.97`, `'24000/1001'`. |
| `duration` | `number` | `window.duration` | Length in seconds. |
| `from` | `number` | `0` | First second to render. |
| `size` | `{ width, height }` | 1920x1080 | Browser window. The video has the size of the canvas. |
| `codec` | `'h264' \| 'hevc'` | `'h264'` | HEVC files are smaller, but fewer players can show them. |
| `qp` | `number` | `20` | Quality from 0 to 51. Lower values look better and make larger files. |
| `gop` | `number` | two seconds | Keyframe interval in frames. |
| `audio` | `string` | | Sound file to add, in any format that Chrome or an installed ffmpeg can read. With `from`, it starts there too. |
| `audioBitrate` | `number` | `192000` | Bits per second. 96000, 128000, 160000 and 192000 are the quickest on Windows. |
| `seek` | `string` | `window.seek` or `window.frame` | Expression for the function that draws a frame. |
| `loop` | `boolean` | `false` | For a page without such a function: runs its own animation loop. |
| `canvas` | `string` | found | CSS selector. |
| `root` | `string` | current folder | Folder to serve. If the page is not in the current folder, the folder of the page. |
| `workers` | `number` | [2 to 6](cli.md#how-many-browsers) | Number of browsers that work at the same time. |
| `encoder` | `string` | `'auto'` | `'browser'`, `'ffmpeg'`, or the [name of an ffmpeg encoder](cli.md#options-for-the-machine). |
| `verify` | `number` | `workers` | Frames of the finished file to compare with the page. 0 by default for a loop in a single browser. |
| `timeout` | `number` | `120` | Seconds to wait for a server or a page that does not answer. |
| `chrome` | `string` | found | Browser executable: Chrome, Edge or Chromium. |
| `angle` | `string` | by platform | The graphics API that Chrome uses for WebGL, for example `'swiftshader'`. |
| `chromeArgs` | `string[]` | `[]` | More switches for the browser. |
| `signal` | `AbortSignal` | | Stops the render when it is aborted, and removes the unfinished file. |
| `onprogress` | `function` | | Called for every frame with `{ frames, total, seconds }`. `seconds` is the time since the start of the render. |
| `onlog` | `function` | | Called with `(level, text)` for what the page logs, for its errors, and for warnings of frameswarm. |

The result:

| Field | Description |
| --- | --- |
| `out` | Absolute path of the file. |
| `width`, `height`, `frames`, `fps`, `duration`, `bytes` | Properties of the video. |
| `encoder`, `workers` | The encoder, and the number of browsers that took part. |
| `elapsed` | Seconds from the call to the finished file. |
| `startup` | Seconds of that until the first page could draw. |
| `verified` | The frames that were compared with the page. |

Each entry of `verified` has these fields:

| Field | Description |
| --- | --- |
| `frame` | Number of the frame in the file. |
| `psnr` | Peak signal-to-noise ratio of the brightness, in dB. Higher is better. Above 40, the difference is hard to see. |
| `worst` | `{ psnr, x, y }` of the square of 32x32 pixels that stands out most, and where it is. |
| `shift` | How far the average brightness or colour is off, of 255. |
| `same` | `false` if the frame in the file [does not match the page](how-it-works.md#checking-the-result). |

If a frame does not match, `render` still resolves, because the file is complete. The command line treats this as an error. Check it in your program too:

```js
if (result.verified.some(({ same }) => !same)) throw new Error('The video does not show what the page draws');
```

## stills(options)

Saves single frames as pictures. Returns the file names. They are relative if `out` is relative.

```js
const files = await stills({ page: 'scene.html', times: [0.5, 3, 12.25], out: 'shots', format: 'webp' });
```

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `times` | `number[]` | required | The times to save a frame at, in seconds. |
| `out` | `string` | required | Folder for the files. |
| `format` | `'png' \| 'jpg' \| 'webp'` | `'png'` | JPEG and WebP have quality 92. |
| `fps` | `number \| string` | `30` | Decides which frame number `seek` gets as its second argument. |

It also takes `page`, `size`, `seek`, `loop`, `canvas`, `root`, `timeout`, `chrome`, `angle`, `chromeArgs` and `onlog`, as `render` does, and `workers`. By default, there is one browser for every four pictures.

## check(options)

Draws a sample of frames in two browsers, in order in one and out of order in the other, and compares them.

```js
const { frames, different } = await check({ page: 'scene.html', frames: 400 });
for (const { frame, seconds, difference, box } of different) console.log(frame, seconds, difference, box);
```

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `frames` | `number` | `100` | Size of the sample. |

It also takes `page`, `fps`, `duration`, `size`, `seek`, `loop`, `canvas`, `root`, `timeout`, `chrome`, `angle`, `chromeArgs` and `onlog`. There are always two browsers.

Each entry of `different` has these fields:

| Field | Description |
| --- | --- |
| `frame`, `seconds` | Number of the frame and its time in the video. |
| `difference` | The largest difference in a colour channel, of 255. |
| `box` | `{ left, top, right, bottom }` around all differences, in pixels of the canvas. |

## doctor(options)

Reports the browser, the graphics card and the encoders of this machine. Takes `chrome`, `angle` and `chromeArgs`.

```js
console.log(await doctor());
```

```json
{
  "node": "v24.13.0",
  "system": "win32 x64",
  "chrome": "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "browser": "Chrome/159.0.8154.113",
  "gpu": "ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 (0x00002484) Direct3D11 vs_5_0 ps_5_0, D3D11)",
  "h264": true,
  "hevc": true,
  "aac": true,
  "ffmpeg": "h264_nvenc",
  "profiles": "C:\\Users\\me\\AppData\\Local\\frameswarm"
}
```

| Field | Description |
| --- | --- |
| `gpu` | What WebGL runs on. `SwiftShader` or `llvmpipe` in it means the processor. |
| `h264`, `hevc` | Whether the browser has a hardware encoder with constant quality. |
| `aac` | Whether the browser can encode sound. If not, ffmpeg does. |
| `ffmpeg` | The best H.264 encoder of ffmpeg on this machine, or `null` if there is none. |
| `profiles` | Folder with the browser profiles. |
