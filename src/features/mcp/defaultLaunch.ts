import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { McpLaunchDescriptor } from '../../pro/api';

/**
 * npm package spec launched via `npx -y` when no local/vendored binary is present.
 * `@0.8` means the newest 0.8.x: a newer series needs an extension update. Keep it free
 * of `<` and `>`, because Windows starts npx through a shell.
 */
export const NEXQL_MCP_NPX_SPEC = 'nexql-mcp@0.8';
/** The release series NEXQL_MCP_NPX_SPEC stays on, as `major.minor`. */
export const NEXQL_MCP_SERIES = '0.8';
/** Oldest version NexQL works with: 0.8 has the tool names and arguments the extension uses. */
export const NEXQL_MCP_MIN_VERSION = '0.8.0';
/** First version this NexQL does not work with. */
export const NEXQL_MCP_FIRST_UNSUPPORTED_VERSION = '0.9.0';

/** Command + args used when no vendored binary is present (matches the documented install). */
export const NEXQL_MCP_NPX_COMMAND = 'npx';
export const NEXQL_MCP_NPX_ARGS: readonly string[] = ['-y', NEXQL_MCP_NPX_SPEC, '--stdio'];

export type McpLaunchSource = 'vendored' | 'npx';

export interface DefaultMcpLaunch extends McpLaunchDescriptor {
  source: McpLaunchSource;
}

export interface DefaultLaunchEnv {
  platform: NodeJS.Platform;
  arch: string;
  /** Returns true when `p` is an existing executable regular file. */
  isExecutableFile(p: string): boolean;
  /** Returns the running NexQL Desktop MCP Hub socket path if available. */
  detectDesktopHubSocket?: () => string | undefined;
}

/** Default NexQL Desktop MCP Hub socket path (ADR-005). */
export function defaultDesktopHubSocketPath(platform: NodeJS.Platform = process.platform): string {
  const override = process.env.NEXQL_HUB_SOCKET?.trim();
  if (override) {
    return override;
  }
  if (platform === 'win32') {
    const user = process.env.USERNAME?.trim() || 'default';
    return `\\\\.\\pipe\\nexql-mcp-${user}`;
  }
  const runtimeDir = process.env.XDG_RUNTIME_DIR?.trim();
  if (runtimeDir) {
    return path.join(runtimeDir, 'nexql', 'mcp.sock');
  }
  return path.join(os.tmpdir(), 'nexql-mcp.sock');
}

function detectDesktopHubSocketOnDisk(platform: NodeJS.Platform = process.platform): string | undefined {
  const candidate = defaultDesktopHubSocketPath(platform);
  if (platform === 'win32') {
    return process.env.NEXQL_HUB_SOCKET?.trim() ? candidate : undefined;
  }
  try {
    const stat = fs.statSync(candidate);
    if (stat.isSocket()) {
      return candidate;
    }
  } catch {
    // Desktop hub not running
  }
  return undefined;
}

const realEnv: DefaultLaunchEnv = {
  platform: process.platform,
  arch: process.arch,
  isExecutableFile(p: string): boolean {
    try {
      const stat = fs.statSync(p);
      if (!stat.isFile()) return false;
      return process.platform === 'win32' || (stat.mode & 0o111) !== 0;
    } catch {
      return false;
    }
  },
  detectDesktopHubSocket: () => detectDesktopHubSocketOnDisk(process.platform),
};

/** `<extensionPath>/bin/nexql-mcp/<platform>-<arch>/nexql-mcp[.exe]` */
export function vendoredBinaryPath(
  extensionPath: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string {
  const exe = platform === 'win32' ? 'nexql-mcp.exe' : 'nexql-mcp';
  return path.join(extensionPath, 'bin', 'nexql-mcp', `${platform}-${arch}`, exe);
}

/**
 * Free-build launch resolution. Order:
 *   1. vendored binary for this platform under `bin/nexql-mcp/` (when present and executable)
 *   2. `npx -y nexql-mcp@0.8 --stdio`
 *
 * No `--config` is passed: nexql-mcp reads the user's profiles from
 * `~/.config/nexql/config.toml` (falling back to `~/.config/nexql-mcp/config.toml`).
 * When NexQL Desktop's MCP Hub socket is present, sets `NEXQL_MCP_ATTACH=1`
 * so `nexql-mcp` attaches to the live hub and falls back to standalone if closed.
 */
export function resolveDefaultMcpLaunch(
  extensionPath: string,
  env: DefaultLaunchEnv = realEnv,
): DefaultMcpLaunch {
  const launchEnv: Record<string, string> = {};
  const hubSocket = env.detectDesktopHubSocket?.();
  if (hubSocket) {
    launchEnv.NEXQL_MCP_ATTACH = '1';
    launchEnv.NEXQL_HUB_SOCKET = hubSocket;
    const token = process.env.NEXQL_HUB_TOKEN?.trim();
    if (token) {
      launchEnv.NEXQL_HUB_TOKEN = token;
    }
  }
  const bin = vendoredBinaryPath(extensionPath, env.platform, env.arch);
  if (env.isExecutableFile(bin)) {
    return { command: bin, args: ['--stdio'], env: launchEnv, source: 'vendored' };
  }
  return { command: NEXQL_MCP_NPX_COMMAND, args: [...NEXQL_MCP_NPX_ARGS], env: launchEnv, source: 'npx' };
}
