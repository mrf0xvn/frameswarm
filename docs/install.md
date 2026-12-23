[Documentation](README.md)

# Installation

## What you need

| | When |
| --- | --- |
| Node 20.11 or newer | always |
| Chrome, Edge or Chromium | always. Tested with Chrome 159 and Chromium 156. |
| git | to install from GitHub |
| ffmpeg | on Linux. Elsewhere only if the browser has no hardware encoder or cannot read your sound file, or if you choose an ffmpeg encoder yourself. |

To install ffmpeg:

| System | Command |
| --- | --- |
| Windows | `winget install ffmpeg` |
| macOS | `brew install ffmpeg` |
| Debian, Ubuntu | `sudo apt install ffmpeg` |

## Try it without installing

```sh
npx github:mrf0xvn/frameswarm scene.html
```

## Install the command

```sh
npm install --global github:mrf0xvn/frameswarm
frameswarm doctor
```

`doctor` prints the browser, the graphics card and the encoders that frameswarm has found.

To update, run the first command again. To remove it, run `npm uninstall --global frameswarm` and delete the [folder with the browser profiles](cli.md#environment).

## Install it in a project

```sh
npm install github:mrf0xvn/frameswarm
```

The [Node API](api.md) is an ES module. Use it in a `.mjs` file, or set `"type": "module"` in your `package.json`.

## In a container

```dockerfile
FROM node:22-bookworm
RUN apt-get update && apt-get install -y chromium ffmpeg
RUN npm install --global github:mrf0xvn/frameswarm
USER node
WORKDIR /work
ENTRYPOINT ["frameswarm"]
```

```sh
docker build -t frameswarm .
docker run --rm --security-opt seccomp=unconfined --shm-size 1g -v "$PWD:/work" frameswarm scene.html
```

The security option lets Chrome start its sandbox. The user `node` needs permission to write to the folder.

Without a graphics card, the processor draws and encodes. That works, but it is slow: the page from the quick start took 17 seconds with four processor cores.
