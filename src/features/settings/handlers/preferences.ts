import * as vscode from 'vscode';
import type { SettingsHubHostContext, SettingsHubMessage, SettingsSectionHandler } from '../types';
import type { IMcpServer } from '../../../pro/api';
import { refreshProcessPathFromShell } from './pathRefresh';

import {
  buildMcpDownloadCurlCommand,
} from '../../../utils/mcpInstallGuide';

const MCP_INSTALL_COMMANDS: Record<string, string> = {
  npm: 'npm install -g nexql-mcp@0.8',
  cargo: 'cargo install nexql-mcp --version "0.8.*"',
};

const DDL_ENABLED_KEY = 'nexql.ddlViewer.enabled';
const DDL_OPEN_ON_SELECTION_KEY = 'nexql.ddlViewer.openOnSelection';
const HISTORY_MAX_ITEMS_KEY = 'postgresExplorer.queryHistory.maxItems';
const CHECK_FOR_NEW_RELEASE_KEY = 'postgresExplorer.updates.checkForNewRelease';
const QUERY_DEFAULT_EXPERIENCE_KEY = 'postgresExplorer.query.defaultExperience';
const AGENTIC_MAX_STEPS_KEY = 'postgresExplorer.ai.agenticMaxSteps';
const DEFAULT_AGENTIC_MAX_STEPS = 20;
const MAX_AGENTIC_MAX_STEPS = 100;

/**
 * Retrieves the MCP host from the coreApi if pro is loaded.
 * Returns undefined when running as a free build.
 */
function getMcpServerFromApi(): IMcpServer | undefined {
  try {
    const extModule = require('../../../extension') as any;
    return extModule._coreApi?.getMcpServer?.();
  } catch {
    return undefined;
  }
}

export class PreferencesSectionHandler implements SettingsSectionHandler {
  readonly section = 'prefs';

  constructor(private readonly host: SettingsHubHostContext) {}

  async handle(action: string, message: SettingsHubMessage): Promise<void> {
    switch (action) {
      case 'load':
        await this.sendState();
        break;
      case 'update':
        await this.update(String(message.key), message.value as boolean | number | string);
        break;
      case 'mcpOpenInstallTerminal':
        this.openInstallTerminal(String(message.method));
        break;
      case 'mcpShareConnections':
        await vscode.commands.executeCommand('postgres-explorer.mcp.shareConnections');
        await this.sendState();
        break;
      case 'mcpDetect':
        await this.detectMcpBinary();
        break;
      case 'mcpCheckUpdate':
        await this.checkMcpUpdate();
        break;
    }
  }

  private openInstallTerminal(method: string): void {
    const cmd = MCP_INSTALL_COMMANDS[method];
    if (!cmd) {
      this.host.post({ type: 'prefs/error', error: `Unknown install method: ${method}` });
      return;
    }
    const terminal = vscode.window.createTerminal('NexQL MCP Install');
    terminal.show();
    terminal.sendText(cmd);
  }

  /**
   * Re-probe PATH (via a fresh shell) and re-resolve the binary without
   * requiring a full window reload — covers the case where the user just
   * ran a global install in the terminal above.
   */
  private async detectMcpBinary(): Promise<void> {
    this.host.post({ type: 'prefs/mcpDetecting' });
    try {
      await refreshProcessPathFromShell();
    } catch {
      // Best-effort — fall through to resolve with whatever PATH we have.
    }
    const server = getMcpServerFromApi();
    if (server) {
      try {
        await server.restart();
      } catch (err) {
        this.host.post({
          type: 'prefs/error',
          error: `Failed to resolve nexql-mcp: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
    await this.sendState();
  }

  /** Manual "Check for update" click — bypasses the host's registry cache. */
  private async checkMcpUpdate(): Promise<void> {
    const server = getMcpServerFromApi();
    if (server?.checkForUpdate) {
      try {
        await server.checkForUpdate(true);
      } catch (err) {
        this.host.post({
          type: 'prefs/error',
          error: `Failed to check nexql-mcp version: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
    await this.sendState();
  }

  private async sendState(): Promise<void> {
    const config = vscode.workspace.getConfiguration();
    const mcpEnabled = config.get<boolean>('postgresExplorer.mcp.enabled', true);
    const mcpBinaryPath = config.get<string>('postgresExplorer.mcp.binaryPath', '') || '';

    let mcpStarted = false;
    let binaryPath = '';
    let binarySource = '';
    let version = '';
    let latestVersion = '';
    let updateAvailable = false;
    let mcpError = '';
    let mcpSkippedConnections: string[] = [];
    let mcpRestartRequired = false;
    let mcpGeneration = 0;

    const server = getMcpServerFromApi();
    if (server && mcpEnabled) {
      try {
        const info = await server.start();
        mcpStarted = !!info.ready;
        binaryPath = info.binaryPath || '';
        binarySource = info.binarySource || '';
        version = info.version || '';
        latestVersion = info.latestVersion || '';
        updateAvailable = !!info.updateAvailable;
        mcpSkippedConnections = info.skippedConnections ?? [];
        mcpRestartRequired = !!info.restartRequired;
        mcpGeneration = info.generation ?? 0;
      } catch (err) {
        mcpError = err instanceof Error ? err.message : String(err);
      }
    } else if (server?.info) {
      mcpStarted = !!server.info.ready;
      binaryPath = server.info.binaryPath || '';
      binarySource = server.info.binarySource || '';
      version = server.info.version || '';
      latestVersion = server.info.latestVersion || '';
      updateAvailable = !!server.info.updateAvailable;
      mcpSkippedConnections = server.info.skippedConnections ?? [];
      mcpRestartRequired = !!server.info.restartRequired;
      mcpGeneration = server.info.generation ?? 0;
    }

    this.host.post({
      type: 'prefs/state',
      prefs: {
        ddlEnabled: config.get<boolean>(DDL_ENABLED_KEY, true),
        ddlOpenOnSelection: config.get<boolean>(DDL_OPEN_ON_SELECTION_KEY, true),
        checkForNewRelease: config.get<boolean>(CHECK_FOR_NEW_RELEASE_KEY, true),
        historyMaxItems: config.get<number>(HISTORY_MAX_ITEMS_KEY, 200),
        queryDefaultExperience: config.get<string>(QUERY_DEFAULT_EXPERIENCE_KEY, 'notebook'),
        agenticMaxSteps: config.get<number>(AGENTIC_MAX_STEPS_KEY, DEFAULT_AGENTIC_MAX_STEPS),
        mcpEnabled,
        mcpBinaryPath,
        mcpStarted,
        mcpBinaryResolved: binaryPath,
        mcpBinarySource: binarySource,
        mcpVersion: version,
        mcpLatestVersion: latestVersion,
        mcpUpdateAvailable: updateAvailable,
        mcpUpdateCurlCommand:
          (updateAvailable && latestVersion && buildMcpDownloadCurlCommand(latestVersion)) || '',
        mcpError,
        mcpSkippedConnections,
        // null: this build cannot share managed connections.
        mcpSharing: server ? (server.sharing ?? { names: [], unavailable: [] }) : null,
        mcpRestartRequired,
        mcpGeneration,
        mcpToolProfile: config.get<string>('postgresExplorer.mcp.toolProfile', 'full'),
        mcpOsPlatform: process.platform,
        // Legacy keys kept so older webview bundles don't throw.
        mcpPort: 0,
        mcpConfiguredPort: 0,
        mcpToken: '',
      },
    });
  }

  private async update(key: string, value: boolean | number | string): Promise<void> {
    try {
      if (key === 'ddlEnabled') {
        await vscode.commands.executeCommand('postgres-explorer.ddlViewer.toggleEnabled', value);
      } else if (key === 'ddlOpenOnSelection') {
        await vscode.workspace
          .getConfiguration()
          .update(DDL_OPEN_ON_SELECTION_KEY, value, vscode.ConfigurationTarget.Global);
      } else if (key === 'checkForNewRelease') {
        await vscode.workspace
          .getConfiguration()
          .update(CHECK_FOR_NEW_RELEASE_KEY, Boolean(value), vscode.ConfigurationTarget.Global);
      } else if (key === 'historyMaxItems') {
        const n = Math.max(10, Math.min(1000, Number(value)));
        await vscode.workspace
          .getConfiguration()
          .update(HISTORY_MAX_ITEMS_KEY, n, vscode.ConfigurationTarget.Global);
      } else if (key === 'queryDefaultExperience') {
        const experience = value === 'queryStudio' ? 'queryStudio' : 'notebook';
        await vscode.workspace
          .getConfiguration()
          .update(QUERY_DEFAULT_EXPERIENCE_KEY, experience, vscode.ConfigurationTarget.Global);
      } else if (key === 'agenticMaxSteps') {
        const raw = Number(value);
        const n = Number.isFinite(raw) && raw > 0
          ? Math.max(1, Math.min(MAX_AGENTIC_MAX_STEPS, Math.floor(raw)))
          : DEFAULT_AGENTIC_MAX_STEPS;
        await vscode.workspace
          .getConfiguration()
          .update(AGENTIC_MAX_STEPS_KEY, n, vscode.ConfigurationTarget.Global);
      } else if (key === 'mcpToolProfile') {
        const profile = String(value || 'full');
        await vscode.workspace
          .getConfiguration()
          .update('postgresExplorer.mcp.toolProfile', profile, vscode.ConfigurationTarget.Global);
      } else if (key === 'mcpEnabled') {
        await vscode.workspace
          .getConfiguration()
          .update('postgresExplorer.mcp.enabled', value, vscode.ConfigurationTarget.Global);
      } else if (key === 'mcpBinaryPath') {
        await vscode.workspace
          .getConfiguration()
          .update(
            'postgresExplorer.mcp.binaryPath',
            String(value || ''),
            vscode.ConfigurationTarget.Global
          );
        const server = getMcpServerFromApi();
        if (server) {
          try {
            await server.restart();
          } catch (err) {
            this.host.post({
              type: 'prefs/error',
              error: `Failed to resolve nexql-mcp: ${err instanceof Error ? err.message : String(err)}`,
            });
          }
        }
      } else if (key === 'mcpPort') {
        // Deprecated after stdio cutover — ignore silently for old webviews.
      } else {
        this.host.post({ type: 'prefs/error', error: `Unknown preference: ${key}` });
        return;
      }
      await this.sendState();
    } catch (err: unknown) {
      this.host.post({
        type: 'prefs/error',
        error: err instanceof Error ? err.message : String(err),
      });
      await this.sendState();
    }
  }
}
