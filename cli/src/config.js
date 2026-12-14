import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

export const VERSION = '1.0.0';
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 8765;
export const DEFAULT_TIMEOUT_MS = 15_000;
export const AUTH_TIMEOUT_MS = 5_000;
export const HEARTBEAT_INTERVAL_MS = 20_000;
export const HEARTBEAT_TIMEOUT_MS = 45_000;
export const MAX_WS_PAYLOAD_BYTES = 64 * 1024 * 1024;
export const BINARY_CHUNK_SIZE = 512 * 1024;

export const DEFAULT_SCREENSHOT_DIR = './screenshots_omniC';
export const DEFAULT_AUDIO_DIR = './audio_omniC';
export const DEFAULT_FILES_DIR = './files_omniC';

/**
 * Returns the directory where daemon metadata and IPC socket are stored.
 */
export function getStateDir(customDir) {
  if (customDir) return path.resolve(customDir);
  if (process.env.OMNIPILOT_HOME) return path.resolve(process.env.OMNIPILOT_HOME);
  return path.join(os.homedir(), '.omnipilot');
}

/**
 * Returns the daemon metadata file path.
 */
export function getDaemonStatePath(stateDir = getStateDir()) {
  return path.join(stateDir, 'daemon.json');
}

/**
 * Returns a Unix domain socket path that stays safely under the ~107-byte OS limit.
 */
export function getIpcSocketPath(stateDir = getStateDir()) {
  const preferred = path.join(stateDir, 'ipc.sock');
  if (Buffer.byteLength(preferred, 'utf8') <= 96) {
    return preferred;
  }
  const hash = crypto.createHash('sha256').update(stateDir).digest('hex').slice(0, 12);
  return path.join(os.tmpdir(), `op-${hash}.sock`);
}

/**
 * Resolves a caller output directory relative to current working directory.
 */
export function resolveOutDir(dir, fallback) {
  return path.resolve(process.cwd(), dir || fallback);
}
