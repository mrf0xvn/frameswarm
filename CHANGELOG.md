# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org).

## 0.1.0 (2026-12-23)

The first version.

- `frameswarm <page>` renders a canvas, WebGL or WebGPU page to an H.264 or HEVC file with several browsers at once, each encoding its own part on the graphics card.
- The page has its own clock, which follows the video, and random numbers that are the same in every browser.
- `--loop` renders pages that animate themselves with `requestAnimationFrame`.
- `--audio` adds a soundtrack, synchronised to the sample. Chrome reads the file, or ffmpeg if Chrome cannot.
- By default, frames of the finished file are compared with the page.
- If a browser crashes, a new one draws the missing frames. If the graphics card encodes only a few videos at a time, fewer browsers do the work.
- `frameswarm check` finds frames that depend on other frames.
- `frameswarm stills` saves single frames as pictures.
- `frameswarm doctor` prints what the machine can do.
- ffmpeg encodes on machines where the browser has no hardware encoder.
- `render`, `stills`, `check` and `doctor` as functions for Node, with types.
- A skill that teaches coding agents to write pages for frameswarm.
