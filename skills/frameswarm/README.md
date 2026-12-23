# The frameswarm skill

This skill teaches a coding agent to write a web page that draws on a canvas (three.js, WebGL, WebGPU, 2D canvas), to check that every frame is right, and to turn the page into an MP4 file with [frameswarm](https://github.com/mrf0xvn/frameswarm).

It is one text file, [SKILL.md](SKILL.md), with a sample page in it. There are no scripts. The agent runs the `frameswarm` command on your machine, which opens the page in a few headless copies of your own Chrome or Edge and writes the video. frameswarm needs Node, collects no data and has no server of its own. The sample page loads three.js from jsDelivr and a font from Google Fonts.

Install it for Claude Code, Codex, Cursor, Gemini CLI and others:

```sh
npx skills add mrf0xvn/frameswarm
```

Or only for Claude Code, as a plugin:

```text
/plugin install frameswarm --marketplace mrf0xvn/frameswarm
```

The files in this folder are under the [MIT licence](LICENSE), so the sample page can go into any project. The frameswarm program is under the AGPL-3.0. Pages and videos that you make with it are yours.
