# Contributing

Thank you for taking the time. Bug reports, reports about graphics cards that nobody has tried yet, documentation and code are all welcome, in English or Vietnamese.

## Reporting a problem

[Open an issue](https://github.com/mrf0xvn/frameswarm/issues/new/choose) with the output of `frameswarm doctor`, the command, and what it printed with `--verbose`. If a page renders wrongly, a small page that shows it helps most.

frameswarm has been tested on few machines so far. A hardware report helps even when everything works.

## Setting up

You need Node 20.11 or newer, Chrome, and ffmpeg with ffprobe for the tests. Without ffmpeg, many checks are skipped.

```sh
git clone https://github.com/mrf0xvn/frameswarm.git
cd frameswarm
npm ci
npm run check   # formatting and types
npm test        # starts real browsers, takes two to three minutes
```

On a machine without a graphics card, set `ANGLE=swiftshader` for the tests.

`node bin/frameswarm.js examples/three.html` runs your working copy. Set `DEBUG=1` to see where an error comes from.

## Changing the code

- The code is plain JavaScript with types in JSDoc comments. `src/index.d.ts` describes the public functions, and the code takes its types from there. There is no build step, and there are no runtime dependencies. Please keep it that way. `npm run format` formats the code.
- [How it works](docs/how-it-works.md) explains the design and lists the source files. `src/render.js` is the place to start reading.
- Every frame of the test page carries its own number, and the tests read these numbers back out of the finished video. If you change how frames are scheduled, encoded or written, add a test case.
- If a change affects speed, put the numbers in the pull request: the machine, the page, the time before and after, from more than one run. [Benchmarks](docs/benchmarks.md) describes how the published numbers were measured. The numbers of the chart are in `bench/results.json`, and `node docs/draw.js` draws it from them.
- If you change an option, change `--help`, `src/index.d.ts`, [docs/cli.md](docs/cli.md) and [docs/api.md](docs/api.md) with it.

## Licence of contributions

frameswarm is published under the AGPL-3.0, and commercial licences are available for products that cannot use it. For that to stay possible, contributions come with a condition: by opening a pull request you confirm that you wrote the change or have the right to submit it, and you allow the maintainer to publish it under the AGPL-3.0 and under other licence terms, including commercial ones. You keep the copyright to your work.
