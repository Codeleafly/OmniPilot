#!/usr/bin/env node

import { parseArgs } from 'node:util';
import { DEFAULT_SCREENSHOT_DIR, VERSION } from '../src/config.js';
import { startMcpStdioServer } from '../src/mcp/server.js';

const HELP = `OmniPilot MCP Server v${VERSION} (omnipilot-mcp)
Zero-dependency stdio JSON-RPC 2.0 Model Context Protocol server reusing the local omnipilot daemon.

Usage: omnipilot-mcp [options]

Options:
  --target <dev>     Default target device ID, platform (android|windows|linux|macos|browser), or name
  --out-dir <path>   Default screenshot output directory (default: ${DEFAULT_SCREENSHOT_DIR})
  -v, --version      Print server version
  -h, --help         Show this help message

Environment:
  OMNIPILOT_HOME     Override daemon state & macros directory (default: ~/.omnipilot)
  OMNIPILOT_TARGET   Default target device override
  OMNIPILOT_OUT_DIR  Default screenshot output directory override

Protocol:
  Communicates via newline-delimited JSON-RPC 2.0 over stdin/stdout (diagnostics strictly on stderr).
  Start the daemon first: omnipilot serve --daemon --idle-timeout 3600
`;

function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      target: { type: 'string' },
      'out-dir': { type: 'string' },
      version: { type: 'boolean', short: 'v', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
  });

  if (values.help) {
    process.stdout.write(HELP);
    return;
  }
  if (values.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  const server = startMcpStdioServer({
    defaultTarget: values.target || process.env.OMNIPILOT_TARGET || undefined,
    defaultOutDir: values['out-dir'] || process.env.OMNIPILOT_OUT_DIR || DEFAULT_SCREENSHOT_DIR,
  });

  const shutdown = () => {
    server.stop();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

try {
  main();
} catch (err) {
  process.stderr.write(`[omnipilot-mcp] ${err?.message || err}\n`);
  process.exitCode = 2;
}
