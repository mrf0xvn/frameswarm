[Documentation](README.md)

# Troubleshooting

Start with `frameswarm doctor`. It prints the browser, the graphics card and the encoders that frameswarm found. If your problem is not on this page, please [open an issue](https://github.com/mrf0xvn/frameswarm/issues/new/choose) and include that output.

- [The page does not start](#the-page-does-not-start)
- [The video looks wrong](#the-video-looks-wrong)
- [Chrome does not start](#chrome-does-not-start)
- [The encoder](#the-encoder)
- [It is slow](#it-is-slow)

## The page does not start

### The page was not ready after 120 s

frameswarm waits for the page and says what is missing. After five seconds it prints a note, "Still waiting for the page". Look for an error next to it first: a script that could not be loaded, or threw an exception, is reported there. Then you can stop with Ctrl+C. While you write a page, `--timeout 10` saves you the wait.

| What is missing | What to do |
| --- | --- |
| no seek function | Define `window.seek`. In a script of type `module`, a function called `seek` is not a property of `window` by itself, so write `window.seek = seek`. If your function has another name, pass it: `--seek "film.drawAt"`. If the page animates itself, use `--loop`. |
| window.ready is still pending | Something the page waits for never finished. Often that is a file that could not be loaded. The page may load files from [the folder that is served](pages.md#loading-fonts-pictures-and-models). Choose another one with `--root`. |
| window.ready is still false | `window.ready` has a value, but it never became true. |
| it does not call requestAnimationFrame() | `--loop` needs a page that keeps calling `requestAnimationFrame`. If the animation only starts with a click, start it in a script. |

### Could not open http://..., No sign of life from http://...

The server is not running at that address, or it does not answer.

### How long is the video?

The page has no `window.duration`. Set it, or pass `--duration`.

### No canvas found

frameswarm records a canvas, not the whole page. If the canvas is not in the document, set `window.canvas`. For pages made of HTML elements, use one of the [other tools](../README.md#other-tools).

### The canvas is 1081x607. Video needs an even width and height.

Give the canvas an even size. If it follows the window, set that with `--size`.

### The canvas is 3840x2160, larger than the window

This is only a hint. Pass that size as `--size`, and the render starts sooner.

### The animation loop of the page has ended

The page stopped calling `requestAnimationFrame` before the video was over. Use a shorter `--duration`, or keep the loop running.

### The page itself uses ...

The page has loaded a file with the name of your video, for example a clip `scene.mp4` in `scene.html`. Give the video another name with `-o`, or the clip would be gone.

### Audio: the browser cannot decode this file

Chrome does not know the format, or the file is too long: one hour works, two hours do not. If ffmpeg is installed, frameswarm uses it for such files. If ffmpeg cannot read the file either, it is probably damaged.

## The video looks wrong

### These frames do not show what the page draws

A frame of the finished file does not match what the page draws at that time. The usual reason is something left over from another frame. To find out what and where, run:

```sh
frameswarm check scene.html --frames 400
```

Common causes:

- An object is moved in one scene and never put back. Set everything that can change in every call of `seek`.
- A value grows with every frame: `rotation += 0.01`. Compute it from the time: `rotation = 0.3 * seconds`.
- A mixer is advanced with `mixer.update(delta)`. Use `mixer.setTime(seconds)`.
- Something is loaded in the background and shows up a few frames later, such as a font. Wait for it in `window.ready`.
- `setTimeout` or `setInterval` moves something.

If every frame has to build on the one before, as in a simulation, let one browser draw them all in order: `--workers 1 --verify 0`.

If `check` finds no difference, the encoder may be at fault. Try `--encoder ffmpeg`, and please [report it](https://github.com/mrf0xvn/frameswarm/issues/new/choose) with the output of `frameswarm doctor`.

### The video is black or empty

Save one frame with `frameswarm stills scene.html --at 1`.

- If that is empty too, the page draws nothing in `seek`. In three.js, check that `renderer.render()` is called there and not only in the animation loop.
- If the page has several canvases, choose the right one with `--canvas`.
- Transparent parts of a canvas are black in the video.

### Text appears in the wrong font

The font was not loaded yet. Declare it with `@font-face` or in a stylesheet, and add it to `window.ready`: `document.fonts.load('700 80px Inter')`.

### The video is finished, but it cannot replace ...

Another program, such as a player, has the old video open. Close it, and rename the new file, whose name is in the message.

## Chrome does not start

### Chrome not found, No browser at ..., Could not start ...

Install Google Chrome, or set `CHROME` to a Chrome, Edge or Chromium executable.

### Chrome exited with code ... while starting

The lines after it come from Chrome and say why. On Linux, a library is often missing. Install Chrome or Chromium with the package manager, which adds the libraries it needs.

### Chrome cannot start its sandbox

This happens as root and in containers. Run frameswarm as a normal user, and allow the sandbox as shown in [In a container](install.md#in-a-container). If that is not possible and you trust the page, turn the sandbox off with `--chrome-arg=--no-sandbox`.

### WebGL2 is not available

Chrome found no graphics card that it can use. Add `--angle swiftshader` to draw on the processor.

### The browsers keep dying

Five browsers have crashed in one render. The reason is in brackets. If memory or video memory is short, use fewer browsers: `--workers 2`. `No sign of life` means that a call of `seek` did not finish. `Encoding error` can mean that the picture has too much detail for a `--qp` of 10 or less. Use a higher one, or `--encoder ffmpeg`.

A single line such as `WebGL context lost. Starting another browser.` is harmless. The new browser draws the missing frames.

### All 64 browser profiles in ... are in use

If no render is running, delete the [folder with the browser profiles](cli.md#environment).

## The encoder

### Only 3 of 6 browsers could encode

The video is complete. But many graphics cards encode only a few videos at a time, older NVIDIA drivers only three, and programs such as OBS need a place too. Update the driver, close the other program, or pass the smaller number as `--workers`.

### Nothing here can encode the video

The message says what is missing. Install ffmpeg, or set `FFMPEG` to its executable. frameswarm uses the encoder of the graphics card through ffmpeg if it can.

If the message is about HEVC: many graphics cards can only encode H.264. Leave out `--codec hevc`.

## It is slow

- **`frameswarm doctor` shows `SwiftShader` or `llvmpipe` under `gpu`.** Chrome is drawing on the processor. Update the graphics driver. On Linux, try `--angle vulkan`.
- **The encoder is `libx264`.** Then the processor encodes. `frameswarm doctor` shows whether the browser or ffmpeg has a hardware encoder.
- **Only the first render is slow.** The shaders are being compiled. They are kept for the next time.
- **The page is slow itself.** Measure the frames per second with `--workers 1`. [Writing a page](pages.md#speed) explains how to make it faster.
