import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { VERSION } from '../src/config.js';
import { buildSmartConnectUrl, sanitizeBaseName } from '../src/commands/helpers.js';
import { ERROR_CODES, ProtocolError } from '../src/protocol/schema.js';

const execFileAsync = promisify(execFile);
const CLI_BIN = fileURLToPath(new URL('../bin/omnipilot.js', import.meta.url));
const CLI_PKG = fileURLToPath(new URL('../package.json', import.meta.url));

async function runCli(args, env = {}) {
  try {
    const res = await execFileAsync(process.execPath, [CLI_BIN, ...args], {
      env: { ...process.env, ...env },
    });
    return { code: 0, stdout: res.stdout, stderr: res.stderr };
  } catch (err) {
    return { code: err.code ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

test('prints --help and --version cleanly including cross-platform and gaming commands', async () => {
  const help = await runCli(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /OmniPilot CLI/);
  assert.match(help.stdout, /screenshot/);
  assert.match(help.stdout, /click/);
  assert.match(help.stdout, /move/);
  assert.match(help.stdout, /scroll/);
  assert.match(help.stdout, /hotkey/);
  assert.match(help.stdout, /windows/);
  assert.match(help.stdout, /browser/);
  assert.match(help.stdout, /shell/);
  assert.match(help.stdout, /devices/);
  assert.match(help.stdout, /pair/);
  assert.match(help.stdout, /joystick/);

  const ver = await runCli(['--version']);
  assert.equal(ver.code, 0);
  assert.equal(ver.stdout.trim(), VERSION);

  const shotHelp = await runCli(['screenshot', '--help']);
  assert.equal(shotHelp.code, 0);
  assert.match(shotHelp.stdout, /--out-dir/);
  assert.match(shotHelp.stdout, /browser/);

  const joyHelp = await runCli(['joystick', '--help']);
  assert.equal(joyHelp.code, 0);
  assert.match(joyHelp.stdout, /--hold-ms/);
  assert.match(joyHelp.stdout, /--buttons/);

  for (const subcmd of [
    'serve', 'pair', 'devices', 'status', 'stop', 'ui-tree', 'audio', 'tap', 'click', 'move', 'scroll',
    'long-press', 'swipe', 'pinch', 'gesture', 'multi-tap', 'two-finger-swipe', 'rotate', 'combo',
    'rapid-tap', 'type', 'key', 'hotkey', 'launch', 'open-url', 'windows', 'browser', 'clipboard', 'device-info', 'files', 'shell',
  ]) {
    const res = await runCli([subcmd, '--help']);
    assert.equal(res.code, 0, `Expected --help to exit 0 for ${subcmd}`);
    assert.match(res.stdout, /Usage:/);
  }
  for (const filesSub of ['ls', 'read', 'write', 'mkdir']) {
    const res = await runCli(['files', filesSub, '--help']);
    assert.equal(res.code, 0, `Expected files ${filesSub} --help to exit 0`);
    assert.match(res.stdout, /Usage:/);
  }
  for (const winSub of ['list', 'focus']) {
    const res = await runCli(['windows', winSub, '--help']);
    assert.equal(res.code, 0, `Expected windows ${winSub} --help to exit 0`);
    assert.match(res.stdout, /Usage:/);
  }
  for (const browserSub of ['tabs', 'new-tab', 'close-tab', 'back', 'forward', 'reload', 'eval']) {
    const res = await runCli(['browser', browserSub, '--help']);
    assert.equal(res.code, 0, `Expected browser ${browserSub} --help to exit 0`);
    assert.match(res.stdout, /Usage:/);
  }
});

test('cli package.json and entrypoint remain cleanly globally installable', async () => {
  const pkg = JSON.parse(await fs.readFile(CLI_PKG, 'utf8'));
  assert.deepEqual(pkg.dependencies ?? {}, {});
  assert.equal(pkg.name, 'omnipilot');
  assert.equal(pkg.version, VERSION);
  assert.equal(pkg.bin?.omnipilot, './bin/omnipilot.js');
  assert.equal(pkg.bin?.omnic, './bin/omnipilot.js');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('bin/') && pkg.files.includes('src/'));

  const binSource = await fs.readFile(CLI_BIN, 'utf8');
  assert.ok(binSource.startsWith('#!/usr/bin/env node\n'), 'CLI entrypoint must start with LF #!/usr/bin/env node shebang');
  assert.equal(binSource.includes('\r'), false, 'CLI entrypoint must use LF line endings');
  const stat = await fs.stat(CLI_BIN);
  assert.ok((stat.mode & 0o111) !== 0, 'CLI entrypoint must be executable');
});

test('buildSmartConnectUrl formats localhost, 0.0.0.0, and wss:// public-url correctly', () => {
  assert.equal(
    buildSmartConnectUrl({ host: '127.0.0.1', port: 8765, pairingCode: 'K9M4-P2X7' }),
    'ws://127.0.0.1:8765/?code=K9M4-P2X7',
  );
  assert.equal(
    buildSmartConnectUrl({ host: '0.0.0.0', port: 8765, pairingCode: 'K9M4-P2X7' }),
    'ws://127.0.0.1:8765/?code=K9M4-P2X7',
  );
  assert.equal(
    buildSmartConnectUrl({ host: '127.0.0.1', port: 8765, publicUrl: 'wss://pilot.example.com', pairingCode: 'K9M4-P2X7' }),
    'wss://pilot.example.com/?code=K9M4-P2X7',
  );
  assert.equal(
    buildSmartConnectUrl({ host: '::1', port: 8765, pairingCode: 'K9M4-P2X7' }),
    'ws://[::1]:8765/?code=K9M4-P2X7',
  );
});

test('sanitizeBaseName rejects empty and dot-traversal names', () => {
  assert.equal(sanitizeBaseName('shot_1.png'), 'shot_1');
  assert.throws(() => sanitizeBaseName('..'), (err) => err instanceof ProtocolError && err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => sanitizeBaseName('.png'), (err) => err instanceof ProtocolError && err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => sanitizeBaseName(''), (err) => err instanceof ProtocolError && err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
});

test('validates CLI arguments, negative numeric flags, and emits structured --json errors', async () => {
  const missingX = await runCli(['tap', '--y', '100', '--json']);
  assert.equal(missingX.code, 2);
  const parsed1 = JSON.parse(missingX.stdout);
  assert.equal(parsed1.ok, false);
  assert.equal(parsed1.error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

  const badButton = await runCli(['click', '--x', '10', '--y', '10', '--button', 'side', '--json']);
  assert.equal(badButton.code, 2);
  assert.equal(JSON.parse(badButton.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

  const badScale = await runCli(['pinch', '--x', '500', '--y', '500', '--scale', '-1', '--json']);
  assert.equal(badScale.code, 2);
  assert.equal(JSON.parse(badScale.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

  const badKey = await runCli(['key', '--key', 'BOGUS', '--json']);
  assert.equal(badKey.code, 2);
  assert.equal(JSON.parse(badKey.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

  const badHotkey = await runCli(['hotkey', '--keys', 'CTRL+', '--json']);
  assert.equal(badHotkey.code, 2);
  assert.equal(JSON.parse(badHotkey.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

  const badPoint = await runCli(['multi-tap', '--point', '100', '--point', '200,300', '--json']);
  assert.equal(badPoint.code, 2);
  assert.equal(JSON.parse(badPoint.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

  const badRotate = await runCli(['rotate', '--x', '540', '--y', '1200', '--angle', '0', '--json']);
  assert.equal(badRotate.code, 2);
  assert.equal(JSON.parse(badRotate.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

  const badTypeMode = await runCli(['type', '--text', 'hi', '--mode', 'magic', '--json']);
  assert.equal(badTypeMode.code, 2);
  assert.equal(JSON.parse(badTypeMode.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

  const unknownCmd = await runCli(['not-a-cmd', '--json']);
  assert.equal(unknownCmd.code, 2);
  assert.equal(JSON.parse(unknownCmd.stdout).error.code, ERROR_CODES.ERR_UNKNOWN_COMMAND);

  const emptyHome = await fs.mkdtemp(path.join(os.tmpdir(), 'op-args-'));
  try {
    const noDaemon = await runCli(['status', '--json'], { OMNIPILOT_HOME: emptyHome });
    assert.equal(noDaemon.code, 1);
    assert.equal(JSON.parse(noDaemon.stdout).error.code, ERROR_CODES.ERR_DAEMON_NOT_RUNNING);

    const negDelta = await runCli(['joystick', '--x', '240', '--y', '1800', '--dx', '-120', '--dy', '-40', '--json'], {
      OMNIPILOT_HOME: emptyHome,
    });
    assert.equal(negDelta.code, 1);
    assert.equal(JSON.parse(negDelta.stdout).error.code, ERROR_CODES.ERR_DAEMON_NOT_RUNNING);

    const negScroll = await runCli(['scroll', '--dx', '-3', '--dy', '-5', '--json'], {
      OMNIPILOT_HOME: emptyHome,
    });
    assert.equal(negScroll.code, 1);
    assert.equal(JSON.parse(negScroll.stdout).error.code, ERROR_CODES.ERR_DAEMON_NOT_RUNNING);

    const negCurve = await runCli(['swipe', '--x1', '500', '--y1', '1400', '--x2', '500', '--y2', '500', '--curve', '-45', '--json'], {
      OMNIPILOT_HOME: emptyHome,
    });
    assert.equal(negCurve.code, 1);
    assert.equal(JSON.parse(negCurve.stdout).error.code, ERROR_CODES.ERR_DAEMON_NOT_RUNNING);

    const missingLocal = await runCli(
      ['files', 'write', '--in', path.join(emptyHome, 'nonexistent.bin'), '--path', 'out.bin', '--json'],
      { OMNIPILOT_HOME: emptyHome },
    );
    assert.equal(missingLocal.code, 2);
    assert.equal(JSON.parse(missingLocal.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

    const textValueOnly = await runCli(['type', '--text=--json'], { OMNIPILOT_HOME: emptyHome });
    assert.equal(textValueOnly.code, 1);
    assert.match(textValueOnly.stderr, /ERR_DAEMON_NOT_RUNNING/);

    const dashText = await runCli(['type', '--text', '-foo', '--json'], { OMNIPILOT_HOME: emptyHome });
    assert.equal(dashText.code, 1);
    assert.equal(JSON.parse(dashText.stdout).error.code, ERROR_CODES.ERR_DAEMON_NOT_RUNNING);

    const dashPath = await runCli(['files', 'ls', '--path', '-weird-dir', '--json'], { OMNIPILOT_HOME: emptyHome });
    assert.equal(dashPath.code, 1);
    assert.equal(JSON.parse(dashPath.stdout).error.code, ERROR_CODES.ERR_DAEMON_NOT_RUNNING);

    const missingTextVal = await runCli(['type', '--text', '--json']);
    assert.equal(missingTextVal.code, 2);
    assert.match(missingTextVal.stderr, /ERR_INVALID_PAYLOAD/);

    const afterDoubleDash = await runCli(['status', '--', '--json'], { OMNIPILOT_HOME: emptyHome });
    assert.equal(afterDoubleDash.code, 2);
    assert.equal(afterDoubleDash.stdout, '');
    assert.match(afterDoubleDash.stderr, /ERR_INVALID_PAYLOAD/);

    const badLaunch = await runCli(['launch', '--component', 'no.slash', '--json'], { OMNIPILOT_HOME: emptyHome });
    assert.equal(badLaunch.code, 2);
    assert.equal(JSON.parse(badLaunch.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

    const badUrl = await runCli(['open-url', '--url', 'not_a_url', '--json'], { OMNIPILOT_HOME: emptyHome });
    assert.equal(badUrl.code, 2);
    assert.equal(JSON.parse(badUrl.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

    const badComboJson = await runCli(['combo', '--steps', '{"not":"array"}', '--json'], { OMNIPILOT_HOME: emptyHome });
    assert.equal(badComboJson.code, 2);
    assert.equal(JSON.parse(badComboJson.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

    const badJoystickCombo = await runCli(['joystick', '--x', '240', '--y', '1800', '--angle', '90', '--json'], {
      OMNIPILOT_HOME: emptyHome,
    });
    assert.equal(badJoystickCombo.code, 2);
    assert.equal(JSON.parse(badJoystickCombo.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

    const badMultiTapPoints = await runCli(['multi-tap', '--points', '[[100,100]]', '--json'], {
      OMNIPILOT_HOME: emptyHome,
    });
    assert.equal(badMultiTapPoints.code, 2);
    assert.equal(JSON.parse(badMultiTapPoints.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

    const badTwoFinger = await runCli(
      ['two-finger-swipe', '--x1', '100', '--y1', '100', '--x2', '200', '--y2', '200', '--spacing', '2', '--json'],
      { OMNIPILOT_HOME: emptyHome },
    );
    assert.equal(badTwoFinger.code, 2);
    assert.equal(JSON.parse(badTwoFinger.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

    const badGestureBadStartMs = await runCli(
      ['gesture', '--strokes', '[{"points":[[10,20]],"startMs":"bad"}]', '--json'],
      { OMNIPILOT_HOME: emptyHome },
    );
    assert.equal(badGestureBadStartMs.code, 2);
    assert.equal(JSON.parse(badGestureBadStartMs.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

    const dragHelpMissing = await runCli(['drag', '--x1', '10', '--json'], { OMNIPILOT_HOME: emptyHome });
    assert.equal(dragHelpMissing.code, 2);
    assert.equal(JSON.parse(dragHelpMissing.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

    const dragValid = await runCli(['drag', '--x1', '10', '--y1', '20', '--x2', '300', '--y2', '400', '--human', '--json'], {
      OMNIPILOT_HOME: emptyHome,
    });
    assert.equal(dragValid.code, 1);
    assert.equal(JSON.parse(dragValid.stdout).error.code, ERROR_CODES.ERR_DAEMON_NOT_RUNNING);

    const badSwipeHold = await runCli(
      ['swipe', '--x1', '10', '--y1', '20', '--x2', '100', '--y2', '200', '--hold-start-ms', '35000', '--json'],
      { OMNIPILOT_HOME: emptyHome },
    );
    assert.equal(badSwipeHold.code, 2);
    assert.equal(JSON.parse(badSwipeHold.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

    const humanTypeValid = await runCli(['type', '--text', 'hello world', '--human', '--json'], {
      OMNIPILOT_HOME: emptyHome,
    });
    assert.equal(humanTypeValid.code, 1);
    assert.equal(JSON.parse(humanTypeValid.stdout).error.code, ERROR_CODES.ERR_DAEMON_NOT_RUNNING);

    const humanPinchValid = await runCli(['pinch', '--x', '500', '--y', '500', '--scale', '1.4', '--human', '--json'], {
      OMNIPILOT_HOME: emptyHome,
    });
    assert.equal(humanPinchValid.code, 1);
    assert.equal(JSON.parse(humanPinchValid.stdout).error.code, ERROR_CODES.ERR_DAEMON_NOT_RUNNING);

    const comboTypeRepeatValid = await runCli(
      ['combo', '--steps', '[{"type":"tap","x":10,"y":20},{"type":"type","text":"gg","human":true},{"type":"key","key":"ENTER"}]', '--repeat', '3', '--json'],
      { OMNIPILOT_HOME: emptyHome },
    );
    assert.equal(comboTypeRepeatValid.code, 1);
    assert.equal(JSON.parse(comboTypeRepeatValid.stdout).error.code, ERROR_CODES.ERR_DAEMON_NOT_RUNNING);

    const badComboRepeat = await runCli(
      ['combo', '--x', '10', '--y', '20', '--count', '2', '--repeat', '21', '--json'],
      { OMNIPILOT_HOME: emptyHome },
    );
    assert.equal(badComboRepeat.code, 2);
    assert.equal(JSON.parse(badComboRepeat.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

    const badBrowserSub = await runCli(['browser', 'bogus', '--json'], { OMNIPILOT_HOME: emptyHome });
    assert.equal(badBrowserSub.code, 2);
    assert.equal(JSON.parse(badBrowserSub.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

    const badBrowserEval = await runCli(['browser', 'eval', '--json'], { OMNIPILOT_HOME: emptyHome });
    assert.equal(badBrowserEval.code, 2);
    assert.equal(JSON.parse(badBrowserEval.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

    const badBrowserUrl = await runCli(['browser', 'new-tab', '--url', 'no-scheme', '--json'], { OMNIPILOT_HOME: emptyHome });
    assert.equal(badBrowserUrl.code, 2);
    assert.equal(JSON.parse(badBrowserUrl.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

    const validBrowserEval = await runCli(
      ['browser', 'eval', '--target', 'browser', '--tab-id', '12', '--script', 'document.title', '--json'],
      { OMNIPILOT_HOME: emptyHome },
    );
    assert.equal(validBrowserEval.code, 1);
    assert.equal(JSON.parse(validBrowserEval.stdout).error.code, ERROR_CODES.ERR_DAEMON_NOT_RUNNING);

    const invalidWebviewShot = await runCli(
      ['screenshot', '--target', 'android', '--method', 'webview', '--json'],
      { OMNIPILOT_HOME: emptyHome },
    );
    assert.equal(invalidWebviewShot.code, 2);
    assert.equal(JSON.parse(invalidWebviewShot.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

    const invalidShotMethod = await runCli(
      ['screenshot', '--method', 'telepathy', '--json'],
      { OMNIPILOT_HOME: emptyHome },
    );
    assert.equal(invalidShotMethod.code, 2);
    assert.equal(JSON.parse(invalidShotMethod.stdout).error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);
  } finally {
    await fs.rm(emptyHome, { recursive: true, force: true });
  }
});
