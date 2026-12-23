import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { Cdp } from './cdp.js';

/**
 * Finds Chrome, Edge or Chromium. What the caller asks for comes first, then `CHROME` or `CHROME_PATH`, then the usual places.
 * @param {string} [executable] a path, or a command in the PATH
 * @returns {string}
 */
export function findChrome(executable) {
  const env = process.env;
  const chosen = executable || env.CHROME || env.CHROME_PATH;
  if (chosen) {
    if (/[\\/]/.test(chosen) && !existsSync(chosen)) throw new Error(`No browser at ${chosen}${executable ? '' : ' (from CHROME or CHROME_PATH)'}`);
    return chosen;
  }
  const found = candidates(env).find((file) => existsSync(file));
  if (!found) throw new Error('Chrome not found. Install Google Chrome, or set CHROME to a Chrome, Edge or Chromium executable.');
  return found;
}

/** @param {NodeJS.ProcessEnv} env */
function candidates(env) {
  if (process.platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter((r) => r !== undefined);
    return ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe', 'Chromium\\Application\\chrome.exe'].flatMap((tail) =>
      roots.map((root) => join(root, tail)),
    );
  }
  if (process.platform === 'darwin') {
    return ['Google Chrome', 'Microsoft Edge', 'Chromium'].flatMap((name) =>
      ['/Applications', join(homedir(), 'Applications')].map((root) => `${root}/${name}.app/Contents/MacOS/${name}`),
    );
  }
  const path = (env.PATH || '').split(delimiter);
  return ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge'].flatMap((name) => path.map((dir) => join(dir, name)));
}

/** ANGLE backend with hardware WebGL on each platform (Chrome's own default on Linux is SwiftShader when headless). */
const ANGLE = process.platform === 'win32' ? 'd3d11' : process.platform === 'darwin' ? 'metal' : 'gl-egl';

const FLAGS = [
  '--headless=new',
  '--remote-debugging-pipe',
  '--enable-gpu',
  '--ignore-gpu-blocklist',
  '--force-color-profile=srgb',
  '--no-first-run',
  '--no-default-browser-check',
  '--mute-audio',
  '--hide-scrollbars',
  '--disable-extensions',
  '--disable-sync',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-default-apps',
  '--disable-breakpad',
  '--password-store=basic', // no question about the keyring on Linux and macOS
  '--use-mock-keychain',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  // Compiled shaders persist in the profile. The defaults are too small for a film with a hundred materials.
  '--gpu-program-cache-size-kb=262144',
  '--gpu-disk-cache-size-kb=1048576',
  // A page from the web may not talk to this machine without a permission prompt that nobody would see.
  '--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessChecksWebSockets',
  // Otherwise Chrome quietly downloads machine learning models into every profile.
  '--disable-features=OptimizationGuideModelDownloading,OptimizationHints,OptimizationHintsFetching,OptimizationTargetPrediction',
];

/**
 * Chrome only listens to the last `--enable-features` and `--disable-features`, so there may be one of each.
 * @param {string[]} switches
 */
export function mergeFeatures(switches) {
  const merged = switches.filter((name) => !/^--(en|dis)able-features=/.test(name));
  for (const prefix of ['--enable-features=', '--disable-features=']) {
    const features = switches.filter((name) => name.startsWith(prefix)).map((name) => name.slice(prefix.length));
    if (features.length) merged.push(prefix + features.join(','));
  }
  return merged;
}

/** Exit code of Chrome. */
const PROFILE_IN_USE = 21;
/** Even a slow machine starts a browser in less. A program that is no browser would never answer. */
const START_TIMEOUT_MS = 60_000;

/** Chrome refuses to run on this machine the way it was started. Trying again would not help. */
export class SetupError extends Error {}

/**
 * @param {string} executable
 * @param {string[]} args
 * @param {AbortSignal} [signal]
 */
function start(executable, args, signal) {
  try {
    return spawn(executable, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true, killSignal: 'SIGKILL', signal });
  } catch (error) {
    throw explain(executable, error); // some reasons are known at once, the others arrive as an event
  }
}

/**
 * @param {string} executable
 * @param {any} error
 */
function explain(executable, { code, message }) {
  const isCommand = !/[\\/]/.test(executable);
  return new SetupError(isCommand && code === 'ENOENT' ? `No browser called ${executable} in the PATH` : `Could not start ${executable}: ${message}`);
}

export class Chrome {
  /**
   * @param {import('node:child_process').ChildProcess} process
   * @param {Cdp} cdp
   */
  constructor(process, cdp) {
    this.process = process;
    this.cdp = cdp;
    /** @type {Promise<void>} */
    this.exited = new Promise((resolve) => process.once('exit', () => resolve()));
  }

  /**
   * @param {{ executable?: string, profile: string, angle?: string, args?: string[], signal?: AbortSignal }} options
   *   `signal` ends the browser, also while it is starting
   */
  static async launch({ executable = findChrome(), profile, angle = ANGLE, args = [], signal }) {
    const software = angle.startsWith('swiftshader') ? ['--enable-unsafe-swiftshader'] : []; // Chrome wants to hear it twice
    const switches = mergeFeatures([...FLAGS, `--use-angle=${angle}`, ...software, `--user-data-dir=${profile}`, ...args]);
    const child = start(executable, [...switches, 'about:blank'], signal);
    let stderr = '';
    child.stderr?.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    const [, , , out, input] = child.stdio;
    const cdp = new Cdp(/** @type {any} */ (out), /** @type {any} */ (input));
    const chrome = new Chrome(child, cdp);
    const gone = new Promise((resolve) => {
      child.on('error', (error) => resolve(explain(executable, error)));
      child.once('exit', (code) => {
        const reason = code === PROFILE_IN_USE ? 'The browser profile is still in use' : `Chrome exited with code ${code} while starting`;
        resolve(new Error([reason, stderr.trim()].filter(Boolean).join('\n')));
      });
    });
    const failed = gone.then((error) => Promise.reject(error));
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new SetupError(`${executable} does not answer. Is it Chrome, Edge or Chromium?`)), START_TIMEOUT_MS);
    });
    try {
      await Promise.race([cdp.send('Browser.getVersion'), failed, late]);
    } catch (error) {
      // The pipe breaks a moment before the process ends, and only then is it known why.
      const reason = error instanceof SetupError ? error : await Promise.race([gone, new Promise((resolve) => setTimeout(resolve, 1000, error))]);
      child.kill('SIGKILL');
      if (/no-sandbox|no usable sandbox/i.test(stderr)) {
        throw new SetupError(
          'Chrome cannot start its sandbox. It never can as root, and often not in a container. If you trust the page, add --chrome-arg=--no-sandbox.',
        );
      }
      throw reason;
    } finally {
      clearTimeout(timer);
    }
    return chrome;
  }

  /**
   * The one page every browser starts with.
   * @param {{ width: number, height: number }} viewport
   */
  async firstPage({ width, height }) {
    const { targetInfos } = await this.cdp.send('Target.getTargets');
    const { targetId } =
      targetInfos.find((/** @type {any} */ target) => target.type === 'page') ?? (await this.cdp.send('Target.createTarget', { url: 'about:blank' }));
    const { sessionId } = await this.cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const page = new Page(this.cdp, sessionId);
    await Promise.all([
      page.send('Page.enable'),
      page.send('Runtime.enable'),
      page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }),
    ]);
    return page;
  }

  /** Everything that decides how this browser encodes video: its version, the graphics card and the driver. */
  async identity() {
    const { product } = await this.cdp.send('Browser.getVersion');
    const { gpu } = await this.cdp.send('SystemInfo.getInfo').catch(() => ({ gpu: { devices: [] } }));
    const cards = gpu.devices.map((/** @type {any} */ card) => `${card.deviceString || card.deviceId} ${card.driverVersion}`.trim());
    return [product, ...new Set(cards)].join(', ');
  }

  /**
   * Ends the browser. To quit in good order takes it 200 to 400 ms, and there is nothing to lose: the shaders it has
   * compiled are on the disk by then.
   */
  async close() {
    this.process.kill('SIGKILL');
    await this.exited;
    // The browser's own children may take another second to go, and until then they hold on to its pipes, and those to us.
    for (const pipe of this.process.stdio) pipe?.destroy();
  }
}

export class Page {
  /**
   * @param {Cdp} cdp
   * @param {string} sessionId
   */
  constructor(cdp, sessionId) {
    this.cdp = cdp;
    this.sessionId = sessionId;
  }

  /**
   * @param {string} method
   * @param {object} [params]
   */
  send(method, params) {
    return this.cdp.send(method, params, this.sessionId);
  }

  /**
   * @param {string} event
   * @param {(params: any) => void} listener
   */
  on(event, listener) {
    this.cdp.on(event, (params, sessionId) => {
      if (sessionId === this.sessionId) listener(params);
    });
  }

  /**
   * Evaluates an expression and returns its (awaited) JSON value.
   * @param {string} expression
   */
  async evaluate(expression) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(describeException(exceptionDetails));
    return result.value;
  }
}

/** @param {any} details CDP `Runtime.ExceptionDetails` */
export function describeException(details) {
  return details.exception?.description || details.exception?.value || details.text;
}
