/**
 * fs shim for the Sites worker: Workers has no persistent filesystem.
 *
 * Reads fail with ENOENT (a cache miss for callers). Writes fail with ENOSYS
 * instead of pretending to succeed, so no caller can believe data was persisted
 * when it was not. The only current caller is engine/voice-cache.js, which is
 * disabled by default in the worker (VOICE_CACHE=off) and ignores write errors.
 */
function missing() {
  const error = new Error('ENOENT: no filesystem in worker');
  error.code = 'ENOENT';
  throw error;
}

function unavailable(operation) {
  const error = new Error(`ENOSYS: ${operation} is not available in the Sites worker (no persistent filesystem)`);
  error.code = 'ENOSYS';
  throw error;
}

async function unavailableAsync(operation) {
  unavailable(operation);
}

export function readFileSync() { return missing(); }
export function writeFileSync() { return unavailable('fs.writeFileSync'); }
export function existsSync() { return false; }
export function rmSync() { return unavailable('fs.rmSync'); }
export function mkdirSync() { return unavailable('fs.mkdirSync'); }

export const promises = {
  mkdir: () => unavailableAsync('fs.promises.mkdir'),
  writeFile: () => unavailableAsync('fs.promises.writeFile'),
  readFile: async () => missing(),
  rm: () => unavailableAsync('fs.promises.rm'),
};

export default { readFileSync, writeFileSync, existsSync, rmSync, mkdirSync, promises };
