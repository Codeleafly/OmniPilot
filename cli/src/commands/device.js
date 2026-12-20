import { sendIpcCommand } from '../ipc/client.js';
import { ERROR_CODES, ProtocolError, SPEED_TIERS } from '../protocol/schema.js';
import {
  dispatchDeviceCommand,
  parseCommandArgs,
  parseIntOpt,
  parseJsonOpt,
  parseTimeoutMs,
  printResult,
} from './helpers.js';
import { smartSettleObserve, speedToSettleMs } from './superfast.js';

export async function runLaunchCommand(args) {
  const { values } = parseCommandArgs(args, {
    package: { type: 'string' },
    component: { type: 'string' },
    app: { type: 'string' },
    args: { type: 'string' },
    observe: { type: 'boolean', default: false },
    'observe-diff': { type: 'boolean', default: false },
    'settle-ms': { type: 'string' },
    speed: { type: 'string' },
    'action-id': { type: 'string' },
  });
  if (values.help) {
    process.stdout.write('Usage: omnipilot launch (--package <pkg> | --component <pkg/activity> | --app <name_or_path>) [--args \'["..."]\'] [--observe] [--observe-diff] [--settle-ms <ms>] [--speed fast|normal|human] [--action-id <id>] [--target <dev>] [--json]\n');
    return;
  }
  if (!values.package && !values.component && !values.app) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'launch requires --package, --component, or --app.');
  }
  if (values.speed !== undefined && !SPEED_TIERS.has(values.speed)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid --speed "${values.speed}". Use fast, normal, or human.`);
  }

  const settleMs = parseIntOpt(values['settle-ms'], 'settle-ms', { min: 0, max: 5000 });
  const timeoutMs = parseTimeoutMs(values.timeout);
  const wantObserve = Boolean(values.observe || values['observe-diff']);
  const params = {
    packageName: values.package || null,
    component: values.component || null,
    ...(values.app ? { app: values.app } : {}),
    ...(values.args ? { args: parseJsonOpt(values.args, 'args') } : {}),
    ...(values.speed ? { speed: values.speed } : {}),
    ...(values['action-id'] ? { actionId: values['action-id'] } : {}),
  };

  let prevSnapshot = null;
  let prevHash = null;
  if (wantObserve) {
    const cachedRes = await sendIpcCommand({
      action: 'daemon.observe_cache',
      params: { action: 'get' },
      target: values.target,
      timeoutMs: 2000,
    }).catch(() => null);
    prevSnapshot = cachedRes?.ok ? (cachedRes.data?.snapshot || null) : null;
    prevHash = prevSnapshot?.hash || null;
  }

  const res = await dispatchDeviceCommand({
    action: 'launch',
    target: values.target,
    actionId: values['action-id'],
    params,
    timeoutMs,
  });

  const obsData = wantObserve
    ? await smartSettleObserve({
      target: values.target,
      prevHash,
      prevSnapshot,
      diff: Boolean(values['observe-diff']),
      maxWaitMs: speedToSettleMs(values.speed || 'normal', settleMs ?? (values.speed === 'fast' ? 600 : 1400)),
      timeoutMs,
    }).catch(() => null)
    : null;

  printResult({
    json: values.json,
    data: { ...(res.data || {}), ...(obsData ? { observation: obsData } : {}) },
    lines: [
      `Launched ${values.app || values.component || values.package}`,
      ...(obsData?.snapshotText ? [obsData.snapshotText] : []),
    ],
  });
}

export async function runOpenUrlCommand(args) {
  const { values } = parseCommandArgs(args, {
    url: { type: 'string' },
    observe: { type: 'boolean', default: false },
    'observe-diff': { type: 'boolean', default: false },
    'settle-ms': { type: 'string' },
    speed: { type: 'string' },
    'action-id': { type: 'string' },
  });
  if (values.help) {
    process.stdout.write('Usage: omnipilot open-url --url "<https://...>" [--observe] [--observe-diff] [--settle-ms <ms>] [--speed fast|normal|human] [--action-id <id>] [--target <dev>] [--json]\n');
    return;
  }
  if (!values.url) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'open-url requires --url.');
  }
  if (values.speed !== undefined && !SPEED_TIERS.has(values.speed)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid --speed "${values.speed}". Use fast, normal, or human.`);
  }

  const settleMs = parseIntOpt(values['settle-ms'], 'settle-ms', { min: 0, max: 5000 });
  const timeoutMs = parseTimeoutMs(values.timeout);
  const wantObserve = Boolean(values.observe || values['observe-diff']);
  const params = {
    url: values.url,
    ...(values.speed ? { speed: values.speed } : {}),
    ...(values['action-id'] ? { actionId: values['action-id'] } : {}),
  };

  let prevSnapshot = null;
  let prevHash = null;
  if (wantObserve) {
    const cachedRes = await sendIpcCommand({
      action: 'daemon.observe_cache',
      params: { action: 'get' },
      target: values.target,
      timeoutMs: 2000,
    }).catch(() => null);
    prevSnapshot = cachedRes?.ok ? (cachedRes.data?.snapshot || null) : null;
    prevHash = prevSnapshot?.hash || null;
  }

  const res = await dispatchDeviceCommand({
    action: 'open_url',
    target: values.target,
    actionId: values['action-id'],
    params,
    timeoutMs,
  });

  const obsData = wantObserve
    ? await smartSettleObserve({
      target: values.target,
      prevHash,
      prevSnapshot,
      diff: Boolean(values['observe-diff']),
      maxWaitMs: speedToSettleMs(values.speed || 'normal', settleMs ?? (values.speed === 'fast' ? 600 : 1400)),
      timeoutMs,
    }).catch(() => null)
    : null;

  printResult({
    json: values.json,
    data: { ...(res.data || { url: values.url }), ...(obsData ? { observation: obsData } : {}) },
    lines: [
      `Opened URL on device: ${values.url}`,
      ...(obsData?.snapshotText ? [obsData.snapshotText] : []),
    ],
  });
}

export async function runClipboardCommand(args) {
  const { values, positionals } = parseCommandArgs(
    args,
    { text: { type: 'string' } },
    true,
  );
  if (values.help) {
    process.stdout.write('Usage: omnipilot clipboard <get|set> [--text "..."] [--target <dev>] [--json]\n');
    return;
  }

  const action = positionals[0];
  if (action !== 'get' && action !== 'set') {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'clipboard requires subcommand "get" or "set".');
  }
  if (action === 'set' && values.text === undefined) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'clipboard set requires --text.');
  }

  const res = await dispatchDeviceCommand({
    action: 'clipboard',
    target: values.target,
    params: {
      action,
      text: values.text,
    },
    timeoutMs: parseTimeoutMs(values.timeout),
  });

  printResult({
    json: values.json,
    data: res.data || {},
    lines: [action === 'get' ? String(res.data?.text ?? '') : 'Clipboard updated.'],
  });
}

export async function runDeviceInfoCommand(args) {
  const { values } = parseCommandArgs(args, {});
  if (values.help) {
    process.stdout.write('Usage: omnipilot device-info [--target <dev>] [--json]\n');
    return;
  }

  const res = await dispatchDeviceCommand({
    action: 'device_info',
    target: values.target,
    params: {},
    timeoutMs: parseTimeoutMs(values.timeout),
  });

  const info = res.data || {};
  const screenText = info.screen ? `${info.screen.width}x${info.screen.height} (${info.screen.densityDpi}dpi)` : 'unknown';
  const platText = info.platform ? `${info.platform}${info.osVersion ? ` ${info.osVersion}` : ''}${info.sdkInt ? ` (SDK ${info.sdkInt})` : ''}` : `SDK ${info.sdkInt ?? '?'}`;
  printResult({
    json: values.json,
    data: info,
    lines: [
      `Device:         ${info.deviceName || 'unknown'} (${platText})`,
      `Screen:         ${screenText}`,
      ...(info.batteryLevel != null && info.batteryLevel >= 0 ? [`Battery:        ${info.batteryLevel}%`] : []),
      `Active target:  ${info.activeWindow || info.activePackage || 'unknown'}`,
      `Paused:         ${info.paused ? 'yes' : 'no'}`,
    ],
  });
}

export async function runWindowsCommand(args) {
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    process.stdout.write(
      `Usage: omnipilot windows <list|focus> [options]\n\nSubcommands:\n  list    List open desktop windows\n  focus   Focus window by --id, --title, or --pid\n`,
    );
    return;
  }

  const [sub, ...rest] = args;
  if (sub === 'list') {
    const { values } = parseCommandArgs(rest, {});
    if (values.help) {
      process.stdout.write('Usage: omnipilot windows list [--target <dev>] [--json]\n');
      return;
    }
    const res = await dispatchDeviceCommand({
      action: 'windows',
      target: values.target,
      params: { action: 'list' },
      timeoutMs: parseTimeoutMs(values.timeout),
    });
    const windows = Array.isArray(res.data?.windows) ? res.data.windows : [];
    printResult({
      json: values.json,
      data: { windows },
      lines: windows.map((w) => `${w.focused ? '*' : ' '} [${w.id}] pid=${w.pid ?? '?'}  ${w.title || '(untitled)'}`),
    });
    return;
  }

  if (sub === 'focus') {
    const { values } = parseCommandArgs(rest, {
      id: { type: 'string' },
      title: { type: 'string' },
      pid: { type: 'string' },
    });
    if (values.help) {
      process.stdout.write('Usage: omnipilot windows focus (--id <hwnd> | --title "<substr>" | --pid <int>) [--target <dev>] [--json]\n');
      return;
    }
    const pid = parseIntOpt(values.pid, 'pid', { min: 1, max: 2_147_483_647 });
    if (!values.id && !values.title && pid === undefined) {
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'windows focus requires --id, --title, or --pid.');
    }
    const params = {
      action: 'focus',
      ...(values.id ? { id: values.id } : {}),
      ...(values.title ? { title: values.title } : {}),
      ...(pid !== undefined ? { pid } : {}),
    };
    const res = await dispatchDeviceCommand({
      action: 'windows',
      target: values.target,
      params,
      timeoutMs: parseTimeoutMs(values.timeout),
    });
    printResult({
      json: values.json,
      data: res.data || {},
      lines: [`Focused window: ${res.data?.title || values.title || values.id || pid}`],
    });
    return;
  }

  throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Unknown windows subcommand "${sub}". Use list or focus.`);
}

const BROWSER_HELP = `Usage: omnipilot browser <tabs|new-tab|close-tab|back|forward|reload|eval> [options]

Subcommands:
  tabs       List open browser tabs across windows
  new-tab    Open a new browser tab [--url "<url>"]
  close-tab  Close active tab or [--tab-id <int>]
  back       Navigate active tab or [--tab-id <int>] back in history
  forward    Navigate active tab or [--tab-id <int>] forward in history
  reload     Reload active tab or [--tab-id <int>]
  eval       Evaluate JS in tab (requires extension opt-in) --script "<js>" [--tab-id <int>]
`;

const BROWSER_TAB_ACTIONS = {
  'close-tab': {
    usage: 'Usage: omnipilot browser close-tab [--tab-id <int>] [--target <dev>] [--json]\n',
    formatLine: (data, tabId) => `Closed tab [${data.closedTabId ?? tabId ?? 'active'}]`,
  },
  back: {
    usage: 'Usage: omnipilot browser back [--tab-id <int>] [--target <dev>] [--json]\n',
    formatLine: (data, tabId) => `Navigated back in tab [${data.tabId ?? tabId ?? 'active'}]`,
  },
  forward: {
    usage: 'Usage: omnipilot browser forward [--tab-id <int>] [--target <dev>] [--json]\n',
    formatLine: (data, tabId) => `Navigated forward in tab [${data.tabId ?? tabId ?? 'active'}]`,
  },
  reload: {
    usage: 'Usage: omnipilot browser reload [--tab-id <int>] [--target <dev>] [--json]\n',
    formatLine: (data, tabId) => `Reloaded tab [${data.tabId ?? tabId ?? 'active'}]`,
  },
};

export async function runBrowserCommand(args) {
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    process.stdout.write(BROWSER_HELP);
    return;
  }

  const [sub, ...rest] = args;

  if (sub === 'tabs') {
    const { values } = parseCommandArgs(rest, {});
    if (values.help) {
      process.stdout.write('Usage: omnipilot browser tabs [--target <dev>] [--json]\n');
      return;
    }
    const res = await dispatchDeviceCommand({
      action: 'browser',
      target: values.target,
      params: { action: 'tabs' },
      timeoutMs: parseTimeoutMs(values.timeout),
    });
    const tabs = Array.isArray(res.data?.tabs) ? res.data.tabs : [];
    printResult({
      json: values.json,
      data: res.data || { tabs },
      lines: tabs.length === 0
        ? ['No open browser tabs.']
        : tabs.map((t) => `${t.active ? '*' : ' '} [${t.id}] win=${t.windowId ?? '?'}  ${t.title || '(untitled)'}  ${t.url || ''}`),
    });
    return;
  }

  if (sub === 'new-tab') {
    const { values } = parseCommandArgs(rest, {
      url: { type: 'string' },
    });
    if (values.help) {
      process.stdout.write('Usage: omnipilot browser new-tab [--url "<url>"] [--target <dev>] [--json]\n');
      return;
    }
    const params = {
      action: 'new-tab',
      ...(values.url !== undefined ? { url: values.url } : {}),
    };
    const res = await dispatchDeviceCommand({
      action: 'browser',
      target: values.target,
      params,
      timeoutMs: parseTimeoutMs(values.timeout),
    });
    printResult({
      json: values.json,
      data: res.data || {},
      lines: [`Opened tab${res.data?.tab?.id ? ` [${res.data.tab.id}]` : ''}${values.url ? `: ${values.url}` : ''}`],
    });
    return;
  }

  if (Object.hasOwn(BROWSER_TAB_ACTIONS, sub)) {
    const spec = BROWSER_TAB_ACTIONS[sub];
    const { values } = parseCommandArgs(rest, {
      'tab-id': { type: 'string' },
    });
    if (values.help) {
      process.stdout.write(spec.usage);
      return;
    }
    const tabId = parseIntOpt(values['tab-id'], 'tab-id', { min: 1, max: 2_147_483_647 });
    const params = {
      action: sub,
      ...(tabId !== undefined ? { tabId } : {}),
    };
    const res = await dispatchDeviceCommand({
      action: 'browser',
      target: values.target,
      params,
      timeoutMs: parseTimeoutMs(values.timeout),
    });
    printResult({
      json: values.json,
      data: res.data || {},
      lines: [spec.formatLine(res.data || {}, tabId)],
    });
    return;
  }

  if (sub === 'eval') {
    const { values } = parseCommandArgs(rest, {
      script: { type: 'string' },
      'tab-id': { type: 'string' },
    });
    if (values.help) {
      process.stdout.write('Usage: omnipilot browser eval --script "<js>" [--tab-id <int>] [--target <dev>] [--json]\n');
      return;
    }
    if (values.script === undefined || values.script.trim().length === 0) {
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'browser eval requires non-empty --script.');
    }
    const tabId = parseIntOpt(values['tab-id'], 'tab-id', { min: 1, max: 2_147_483_647 });
    const params = {
      action: 'eval',
      script: values.script,
      ...(tabId !== undefined ? { tabId } : {}),
    };
    const res = await dispatchDeviceCommand({
      action: 'browser',
      target: values.target,
      params,
      timeoutMs: parseTimeoutMs(values.timeout),
    });
    const resultVal = res.data?.result;
    const formatted = resultVal === undefined
      ? 'undefined'
      : (typeof resultVal === 'string' ? resultVal : JSON.stringify(resultVal));
    printResult({
      json: values.json,
      data: res.data || {},
      lines: [`Eval result: ${formatted}`],
    });
    return;
  }

  throw new ProtocolError(
    ERROR_CODES.ERR_INVALID_PAYLOAD,
    `Unknown browser subcommand "${sub}". Use tabs, new-tab, close-tab, back, forward, reload, or eval.`,
  );
}

export async function runShellCommand(args) {
  const { values } = parseCommandArgs(args, {
    cmd: { type: 'string' },
    cwd: { type: 'string' },
    shell: { type: 'string' },
  });
  if (values.help) {
    process.stdout.write('Usage: omnipilot shell --cmd "<command>" [--cwd "<dir>"] [--shell <name>] [--target <dev>] [--timeout 30000] [--json]\n');
    return;
  }
  if (!values.cmd) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'shell requires --cmd.');
  }

  const timeoutMs = parseTimeoutMs(values.timeout, 30_000);
  const params = {
    command: values.cmd,
    ...(values.cwd ? { cwd: values.cwd } : {}),
    ...(values.shell ? { shell: values.shell } : {}),
    timeoutMs,
  };

  const res = await dispatchDeviceCommand({
    action: 'shell',
    target: values.target,
    params,
    timeoutMs: timeoutMs + 5_000,
  });

  const data = res.data || {};
  printResult({
    json: values.json,
    data,
    lines: [
      `Exit code: ${data.exitCode ?? 0}`,
      ...(data.stdout ? [data.stdout.trimEnd()] : []),
      ...(data.stderr ? [`stderr: ${data.stderr.trimEnd()}`] : []),
    ],
  });
}

export async function runDevicesCommand(args) {
  const { values } = parseCommandArgs(args, {});
  if (values.help) {
    process.stdout.write('Usage: omnipilot devices [--json]\n');
    return;
  }

  const res = await sendIpcCommand({
    action: 'daemon.devices',
    timeoutMs: parseTimeoutMs(values.timeout),
  });
  if (!res.ok) {
    const err = res.error || { code: ERROR_CODES.ERR_INTERNAL, message: 'Failed to query connected devices.' };
    throw new ProtocolError(err.code, err.message);
  }

  const devices = Array.isArray(res.data?.devices) ? res.data.devices : [];
  printResult({
    json: values.json,
    data: res.data,
    lines: devices.length === 0
      ? ['No devices currently connected.']
      : devices.map((d) => `${d.deviceId}  [${d.platform || 'android'}]  ${d.deviceName}${d.latencyMs != null ? ` (${d.latencyMs}ms)` : ''}`),
  });
}

export async function runPairCommand(args) {
  const { values } = parseCommandArgs(args, {});
  if (values.help) {
    process.stdout.write('Usage: omnipilot pair [--json]\n\nGenerate a new single-use pairing code and connect URL for another device.\n');
    return;
  }

  const res = await sendIpcCommand({
    action: 'daemon.pair',
    timeoutMs: parseTimeoutMs(values.timeout),
  });
  if (!res.ok) {
    const err = res.error || { code: ERROR_CODES.ERR_INTERNAL, message: 'Failed to issue pairing code.' };
    throw new ProtocolError(err.code, err.message);
  }

  printResult({
    json: values.json,
    data: res.data,
    lines: [
      `Pairing code: ${res.data?.pairingCode}`,
      `Connect URL:  ${res.data?.connectUrl}`,
    ],
  });
}

export async function runStatusCommand(args) {
  const { values } = parseCommandArgs(args, {});
  if (values.help) {
    process.stdout.write('Usage: omnipilot status [--json]\n');
    return;
  }

  const res = await sendIpcCommand({
    action: 'daemon.status',
    timeoutMs: parseTimeoutMs(values.timeout),
  });
  if (!res.ok) {
    const err = res.error || { code: ERROR_CODES.ERR_INTERNAL, message: 'Failed to query daemon status.' };
    throw new ProtocolError(err.code, err.message);
  }

  const st = res.data;
  const devices = Array.isArray(st.connectedDevices) ? st.connectedDevices : (st.connectedDevice ? [st.connectedDevice] : []);
  printResult({
    json: values.json,
    data: st,
    lines: [
      `Daemon running: yes (PID ${st.pid})`,
      `WebSocket:      ${st.wsHost}:${st.wsPort}`,
      `Devices (${devices.length}):`,
      ...(devices.length === 0
        ? ['  none connected']
        : devices.map((d) => `  - ${d.deviceName} (${d.deviceId}, ${d.platform || 'android'}${d.sdkInt ? ` SDK ${d.sdkInt}` : ''}${d.latencyMs != null ? `, ${d.latencyMs}ms` : ''})`)),
    ],
  });
}

export async function runStopCommand(args) {
  const { values } = parseCommandArgs(args, {});
  if (values.help) {
    process.stdout.write('Usage: omnipilot stop [--json]\n');
    return;
  }

  const res = await sendIpcCommand({
    action: 'daemon.stop',
    timeoutMs: parseTimeoutMs(values.timeout),
  });
  if (!res.ok) {
    const err = res.error || { code: ERROR_CODES.ERR_INTERNAL, message: 'Failed to stop daemon.' };
    throw new ProtocolError(err.code, err.message);
  }

  printResult({
    json: values.json,
    data: res.data,
    lines: [`Stopped OmniPilot daemon (PID ${res.data?.pid}).`],
  });
}
