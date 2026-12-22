# Contributing

## Reporting a problem

Please include the output of `frameswarm doctor`, the command, and what it printed with `--verbose`. If a page renders wrongly, a small page that shows it helps most.

Reports from graphics cards that are not in the README's table are welcome even when everything works.

## Changing the code

```sh
npm ci
npm run check
npm test
```

- The code is plain JavaScript with types in JSDoc comments. There is no build step, and there are no runtime dependencies. Please keep it that way.
- The tests start real browsers. Every frame of the test page carries its own number, and the tests read these numbers back out of the finished video. If you change how frames are scheduled, encoded or written, add a case there.
- If a change is about speed, put the numbers in the pull request: the machine, the page, the time before and after, from more than one run.

`src/render.js` is the place to start reading. It runs the workers (`worker.js`, one Chrome each, started by `swarm.js`), asks `scheduler.js` who draws what, and hands the result to `sink.js` and `mp4.js`. `src/page/runtime.js` is the part that runs inside the page.

## Licence of contributions

frameswarm is published under the AGPL-3.0, and commercial licences are available for products that cannot use it. For that to stay possible, contributions come with a condition: by opening a pull request you confirm that you wrote the change or have the right to submit it, and you allow the maintainer to publish it under the AGPL-3.0 and under other licence terms, including commercial ones. You keep the copyright to your work.
