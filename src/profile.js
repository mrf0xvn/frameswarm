import { mkdir, open, readFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const MAX_SLOTS = 64;

/** Folder that holds the browser profiles. `FRAMESWARM_CACHE` moves it. */
export function cacheRoot() {
  if (process.env.FRAMESWARM_CACHE) return process.env.FRAMESWARM_CACHE;
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'frameswarm');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Caches', 'frameswarm');
  return join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'frameswarm');
}

/**
 * Claims a browser profile that nobody uses. Profiles are kept between renders because they hold the compiled
 * shaders: a scene that takes ten seconds to compile the first time takes one the next. Ask for the same `slot` for the same part
 * of a video, and its shaders are already there. One profile serves one browser at a time, so each is guarded by
 * a lock file with the owner's process id.
 * @param {string} kind profiles of different kinds do not mix
 * @param {number} [slot] the one to try first
 */
export async function acquireProfile(kind, slot = 0) {
  const root = cacheRoot();
  await mkdir(root, { recursive: true });
  for (let i = 0; i < MAX_SLOTS; i++) {
    const name = `${kind}-${(slot + i) % MAX_SLOTS}`;
    const lock = join(root, `${name}.lock`);
    if (!(await tryLock(lock))) continue;
    const dir = join(root, name);
    await mkdir(dir, { recursive: true });
    return { dir, release: () => rm(lock, { force: true }) };
  }
  throw new Error(`All ${MAX_SLOTS} browser profiles in ${root} are in use. If no render is running, delete that folder.`);
}

/** @param {string} lock */
async function tryLock(lock) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const file = await open(lock, 'wx');
      await file.writeFile(String(process.pid));
      await file.close();
      return true;
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
    }
    const owner = Number(await readFile(lock, 'utf8').catch(() => ''));
    if (!owner || owner === process.pid || isRunning(owner)) return false;
    await rm(lock, { force: true }); // left behind by a killed render
  }
  return false;
}

/** @param {number} pid */
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM';
  }
}
