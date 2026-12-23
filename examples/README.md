# Examples

Every file is a complete page. To render it, save the file and run its command. Most pages load a library from the internet. The pages are under the [MIT licence](../skills/frameswarm/LICENSE), so take what you need. The film is under the AGPL, like frameswarm.

`canvas-2d.html`, `p5.html` and `physics.html` also play when you open them in a browser. The others show a frame when you call `seek(2)` in the console. `lottie.html` needs a local web server for that.

| Picture | What it shows | Command |
| --- | --- | --- |
| <a href="canvas-2d.html"><img src="../docs/assets/examples/canvas-2d.webp" alt="Blue and violet dots moving in a ring" width="160"></a> | A 2D canvas without a library. Start here. | `frameswarm canvas-2d.html` |
| <a href="shader.html"><img src="../docs/assets/examples/shader.webp" alt="Soft blue and orange waves" width="160"></a> | A fragment shader in WebGL 2 without a library | `frameswarm shader.html` |
| <a href="three.html"><img src="../docs/assets/examples/three.webp" alt="Two strands of boxes winding around each other" width="160"></a> | three.js with shadows | `frameswarm three.html` |
| <a href="webgpu.html"><img src="../docs/assets/examples/webgpu.webp" alt="A wavy sheet of glowing dots" width="160"></a> | 40,000 dots with WebGPU | `frameswarm webgpu.html` |
| <a href="pixi.html"><img src="../docs/assets/examples/pixi.webp" alt="A spiral of green and blue petals" width="160"></a> | PixiJS | `frameswarm pixi.html` |
| <a href="babylon.html"><img src="../docs/assets/examples/babylon.webp" alt="A square field of coloured blocks in waves" width="160"></a> | Babylon.js, and how to wait for its shaders | `frameswarm babylon.html` |
| <a href="gsap.html"><img src="../docs/assets/examples/gsap.webp" alt="The word frameswarm on coloured stripes" width="160"></a> | A GSAP timeline, drawn on a 2D canvas | `frameswarm gsap.html` |
| <a href="lottie.html"><img src="../docs/assets/examples/lottie.webp" alt="Coloured rings, partly open" width="160"></a> | A Lottie animation | `frameswarm lottie.html` |
| <a href="p5.html"><img src="../docs/assets/examples/p5.webp" alt="Wavy rings in yellow, green and blue" width="160"></a> | An unchanged p5.js sketch | `frameswarm p5.html --loop --workers 1 --duration 10` |
| <a href="physics.html"><img src="../docs/assets/examples/physics.webp" alt="Hundreds of coloured balls falling between pegs" width="160"></a> | A simulation with Matter.js | `frameswarm physics.html --loop --workers 1 --duration 10` |
| <a href="film"><img src="../docs/assets/examples/film.webp" alt="Six cheerful browser windows with arms and legs" width="160"></a> | The film at the top of the README: figures and an island with three.js, a shader, and text on 2D canvases. It needs the whole folder. | `frameswarm film/index.html` |

`lottie.html` also needs `lottie.json` next to it. The page for p5.js prints two errors about a missing translation file. You can ignore them.
