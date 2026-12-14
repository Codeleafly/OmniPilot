import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  APP_VERSION,
  BINARY_CHUNK_SIZE,
  BinaryFrameCodec,
  ERROR_CODES,
  ExtensionProtocolError,
  decodeBinaryFrame,
  deriveSessionSecret,
  detectBrowserInfo,
  encodeBinaryFrame,
  hmacSha256Hex,
  isRestrictedBrowserUrl,
  keyTokenToDomSpec,
  normalizeKeyRequest,
  parseKeyCombo,
  parseSmartUrl,
  sha256Hex,
  signAuthChallenge,
  splitBinaryChunks,
  validateNavigableUrl,
} from '../src/protocol.js';
import { computeAuthHmac, deriveSessionSecret as cliDeriveSessionSecret } from '../../cli/src/auth/hmac.js';
import {
  decodeBinaryFrame as cliDecodeBinaryFrame,
  encodeBinaryFrame as cliEncodeBinaryFrame,
} from '../../cli/src/protocol/schema.js';

const EXTENSION_DIR = fileURLToPath(new URL('..', import.meta.url));

test('parseSmartUrl strips ?code=, normalizes / to /ws, detects ws://, and rejects invalid URLs', () => {
  assert.deepEqual(parseSmartUrl('ws://127.0.0.1:8765/?code=K9M4-P2X7'), {
    wsEndpointUrl: 'ws://127.0.0.1:8765/ws',
    pairingCode: 'K9M4-P2X7',
    isInsecureWs: true,
    host: '127.0.0.1',
  });

  assert.deepEqual(parseSmartUrl('  wss://pilot.example.com?code=ABCD-1234  '), {
    wsEndpointUrl: 'wss://pilot.example.com/ws',
    pairingCode: 'ABCD-1234',
    isInsecureWs: false,
    host: 'pilot.example.com',
  });

  assert.deepEqual(parseSmartUrl('wss://pilot.example.com/custom?foo=1&code=ZXCV-9876'), {
    wsEndpointUrl: 'wss://pilot.example.com/custom?foo=1',
    pairingCode: 'ZXCV-9876',
    isInsecureWs: false,
    host: 'pilot.example.com',
  });

  assert.deepEqual(parseSmartUrl('ws://[::1]:8765/'), {
    wsEndpointUrl: 'ws://[::1]:8765/ws',
    pairingCode: '',
    isInsecureWs: true,
    host: '[::1]',
  });

  assert.throws(() => parseSmartUrl(''), ExtensionProtocolError);
  assert.throws(() => parseSmartUrl('https://127.0.0.1:8765'), ExtensionProtocolError);
  assert.throws(() => parseSmartUrl('not-a-url'), ExtensionProtocolError);
});

test('BinaryFrameCodec encodes/decodes frames and chunks compatibly with CLI binary wire format', () => {
  const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const meta = {
    id: 'shot-1',
    kind: 'screenshot',
    mime: 'image/png',
    sha256: 'b'.repeat(64),
  };

  const extFrame = BinaryFrameCodec.encode(meta, payload);
  const decodedExt = BinaryFrameCodec.decode(extFrame);
  assert.equal(decodedExt.metadata.id, 'shot-1');
  assert.equal(decodedExt.metadata.kind, 'screenshot');
  assert.equal(decodedExt.metadata.chunkIndex, 0);
  assert.equal(decodedExt.metadata.totalChunks, 1);
  assert.deepEqual(Array.from(decodedExt.payload), Array.from(payload));

  // Wire compatibility with Node CLI Buffer encoder/decoder
  const cliDecoded = cliDecodeBinaryFrame(Buffer.from(extFrame));
  assert.equal(cliDecoded.metadata.id, 'shot-1');
  assert.equal(Buffer.compare(cliDecoded.payload, Buffer.from(payload)), 0);

  const cliFrame = cliEncodeBinaryFrame(meta, Buffer.from(payload));
  const extFromCli = decodeBinaryFrame(cliFrame.buffer.slice(cliFrame.byteOffset, cliFrame.byteOffset + cliFrame.byteLength));
  assert.equal(extFromCli.metadata.id, 'shot-1');
  assert.deepEqual(Array.from(extFromCli.payload), Array.from(payload));

  // 512 KiB chunk splitting
  const large = new Uint8Array(BINARY_CHUNK_SIZE * 2 + 123);
  large[0] = 7;
  large[large.length - 1] = 99;
  const chunks = splitBinaryChunks(large);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].byteLength, BINARY_CHUNK_SIZE);
  assert.equal(chunks[1].byteLength, BINARY_CHUNK_SIZE);
  assert.equal(chunks[2].byteLength, 123);
  assert.equal(splitBinaryChunks(new Uint8Array(0)).length, 1);

  assert.throws(() => decodeBinaryFrame(new Uint8Array([0, 1])), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => encodeBinaryFrame({ id: '', kind: 'screenshot' }), ExtensionProtocolError);
});

test('WebCrypto SHA-256 and HMAC-SHA256 match Node crypto CLI auth signatures exactly', async () => {
  const sample = new Uint8Array([1, 2, 3, 4, 5]);
  const expectedSha = crypto.createHash('sha256').update(sample).digest('hex');
  assert.equal(await sha256Hex(sample), expectedSha);

  const nonce = 'deadbeef'.repeat(8);
  const deviceId = 'browser-device-uuid';
  const serverTs = 1764400000;
  const pairingCode = 'K9M4-P2X7';

  const extHmac = await signAuthChallenge(pairingCode, nonce, deviceId, serverTs);
  const cliHmac = computeAuthHmac(pairingCode, nonce, deviceId, serverTs);
  assert.equal(extHmac, cliHmac);

  const sessionToken = '0123456789abcdef'.repeat(4);
  const extSecret = await deriveSessionSecret(sessionToken);
  const cliSecret = cliDeriveSessionSecret(sessionToken);
  assert.equal(extSecret, cliSecret);

  const extReconnectHmac = await signAuthChallenge(extSecret, nonce, deviceId, serverTs);
  const cliReconnectHmac = computeAuthHmac(cliSecret, nonce, deviceId, serverTs);
  assert.equal(extReconnectHmac, cliReconnectHmac);

  await assert.rejects(() => hmacSha256Hex('', 'hello'), ExtensionProtocolError);
});

test('parseKeyCombo, normalizeKeyRequest, and keyTokenToDomSpec normalize keys and modifiers', () => {
  assert.deepEqual(parseKeyCombo('ctrl+shift+t'), {
    canonical: 'CTRL+SHIFT+T',
    tokens: ['CTRL', 'SHIFT', 'T'],
  });
  assert.deepEqual(parseKeyCombo('cmd+w'), {
    canonical: 'META+W',
    tokens: ['META', 'W'],
  });
  assert.deepEqual(parseKeyCombo('esc'), {
    canonical: 'ESCAPE',
    tokens: ['ESCAPE'],
  });

  const req = normalizeKeyRequest({ keys: ['LCTRL', 'PGDN'] });
  assert.equal(req.canonical, 'CTRL+PAGE_DOWN');
  assert.equal(req.primary, 'PAGE_DOWN');
  assert.equal(req.modifiers.has('CTRL'), true);

  assert.deepEqual(keyTokenToDomSpec('ENTER'), {
    location: 0,
    isModifier: false,
    key: 'Enter',
    code: 'Enter',
    keyCode: 13,
  });
  assert.deepEqual(keyTokenToDomSpec('A', false), {
    key: 'a',
    code: 'KeyA',
    keyCode: 65,
    location: 0,
    isModifier: false,
  });
  assert.deepEqual(keyTokenToDomSpec('F5'), {
    key: 'F5',
    code: 'F5',
    keyCode: 116,
    location: 0,
    isModifier: false,
  });

  assert.throws(() => parseKeyCombo('CTRL+'), ExtensionProtocolError);
  assert.throws(() => parseKeyCombo('CTRL+A+B'), ExtensionProtocolError);
  assert.throws(() => parseKeyCombo('NOPE_KEY'), ExtensionProtocolError);
});

test('URL restriction, navigable URL checks, browser detection, and MV3 manifest validity', async () => {
  assert.equal(isRestrictedBrowserUrl('chrome://settings'), true);
  assert.equal(isRestrictedBrowserUrl('edge://extensions'), true);
  assert.equal(isRestrictedBrowserUrl('about:blank'), true);
  assert.equal(isRestrictedBrowserUrl('https://chromewebstore.google.com/detail/foo'), true);
  assert.equal(isRestrictedBrowserUrl('https://example.com/app'), false);

  assert.equal(validateNavigableUrl('https://example.com'), 'https://example.com/');
  assert.throws(() => validateNavigableUrl('javascript:alert(1)'), (err) => err.code === ERROR_CODES.ERR_USER_DENIED);
  assert.throws(() => validateNavigableUrl('data:text/html,<h1>x</h1>'), (err) => err.code === ERROR_CODES.ERR_USER_DENIED);

  const chromeInfo = detectBrowserInfo('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36');
  assert.equal(chromeInfo.browserName, 'Chrome');
  assert.equal(chromeInfo.osName, 'Linux');

  const manifest = JSON.parse(await fs.readFile(path.join(EXTENSION_DIR, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, APP_VERSION);
  assert.equal(manifest.background?.type, 'module');
  assert.equal(manifest.background?.service_worker, 'src/background.js');
  for (const iconPath of Object.values(manifest.icons)) {
    const buf = await fs.readFile(path.join(EXTENSION_DIR, iconPath));
    assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  }
});
