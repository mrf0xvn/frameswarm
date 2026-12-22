import { findChrome } from './chrome.js';
import { hasFfmpeg, pickEncoder } from './ffmpeg.js';
import { inEmptyPage } from './helper.js';
import { cacheRoot } from './profile.js';
import { startServer } from './server.js';

const PROBE = `(async () => {
  const gl = document.createElement('canvas').getContext('webgl2');
  const info = gl?.getExtension('WEBGL_debug_renderer_info');
  const encodes = async (codec, bitrateMode) => {
    const config = { codec, width: 1920, height: 1080, framerate: 30, hardwareAcceleration: 'prefer-hardware', bitrateMode };
    return (await VideoEncoder.isConfigSupported(config).catch(() => ({}))).supported === true;
  };
  const aac = { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 };
  return {
    gpu: gl ? gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) : null,
    h264: await encodes('avc1.640028', 'quantizer'),
    hevc: await encodes('hvc1.1.6.L120.B0', 'quantizer'),
    aac: (await AudioEncoder.isConfigSupported(aac).catch(() => ({}))).supported === true,
  };
})()`;

/**
 * What this machine can do. The output belongs in every bug report.
 * @param {{ chrome?: string, angle?: string, chromeArgs?: string[] }} [options]
 */
export async function doctor({ chrome = findChrome(), angle, chromeArgs: args } = {}) {
  const server = await startServer({ root: null, onsocket: (_, socket) => socket.close() });
  try {
    const { product, ...abilities } = await inEmptyPage({ url: server.blank, chrome, angle, args }, async (page, browser) => ({
      product: (await browser.cdp.send('Browser.getVersion')).product,
      ...(await page.evaluate(PROBE)),
    }));
    const ffmpeg = (await hasFfmpeg()) ? await pickEncoder('h264') : null;
    return { node: process.version, system: `${process.platform} ${process.arch}`, chrome, browser: product, ...abilities, ffmpeg, profiles: cacheRoot() };
  } finally {
    server.close();
  }
}
