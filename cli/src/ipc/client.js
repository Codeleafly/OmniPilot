import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import { DEFAULT_TIMEOUT_MS, getDaemonStatePath, getStateDir } from '../config.js';
import { ERROR_CODES } from '../protocol/schema.js';
import { attachJsonLineReader, writeJsonLine } from './framing.js';

export async function readDaemonState(stateDir = getStateDir()) {
  const statePath = getDaemonStatePath(stateDir);
  try {
    const raw = await fs.readFile(statePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    if (err.code === 'ENOENT' || err instanceof SyntaxError) return null;
    throw err;
  }
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

export function connectIpcSocket(state) {
  return new Promise((resolve, reject) => {
    const socket = state.ipcSocketPath
      ? net.createConnection(state.ipcSocketPath)
      : net.createConnection({ host: '127.0.0.1', port: state.ipcTcpPort });

    const onErr = (err) => {
      socket.off('connect', onConnect);
      reject(err);
    };
    const onConnect = () => {
      socket.off('error', onErr);
      resolve(socket);
    };
    socket.once('error', onErr);
    socket.once('connect', onConnect);
  });
}

/**
 * Sends a single IPC request to the running `omnipilot serve` daemon.
 */
export async function sendIpcCommand({
  action,
  params = {},
  target = undefined,
  actionId = undefined,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  binaryBuffer = null,
  binaryKind = undefined,
  binaryMime = undefined,
  signal = undefined,
  stateDir = getStateDir(),
}) {
  if (signal?.aborted) {
    return {
      ok: false,
      error: {
        code: ERROR_CODES.ERR_TIMEOUT,
        message: `IPC request "${action}" cancelled before dispatch.`,
      },
    };
  }

  const state = await readDaemonState(stateDir);
  if (!state || (!state.ipcSocketPath && !state.ipcTcpPort)) {
    return {
      ok: false,
      error: {
        code: ERROR_CODES.ERR_DAEMON_NOT_RUNNING,
        message: 'OmniPilot daemon is not running. Start it first with: omnipilot serve',
      },
    };
  }

  let socket;
  try {
    socket = await connectIpcSocket(state);
  } catch (err) {
    if (!isPidAlive(state.pid)) {
      await fs.rm(getDaemonStatePath(stateDir), { force: true }).catch(() => {});
      if (state.ipcSocketPath) {
        await fs.rm(state.ipcSocketPath, { force: true }).catch(() => {});
      }
    }
    return {
      ok: false,
      error: {
        code: ERROR_CODES.ERR_DAEMON_NOT_RUNNING,
        message: `Cannot connect to OmniPilot daemon (${err.code || err.message}). Start it with: omnipilot serve`,
      },
    };
  }

  const reqId = crypto.randomUUID();

  return new Promise((resolve) => {
    let settled = false;
    const onAbort = () => {
      done({
        ok: false,
        error: {
          code: ERROR_CODES.ERR_TIMEOUT,
          message: `IPC request "${action}" cancelled by caller.`,
        },
      });
    };
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      socket.destroy();
      resolve(result);
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      done({
        ok: false,
        error: {
          code: ERROR_CODES.ERR_TIMEOUT,
          message: `IPC request "${action}" timed out after ${timeoutMs}ms.`,
        },
      });
    }, timeoutMs + 2500);
    timer.unref?.();

    attachJsonLineReader(
      socket,
      (msg) => {
        if (msg.id && msg.id !== reqId) return;
        const binary = typeof msg.binaryBase64 === 'string' ? Buffer.from(msg.binaryBase64, 'base64') : null;
        done({
          ok: Boolean(msg.ok),
          data: msg.data ?? null,
          error: msg.error ?? null,
          binary,
          binaryMeta: msg.binaryMeta ?? null,
        });
      },
      (err) => {
        done({
          ok: false,
          error: { code: ERROR_CODES.ERR_INVALID_PAYLOAD, message: `IPC framing error: ${err.message}` },
        });
      },
    );

    socket.once('error', (err) => {
      done({
        ok: false,
        error: { code: ERROR_CODES.ERR_INTERNAL, message: `IPC socket error: ${err.message}` },
      });
    });

    socket.once('close', () => {
      done({
        ok: false,
        error: { code: ERROR_CODES.ERR_INTERNAL, message: 'IPC connection closed before response.' },
      });
    });

    writeJsonLine(socket, {
      id: reqId,
      token: state.ipcToken,
      action,
      params,
      target: target || undefined,
      actionId: actionId || undefined,
      timeoutMs,
      binaryBase64: binaryBuffer !== null && binaryBuffer !== undefined ? Buffer.from(binaryBuffer).toString('base64') : undefined,
      binaryKind,
      binaryMime,
    });
  });
}
