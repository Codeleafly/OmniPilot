import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { getDaemonStatePath, getIpcSocketPath, getStateDir } from '../config.js';
import { ERROR_CODES, ProtocolError, validateIpcRequest } from '../protocol/schema.js';
import { connectIpcSocket, isPidAlive, readDaemonState } from './client.js';
import { attachJsonLineReader, writeJsonLine } from './framing.js';

function verifyTokenConstantTime(expected, provided) {
  if (typeof expected !== 'string' || typeof provided !== 'string') return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function buildSmartUrlWithCode(basePublicUrl, wsAddr, pairingCode) {
  if (basePublicUrl) {
    const u = new URL(basePublicUrl);
    u.searchParams.set('code', pairingCode);
    return u.toString();
  }
  const host = wsAddr?.address === '0.0.0.0' || wsAddr?.address === '::' ? '127.0.0.1' : (wsAddr?.address || '127.0.0.1');
  const connectHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  const u = new URL(`ws://${connectHost}:${wsAddr?.port ?? 8765}`);
  u.searchParams.set('code', pairingCode);
  return u.toString();
}

export class IpcServer {
  constructor({
    wsServer,
    stateDir = getStateDir(),
    publicUrl = null,
    baseUrl = null,
    outDir = './screenshots_omniC',
    onStopRequested = null,
    onActivity = null,
  }) {
    this.wsServer = wsServer;
    this.stateDir = stateDir;
    this.stateFile = getDaemonStatePath(stateDir);
    this.socketPath = getIpcSocketPath(stateDir);
    this.ipcTcpPort = null;
    this.ipcToken = crypto.randomBytes(24).toString('hex');
    this.publicUrl = publicUrl;
    this.baseUrl = baseUrl;
    this.outDir = outDir;
    this.onStopRequested = onStopRequested;
    this.onActivity = onActivity;
    this.startedAt = new Date().toISOString();
    this.netServer = null;
    this.clients = new Set();
    this.closed = false;
    this.stateWriteChain = Promise.resolve();
  }

  async start() {
    await fs.mkdir(this.stateDir, { recursive: true, mode: 0o700 });
    await fs.mkdir(path.dirname(this.socketPath), { recursive: true });

    const existing = await readDaemonState(this.stateDir).catch(() => null);
    if (existing && isPidAlive(existing.pid)) {
      let aliveSocket = null;
      try {
        aliveSocket = await connectIpcSocket(existing);
      } catch {
        aliveSocket = null;
      }
      if (aliveSocket) {
        aliveSocket.destroy();
        throw new ProtocolError(
          ERROR_CODES.ERR_INTERNAL,
          `OmniPilot daemon is already running (PID ${existing.pid}). Run "omnipilot stop" first.`,
        );
      }
    }

    // Remove stale Unix socket and state file if previous process crashed
    await fs.rm(this.socketPath, { force: true }).catch(() => {});
    await fs.rm(this.stateFile, { force: true }).catch(() => {});

    this.netServer = net.createServer((socket) => this.#handleClient(socket));

    try {
      await this.#listen(this.socketPath);
      await fs.chmod(this.socketPath, 0o600).catch(() => {});
    } catch {
      // Fallback to ephemeral localhost TCP if Unix socket creation is blocked by OS/FS
      this.netServer.close();
      this.netServer = net.createServer((socket) => this.#handleClient(socket));
      this.socketPath = null;
      await this.#listen({ host: '127.0.0.1', port: 0 });
      this.ipcTcpPort = this.netServer.address().port;
    }

    await this.writeStateFile();
    return {
      ipcSocketPath: this.socketPath,
      ipcTcpPort: this.ipcTcpPort,
      stateFile: this.stateFile,
      ipcToken: this.ipcToken,
    };
  }

  async writeStateFile() {
    this.stateWriteChain = this.stateWriteChain.then(async () => {
      if (this.closed) return;
      const wsAddr = this.wsServer.address();
      const connectedDevices = this.wsServer.getConnectedDevices();
      const state = {
        pid: process.pid,
        ipcSocketPath: this.socketPath,
        ipcTcpPort: this.ipcTcpPort,
        ipcToken: this.ipcToken,
        wsHost: wsAddr?.address ?? null,
        wsPort: wsAddr?.port ?? null,
        publicUrl: this.publicUrl,
        outDir: this.outDir,
        startedAt: this.startedAt,
        connectedDevice: connectedDevices[0] ?? null,
        connectedDevices,
      };
      const tmp = `${this.stateFile}.${process.pid}.tmp`;
      await fs.writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
      if (this.closed) {
        await fs.rm(tmp, { force: true }).catch(() => {});
        return;
      }
      await fs.rename(tmp, this.stateFile);
    });
    return this.stateWriteChain;
  }

  async close() {
    this.closed = true;
    await this.stateWriteChain.catch(() => {});
    if (this.netServer) {
      const srv = this.netServer;
      this.netServer = null;
      for (const sock of Array.from(this.clients)) {
        if (!sock.destroyed) sock.end();
      }
      await new Promise((resolve) => {
        const forceTimer = setTimeout(() => {
          for (const sock of Array.from(this.clients)) {
            if (!sock.destroyed) sock.destroy();
          }
          resolve();
        }, 300);
        forceTimer.unref?.();
        srv.close(() => {
          clearTimeout(forceTimer);
          resolve();
        });
      });
    }
    if (this.socketPath) {
      await fs.rm(this.socketPath, { force: true }).catch(() => {});
    }
    await fs.rm(this.stateFile, { force: true }).catch(() => {});
  }

  #listen(target) {
    return new Promise((resolve, reject) => {
      const onErr = (err) => {
        this.netServer.off('listening', onListen);
        reject(err);
      };
      const onListen = () => {
        this.netServer.off('error', onErr);
        resolve();
      };
      this.netServer.once('error', onErr);
      this.netServer.once('listening', onListen);
      if (typeof target === 'string') {
        this.netServer.listen(target);
      } else {
        this.netServer.listen(target.port, target.host);
      }
    });
  }

  #handleClient(socket) {
    this.clients.add(socket);
    socket.once('close', () => this.clients.delete(socket));

    attachJsonLineReader(
      socket,
      async (req) => {
        const id = req?.id ?? null;
        try {
          validateIpcRequest(req);
          if (!verifyTokenConstantTime(this.ipcToken, req.token)) {
            writeJsonLine(socket, {
              id,
              ok: false,
              error: { code: ERROR_CODES.ERR_AUTH_FAILED, message: 'Invalid IPC token.' },
            });
            return;
          }

          this.onActivity?.();

          if (req.action === 'daemon.status') {
            const wsAddr = this.wsServer.address();
            const connectedDevices = this.wsServer.getConnectedDevices();
            writeJsonLine(socket, {
              id,
              ok: true,
              data: {
                running: true,
                pid: process.pid,
                startedAt: this.startedAt,
                wsHost: wsAddr?.address ?? null,
                wsPort: wsAddr?.port ?? null,
                publicUrl: this.publicUrl,
                pairingAvailable: Boolean(this.wsServer.authManager.getPairingCode()),
                pairingCodesAvailable: this.wsServer.authManager.getAvailablePairingCount(),
                deviceCount: connectedDevices.length,
                connectedDevice: connectedDevices[0] ?? null,
                connectedDevices,
              },
            });
            return;
          }

          if (req.action === 'daemon.devices') {
            const devices = this.wsServer.getConnectedDevices();
            writeJsonLine(socket, {
              id,
              ok: true,
              data: {
                deviceCount: devices.length,
                devices,
              },
            });
            return;
          }

          if (req.action === 'daemon.pair') {
            const code = this.wsServer.authManager.issuePairingCode();
            const wsAddr = this.wsServer.address();
            const connectUrl = buildSmartUrlWithCode(this.baseUrl, wsAddr, code);
            writeJsonLine(socket, {
              id,
              ok: true,
              data: {
                pairingCode: code,
                connectUrl,
                pairingCodesAvailable: this.wsServer.authManager.getAvailablePairingCount(),
              },
            });
            return;
          }

          if (req.action === 'daemon.action_status') {
            const actionId = req.params?.actionId || req.actionId || null;
            writeJsonLine(socket, {
              id,
              ok: true,
              data: this.wsServer.getActionStatus(actionId),
            });
            return;
          }

          if (req.action === 'daemon.observe_cache') {
            const mode = req.params?.action || 'get';
            if (mode === 'clear') {
              this.wsServer.clearObserveCache(req.target || null);
              writeJsonLine(socket, { id, ok: true, data: { cleared: true } });
            } else if (mode === 'record' && req.params?.snapshot) {
              const dev = this.wsServer.getConnectedDevice(req.target || null);
              if (dev) this.wsServer.recordObservation(dev.deviceId, req.params.snapshot);
              writeJsonLine(socket, { id, ok: true, data: { recorded: Boolean(dev) } });
            } else {
              const snap = this.wsServer.getLatestObservation(req.target || null);
              writeJsonLine(socket, { id, ok: true, data: { snapshot: snap } });
            }
            return;
          }

          if (req.action === 'daemon.history') {
            const events = this.wsServer.getActionHistory({
              limit: req.params?.limit ?? 50,
              clear: Boolean(req.params?.clear),
            });
            writeJsonLine(socket, { id, ok: true, data: { count: events.length, events } });
            return;
          }

          if (req.action === 'daemon.observe_wait') {
            const waitRes = await this.wsServer.waitForObserveUpdate(
              req.target || null,
              req.params?.prevHash || null,
              req.params?.timeoutMs ?? 5000,
            );
            writeJsonLine(socket, { id, ok: true, data: waitRes });
            return;
          }

          if (req.action === 'daemon.stop') {
            writeJsonLine(socket, {
              id,
              ok: true,
              data: { stopping: true, pid: process.pid },
            });
            setImmediate(() => this.onStopRequested?.());
            return;
          }

          const binaryPayload = typeof req.binaryBase64 === 'string' ? Buffer.from(req.binaryBase64, 'base64') : null;
          const result = await this.wsServer.sendCommand(req.action, req.params ?? {}, {
            target: req.target || null,
            actionId: req.actionId || req.params?.actionId || null,
            timeoutMs: req.timeoutMs,
            binaryPayload,
            binaryKind: req.binaryKind,
            binaryMime: req.binaryMime,
          });

          writeJsonLine(socket, {
            id,
            ok: result.ok,
            data: result.data ?? null,
            error: result.error ?? null,
            binaryBase64: Buffer.isBuffer(result.binary) ? result.binary.toString('base64') : undefined,
            binaryMeta: result.binaryMeta ?? undefined,
          });
        } catch (err) {
          const code = err instanceof ProtocolError ? err.code : ERROR_CODES.ERR_INTERNAL;
          writeJsonLine(socket, {
            id,
            ok: false,
            error: { code, message: err.message },
          });
        }
      },
      (err) => {
        writeJsonLine(socket, {
          id: null,
          ok: false,
          error: { code: ERROR_CODES.ERR_INVALID_PAYLOAD, message: err.message },
        });
      },
    );
  }
}
