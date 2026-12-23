import * as vscode from 'vscode';
import { DatabaseTreeItem } from '../providers/DatabaseTreeProvider';
import { DatabaseTreeProvider } from '../providers/DatabaseTreeProvider';
import { QueryHistoryService } from '../services/QueryHistoryService';
import { getChatViewProvider } from '../services/chatViewRegistry';

import { TOGGLE_READ_ONLY_COMMAND, cmdToggleReadOnlyMode } from '../commands/accessMode';

import type { SettingsHubShowOptions } from '../features/settings/SettingsHubPanel';

import { ConnectionUtils } from '../utils/connectionUtils';
import { sentinelThemeSwapService } from '../extension';

// Phase 7: Advanced Power User & AI features

import { SavedQueriesTreeProvider } from '../providers/Phase7TreeProviders';

import { NotebookTreeItem, NotebooksTreeProvider } from '../providers/NotebooksTreeProvider';

// Phase 2: New object types

import { WorkspaceStateService } from '../services/WorkspaceStateService';

import { WhatsNewManager } from './WhatsNewManager';
import { UpdateNotifier } from './UpdateNotifier';
import {
  DESKTOP_DOWNLOAD_URL,
  DISMISS_DESKTOP_BANNER_COMMAND,
  OPEN_DESKTOP_DOWNLOAD_COMMAND,
} from '../common/desktopLinks';

// Command modules load the first time one of their commands runs, not at
// activation. require() returns the cached module after the first call.
const columnsModule = (): typeof import('../commands/columns') => require('../commands/columns');
const constraintsModule = (): typeof import('../commands/constraints') => require('../commands/constraints');
const connectionModule = (): typeof import('../commands/connection') => require('../commands/connection');
const nexqlConfigCommandsModule = (): typeof import('../commands/nexqlConfigCommands') => require('../commands/nexqlConfigCommands');
const workspaceProfileDetectionModule = (): typeof import('../features/connections/workspaceProfileDetection') => require('../features/connections/workspaceProfileDetection');
const importConnectionFromDatabaseUrlModule = (): typeof import('../commands/importConnectionFromDatabaseUrl') => require('../commands/importConnectionFromDatabaseUrl');
const smartPasteConnectionModule = (): typeof import('../commands/smartPasteConnection') => require('../commands/smartPasteConnection');
const indexesModule = (): typeof import('../commands/indexes') => require('../commands/indexes');
const databaseModule = (): typeof import('../commands/database') => require('../commands/database');
const DatabaseHealthPanelModule = (): typeof import('../providers/DatabaseHealthPanel') => require('../providers/DatabaseHealthPanel');
const extensionsModule = (): typeof import('../commands/extensions') => require('../commands/extensions');
const foreignTablesModule = (): typeof import('../commands/foreignTables') => require('../commands/foreignTables');
const foreignDataWrappersModule = (): typeof import('../commands/foreignDataWrappers') => require('../commands/foreignDataWrappers');
const functionsModule = (): typeof import('../commands/functions') => require('../commands/functions');
const proceduresModule = (): typeof import('../commands/procedures') => require('../commands/procedures');
const materializedViewsModule = (): typeof import('../commands/materializedViews') => require('../commands/materializedViews');
const notebookModule = (): typeof import('../commands/notebook') => require('../commands/notebook');
const fullDatasetModule = (): typeof import('../commands/fullDataset') => require('../commands/fullDataset');
const dryRunModule = (): typeof import('../commands/dryRun') => require('../commands/dryRun');
const notebookExportModule = (): typeof import('../commands/notebookExport') => require('../commands/notebookExport');
const schemaModule = (): typeof import('../commands/schema') => require('../commands/schema');
const tablesModule = (): typeof import('../commands/tables') => require('../commands/tables');
const typesModule = (): typeof import('../commands/types') => require('../commands/types');
const usersRolesModule = (): typeof import('../commands/usersRoles') => require('../commands/usersRoles');
const viewsModule = (): typeof import('../commands/views') => require('../commands/views');
const SettingsHubPanelModule = (): typeof import('../features/settings/SettingsHubPanel') => require('../features/settings/SettingsHubPanel');
const notebookFolderCommandsModule = (): typeof import('../features/notebook/notebookFolderCommands') => require('../features/notebook/notebookFolderCommands');
const phase7Module = (): typeof import('../commands/phase7') => require('../commands/phase7');
const pickQueryHistoryModule = (): typeof import('../commands/pickQueryHistory') => require('../commands/pickQueryHistory');
const queryHistoryModule = (): typeof import('../commands/queryHistory') => require('../commands/queryHistory');
const notebookCommandsModule = (): typeof import('../commands/notebookCommands') => require('../commands/notebookCommands');
const telemetryModeModule = (): typeof import('../commands/telemetryMode') => require('../commands/telemetryMode');
const triggersModule = (): typeof import('../commands/triggers') => require('../commands/triggers');
const sequencesModule = (): typeof import('../commands/sequences') => require('../commands/sequences');
const partitionsModule = (): typeof import('../commands/partitions') => require('../commands/partitions');
const domainsModule = (): typeof import('../commands/domains') => require('../commands/domains');
const aggregatesModule = (): typeof import('../commands/aggregates') => require('../commands/aggregates');
const eventTriggersModule = (): typeof import('../commands/eventTriggers') => require('../commands/eventTriggers');
const pgCronModule = (): typeof import('../commands/pgCron') => require('../commands/pgCron');
const rulesModule = (): typeof import('../commands/rules') => require('../commands/rules');
const tablespacesModule = (): typeof import('../commands/tablespaces') => require('../commands/tablespaces');
const publicationsModule = (): typeof import('../commands/publications') => require('../commands/publications');
const migrationHubModule = (): typeof import('../features/migrations/migrationHub') => require('../features/migrations/migrationHub');
const sshHostKeysModule = (): typeof import('../commands/sshHostKeys') => require('../commands/sshHostKeys');
const listenNotifyModule = (): typeof import('../commands/listenNotify') => require('../commands/listenNotify');
const schemaSearchModule = (): typeof import('../commands/schemaSearch') => require('../commands/schemaSearch');
const workspaceConnectionModule = (): typeof import('../commands/workspaceConnection') => require('../commands/workspaceConnection');

export function getCommandSpecs(
  context: vscode.ExtensionContext,
  databaseTreeProvider: DatabaseTreeProvider,
  outputChannel: vscode.OutputChannel,
  whatsNewManager: WhatsNewManager,
  savedQueriesTreeProvider?: SavedQueriesTreeProvider,
  notebooksTreeProvider?: NotebooksTreeProvider
): Array<{ command: string; callback: (...args: any[]) => any; proOnly?: boolean }> {
  const commands = [
    // license.*, audit.*, dbindex.*, and sync.* commands are registered by the pro
    // package in activatePro (packages/pro/src/index.ts) — their modules no
    // longer exist in the core tree.
    {
      command: 'postgres-explorer.migrationHub',
      callback: () => migrationHubModule().cmdMigrationHub()
    },
    {
      command: 'postgres-explorer.addConnection',
      callback: () => {
        SettingsHubPanelModule().SettingsHubPanel.show(context.extensionUri, context, {
          section: 'connections',
          addConnection: true,
        });
      }
    },
    {
      command: 'postgres-explorer.importConnectionFromDatabaseUrl',
      callback: () => importConnectionFromDatabaseUrlModule().cmdImportConnectionFromDatabaseUrl(context, databaseTreeProvider)
    },
    {
      command: 'postgres-explorer.exportConnectionsToNexqlConfig',
      callback: () => nexqlConfigCommandsModule().cmdExportConnectionsToNexqlConfig()
    },
    {
      command: 'postgres-explorer.importConnectionsFromNexqlConfig',
      callback: () => nexqlConfigCommandsModule().cmdImportConnectionsFromNexqlConfig(context, databaseTreeProvider)
    },
    {
      command: 'postgres-explorer.resetWorkspaceConnectionsPrompt',
      callback: () => workspaceProfileDetectionModule().askAboutWorkspaceProfilesAgain(context)
    },
    {
      command: 'postgres-explorer.smartPasteConnection',
      callback: () => smartPasteConnectionModule().cmdSmartPasteConnection(context, databaseTreeProvider),
    },
    {
      command: 'postgres-explorer.editConnection',
      callback: (item: DatabaseTreeItem) => {
        if (!item || !item.connectionId) return;
        const connection = ConnectionUtils.findConnection(item.connectionId);
        if (connection) {
          SettingsHubPanelModule().SettingsHubPanel.show(context.extensionUri, context, {
            section: 'connections',
            editConnectionId: item.connectionId,
          });
        }
      }
    },
    {
      command: 'postgres-explorer.duplicateConnection',
      callback: async (item: DatabaseTreeItem) => {
        await connectionModule().cmdDuplicateConnection(item, context, databaseTreeProvider);
      }
    },
    {
      command: 'postgres-explorer.refreshConnections',
      callback: () => {
        databaseTreeProvider.refresh();
      }
    },
    {
      command: 'postgres-explorer.clearHistory',
      callback: async () => {
        await QueryHistoryService.getInstance().clear();
        vscode.window.showInformationMessage('Query history cleared');
      }
    },
    {
      command: 'postgres-explorer.pickQueryHistory',
      callback: () => pickQueryHistoryModule().pickQueryHistory()
    },
    {
      command: 'postgres-explorer.telemetry.openModePicker',
      callback: () => telemetryModeModule().showTelemetryModePicker()
    },
    {
      command: 'postgres-explorer.telemetry.setModeOff',
      callback: () => telemetryModeModule().setTelemetryMode('off')
    },
    {
      command: 'postgres-explorer.telemetry.setModeBasic',
      callback: () => telemetryModeModule().setTelemetryMode('basic')
    },
    {
      command: 'postgres-explorer.telemetry.setModeDetailed',
      callback: () => telemetryModeModule().setTelemetryMode('detailed')
    },
    {
      command: 'postgres-explorer.showWhatsNew',
      callback: () => {
        void whatsNewManager.checkAndShow(true);
      }
    },
    {
      command: 'postgres-explorer.checkForNewRelease',
      callback: async () => {
        await new UpdateNotifier(context).checkAndNotify({ force: true });
      }
    },
    {
      command: OPEN_DESKTOP_DOWNLOAD_COMMAND,
      callback: async () => {
        await vscode.env.openExternal(vscode.Uri.parse(DESKTOP_DOWNLOAD_URL));
      }
    },
    {
      command: DISMISS_DESKTOP_BANNER_COMMAND,
      callback: () => databaseTreeProvider.dismissDesktopBanner()
    },
    {
      command: 'postgres-explorer.copyQuery',
      callback: async (item: any) => {
        // Handle both direct string (from context menu if configured that way) or TreeItem
        const query = typeof item === 'string' ? item : item?.query;
        if (query) {
          await vscode.env.clipboard.writeText(query);
          vscode.window.showInformationMessage('Query copied to clipboard');
        }
      }
    },
    {
      command: 'postgres-explorer.deleteHistoryItem',
      callback: async (item: any) => {
        if (item && item.id) {
          await QueryHistoryService.getInstance().delete(item.id);
        }
      }
    },
    {
      command: 'postgres-explorer.openQuery',
      callback: async (item: any) => {
        const query = typeof item === 'string' ? item : item?.query;
        if (query) {
          const doc = await vscode.workspace.openTextDocument({
            content: query,
            language: 'sql'
          });
          await vscode.window.showTextDocument(doc);
        }
      }
    },
    {
      command: 'postgres-explorer.explainQuery',
      callback: async (cellUri: vscode.Uri, analyze: boolean) => {
        await notebookModule().cmdExplainQuery(cellUri, analyze);
      }
    },
    {
      command: 'postgres-explorer.explainQueryFromCell',
      callback: async (cell?: vscode.NotebookCell) => {
        let target = cell;
        if (!target) {
          const editor = vscode.window.activeNotebookEditor;
          if (editor?.selection && editor.selection.start < editor.notebook.cellCount) {
            target = editor.notebook.cellAt(editor.selection.start);
          }
        }
        if (!target) {
          vscode.window.showErrorMessage('No cell selected');
          return;
        }
        await notebookModule().cmdExplainQuery(target.document.uri, true);
      },
    },
    {
      command: 'postgres-explorer.dryRunCell',
      callback: async (target?: unknown) => {
        await dryRunModule().cmdDryRunCell(target);
      },
    },
    {
      command: 'postgres-explorer.toggleFullDatasetForCell',
      callback: async (cellUri?: vscode.Uri) => {
        await fullDatasetModule().toggleFullDatasetForCell(cellUri);
      },
    },
    {
      command: 'postgres-explorer.toggleFullDatasetFromCell',
      callback: async (cell?: vscode.NotebookCell) => {
        await fullDatasetModule().toggleFullDatasetFromCell(cell);
      },
    },
    {
      command: 'postgres-explorer.tableProfile',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdTableProfile(item, context)
    },
    {
      command: 'postgres-explorer.tableActivity',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdTableActivity(item, context)
    },
    {
      command: 'postgres-explorer.indexUsage',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdIndexUsage(item, context)
    },
    {
      command: 'postgres-explorer.tableDefinition',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdTableDefinition(item, context)
    },
    {
      command: 'postgres-explorer.generateQuery',
      callback: async () => {
        const chatViewProviderInstance = getChatViewProvider() as any;
        if (!chatViewProviderInstance) {
          vscode.window.showErrorMessage('AI Chat is not initialized');
          return;
        }

        // Step 1: Get all connections
        const connections = vscode.workspace.getConfiguration().get<any[]>('postgresExplorer.connections') || [];

        if (connections.length === 0) {
          vscode.window.showErrorMessage('No database connections found. Please add a connection first.');
          return;
        }

        // Step 2: Let user select connection
        const connectionItems = connections.map(conn => ({
          label: conn.name,
          description: `${conn.host}:${conn.port}/${conn.database}`,
          connection: conn
        }));

        const selectedConnection = await vscode.window.showQuickPick(connectionItems, {
          placeHolder: 'Select a database connection',
          title: 'Generate Query - Select Database'
        });

        if (!selectedConnection) {
          return;
        }

        let selectedDatabase = selectedConnection.connection.database || 'postgres';
        try {
          const databases = await ConnectionUtils.listDatabases(selectedConnection.connection);
          if (databases.length > 1) {
            const dbPick = await vscode.window.showQuickPick(
              databases.map((db) => ({ label: db, database: db })),
              {
                placeHolder: 'Select database for this query',
                title: 'Generate Query — Select Database',
                ignoreFocusOut: true,
              }
            );
            if (!dbPick) {
              return;
            }
            selectedDatabase = dbPick.database;
          } else if (databases.length === 1) {
            selectedDatabase = databases[0];
          }
        } catch {
          // Fall back to connection default database.
        }

        chatViewProviderInstance.setConnectionContext?.(
          selectedConnection.connection.id,
          selectedDatabase
        );

        // Step 3: Fetch database objects (tables, views, functions)
        try {
          const dbObjects = await databaseTreeProvider.getDbObjectsForConnection(selectedConnection.connection);

          if (!dbObjects || dbObjects.length === 0) {
            vscode.window.showWarningMessage('No tables, views, or functions found in this database.');
            // Continue anyway, let user describe query without schema
            const input = await vscode.window.showInputBox({
              prompt: 'Describe the SQL query you want to generate',
              placeHolder: 'e.g., Show me top 10 users by order count'
            });

            if (input) {
              await vscode.commands.executeCommand('postgresExplorer.chatView.focus');
              await chatViewProviderInstance.handleGenerateQuery(
                input,
                undefined,
                selectedConnection.connection.id,
                selectedDatabase
              );
            }
            return;
          }

          // Step 4: Let user select relevant objects
          const objectItems = dbObjects.map(obj => ({
            label: `${obj.type === 'table' ? '📋' : obj.type === 'view' ? '👁️' : '⚙️'} ${obj.schema}.${obj.name}`,
            description: obj.type,
            picked: false,
            object: obj
          }));

          const selectedObjects = await vscode.window.showQuickPick(objectItems, {
            placeHolder: 'Select tables, views, or functions (multi-select)',
            title: 'Generate Query - Select Database Objects',
            canPickMany: true
          });

          if (!selectedObjects || selectedObjects.length === 0) {
            const proceed = await vscode.window.showWarningMessage(
              'No objects selected. Generate query without schema context?',
              'Yes', 'No'
            );

            if (proceed !== 'Yes') {
              return;
            }
          }

          // Step 5: Get query description
          const input = await vscode.window.showInputBox({
            prompt: 'Describe the SQL query you want to generate',
            placeHolder: 'e.g., Show me top 10 users by order count in the last month'
          });

          if (input) {
            // Focus the chat view
            await vscode.commands.executeCommand('postgresExplorer.chatView.focus');

            // Send to AI with schema context
            const schemaContext = selectedObjects ? selectedObjects.map(item => item.object) : undefined;
            await chatViewProviderInstance.handleGenerateQuery(
              input,
              schemaContext,
              selectedConnection.connection.id,
              selectedDatabase
            );
          }
        } catch (error: any) {
          vscode.window.showErrorMessage(`Failed to fetch database objects: ${error.message}`);
        }
      }
    },
    {
      command: 'postgres-explorer.optimizeQuery',
      callback: async () => {
        const chatViewProviderInstance = getChatViewProvider() as any;
        if (!chatViewProviderInstance) {
          vscode.window.showErrorMessage('AI Chat is not initialized');
          return;
        }

        let query = '';
        const activeNotebookEditor = vscode.window.activeNotebookEditor;
        if (activeNotebookEditor && activeNotebookEditor.selections.length > 0) {
          const cellIndex = activeNotebookEditor.selections[0].start;
          const cell = activeNotebookEditor.notebook.cellAt(cellIndex);
          query = cell.document.getText().trim();
        }

        if (!query) {
          query = (await vscode.window.showInputBox({
            prompt: 'Paste or type the SQL query you want to optimize',
            placeHolder: 'SELECT ...'
          }))?.trim() || '';
        }

        if (!query) {
          vscode.window.showWarningMessage('No query provided for optimization.');
          return;
        }

        await vscode.commands.executeCommand('postgresExplorer.chatView.focus');
        await chatViewProviderInstance.handleOptimizeQuery(query);
      }
    },
    {
      command: 'nexql.bot.openTab',
      callback: async () => {
        const chatViewProviderInstance = getChatViewProvider() as any;
        if (!chatViewProviderInstance) {
          vscode.window.showWarningMessage('NexQL Bot is not available');
          return;
        }

        await chatViewProviderInstance.openInEditor(vscode.ViewColumn.Beside);
      }
    },
    {
      command: 'postgres-explorer.openSqlAssistantTab',
      callback: async () => {
        const chatViewProviderInstance = getChatViewProvider() as any;
        if (!chatViewProviderInstance) {
          vscode.window.showWarningMessage('NexQL Bot is not available');
          return;
        }

        await chatViewProviderInstance.openInEditor(vscode.ViewColumn.Beside);
      }
    },
    {
      command: 'nexql.bot.revealObject',
      callback: async (connectionId?: string, databaseName?: string, schema?: string, objectName?: string, objectType?: string, partName?: string) => {
        // No silent fallback to an arbitrary connection — a caller with no resolved
        // connection context (e.g. chat hasn't connected yet) should surface that,
        // not jump to whichever connection happens to be first in the list.
        if (!connectionId) {
          vscode.window.showWarningMessage('No active database connection to reveal this object in — connect first.');
          return;
        }
        await databaseTreeProvider.revealItem(connectionId, databaseName, schema, objectName, objectType, partName);
      }
    },
    {
      command: 'postgres-explorer.addToFavorites',
      callback: async (item: DatabaseTreeItem) => {
        if (item) {
          await databaseTreeProvider.addToFavorites(item);
        }
      }
    },
    {
      command: 'postgres-explorer.removeFromFavorites',
      callback: async (item: DatabaseTreeItem) => {
        if (item) {
          await databaseTreeProvider.removeFromFavorites(item);
        }
      }
    },
    {
      command: 'postgres-explorer.manageConnections',
      callback: () => {
        SettingsHubPanelModule().SettingsHubPanel.show(context.extensionUri, context, { section: 'connections' });
      }
    },
    {
      command: 'postgres-explorer.aiSettings',
      callback: () => {
        SettingsHubPanelModule().SettingsHubPanel.show(context.extensionUri, context, { section: 'ai' });
      }
    },
    {
      command: 'postgres-explorer.settingsHub',
      callback: (options?: SettingsHubShowOptions) => {
        SettingsHubPanelModule().SettingsHubPanel.show(context.extensionUri, context, options ?? {}, sentinelThemeSwapService);
      }
    },
    {
      command: 'postgres-explorer.connect',
      callback: async (item: any) => await connectionModule().cmdConnectDatabase(item, context, databaseTreeProvider)
    },
    {
      command: TOGGLE_READ_ONLY_COMMAND,
      callback: async (arg?: unknown) => await cmdToggleReadOnlyMode(arg)
    },
    {
      command: 'postgres-explorer.assignConnectionColor',
      callback: async (item: DatabaseTreeItem) => await connectionModule().cmdAssignConnectionColor(item, context, databaseTreeProvider)
    },
    {
      command: 'postgres-explorer.setConnectionGroup',
      callback: async (item: DatabaseTreeItem) => await connectionModule().cmdSetConnectionGroup(item, context, databaseTreeProvider)
    },
    {
      command: 'postgres-explorer.pinConnection',
      callback: async (item: DatabaseTreeItem) => await connectionModule().cmdPinConnection(item, context, databaseTreeProvider)
    },
    {
      command: 'postgres-explorer.unpinConnection',
      callback: async (item: DatabaseTreeItem) => await connectionModule().cmdUnpinConnection(item, context, databaseTreeProvider)
    },
    {
      command: 'postgres-explorer.switchNotebookConnection',
      callback: async () => await notebookModule().cmdSwitchNotebookConnection()
    },
    {
      command: 'postgres-explorer.quickOpenNotebook',
      callback: async () => await notebookModule().cmdQuickOpenNotebook(context)
    },
    {
      command: 'postgres-explorer.disconnect',
      callback: async () => {
        databaseTreeProvider.refresh();
        vscode.window.showInformationMessage('Disconnected from PostgreSQL database');
      }
    },
    {
      command: 'postgres-explorer.queryTable',
      callback: async (item: any) => {
        if (!item || !item.schema) {
          return;
        }

        const query = `SELECT * FROM ${item.schema}.${item.label} LIMIT 100;`;
        const notebook = await vscode.workspace.openNotebookDocument('postgres-notebook', new vscode.NotebookData([
          new vscode.NotebookCellData(vscode.NotebookCellKind.Code, query, 'sql')
        ]));
        await vscode.window.showNotebookDocument(notebook);
      }
    },
    {
      command: 'postgres-explorer.newNotebook',
      callback: async (item: any) => await notebookModule().cmdNewNotebook(item, context)
    },
    {
      command: 'postgres-explorer.jumpToSection',
      callback: async () => await notebookModule().cmdJumpToSection()
    },
    {
      command: 'postgres-explorer.exportNotebook',
      callback: () => notebookExportModule().cmdExportNotebook()
    },
    {
      command: 'postgres-explorer.notebooks.refresh',
      callback: () => notebooksTreeProvider?.refresh()
    },
    {
      command: 'postgres-explorer.notebooks.open',
      callback: async (item: NotebookTreeItem) => {
        if (item?.uri) {
          const doc = await vscode.workspace.openNotebookDocument(item.uri);
          await vscode.window.showNotebookDocument(doc, { preserveFocus: false });
        }
      }
    },
    {
      command: 'postgres-explorer.notebooks.rename',
      callback: async (item: NotebookTreeItem) => {
        if (!item?.uri) { return; }
        const oldName = (item.label as string);
        const newName = await vscode.window.showInputBox({
          prompt: 'New notebook name',
          value: oldName,
          validateInput: v => v && /^[a-zA-Z0-9_-]+$/.test(v) ? null : 'Use only letters, numbers, hyphens, underscores'
        });
        if (!newName || newName === oldName) { return; }
        const newUri = vscode.Uri.joinPath(item.uri, '..', `${newName}.pgsql`);
        await vscode.workspace.fs.rename(item.uri, newUri, { overwrite: false });
        try {
          const raw = await vscode.workspace.fs.readFile(newUri);
          const parsed = JSON.parse(Buffer.from(raw).toString()) as Record<string, unknown>;
          const { readNotebookSyncId } = await import('../common/notebookSyncId');
          const { createSyncIndex, recordSyncActivity } = await import('../services/syncRegistry');
          const syncId = readNotebookSyncId(parsed);
          const index = syncId ? createSyncIndex(context) : undefined;
          if (syncId && index) {
            index.update(syncId, { kind: 'notebook', name: newName, filePath: newUri.fsPath });
            await index.flush();
            recordSyncActivity({
              kind: 'notebook',
              action: 'rename',
              itemId: syncId,
              name: newName,
              previousName: oldName,
            });
          }
        } catch {
          /* index update is best-effort */
        }
        const { triggerInstantSync } = await import('../services/syncRegistry');
        triggerInstantSync();
        notebooksTreeProvider?.refresh();
      }
    },
    {
      command: 'postgres-explorer.notebooks.delete',
      callback: async (item: NotebookTreeItem) => {
        if (!item?.uri) { return; }
        const notebookName = item.label as string;
        let syncId: string | undefined;
        try {
          const raw = await vscode.workspace.fs.readFile(item.uri);
          const parsed = JSON.parse(Buffer.from(raw).toString()) as Record<string, unknown>;
          const { readNotebookSyncId } = await import('../common/notebookSyncId');
          syncId = readNotebookSyncId(parsed);
        } catch {
          /* best-effort */
        }
        const { getCloudDeletePrompt } = await import('../services/syncRegistry');
        const cloudPrompt = getCloudDeletePrompt();
        const synced = !!(syncId && cloudPrompt?.isItemSyncedToCloud(context, syncId));
        const cloudChoice = syncId && cloudPrompt
          ? await cloudPrompt.resolveDeleteCloudChoice(context, syncId, notebookName)
          : 'keep-cloud';
        if (!cloudChoice) { return; }
        if (!synced) {
          const confirm = await vscode.window.showWarningMessage(
            `Delete "${notebookName}.pgsql"? This cannot be undone.`,
            { modal: true }, 'Delete'
          );
          if (confirm !== 'Delete') { return; }
        }
        await vscode.workspace.fs.delete(item.uri, { recursive: false });
        if (syncId && cloudPrompt) {
          await cloudPrompt.applyLocalDeleteCloudChoice(syncId, cloudChoice);
        }
        notebooksTreeProvider?.refresh();
      }
    },
    {
      command: 'postgres-explorer.notebooks.deleteFolder',
      callback: async (item: NotebookTreeItem) => {
        if (!item?.uri) { return; }
        const folderName = item.label as string;
        const confirm = await vscode.window.showWarningMessage(
          `Delete folder "${folderName}" and all notebooks inside it? This cannot be undone.`,
          { modal: true },
          'Delete Folder'
        );
        if (confirm !== 'Delete Folder') { return; }
        await vscode.workspace.fs.delete(item.uri, { recursive: true, useTrash: false });
        const { triggerInstantSync } = await import('../services/syncRegistry');
        triggerInstantSync();
        notebooksTreeProvider?.refresh();
      }
    },
    {
      command: 'postgres-explorer.notebooks.createFolder',
      callback: async (item?: NotebookTreeItem) => {
        await notebookFolderCommandsModule().cmdCreateNotebookFolder(context, item, notebooksTreeProvider, context.globalStorageUri);
      },
    },
    {
      command: 'postgres-explorer.notebooks.renameFolder',
      callback: async (item: NotebookTreeItem) => {
        await notebookFolderCommandsModule().cmdRenameNotebookFolder(context, item, notebooksTreeProvider);
      },
    },
    {
      command: 'postgres-explorer.notebooks.moveNotebook',
      callback: async (item: NotebookTreeItem) => {
        await notebookFolderCommandsModule().cmdMoveNotebook(context, item, notebooksTreeProvider, context.globalStorageUri);
      },
    },
    {
      command: 'postgres-explorer.refresh',
      callback: () => databaseTreeProvider.refresh()
    },
    // Add database commands
    {
      command: 'postgres-explorer.createInDatabase',
      callback: async (item: DatabaseTreeItem) => await databaseModule().cmdAddObjectInDatabase(item, context)
    },
    {
      command: 'postgres-explorer.createDatabase',
      callback: async (item: DatabaseTreeItem) => await databaseModule().cmdCreateDatabase(item, context)
    },
    {
      command: 'postgres-explorer.dropDatabase',
      callback: async (item: DatabaseTreeItem) => await databaseModule().cmdDeleteDatabase(item, context)
    },
    {
      command: 'postgres-explorer.scriptAlterDatabase',
      callback: async (item: DatabaseTreeItem) => await databaseModule().cmdScriptAlterDatabase(item, context)
    },
    {
      command: 'postgres-explorer.databaseOperations',
      callback: async (item: DatabaseTreeItem) => await databaseModule().cmdDatabaseOperations(item, context)
    },
    {
      command: 'postgres-explorer.openListenNotify',
      callback: async (item: DatabaseTreeItem) => await listenNotifyModule().cmdOpenListenNotify(item, context)
    },
    {
      command: 'postgres-explorer.openListenNotifyFromPalette',
      callback: () => listenNotifyModule().cmdOpenListenNotifyFromPalette(context)
    },
    {
      command: 'postgres-explorer.generateCreateScript',
      callback: async (item: DatabaseTreeItem) => await databaseModule().cmdGenerateCreateScript(item, context)
    },
    {
      command: 'postgres-explorer.disconnectDatabase',
      callback: async (item: DatabaseTreeItem) => await databaseModule().cmdDisconnectDatabase(item, context)
    },
    {
      command: 'postgres-explorer.maintenanceDatabase',
      callback: async (item: DatabaseTreeItem) => await databaseModule().cmdMaintenanceDatabase(item, context)
    },
    {
      command: 'postgres-explorer.databaseHealth',
      callback: async (item: DatabaseTreeItem) => await DatabaseHealthPanelModule().DatabaseHealthPanel.open(item, context)
    },
    {
      command: 'postgres-explorer.queryTool',
      callback: async (item: DatabaseTreeItem) => await databaseModule().cmdQueryTool(item, context)
    },
    {
      command: 'postgres-explorer.psqlTool',
      callback: async (item: DatabaseTreeItem) => await databaseModule().cmdPsqlTool(item, context)
    },
    {
      command: 'postgres-explorer.showConfiguration',
      callback: async (item: DatabaseTreeItem) => await databaseModule().cmdShowConfiguration(item, context)
    },
    // Add schema commands
    {
      command: 'postgres-explorer.createSchema',
      callback: async (item: DatabaseTreeItem) => await schemaModule().cmdCreateSchema(item, context)
    },
    {
      command: 'postgres-explorer.createInSchema',
      callback: async (item: DatabaseTreeItem) => await schemaModule().cmdCreateObjectInSchema(item, context)
    },
    {
      command: 'postgres-explorer.schemaOperations',
      callback: async (item: DatabaseTreeItem) => await schemaModule().cmdSchemaOperations(item, context)
    },
    {
      command: 'postgres-explorer.showSchemaProperties',
      callback: async (item: DatabaseTreeItem) => await schemaModule().cmdShowSchemaProperties(item, context)
    },
    // Add table commands
    {
      command: 'postgres-explorer.editTable',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdEditTable(item, context)
    },
    {
      command: 'postgres-explorer.viewTableData',
      callback: async (item: DatabaseTreeItem) => {
        await databaseTreeProvider.addToRecent(item);
        await tablesModule().cmdViewTableData(item, context);
      }
    },
    {
      command: 'postgres-explorer.dropTable',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdDropTable(item, context)
    },
    {
      command: 'postgres-explorer.tableOperations',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdTableOperations(item, context)
    },
    {
      command: 'postgres-explorer.truncateTable',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdTruncateTable(item, context)
    },
    {
      command: 'postgres-explorer.quickClone',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdQuickCloneTable(item, context)
    },
    {
      command: 'postgres-explorer.insertData',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdInsertTable(item, context)
    },
    {
      command: 'postgres-explorer.exportTable',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdExportTable(item, context)
    },
    {
      command: 'postgres-explorer.updateData',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdUpdateTable(item, context)
    },
    {
      command: 'postgres-explorer.showTableProperties',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdShowTableProperties(item, context)
    },
    // Add script commands
    {
      command: 'postgres-explorer.scriptSelect',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdScriptSelect(item, context)
    },
    {
      command: 'postgres-explorer.scriptInsert',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdScriptInsert(item, context)
    },
    {
      command: 'postgres-explorer.scriptUpdate',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdScriptUpdate(item, context)
    },
    {
      command: 'postgres-explorer.scriptDelete',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdScriptDelete(item, context)
    },
    {
      command: 'postgres-explorer.scriptCreate',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdScriptCreate(item, context)
    },
    // Add maintenance commands
    {
      command: 'postgres-explorer.maintenanceVacuum',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdMaintenanceVacuum(item, context)
    },
    {
      command: 'postgres-explorer.maintenanceAnalyze',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdMaintenanceAnalyze(item, context)
    },
    {
      command: 'postgres-explorer.maintenanceReindex',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdMaintenanceReindex(item, context)
    },

    // Add view commands
    {
      command: 'postgres-explorer.refreshView',
      callback: async (item: DatabaseTreeItem) => await viewsModule().cmdRefreshView(item, context, databaseTreeProvider)
    },
    {
      command: 'postgres-explorer.editViewDefinition',
      callback: async (item: DatabaseTreeItem) => await viewsModule().cmdEditView(item, context)
    },
    {
      command: 'postgres-explorer.viewViewData',
      callback: async (item: DatabaseTreeItem) => {
        await databaseTreeProvider.addToRecent(item);
        await viewsModule().cmdViewData(item, context);
      }
    },
    {
      command: 'postgres-explorer.dropView',
      callback: async (item: DatabaseTreeItem) => await viewsModule().cmdDropView(item, context)
    },
    {
      command: 'postgres-explorer.viewOperations',
      callback: async (item: DatabaseTreeItem) => await viewsModule().cmdViewOperations(item, context)
    },
    {
      command: 'postgres-explorer.showViewProperties',
      callback: async (item: DatabaseTreeItem) => await viewsModule().cmdShowViewProperties(item, context)
    },
    {
      command: 'postgres-explorer.viewScriptSelect',
      callback: async (item: DatabaseTreeItem) => await viewsModule().cmdScriptSelect(item, context)
    },
    {
      command: 'postgres-explorer.viewScriptCreate',
      callback: async (item: DatabaseTreeItem) => await viewsModule().cmdScriptCreate(item, context)
    },
    // Add function commands
    {
      command: 'postgres-explorer.refreshFunction',
      callback: async (item: DatabaseTreeItem) => await functionsModule().cmdRefreshFunction(item, context, databaseTreeProvider)
    },
    {
      command: 'postgres-explorer.showFunctionProperties',
      callback: async (item: DatabaseTreeItem) => {
        await databaseTreeProvider.addToRecent(item);
        await functionsModule().cmdShowFunctionProperties(item, context);
      }
    },
    {
      command: 'postgres-explorer.functionOperations',
      callback: async (item: DatabaseTreeItem) => await functionsModule().cmdFunctionOperations(item, context)
    },
    {
      command: 'postgres-explorer.createReplaceFunction',
      callback: async (item: DatabaseTreeItem) => await functionsModule().cmdEditFunction(item, context)
    },
    {
      command: 'postgres-explorer.callFunction',
      callback: async (item: DatabaseTreeItem) => await functionsModule().cmdCallFunction(item, context)
    },
    {
      command: 'postgres-explorer.dropFunction',
      callback: async (item: DatabaseTreeItem) => await functionsModule().cmdDropFunction(item, context)
    },
    // Add procedure commands
    {
      command: 'postgres-explorer.refreshProcedure',
      callback: async (item: DatabaseTreeItem) => await proceduresModule().cmdRefreshProcedure(item, context, databaseTreeProvider)
    },
    {
      command: 'postgres-explorer.showProcedureProperties',
      callback: async (item: DatabaseTreeItem) => {
        await databaseTreeProvider.addToRecent(item);
        await proceduresModule().cmdShowProcedureProperties(item, context);
      }
    },
    {
      command: 'postgres-explorer.procedureOperations',
      callback: async (item: DatabaseTreeItem) => await proceduresModule().cmdProcedureOperations(item, context)
    },
    {
      command: 'postgres-explorer.createReplaceProcedure',
      callback: async (item: DatabaseTreeItem) => await proceduresModule().cmdEditProcedure(item, context)
    },
    {
      command: 'postgres-explorer.callProcedure',
      callback: async (item: DatabaseTreeItem) => await proceduresModule().cmdCallProcedure(item, context)
    },
    {
      command: 'postgres-explorer.dropProcedure',
      callback: async (item: DatabaseTreeItem) => await proceduresModule().cmdDropProcedure(item, context)
    },
    {
      command: 'postgres-explorer.createProcedure',
      callback: async (item: DatabaseTreeItem) => await proceduresModule().cmdCreateProcedure(item, context)
    },
    // Add materialized view commands
    {
      command: 'postgres-explorer.refreshMaterializedView',
      callback: async (item: DatabaseTreeItem) => await materializedViewsModule().cmdRefreshMatView(item, context)
    },
    {
      command: 'postgres-explorer.editMatView',
      callback: async (item: DatabaseTreeItem) => await materializedViewsModule().cmdEditMatView(item, context)
    },
    {
      command: 'postgres-explorer.editMaterializedView',
      callback: async (item: DatabaseTreeItem) => await materializedViewsModule().cmdEditMatView(item, context)
    },
    {
      command: 'postgres-explorer.viewMaterializedViewData',
      callback: async (item: DatabaseTreeItem) => await materializedViewsModule().cmdViewMatViewData(item, context)
    },
    {
      command: 'postgres-explorer.showMaterializedViewProperties',
      callback: async (item: DatabaseTreeItem) => await materializedViewsModule().cmdViewMatViewProperties(item, context)
    },
    {
      command: 'postgres-explorer.dropMatView',
      callback: async (item: DatabaseTreeItem) => await materializedViewsModule().cmdDropMatView(item, context)
    },
    {
      command: 'postgres-explorer.materializedViewOperations',
      callback: async (item: DatabaseTreeItem) => await materializedViewsModule().cmdMatViewOperations(item, context)
    },
    // Add type commands
    {
      command: 'postgres-explorer.refreshType',
      callback: async (item: DatabaseTreeItem) => await typesModule().cmdRefreshType(item, context, databaseTreeProvider)
    },
    {
      command: 'postgres-explorer.typeOperations',
      callback: async (item: DatabaseTreeItem) => await typesModule().cmdAllOperationsTypes(item, context)
    },
    {
      command: 'postgres-explorer.editType',
      callback: async (item: DatabaseTreeItem) => await typesModule().cmdEditTypes(item, context)
    },
    {
      command: 'postgres-explorer.showTypeProperties',
      callback: async (item: DatabaseTreeItem) => await typesModule().cmdShowTypeProperties(item, context)
    },
    {
      command: 'postgres-explorer.dropType',
      callback: async (item: DatabaseTreeItem) => await typesModule().cmdDropType(item, context)
    },
    // Add foreign table commands
    {
      command: 'postgres-explorer.refreshForeignTable',
      callback: async (item: DatabaseTreeItem) => await foreignTablesModule().cmdRefreshForeignTable(item, context, databaseTreeProvider)
    },
    {
      command: 'postgres-explorer.foreignTableOperations',
      callback: async (item: DatabaseTreeItem) => await foreignTablesModule().cmdForeignTableOperations(item, context)
    },
    {
      command: 'postgres-explorer.editForeignTable',
      callback: async (item: DatabaseTreeItem) => await foreignTablesModule().cmdEditForeignTable(item, context)
    },
    {
      command: 'postgres-explorer.showForeignTableProperties',
      callback: async (item: DatabaseTreeItem) => await foreignTablesModule().cmdShowForeignTableProperties(item, context)
    },
    {
      command: 'postgres-explorer.viewForeignTableData',
      callback: async (item: DatabaseTreeItem) => await foreignTablesModule().cmdViewForeignTableData(item, context)
    },
    {
      command: 'postgres-explorer.dropForeignTable',
      callback: async (item: DatabaseTreeItem) => await foreignTablesModule().cmdDropForeignTable(item, context)
    },
    // Add role/user commands
    {
      command: 'postgres-explorer.refreshRole',
      callback: async (item: DatabaseTreeItem) => await usersRolesModule().cmdRefreshRole(item, context, databaseTreeProvider)
    },
    {
      command: 'postgres-explorer.createUser',
      callback: async (item: DatabaseTreeItem) => await usersRolesModule().cmdAddUser(item, context)
    },
    {
      command: 'postgres-explorer.createRole',
      callback: async (item: DatabaseTreeItem) => await usersRolesModule().cmdAddRole(item, context)
    },
    {
      command: 'postgres-explorer.editRole',
      callback: async (item: DatabaseTreeItem) => await usersRolesModule().cmdEditRole(item, context)
    },
    {
      command: 'postgres-explorer.grantRevoke',
      callback: async (item: DatabaseTreeItem) => await usersRolesModule().cmdGrantRevokeRole(item, context)
    },
    {
      command: 'postgres-explorer.dropRole',
      callback: async (item: DatabaseTreeItem) => await usersRolesModule().cmdDropRole(item, context)
    },
    {
      command: 'postgres-explorer.roleOperations',
      callback: async (item: DatabaseTreeItem) => await usersRolesModule().cmdRoleOperations(item, context)
    },
    {
      command: 'postgres-explorer.showRoleProperties',
      callback: async (item: DatabaseTreeItem) => await usersRolesModule().cmdShowRoleProperties(item, context)
    },
    // Add extension commands
    {
      command: 'postgres-explorer.refreshExtension',
      callback: async (item: DatabaseTreeItem) => await extensionsModule().cmdRefreshExtension(item, context, databaseTreeProvider)
    },
    {
      command: 'postgres-explorer.enableExtension',
      callback: async (item: DatabaseTreeItem) => await extensionsModule().cmdEnableExtension(item, context)
    },
    {
      command: 'postgres-explorer.extensionOperations',
      callback: async (item: DatabaseTreeItem) => await extensionsModule().cmdExtensionOperations(item, context)
    },
    {
      command: 'postgres-explorer.dropExtension',
      callback: async (item: DatabaseTreeItem) => await extensionsModule().cmdDropExtension(item, context)
    },
    // Add connection commands
    {
      command: 'postgres-explorer.disconnectConnection',
      callback: async (item: DatabaseTreeItem) => await connectionModule().cmdDisconnectConnection(item, context, databaseTreeProvider)
    },
    {
      command: 'postgres-explorer.reconnectConnection',
      callback: async (item: DatabaseTreeItem) => await connectionModule().cmdReconnectConnection(item, context, databaseTreeProvider)
    },
    {
      command: 'postgres-explorer.deleteConnection',
      callback: async (item: DatabaseTreeItem) => await connectionModule().cmdDisconnectDatabase(item, context, databaseTreeProvider)
    },

    {
      command: 'postgres-explorer.createTable',
      callback: async (item: DatabaseTreeItem) => await tablesModule().cmdCreateTable(item, context)
    },
    {
      command: 'postgres-explorer.createView',
      callback: async (item: DatabaseTreeItem) => await viewsModule().cmdCreateView(item, context)
    },
    {
      command: 'postgres-explorer.createFunction',
      callback: async (item: DatabaseTreeItem) => await functionsModule().cmdCreateFunction(item, context)
    },
    {
      command: 'postgres-explorer.createMaterializedView',
      callback: async (item: DatabaseTreeItem) => await materializedViewsModule().cmdCreateMaterializedView(item, context)
    },
    {
      command: 'postgres-explorer.createType',
      callback: async (item: DatabaseTreeItem) => await typesModule().cmdCreateType(item, context)
    },
    {
      command: 'postgres-explorer.createForeignTable',
      callback: async (item: DatabaseTreeItem) => await foreignTablesModule().cmdCreateForeignTable(item, context)
    },
    // Foreign Data Wrapper commands
    {
      command: 'postgres-explorer.foreignDataWrapperOperations',
      callback: async (item: DatabaseTreeItem) => await foreignDataWrappersModule().cmdForeignDataWrapperOperations(item, context)
    },
    {
      command: 'postgres-explorer.showForeignDataWrapperProperties',
      callback: async (item: DatabaseTreeItem) => await foreignDataWrappersModule().cmdShowForeignDataWrapperProperties(item, context)
    },
    {
      command: 'postgres-explorer.refreshForeignDataWrapper',
      callback: async (item: DatabaseTreeItem) => await foreignDataWrappersModule().cmdRefreshForeignDataWrapper(item, context, databaseTreeProvider)
    },
    // Foreign Server commands
    {
      command: 'postgres-explorer.createForeignServer',
      callback: async (item: DatabaseTreeItem) => await foreignDataWrappersModule().cmdCreateForeignServer(item, context)
    },
    {
      command: 'postgres-explorer.foreignServerOperations',
      callback: async (item: DatabaseTreeItem) => await foreignDataWrappersModule().cmdForeignServerOperations(item, context)
    },
    {
      command: 'postgres-explorer.showForeignServerProperties',
      callback: async (item: DatabaseTreeItem) => await foreignDataWrappersModule().cmdShowForeignServerProperties(item, context)
    },
    {
      command: 'postgres-explorer.dropForeignServer',
      callback: async (item: DatabaseTreeItem) => await foreignDataWrappersModule().cmdDropForeignServer(item, context)
    },
    {
      command: 'postgres-explorer.refreshForeignServer',
      callback: async (item: DatabaseTreeItem) => await foreignDataWrappersModule().cmdRefreshForeignServer(item, context, databaseTreeProvider)
    },
    // User Mapping commands
    {
      command: 'postgres-explorer.createUserMapping',
      callback: async (item: DatabaseTreeItem) => await foreignDataWrappersModule().cmdCreateUserMapping(item, context)
    },
    {
      command: 'postgres-explorer.userMappingOperations',
      callback: async (item: DatabaseTreeItem) => await foreignDataWrappersModule().cmdUserMappingOperations(item, context)
    },
    {
      command: 'postgres-explorer.showUserMappingProperties',
      callback: async (item: DatabaseTreeItem) => await foreignDataWrappersModule().cmdShowUserMappingProperties(item, context)
    },
    {
      command: 'postgres-explorer.dropUserMapping',
      callback: async (item: DatabaseTreeItem) => await foreignDataWrappersModule().cmdDropUserMapping(item, context)
    },
    {
      command: 'postgres-explorer.refreshUserMapping',
      callback: async (item: DatabaseTreeItem) => await foreignDataWrappersModule().cmdRefreshUserMapping(item, context, databaseTreeProvider)
    },

    // AI/chat command registrations have been moved to the pro index seam.

    // Column commands
    {
      command: 'postgres-explorer.showColumnProperties',
      callback: async (item: DatabaseTreeItem) => await columnsModule().showColumnProperties(item)
    },
    {
      command: 'postgres-explorer.copyColumnName',
      callback: async (item: DatabaseTreeItem) => await columnsModule().copyColumnName(item)
    },
    {
      command: 'postgres-explorer.copyColumnNameQuoted',
      callback: async (item: DatabaseTreeItem) => await columnsModule().copyColumnNameQuoted(item)
    },
    {
      command: 'postgres-explorer.generateSelectStatement',
      callback: async (item: DatabaseTreeItem) => await columnsModule().generateSelectStatement(item)
    },
    {
      command: 'postgresExplorer.openColumnNotebook',
      callback: async (item: DatabaseTreeItem) => await columnsModule().showColumnProperties(item)
    },
    {
      command: 'postgres-explorer.generateWhereClause',
      callback: async (item: DatabaseTreeItem) => await columnsModule().generateWhereClause(item)
    },
    {
      command: 'postgres-explorer.generateAlterColumnScript',
      callback: async (item: DatabaseTreeItem) => await columnsModule().generateAlterColumnScript(item)
    },
    {
      command: 'postgres-explorer.generateDropColumnScript',
      callback: async (item: DatabaseTreeItem) => await columnsModule().generateDropColumnScript(item)
    },
    {
      command: 'postgres-explorer.generateRenameColumnScript',
      callback: async (item: DatabaseTreeItem) => await columnsModule().generateRenameColumnScript(item)
    },
    {
      command: 'postgres-explorer.addColumnComment',
      callback: async (item: DatabaseTreeItem) => await columnsModule().addColumnComment(item)
    },
    {
      command: 'postgres-explorer.generateIndexOnColumn',
      callback: async (item: DatabaseTreeItem) => await columnsModule().generateIndexOnColumn(item)
    },
    {
      command: 'postgres-explorer.viewColumnStatistics',
      callback: async (item: DatabaseTreeItem) => await columnsModule().viewColumnStatistics(item)
    },

    // Constraint commands
    {
      command: 'postgres-explorer.showConstraintProperties',
      callback: async (item: DatabaseTreeItem) => await constraintsModule().showConstraintProperties(item)
    },
    {
      command: 'postgres-explorer.copyConstraintName',
      callback: async (item: DatabaseTreeItem) => await constraintsModule().copyConstraintName(item)
    },
    {
      command: 'postgres-explorer.generateDropConstraintScript',
      callback: async (item: DatabaseTreeItem) => await constraintsModule().generateDropConstraintScript(item)
    },
    {
      command: 'postgres-explorer.generateAlterConstraintScript',
      callback: async (item: DatabaseTreeItem) => await constraintsModule().generateAlterConstraintScript(item)
    },
    {
      command: 'postgres-explorer.validateConstraint',
      callback: async (item: DatabaseTreeItem) => await constraintsModule().validateConstraint(item)
    },
    {
      command: 'postgres-explorer.generateAddConstraintScript',
      callback: async (item: DatabaseTreeItem) => await constraintsModule().generateAddConstraintScript(item)
    },
    {
      command: 'postgres-explorer.viewConstraintDependencies',
      callback: async (item: DatabaseTreeItem) => await constraintsModule().viewConstraintDependencies(item)
    },
    {
      command: 'postgres-explorer.constraintOperations',
      callback: async (item: DatabaseTreeItem) => await constraintsModule().cmdConstraintOperations(item, context)
    },

    // Index commands
    {
      command: 'postgres-explorer.showIndexProperties',
      callback: async (item: DatabaseTreeItem) => await indexesModule().showIndexProperties(item)
    },
    {
      command: 'postgres-explorer.copyIndexName',
      callback: async (item: DatabaseTreeItem) => await indexesModule().copyIndexName(item)
    },
    {
      command: 'postgres-explorer.generateDropIndexScript',
      callback: async (item: DatabaseTreeItem) => await indexesModule().generateDropIndexScript(item)
    },
    {
      command: 'postgres-explorer.generateReindexScript',
      callback: async (item: DatabaseTreeItem) => await indexesModule().generateReindexScript(item)
    },
    {
      command: 'postgres-explorer.generateScriptCreate',
      callback: async (item: DatabaseTreeItem) => await indexesModule().generateScriptCreate(item)
    },
    {
      command: 'postgres-explorer.analyzeIndexUsage',
      callback: async (item: DatabaseTreeItem) => await indexesModule().analyzeIndexUsage(item)
    },
    {
      command: 'postgres-explorer.generateAlterIndexScript',
      callback: async (item: DatabaseTreeItem) => await indexesModule().generateAlterIndexScript(item)
    },
    {
      command: 'postgres-explorer.addIndexComment',
      callback: async (item: DatabaseTreeItem) => await indexesModule().addIndexComment(item)
    },
    {
      command: 'postgres-explorer.indexOperations',
      callback: async (item: DatabaseTreeItem) => await indexesModule().cmdIndexOperations(item, context)
    },
    {
      command: 'postgres-explorer.addColumn',
      callback: async (item: DatabaseTreeItem) => await columnsModule().cmdAddColumn(item)
    },
    {
      command: 'postgres-explorer.addConstraint',
      callback: async (item: DatabaseTreeItem) => await constraintsModule().cmdAddConstraint(item)
    },
    {
      command: 'postgres-explorer.addIndex',
      callback: async (item: DatabaseTreeItem) => await indexesModule().cmdAddIndex(item)
    },

    // Breadcrumb navigation commands
    {
      command: 'postgres-explorer.switchConnection',
      callback: async () => await notebookModule().cmdSwitchNotebookConnection()
    },
    {
      command: 'postgres-explorer.showConnectionSafety',
      callback: () => connectionModule().showConnectionSafety()
    },
    {
      command: 'postgres-explorer.revealInExplorer',
      callback: () => connectionModule().revealInExplorer(databaseTreeProvider)
    },
    {
      command: 'postgres-explorer.navigateBreadcrumb',
      callback: async (args: { type: string; connectionId?: string; database?: string; schema?: string; object?: string }) => {
        // Reveal the item in the database tree based on breadcrumb segment
        if (args?.type === 'connection' && args.connectionId) {
          // Focus database explorer and reveal connection
          await vscode.commands.executeCommand('postgresExplorer.focus');
        }
        // Future: could expand tree to specific schema/table
      }
    },
    {
      command: 'postgres-explorer.copyBreadcrumbPath',
      callback: async (args: { connectionName?: string; database?: string; schema?: string; object?: string }) => {
        const parts = [
          args?.connectionName,
          args?.database,
          args?.schema,
          args?.object
        ].filter(Boolean);

        if (parts.length > 0) {
          const path = parts.join(' ▸ ');
          await vscode.env.clipboard.writeText(path);
          vscode.window.showInformationMessage('Breadcrumb path copied to clipboard');
        }
      }
    },
    {
      command: 'postgres-explorer.switchDatabase',
      callback: async () => {
        const editor = ConnectionUtils.getActivePostgresNotebook();
        if (!editor) {
          vscode.window.showWarningMessage('No active PostgreSQL notebook.');
          return;
        }

        const metadata = editor.notebook.metadata as any;
        if (!metadata?.connectionId) {
          vscode.window.showWarningMessage('No connection configured for this notebook.');
          return;
        }

        const connection = ConnectionUtils.findConnection(metadata.connectionId);
        if (!connection) {
          vscode.window.showErrorMessage('Connection not found.');
          return;
        }

        const selectedDb = await ConnectionUtils.showDatabasePicker(connection, metadata.databaseName);

        if (selectedDb && selectedDb !== metadata.databaseName) {
          await ConnectionUtils.updateNotebookMetadata(editor.notebook, { databaseName: selectedDb });
          await WorkspaceStateService.getInstance().recordDatabaseSwitch(metadata.connectionId, selectedDb);
          vscode.window.showInformationMessage(`Switched to database: ${selectedDb}`);
        }
      }
    },
    {
      command: 'postgres-explorer.switchWorkspaceDefaultConnection',
      callback: () => workspaceConnectionModule().switchWorkspaceDefaultConnection()
    },
    // Phase 7: Connection Profiles
    {
      command: 'postgres-explorer.switchConnectionProfile',
      callback: () => phase7Module().switchConnectionProfile()
    },
    {
      command: 'postgres-explorer.createConnectionProfile',
      callback: () => phase7Module().createConnectionProfile()
    },
    {
      command: 'postgres-explorer.deleteConnectionProfile',
      callback: () => phase7Module().deleteConnectionProfile()
    },
    // Phase 7: Saved Queries
    {
      command: 'postgres-explorer.saveQueryToLibrary',
      callback: () => phase7Module().saveQueryToLibrary()
    },
    {
      command: 'postgres-explorer.loadSavedQuery',
      callback: () => phase7Module().loadSavedQuery()
    },
    {
      command: 'postgres-explorer.exportSavedQueries',
      callback: () => phase7Module().exportSavedQueries()
    },
    {
      command: 'postgres-explorer.importSavedQueries',
      callback: () => phase7Module().importSavedQueries()
    },
    {
      command: 'postgres-explorer.searchSavedQueries',
      callback: () => phase7Module().searchSavedQueries()
    },
    {
      command: 'postgres-explorer.queryHistory',
      callback: () => queryHistoryModule().showQueryHistory()
    },
    {
      command: 'postgres-explorer.runToHere',
      callback: () => notebookCommandsModule().runToHere()
    },
    {
      command: 'postgres-explorer.showQueryRecommendations',
      callback: () => phase7Module().showQueryRecommendations()
    },
    {
      command: 'postgres-explorer.saveQueryToLibraryUI',
      callback: () => phase7Module().saveQueryToLibraryUI()
    },
    {
      command: 'postgres-explorer.viewSavedQuery',
      callback: (query: any) => phase7Module().viewSavedQuery(query)
    },
    {
      command: 'postgres-explorer.copySavedQuery',
      callback: (query: any) => phase7Module().copySavedQuery(query)
    },
    {
      command: 'postgres-explorer.editSavedQuery',
      callback: (query: any) => phase7Module().editSavedQuery(query)
    },
    {
      command: 'postgres-explorer.openSavedQueryInNotebook',
      callback: (query: any) => phase7Module().openSavedQueryInNotebook(query)
    },
    {
      command: 'postgres-explorer.deleteSavedQuery',
      callback: (query: any) => phase7Module().deleteSavedQuery(query)
    },
    {
      command: 'postgres-explorer.loadSavedQueryUI',
      callback: () => phase7Module().loadSavedQueryUI()
    },

    // Visual Schema Design commands have been moved to the pro index seam.
    // D3: Profile export/import
    {
      command: 'postgres-explorer.exportConnectionProfiles',
      callback: () => phase7Module().exportConnectionProfiles()
    },
    {
      command: 'postgres-explorer.importConnectionProfiles',
      callback: () => phase7Module().importConnectionProfiles()
    },
    {
      command: 'postgres-explorer.viewMaintenanceVacuum',
      callback: async () => {
        vscode.window.showInformationMessage('VACUUM is not applicable to regular views. Use this on tables or materialized views.');
      }
    },
    {
      command: 'postgres-explorer.viewMaintenanceAnalyze',
      callback: async () => {
        vscode.window.showInformationMessage('ANALYZE is not applicable to regular views. Use this on tables or materialized views.');
      }
    },

    // Phase 2: Triggers
    { command: 'postgres-explorer.listTriggers', callback: async (item: DatabaseTreeItem) => await triggersModule().cmdListTriggers(item, context) },
    { command: 'postgres-explorer.createTrigger', callback: async (item: DatabaseTreeItem) => await triggersModule().cmdCreateTrigger(item, context) },
    { command: 'postgres-explorer.dropTrigger', callback: async (item: DatabaseTreeItem) => await triggersModule().cmdDropTrigger(item, context) },
    { command: 'postgres-explorer.enableTrigger', callback: async (item: DatabaseTreeItem) => await triggersModule().cmdEnableTrigger(item, context) },
    { command: 'postgres-explorer.disableTrigger', callback: async (item: DatabaseTreeItem) => await triggersModule().cmdDisableTrigger(item, context) },
    { command: 'postgres-explorer.showTriggerProperties', callback: async (item: DatabaseTreeItem) => await triggersModule().cmdShowTriggerProperties(item, context) },
    { command: 'postgres-explorer.triggerOperations', callback: async (item: DatabaseTreeItem) => await triggersModule().cmdTriggerOperations(item, context) },

    // Phase 2: Sequences
    { command: 'postgres-explorer.listSequences', callback: async (item: DatabaseTreeItem) => await sequencesModule().cmdListSequences(item, context) },
    { command: 'postgres-explorer.createSequence', callback: async (item: DatabaseTreeItem) => await sequencesModule().cmdCreateSequence(item, context) },
    { command: 'postgres-explorer.dropSequence', callback: async (item: DatabaseTreeItem) => await sequencesModule().cmdDropSequence(item, context) },
    { command: 'postgres-explorer.sequenceNextValue', callback: async (item: DatabaseTreeItem) => await sequencesModule().cmdSequenceNextValue(item, context) },
    { command: 'postgres-explorer.showSequenceProperties', callback: async (item: DatabaseTreeItem) => await sequencesModule().cmdShowSequenceProperties(item, context) },
    { command: 'postgres-explorer.sequenceOperations', callback: async (item: DatabaseTreeItem) => await sequencesModule().cmdSequenceOperations(item, context) },

    // Phase 2: Partitions
    { command: 'postgres-explorer.listPartitions', callback: async (item: DatabaseTreeItem) => await partitionsModule().cmdListPartitions(item, context) },
    { command: 'postgres-explorer.detachPartition', callback: async (item: DatabaseTreeItem) => await partitionsModule().cmdDetachPartition(item, context) },
    { command: 'postgres-explorer.showPartitionProperties', callback: async (item: DatabaseTreeItem) => await partitionsModule().cmdShowPartitionProperties(item, context) },
    { command: 'postgres-explorer.createPartition', callback: async (item: DatabaseTreeItem) => await partitionsModule().cmdCreatePartition(item, context) },

    // Phase 2: Domains
    { command: 'postgres-explorer.listDomains', callback: async (item: DatabaseTreeItem) => await domainsModule().cmdListDomains(item, context) },
    { command: 'postgres-explorer.createDomain', callback: async (item: DatabaseTreeItem) => await domainsModule().cmdCreateDomain(item, context) },
    { command: 'postgres-explorer.dropDomain', callback: async (item: DatabaseTreeItem) => await domainsModule().cmdDropDomain(item, context) },
    { command: 'postgres-explorer.showDomainProperties', callback: async (item: DatabaseTreeItem) => await domainsModule().cmdShowDomainProperties(item, context) },

    // Phase 2: Aggregates
    { command: 'postgres-explorer.listAggregates', callback: async (item: DatabaseTreeItem) => await aggregatesModule().cmdListAggregates(item, context) },
    { command: 'postgres-explorer.createAggregate', callback: async (item: DatabaseTreeItem) => await aggregatesModule().cmdCreateAggregate(item, context) },
    { command: 'postgres-explorer.dropAggregate', callback: async (item: DatabaseTreeItem) => await aggregatesModule().cmdDropAggregate(item, context) },
    { command: 'postgres-explorer.showAggregateProperties', callback: async (item: DatabaseTreeItem) => await aggregatesModule().cmdShowAggregateProperties(item, context) },

    // Phase 2: Event Triggers
    { command: 'postgres-explorer.listEventTriggers', callback: async (item: DatabaseTreeItem) => await eventTriggersModule().cmdListEventTriggers(item, context) },
    { command: 'postgres-explorer.createEventTrigger', callback: async (item: DatabaseTreeItem) => await eventTriggersModule().cmdCreateEventTrigger(item, context) },
    { command: 'postgres-explorer.dropEventTrigger', callback: async (item: DatabaseTreeItem) => await eventTriggersModule().cmdDropEventTrigger(item, context) },
    { command: 'postgres-explorer.enableEventTrigger', callback: async (item: DatabaseTreeItem) => await eventTriggersModule().cmdEnableEventTrigger(item, context) },
    { command: 'postgres-explorer.disableEventTrigger', callback: async (item: DatabaseTreeItem) => await eventTriggersModule().cmdDisableEventTrigger(item, context) },
    { command: 'postgres-explorer.showEventTriggerProperties', callback: async (item: DatabaseTreeItem) => await eventTriggersModule().cmdShowEventTriggerProperties(item, context) },
    { command: 'postgres-explorer.eventTriggerOperations', callback: async (item: DatabaseTreeItem) => await eventTriggersModule().cmdEventTriggerOperations(item, context) },
    { command: 'postgres-explorer.listCronJobs', callback: async (item: DatabaseTreeItem) => await pgCronModule().cmdListCronJobs(item, context) },
    { command: 'postgres-explorer.installPgCron', callback: async (item: DatabaseTreeItem) => await pgCronModule().cmdInstallPgCron(item, context) },
    { command: 'postgres-explorer.scheduleCronJob', callback: async (item: DatabaseTreeItem) => await pgCronModule().cmdScheduleCronJob(item, context) },
    { command: 'postgres-explorer.showCronJobProperties', callback: async (item: DatabaseTreeItem) => await pgCronModule().cmdShowCronJobProperties(item, context) },
    { command: 'postgres-explorer.unscheduleCronJob', callback: async (item: DatabaseTreeItem) => await pgCronModule().cmdUnscheduleCronJob(item, context) },

    // Phase 2: Rules
    { command: 'postgres-explorer.listRules', callback: async (item: DatabaseTreeItem) => await rulesModule().cmdListRules(item, context) },
    { command: 'postgres-explorer.dropRule', callback: async (item: DatabaseTreeItem) => await rulesModule().cmdDropRule(item, context) },
    { command: 'postgres-explorer.showRuleProperties', callback: async (item: DatabaseTreeItem) => await rulesModule().cmdShowRuleProperties(item, context) },
    { command: 'postgres-explorer.ruleOperations', callback: async (item: DatabaseTreeItem) => await rulesModule().cmdRuleOperations(item, context) },

    // Phase 2: Tablespaces
    { command: 'postgres-explorer.listTablespaces', callback: async (item: DatabaseTreeItem) => await tablespacesModule().cmdListTablespaces(item, context) },
    { command: 'postgres-explorer.showTablespaceProperties', callback: async (item: DatabaseTreeItem) => await tablespacesModule().cmdShowTablespaceProperties(item, context) },
    { command: 'postgres-explorer.tablespaceOperations', callback: async (item: DatabaseTreeItem) => await tablespacesModule().cmdTablespaceOperations(item, context) },

    // Phase 2: Publications & Subscriptions
    { command: 'postgres-explorer.listPublications', callback: async (item: DatabaseTreeItem) => await publicationsModule().cmdListPublications(item, context) },
    { command: 'postgres-explorer.createPublication', callback: async (item: DatabaseTreeItem) => await publicationsModule().cmdCreatePublication(item, context) },
    { command: 'postgres-explorer.dropPublication', callback: async (item: DatabaseTreeItem) => await publicationsModule().cmdDropPublication(item, context) },
    { command: 'postgres-explorer.showPublicationProperties', callback: async (item: DatabaseTreeItem) => await publicationsModule().cmdShowPublicationProperties(item, context) },
    { command: 'postgres-explorer.publicationOperations', callback: async (item: DatabaseTreeItem) => await publicationsModule().cmdPublicationOperations(item, context) },
    { command: 'postgres-explorer.listSubscriptions', callback: async (item: DatabaseTreeItem) => await publicationsModule().cmdListSubscriptions(item, context) },
    { command: 'postgres-explorer.dropSubscription', callback: async (item: DatabaseTreeItem) => await publicationsModule().cmdDropSubscription(item, context) },
    { command: 'postgres-explorer.dropPolicy', callback: async (item: DatabaseTreeItem) => await vscode.commands.executeCommand('postgres-explorer.pro.dropPolicy', item, context) },
    { command: 'postgres-explorer.createPolicy', callback: async (item: DatabaseTreeItem) => await vscode.commands.executeCommand('postgres-explorer.pro.createPolicy', item, context) },
    { command: 'postgres-explorer.showSubscriptionProperties', callback: async (item: DatabaseTreeItem) => await publicationsModule().cmdShowSubscriptionProperties(item, context) },

    {
      command: 'postgres-explorer.ssh.forgetHostKey',
      callback: async (host?: string, port?: number) => await sshHostKeysModule().cmdForgetSshHostKey(host, port)
    },

    // Phase 2: Schema Search
    { command: 'postgres-explorer.searchSchema', callback: async () => await schemaSearchModule().cmdSearchSchema() },
  ];

  return commands;
}
