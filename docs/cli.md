[Documentation](README.md)

# Command line

```sh
frameswarm <page> [-o video.mp4] [options]
frameswarm stills <page> --at 0.5,3,12.25 [-o folder] [options]
frameswarm check <page> [--frames 100] [options]
frameswarm doctor
```

`<page>` is an HTML file, a folder with an `index.html`, or a URL. The page sees the query string: `frameswarm "scene.html?theme=dark"`.

- [Render a video](#render-a-video)
- [Save single frames](#save-single-frames)
- [Find frames that depend on other frames](#find-frames-that-depend-on-other-frames)
- [Show what this machine can do](#show-what-this-machine-can-do)
- [Options for the page](#options-for-the-page)
- [Options for the machine](#options-for-the-machine)
- [Output](#output)
- [Environment](#environment)

## Render a video

```sh
frameswarm scene.html -o video.mp4 --audio music.wav --fps 60
```

| Option | Default | Description |
| --- | --- | --- |
| `-o`, `--out <file>` | `scene.mp4` for `scene.html`, in the current folder | The video, always an MP4. It appears under this name only when it is complete, and then replaces an older file. A file that a local page uses is never replaced. For an `index.html`, the default is the name of its folder. |
| `--fps <rate>` | `30` | `60`, `24000/1001` and so on. `29.97` is read as 30000/1001 and `23.976` as 24000/1001. |
| `--duration <seconds>` | `window.duration`, or what is left of it after `--from` | Length of the video. |
| `--from <seconds>` | `0` | Where to start. With `--duration`, only that section is rendered. |
| `--size <WxH>` | `1920x1080` | Size of the browser window. The video has the size of the canvas. |
| `--qp <0-51>` | `20` | Quality. Lower values look better and make larger files. It is a constant quantizer, or the nearest setting that an ffmpeg encoder has, for example CRF for x264. |
| `--codec <name>` | `h264` | `h264` or `hevc`. HEVC files are smaller, but fewer players can show them. |
| `--gop <frames>` | two seconds | Keyframe interval. |
| `--audio <file>` | | Adds a soundtrack: WAV, MP3, AAC, Ogg, FLAC and whatever else Chrome can decode, or ffmpeg if it is installed. Surround sound becomes stereo. The video keeps its length: longer sound is cut, shorter sound is followed by silence. With `--from`, the sound starts there too. |
| `--audio-bitrate <k>` | `192` | AAC, in kbit/s, from 32 to 512. On Windows, Chrome can encode 96, 128, 160 and 192. For other values, ffmpeg adds the sound at the end, which takes a second or two longer. |
| `--verify <frames>` | one per browser | How many frames of the finished file to [compare with the page](how-it-works.md#checking-the-result). `0` turns it off, which is the default for `--loop --workers 1`. |

If you press Ctrl+C, frameswarm removes the unfinished file.

## Save single frames

```sh
frameswarm stills scene.html --at 0.5,3,12.25 -o shots
frameswarm stills scene.html --every 0.5 --duration 20 --format webp
```

| Option | Default | Description |
| --- | --- | --- |
| `--at <seconds,...>` | | The times to save a frame at. |
| `--every <seconds>` | | One frame every so many seconds. Needs `--duration`. |
| `--format <name>` | `png` | `png`, `jpg` or `webp`. The last two have quality 92. |
| `-o`, `--out <folder>` | `stills` | The files are named after their time, such as `03.000s.png`. |
| `--fps <rate>` | `30` | Decides which frame number `seek` gets as its second argument. |

## Find frames that depend on other frames

```sh
frameswarm check scene.html --frames 400
```

Draws a sample of frames in two browsers, in order in one and out of order in the other, and lists those that differ. See [three rules](pages.md#three-rules).

| Option | Default | Description |
| --- | --- | --- |
| `--frames <n>` | `100` | Size of the sample, spread over the video. |
| `--fps <rate>`, `--duration <seconds>` | as for a video | |

## Show what this machine can do

`frameswarm doctor` prints the browser, the graphics card and the encoders that frameswarm found, as JSON. Please include it in bug reports. [What the fields mean](api.md#doctoroptions)

## Options for the page

| Option | Description |
| --- | --- |
| `--seek <expression>` | The function that draws a frame, if it is not `window.seek` or `window.frame`. |
| `--loop` | For a page without such a function: runs its own animation loop. See [pages with an animation loop](pages.md#pages-with-an-animation-loop). |
| `--canvas <selector>` | The canvas, if there are several. |
| `--root <folder>` | Folder to serve, if the page [loads files](pages.md#loading-fonts-pictures-and-models) from outside its own. |

## Options for the machine

| Option | Default | Description |
| --- | --- | --- |
| `--workers <n>` | 2 to 6 | Number of browsers that work at the same time, up to 32. [How the default is chosen](#how-many-browsers) |
| `--encoder <name>` | `auto` | `browser` allows only Chrome's hardware encoder and `ffmpeg` only ffmpeg. You can also name one, which then decides the codec too: `h264_nvenc`, `hevc_nvenc`, `h264_videotoolbox`, `hevc_videotoolbox`, `h264_qsv`, `hevc_qsv`, `h264_amf`, `hevc_amf`, `libx264`, `libx265`. |
| `--chrome <file>` | found | Browser executable: Chrome, Edge or Chromium. |
| `--angle <backend>` | `d3d11` on Windows, `metal` on macOS, `gl-egl` on Linux | The graphics API that Chrome uses for WebGL. `swiftshader` works without a graphics card. |
| `--chrome-arg=<switch>` | | One more switch for the browser. Can be repeated. |
| `--timeout <seconds>` | `120` | How long to wait for a server to answer, for a page to get ready, or for a frame to be drawn. If a frame takes longer, a new browser tries again, up to four times. |

### How many browsers

frameswarm divides the number of frames by 600, rounds up and adds one. The result is limited to six, and to a quarter of the processor's threads, but it is never less than two. So with 24 threads or more, a video of 300 frames gets two browsers, one of 1,800 frames gets four, and from 2,401 frames on it is six.

frameswarm has to know the length before the first browser starts. It takes it from `--duration`, or from a line such as `window.duration = 12;` in the HTML file. If it finds neither, it assumes a long video.

Some graphics cards, or their older drivers, encode only a few videos at a time. If there is no place for a browser, frameswarm goes on with the others and says so.

`stills` starts one browser for every four pictures, up to the same limit. `check` always uses two.

## Output

| Option | Description |
| --- | --- |
| `--json` | Prints the result as JSON on standard output. |
| `-v`, `--verbose` | Shows what the page writes to its console. A line that several browsers write is shown once. Errors and warnings are always shown. |
| `--version` | Prints the version. |
| `-h`, `--help` | Prints all options. |

The summary of a render, the progress and all messages go to standard error. `stills` prints the file names on standard output, `check` its findings, and `doctor` JSON.

With `--json`, a render prints this. The [API reference](api.md#renderoptions) explains the fields.

```json
{
  "out": "C:\\films\\video.mp4",
  "width": 1920,
  "height": 1080,
  "frames": 300,
  "fps": 30,
  "duration": 10,
  "bytes": 6435054,
  "encoder": "h264 in the browser, direct",
  "workers": 2,
  "elapsed": 2.7,
  "startup": 1.345,
  "verified": [
    {
      "frame": 63,
      "psnr": 51.943,
      "worst": { "psnr": 34.708, "x": 1120, "y": 576 },
      "shift": 0.19,
      "same": true
    },
    {
      "frame": 180,
      "psnr": 52.3,
      "worst": { "psnr": 39.722, "x": 992, "y": 288 },
      "shift": 0.19,
      "same": true
    }
  ]
}
```

`stills --json` prints a list of file names, and `check --json` prints `{ "frames": 100, "different": [] }`.

The exit code is 0 when everything went well, and 1 when something failed. It is also 1 when `check` found differences, or when a frame of the video does not match the page. In the last case the video is kept, so that you can look at it.

## Environment

| Variable | Description |
| --- | --- |
| `CHROME` or `CHROME_PATH` | Browser executable. |
| `FFMPEG` | ffmpeg executable, if it is not in the `PATH`. |
| `FRAMESWARM_CACHE` | Folder for the browser profiles with their compiled shaders, 15 to 60 MB each, and for the result of the colour test. The default is `%LOCALAPPDATA%\frameswarm` on Windows, `~/Library/Caches/frameswarm` on macOS, and `$XDG_CACHE_HOME/frameswarm` or `~/.cache/frameswarm` on Linux. You can delete it when no render is running. |
| `DEBUG` | If set, errors come with a stack trace. |
