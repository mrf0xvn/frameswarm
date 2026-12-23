import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { nameFor } from '../src/cli.js';

test('a video without a name gets the one of its page', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'frameswarm-'));
  await mkdir(join(folder, 'C# films', 'three.js'), { recursive: true });
  await writeFile(join(folder, 'C# films', 'one.html'), '');
  await writeFile(join(folder, 'C# films', 'three.js', 'index.html'), '');
  const expected = {
    [join(folder, 'C# films', 'one.html')]: 'one.mp4',
    [`${join(folder, 'C# films', 'one.html')}?theme=dark/x.html#end`]: 'one.mp4',
    [join(folder, 'C# films', 'three.js')]: 'three.js.mp4',
    [join(folder, 'C# films', 'three.js', 'index.html?a=1')]: 'three.js.mp4',
    'http://localhost:5173': 'video.mp4',
    'http://localhost:5173/?scene=2': 'video.mp4',
    'https://example.com/films/two.html': 'two.mp4',
    'https://example.com/films/': 'films.mp4',
    'https://example.com/a:b': 'a-b.mp4',
  };
  for (const [page, name] of Object.entries(expected)) assert.equal(await nameFor(page), name, page);
  await rm(folder, { recursive: true });
});
