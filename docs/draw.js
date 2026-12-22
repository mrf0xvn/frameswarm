// Draws the benchmark chart and the diagram of the documentation, for light and dark pages, in English and Vietnamese.
//   node docs/draw.js
import { readFile, writeFile } from 'node:fs/promises';

const { seconds } = JSON.parse(await readFile(new URL('../bench/results.json', import.meta.url), 'utf8'));

const WIDTH = 640; // shown at this size on a computer, and at a little more than half of it on a phone
const FONT = '-apple-system, BlinkMacSystemFont, &quot;Segoe UI&quot;, &quot;Noto Sans&quot;, Helvetica, Arial, sans-serif';
const THEMES = {
  dark: {
    ink: '#f0f3f6', quiet: '#9198a1', line: '#30363d', edge: '#4c5561', card: '#151b23',
    frameswarm: '#ffb224', seek2mp4: '#5f87bd', loop: '#6e7681',
    browsers: ['#ffb224', '#f0558a', '#a77bf3', '#4f9cf9', '#2fc6a5', '#ff7a45'],
  },
  light: {
    ink: '#1f2328', quiet: '#59636e', line: '#d1d9e0', edge: '#b0bac4', card: '#f6f8fa',
    frameswarm: '#f59f00', seek2mp4: '#6f94c4', loop: '#8c959f',
    browsers: ['#f59f00', '#e0407a', '#8f5fe8', '#2f81f7', '#16a88a', '#f2622b'],
  },
}; // prettier-ignore

const LANGUAGES = {
  '': {
    chart: 'Seconds to render one minute of 1080p video. Shorter is better.',
    scenes: { light: ['Light scene', 'one three.js object'], heavy: ['Heavy scene', '2,000 objects with shadows and bloom'], captions: ['Scene with captions', 'faces, text and gauges painted over 3D'] },
    loop: 'screenshot loop',
    times: (factor) => `${factor} times as long`,
    number: (value) => value.toFixed(value < 100 ? 1 : 0),
    diagram: 'Your page is opened in up to six browsers. Each draws one part of the video and encodes it on the GPU. The parts are joined into one MP4 without encoding them again.',
    page: ['your page', 'window.seek()', 'on one canvas'],
    frames: ['frames 0 to 659', 'frames 660 to 1,319', 'frames 3,360 to 4,041'],
    between: 'Chrome 3, 4 and 5',
    steps: ['draw', 'GPU encoder'],
    file: ['joined, not', 'encoded again'],
  },
  '-vi': {
    chart: 'Số giây để render một phút video 1080p. Càng ngắn càng tốt.',
    scenes: { light: ['Cảnh nhẹ', 'một vật thể three.js'], heavy: ['Cảnh nặng', '2.000 vật thể, có bóng đổ và bloom'], captions: ['Cảnh có phụ đề', 'khuôn mặt, chữ và đồng hồ đo vẽ trên cảnh 3D'] },
    loop: 'chụp từng frame',
    times: (factor) => `lâu gấp ${factor} lần`,
    number: (value) => value.toFixed(value < 100 ? 1 : 0).replace('.', ','),
    diagram: 'Trang được mở trong tối đa sáu trình duyệt. Mỗi trình duyệt vẽ một đoạn video và mã hoá trên GPU. Các đoạn được nối thành một file MP4 mà không phải mã hoá lại.',
    page: ['trang của bạn', 'window.seek()', 'trên một canvas'],
    frames: ['frame 0 đến 659', 'frame 660 đến 1.319', 'frame 3.360 đến 4.041'],
    between: 'Chrome 3, 4 và 5',
    steps: ['vẽ', 'encoder GPU'],
    file: ['nối lại, không', 'mã hoá lần hai'],
  },
}; // prettier-ignore

/** As shown, so that readers who divide the numbers themselves get the same factor. */
const rounded = (value) => Number(LANGUAGES[''].number(value));

const svg = (height, title, content) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}" font-family="${FONT}" role="img" aria-label="${title}"><title>${title}</title>${content.join('')}</svg>\n`;

const text = (x, y, string, fill, { size = 15, weight = 400, anchor = 'start' } = {}) =>
  `<text x="${x}" y="${y}" fill="${fill}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}">${string}</text>`;

/** @param {typeof THEMES.dark} theme */
function chart(theme, language) {
  const [left, longest, thickness, row] = [130, 330, 16, 26];
  const scale = longest / 44; // pixels per second
  const content = [];
  let y = 16;
  for (const [scene, [name, explanation]] of Object.entries(language.scenes)) {
    const times = seconds[scene];
    content.push(
      `<text x="0" y="${y}" fill="${theme.ink}" font-size="16" font-weight="600">${name}<tspan dx="10" fill="${theme.quiet}" font-size="14" font-weight="400">${explanation}</tspan></text>`,
    );
    y += 14;
    for (const [tool, value] of Object.entries(times)) {
      const own = tool === 'frameswarm';
      const width = Math.min(value * scale, longest);
      const middle = y + thickness / 2 + 5;
      content.push(text(0, middle, tool === 'loop' ? language.loop : tool, own ? theme.ink : theme.quiet, { weight: own ? 600 : 400 }));
      const bar = (from, to) => `<rect x="${from.toFixed(1)}" y="${y}" width="${(to - from).toFixed(1)}" height="${thickness}" rx="3" fill="${theme[tool]}"/>`;
      if (width < longest) content.push(bar(left, left + width));
      else {
        // Too long for the picture: the bar has a gap with two slanted lines.
        const cut = left + longest - 58;
        content.push(
          `<path d="M${left + 3} ${y}h${cut - left - 3}l-6 ${thickness}h-${cut - left - 9}a3 3 0 0 1-3-3v-${thickness - 6}a3 3 0 0 1 3-3z" fill="${theme.loop}"/>`,
        );
        content.push(
          `<path d="M${cut + 12} ${y}h${longest - 58 - (cut - left) + 43}a3 3 0 0 1 3 3v${thickness - 6}a3 3 0 0 1-3 3h-${longest - 58 - (cut - left) + 49}z" fill="${theme.loop}"/>`,
        );
        content.push(
          `<path d="M${cut + 5} ${y - 3}l-8 ${thickness + 6}M${cut + 13} ${y - 3}l-8 ${thickness + 6}" stroke="${theme.loop}" stroke-width="1.5" fill="none"/>`,
        );
      }
      const factor = tool === 'loop' ? `<tspan dx="7" font-size="14">${language.times(Math.round(rounded(value) / rounded(times.frameswarm)))}</tspan>` : '';
      content.push(
        `<text x="${(left + width + 9).toFixed(1)}" y="${middle}" fill="${own ? theme.ink : theme.quiet}" font-size="15" font-weight="${own ? 600 : 400}">${language.number(value)} s${factor}</text>`,
      );
      y += row;
    }
    y += 34;
  }
  return svg(y - 36, language.chart, content);
}

/** @param {typeof THEMES.dark} theme */
function diagram(theme, language) {
  const [height, tall] = [80, 292];
  const [page, browser, file] = [{ x: 1, width: 128 }, { x: 180, width: 268 }, { x: 499, width: 140 }];
  const tops = [1, 95, 211];
  const middle = tall / 2;
  const box = (x, y, width, height) => `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="10" fill="${theme.card}" stroke="${theme.line}"/>`;
  const curve = (from, y1, to, y2, colour, thickness) => `<path d="M${from} ${y1}C${(from + to) / 2} ${y1} ${(from + to) / 2} ${y2} ${to} ${y2}" fill="none" stroke="${colour}" stroke-width="${thickness}"/>`;
  const content = [];
  tops.forEach((top, i) => {
    const colour = theme.browsers[[0, 1, 5][i]];
    content.push(curve(page.x + page.width, middle, browser.x, top + height / 2, theme.edge, 1.5), curve(browser.x + browser.width, top + height / 2, file.x, middle, colour, 2.5));
  });
  content.push(box(page.x, middle - 54, page.width, 108));
  content.push(text(page.x + page.width / 2, middle - 18, language.page[0], theme.ink, { size: 16, weight: 600, anchor: 'middle' }));
  content.push(text(page.x + page.width / 2, middle + 9, language.page[1], theme.quiet, { size: 14, anchor: 'middle' }), text(page.x + page.width / 2, middle + 30, language.page[2], theme.quiet, { size: 14, anchor: 'middle' }));
  tops.forEach((top, i) => {
    const number = [1, 2, 6][i];
    content.push(box(browser.x, top, browser.width, height), `<rect x="${browser.x + 14}" y="${top + 15}" width="12" height="12" rx="3" fill="${theme.browsers[number - 1]}"/>`);
    content.push(text(browser.x + 34, top + 26, `Chrome ${number}`, theme.ink, { weight: 600 }), text(browser.x + browser.width - 14, top + 26, language.frames[i], theme.quiet, { size: 14, anchor: 'end' }));
    const [draw, encode] = [{ x: browser.x + 14, width: 76 }, { x: browser.x + 122, width: 132 }];
    for (const [step, { x, width }] of [[language.steps[0], draw], [language.steps[1], encode]]) {
      content.push(`<rect x="${x}" y="${top + 39}" width="${width}" height="28" rx="6" fill="none" stroke="${theme.edge}"/>`, text(x + width / 2, top + 58, step, theme.quiet, { size: 14, anchor: 'middle' }));
    }
    content.push(`<path d="M${draw.x + draw.width + 4} ${top + 53}h23m-5-4l5 4-5 4" fill="none" stroke="${theme.edge}" stroke-width="1.5"/>`);
  });
  content.push(text(browser.x + browser.width / 2, 198, language.between, theme.quiet, { size: 14, anchor: 'middle' }));
  content.push(box(file.x, middle - 54, file.width, 108), text(file.x + file.width / 2, middle - 24, 'video.mp4', theme.ink, { size: 16, weight: 600, anchor: 'middle' }));
  const segment = (file.width - 28) / 6;
  theme.browsers.forEach((colour, i) => content.push(`<rect x="${(file.x + 14 + i * segment).toFixed(1)}" y="${middle - 11}" width="${(segment - 2).toFixed(1)}" height="13" rx="3" fill="${colour}"/>`));
  content.push(text(file.x + file.width / 2, middle + 23, language.file[0], theme.quiet, { size: 14, anchor: 'middle' }), text(file.x + file.width / 2, middle + 42, language.file[1], theme.quiet, { size: 14, anchor: 'middle' }));
  return svg(tall, language.diagram, content);
} // prettier-ignore

for (const [name, theme] of Object.entries(THEMES)) {
  for (const [suffix, language] of Object.entries(LANGUAGES)) {
    await writeFile(new URL(`assets/benchmark${suffix}-${name}.svg`, import.meta.url), chart(theme, language));
    await writeFile(new URL(`assets/pipeline${suffix}-${name}.svg`, import.meta.url), diagram(theme, language));
  }
}
