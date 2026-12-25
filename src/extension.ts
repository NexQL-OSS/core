import * as crypto from 'crypto';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { ConnectionManager } from './services/ConnectionManager';
import { SecretStorageService } from './services/SecretStorageService';
import { SSHService } from './services/SSHService';
import { KnownHostsStore } from './services/ssh/knownHosts';
import { createSshPrompts } from './services/ssh/sshPrompts';
import { LicenseService } from './services/LicenseService';
import { requirePro, ProFeature } from './services/featureGates';
import { isProBuild } from './common/buildTier';
import { registerMcpServerProvider } from './features/mcp/registerMcp';
import { bindLicenseExtensionMode } from './services/licensePolicy';
import { ReviewPromptService } from './services/ReviewPromptService';
import { ProfileManager } from './features/connections/ProfileManager';
import { SavedQueriesService } from './features/savedQueries/SavedQueriesService';
import { NotebookBuilder } from './commands/helper';
import { SessionRegistry } from './services/SessionRegistry';
import type { NotebookStatusBar } from './activation/statusBar';
import type { IChatViewProvider } from './pro/api';
import { QueryHistoryService } from './services/QueryHistoryService';
import { WorkspaceStateService } from './services/WorkspaceStateService';
import { QuotaService } from './services/QuotaService';
import { invalidateAiUsageCache } from './services/aiUsage';
import { MessageHandlerRegistry } from './services/MessageHandler';
import { TelemetryService } from './services/TelemetryService';
import { canConnectSqlFile } from './features/sqlFile/SqlFileBinding';
import { isBoundSqlFile } from './lib/sqlFileRegistry';
import { WEBVIEW_MESSAGE_TYPES } from './common/messageTypes';


export let outputChannel: vscode.OutputChannel;
export let extensionContext: vscode.ExtensionContext;
export let statusBar: NotebookStatusBar;
export let sentinelContextService: import('./features/sentinel').SentinelContextService | undefined;
export let sentinelThemeSwapService: import('./features/sentinel').SentinelThemeSwapService | undefined;

import { getChatViewProvider } from './services/chatViewRegistry';
export { getChatViewProvider };

/** Exposed for core settings handlers to access optional pro services (e.g. MCP server). */
export let _coreApi: { getMcpServer?(): any; [key: string]: any } | undefined;

function runDeferredStartupTask(taskName: string, task: () => Promise<void>, notifyOnError = false): void {
  void (async () => {
    const start = Date.now();
    try {
      await task();
      outputChannel?.appendLine(`[startup/deferred] ${taskName} completed in ${Date.now() - start}ms`);
    } catch (error) {
      outputChannel?.appendLine(`[startup/deferred] ${taskName} failed: ${error}`);
      if (notifyOnError) {
        const pick = await vscode.window.showErrorMessage(
          `NexQL: ${taskName} failed — some features may be unavailable. ${error}`,
          'Show Logs'
        );
        if (pick === 'Show Logs') {
          outputChannel?.show();
        }
      }
    }
  })();
}

function isAzurePostgresHost(host?: string): boolean {
  if (!host) {
    return false;
  }

  const normalizedHost = host.toLowerCase();
  return normalizedHost.includes('postgres.database.azure.com');
}

function migrateLegacyAzureConnectionTimeouts(connections: any[]): { connections: any[]; migratedCount: number } {
  let migratedCount = 0;

  const migratedConnections = connections.map((connection) => {
    // Legacy Azure connections from v0.8.8 commonly carried a 5s default timeout.
    if (isAzurePostgresHost(connection.host) && connection.connectTimeout === 5) {
      migratedCount++;
      return { ...connection, connectTimeout: 15 };
    }

    return connection;
  });

  return { connections: migratedConnections, migratedCount };
}

async function ensureRendererMessageHandlers(
  registry: MessageHandlerRegistry,
  statusBarInstance: NotebookStatusBar,
  context: vscode.ExtensionContext
): Promise<void> {
  const [
    coreHandlersModule,
    queryHandlersModule,
    cursorBannerModule,
  ] = await Promise.all([
    import('./services/handlers/CoreHandlers'),
    import('./services/handlers/QueryHandlers'),
    import('./services/handlers/CursorStreamBannerHandler'),
  ]);

  // Core Handlers
  registry.register('showConnectionSwitcher', new coreHandlersModule.ShowConnectionSwitcherHandler(statusBarInstance));
  registry.register('showDatabaseSwitcher', new coreHandlersModule.ShowDatabaseSwitcherHandler(statusBarInstance));
  registry.register(WEBVIEW_MESSAGE_TYPES.SHOW_ERROR_MESSAGE, new coreHandlersModule.ShowErrorMessageHandler());
  registry.register(WEBVIEW_MESSAGE_TYPES.EXPORT_REQUEST, new coreHandlersModule.ExportRequestHandler());
  registry.register(WEBVIEW_MESSAGE_TYPES.RUN_DERIVED_QUERY, new coreHandlersModule.RunDerivedQueryHandler());
  registry.register('retryCell', new coreHandlersModule.RetryCellHandler());
  registry.register('showConnectionInfo', new coreHandlersModule.ShowConnectionInfoHandler());
  registry.register(
    WEBVIEW_MESSAGE_TYPES.GRID_COMMIT_PREFERENCE,
    new coreHandlersModule.GridCommitPreferenceHandler(context),
  );
  registry.register('cursorStreamBannerDismiss', new cursorBannerModule.CursorStreamBannerDismissHandler(context));
  registry.register('cursorStreamBannerMute', new cursorBannerModule.CursorStreamBannerMuteHandler(context));

  // Query Execution Handlers
  registry.register('execute_update_background', new queryHandlersModule.ExecuteUpdateBackgroundHandler());
  registry.register('script_delete', new queryHandlersModule.ScriptDeleteHandler());
  registry.register('saveChanges', new queryHandlersModule.SaveChangesHandler());
}

export async function activate(context: vscode.ExtensionContext) {
  const activationStart = Date.now();
  extensionContext = context;
  // Before any gate or license call. Shipped hosts stay Production; F5 is Development.
  bindLicenseExtensionMode(context.extensionMode);

  // Provide extension context to NotebookBuilder for persistent session support (Req 5.4)
  NotebookBuilder.setContext(context);

  const updateHasConnectionContext = (): void => {
    const connections = vscode.workspace.getConfiguration().get<unknown[]>('postgresExplorer.connections') || [];
    void vscode.commands.executeCommand('setContext', 'postgresExplorer.hasConnection', connections.length > 0);
  };
  updateHasConnectionContext();
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('postgresExplorer.connections')) {
        updateHasConnectionContext();
      }
    }),
  );

  // Clean up SessionRegistry when a scratch notebook is closed (Req 6.1, 6.2)
  context.subscriptions.push(
    vscode.workspace.onDidCloseNotebookDocument((closedDoc) => {
      const closedUri = closedDoc.uri.toString();
      for (const [connectionId, doc] of SessionRegistry.entries()) {
        if (doc.uri.toString() === closedUri) {
          SessionRegistry.delete(connectionId);
          break;
        }
      }
    })
  );

  outputChannel = vscode.window.createOutputChannel('NexQL');
  outputChannel.appendLine('Activating NexQL extension');

  const telemetry = TelemetryService.getInstance();
  telemetry.initialize(context);
  telemetry.trackEvent('extension_activated', {});
  telemetry.trackDailyActiveUser();

  SecretStorageService.getInstance(context);
  SSHService.getInstance().configure({
    // The user's own known_hosts is only read; keys NexQL learns go to its own file.
    knownHosts: new KnownHostsStore(vscode.Uri.joinPath(context.globalStorageUri, 'ssh_known_hosts').fsPath, [
      path.join(os.homedir(), '.ssh', 'known_hosts'),
    ]),
    prompts: createSshPrompts(context.secrets),
    hostKeyChecking: () =>
      vscode.workspace.getConfiguration('postgresExplorer').get<string>('ssh.hostKeyChecking') === 'accept-new'
        ? 'accept-new'
        : 'ask',
    log: (message) => outputChannel.appendLine(message),
  });
  LicenseService.getInstance(context);
  ConnectionManager.getInstance();
  QueryHistoryService.initialize(context.workspaceState);
  const { QueryPerformanceService } = await import('./services/QueryPerformanceService');
  QueryPerformanceService.initialize(context.globalState);

  WorkspaceStateService.getInstance().initialize(context);
  context.subscriptions.push({ dispose: () => WorkspaceStateService.getInstance().dispose() });

  // Freemium usage metering (per-feature daily/weekly free quotas).
  QuotaService.getInstance().initialize(context);
  // PROD DDL audit trail (Singularity feature).
  const { AuditLogService } = await import('./features/audit/AuditLogService');
  AuditLogService.getInstance().initialize(context);


  // Migration: Ensure all connections have an ID (legacy connections might not)
  const config = vscode.workspace.getConfiguration();
  const connections = config.get<any[]>('postgresExplorer.connections') || [];
  let hasChanges = false;

  const migratedConnections = connections.map((conn) => {
    if (!conn.id) {
      hasChanges = true;
      const fp = `${conn.host ?? ''}:${conn.port ?? 5432}:${conn.username ?? conn.user ?? ''}:${conn.database ?? conn.dbname ?? ''}`;
      return { ...conn, id: `legacy-${crypto.createHash('sha256').update(fp).digest('hex').slice(0, 16)}` };
    }
    return conn;
  });

  if (hasChanges) {
    // Before we write connections back to settings, migrate any inline
    // passwords into Secret Storage so users don't lose credentials.
    for (const conn of migratedConnections) {
      if (conn.password) {
        try {
          await SecretStorageService.getInstance(context).setPassword(conn.id, conn.password);
          delete conn.password;
        } catch (err) {
          console.error(`Failed to migrate inline password for connection ${conn.name || conn.id}:`, err);
        }
      }
    }

    await config.update('postgresExplorer.connections', migratedConnections, vscode.ConfigurationTarget.Global);
    console.log('Migrated legacy connections to include IDs and preserved inline passwords');
  }

  const azureTimeoutMigrationKey = 'postgresExplorer.migrations.azureConnectionTimeouts.v0_8_9';
  const azureTimeoutMigrationDone = context.globalState.get<boolean>(azureTimeoutMigrationKey, false);

  if (!azureTimeoutMigrationDone) {
    const timeoutMigration = migrateLegacyAzureConnectionTimeouts(migratedConnections);
    if (timeoutMigration.migratedCount > 0) {
      await config.update('postgresExplorer.connections', timeoutMigration.connections, vscode.ConfigurationTarget.Global);
      console.log(`Migrated ${timeoutMigration.migratedCount} Azure connection(s) to a 15 second timeout`);
    }

    await context.globalState.update(azureTimeoutMigrationKey, true);
  }

  // Phase 7: Initialize ProfileManager and SavedQueriesService
  ProfileManager.getInstance().initialize(context);
  SavedQueriesService.getInstance().initialize(context);
  ReviewPromptService.getInstance().initialize(context);

  // Non-blocking startup: default profile seeding can happen after activation completes.
  runDeferredStartupTask('initializeDefaultProfiles', async () => {
    await ProfileManager.getInstance().initializeDefaultProfiles();
  });

  // D3: Opt profile and favorites data into VS Code Settings Sync so users can
  // share their connection profiles and query library across machines.
  context.globalState.setKeysForSync([
    'postgres-explorer.connectionProfiles',
    'postgresExplorer.favorites',
  ]);

  const [providersModule, commandsModule, notebookKernelModule, whatsNewModule, statusBarModule, updateNotifierModule] =
    await Promise.all([
      import('./activation/providers'),
      import('./activation/commands'),
      import('./providers/NotebookKernel'),
      import('./activation/WhatsNewManager'),
      import('./activation/statusBar'),
      import('./activation/UpdateNotifier'),
    ]);

  const { databaseTreeProvider, treeView, savedQueriesTreeProvider, notebooksTreeProvider, autoRefreshService } = providersModule.registerProviders(context, outputChannel);
  context.subscriptions.push(autoRefreshService);
  // chatViewProvider is set by activatePro via coreApi.setChatViewProvider

  // Store tree view instance for reveal functionality
  (databaseTreeProvider as any).setTreeView(treeView);

  const whatsNewManager = new whatsNewModule.WhatsNewManager(context, context.extensionUri);
  const updateNotifier = new updateNotifierModule.UpdateNotifier(context);
  commandsModule.registerAllCommands(
    context,
    databaseTreeProvider,
    outputChannel,
    whatsNewManager,
    savedQueriesTreeProvider,
    notebooksTreeProvider
  );



  const rendererMessaging = vscode.notebooks.createRendererMessaging('postgres-query-renderer');

  let kernelsInitialized = false;
  const ensureNotebookKernels = () => {
    if (kernelsInitialized) {
      return;
    }

    const notebookKernel = new notebookKernelModule.PostgresKernel(context, rendererMessaging, 'postgres-notebook');

    const queryKernel = new notebookKernelModule.PostgresKernel(context, rendererMessaging, 'postgres-query');
    context.subscriptions.push(notebookKernel, queryKernel);
    kernelsInitialized = true;
    outputChannel.appendLine('[startup] notebook kernels initialized lazily');
  };

  context.subscriptions.push(
    vscode.workspace.onDidOpenNotebookDocument((notebook) => {
      if (notebook.notebookType === 'postgres-notebook' || notebook.notebookType === 'postgres-query') {
        ensureNotebookKernels();
      }
    })
  );

  if (vscode.workspace.notebookDocuments.some((notebook) => notebook.notebookType === 'postgres-notebook' || notebook.notebookType === 'postgres-query')) {
    ensureNotebookKernels();
  }

  // SQL Formatter command + format-on-save listener
  context.subscriptions.push(
    vscode.commands.registerCommand('postgres-explorer.formatSql', async () => {
      const { formatSqlCommand } = await import('./commands/formatSql');
      await formatSqlCommand();
    })
  );

  runDeferredStartupTask('registerFormatOnSaveListener', async () => {
    const { createFormatOnSaveListener } = await import('./commands/formatSql');
    context.subscriptions.push(createFormatOnSaveListener());
  });

  // Auto-open once on install/update; manager tracks the last shown version in global state.
  runDeferredStartupTask('showWhatsNew', async () => {
    // Opening somebody's `.sql` file must not open NexQL pages: wait until the user comes to NexQL.
    const document = vscode.window.activeTextEditor?.document;
    if (document && canConnectSqlFile(document) && !isBoundSqlFile(document) && !treeView.visible) {
      const waiting = treeView.onDidChangeVisibility((e) => {
        if (e.visible) {
          waiting.dispose();
          void whatsNewManager.checkAndShow(false);
        }
      });
      context.subscriptions.push(waiting);
      return;
    }
    await whatsNewManager.checkAndShow(false);
  });

  runDeferredStartupTask('checkForNewRelease', async () => {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 60_000);
      context.subscriptions.push({ dispose: () => clearTimeout(timer) });
    });
    await updateNotifier.checkAndNotify();
  });

  // Status bar for connection/database display
  statusBar = new statusBarModule.NotebookStatusBar();
  context.subscriptions.push(statusBar);

  const {
    SentinelAccentService,
    SentinelContextService,
    NotebookContextStripService,
    SentinelThemeSwapService,
    SentinelTabDecorationProvider,
    registerSentinelCommands,
  } = await import('./features/sentinel');
  const sentinelAccent = new SentinelAccentService(context);
  const sentinelThemeSwap = new SentinelThemeSwapService(context);
  sentinelThemeSwapService = sentinelThemeSwap;
  const sentinelStrip = new NotebookContextStripService(rendererMessaging);
  sentinelContextService = new SentinelContextService(context, sentinelAccent, sentinelThemeSwap, sentinelStrip);
  sentinelContextService.attachStatusBar(statusBar);
  const tabDecorations = new SentinelTabDecorationProvider();
  sentinelContextService.attachTabDecorations(tabDecorations);
  context.subscriptions.push(
    vscode.window.registerFileDecorationProvider(tabDecorations),
    sentinelAccent,
    sentinelThemeSwap,
    sentinelContextService,
  );
  registerSentinelCommands(context, () => sentinelContextService);

  if (sentinelContextService) {
    const pushChatSentinel = () => {
      const activeChat = getChatViewProvider();
      if (activeChat && typeof (activeChat as any).syncSentinelContext === 'function') {
        (activeChat as any).syncSentinelContext(sentinelContextService!.getChatContext());
      }
    };
    context.subscriptions.push(
      sentinelContextService.onDidChangeContext(() => pushChatSentinel()),
    );
  }

  // Cloud sync, license bootstrap, and auto-indexing are pro-build-only:
  // the free/OSS build has zero license or sync surface.
  if (isProBuild()) {
    const { initializeSyncEngineEarly } = await import('@nexql/pro');
    const syncStatusBar = new statusBarModule.SyncStatusBar();
    context.subscriptions.push(syncStatusBar);
    const syncController = await initializeSyncEngineEarly(context, outputChannel, syncStatusBar);
    if (syncController) {
      context.subscriptions.push(syncController);
      context.subscriptions.push(
        syncController.onDidCompleteSync(() => {
          databaseTreeProvider?.refresh();
          notebooksTreeProvider?.refresh();
          savedQueriesTreeProvider?.refresh();
        }),
      );
    }

    // License tier indicator
    const license = LicenseService.getInstance();
    const reflectTier = () => {
      const s = license.getStatus();
      statusBar.updateTier(s.tier, s.offline);
      invalidateAiUsageCache();
    };
    reflectTier();
    context.subscriptions.push(
      license.onDidChangeLicense(() => reflectTier()),
      // Auto-index wiring (dbindex) lives in the pro package — activatePro
      // subscribes its own onDidChangeLicense listener.
      vscode.window.onDidChangeWindowState((e) => {
        if (e.focused) {
          license.onWindowFocused();
        }
      }),
      { dispose: () => license.dispose() },
      vscode.window.registerUriHandler({
        handleUri: async (uri: vscode.Uri) => {
          if (uri.path === '/activate') {
            const key = new URLSearchParams(uri.query).get('key');
            if (key) {
              await vscode.commands.executeCommand('postgres-explorer.license.activate', key);
            }
          }
        },
      }),
    );
    runDeferredStartupTask('initializeLicense', async () => {
      await license.initialize();
      reflectTier();
    });
  }

  // Register Message Handlers
  const registry = MessageHandlerRegistry.getInstance();
  let handlersInitialized = false;

  rendererMessaging.onDidReceiveMessage(async (event) => {
    if (!handlersInitialized) {
      await ensureRendererMessageHandlers(registry, statusBar!, context);
      handlersInitialized = true;
    }

    await registry.handleMessage(event.message, {
      editor: event.editor,
      postMessage: (msg) => rendererMessaging.postMessage(msg, event.editor)
    });
  });

  // Auto-generate notebook title on open
  runDeferredStartupTask('registerNotebookTitleUpdater', async () => {
    const { updateNotebookTitle } = await import('./utils/notebookTitle');
    context.subscriptions.push(
      vscode.workspace.onDidOpenNotebookDocument(async (notebook) => {
        if (notebook.notebookType === 'postgres-notebook' || notebook.notebookType === 'postgres-query') {
          await updateNotebookTitle(notebook);
        }
      })
    );
  });

  runDeferredStartupTask('migrateExistingPasswords', async () => {
    const { migrateExistingPasswords } = await import('./services/SecretStorageService');
    await migrateExistingPasswords(context);
  });



  // `.nexql/config.toml` in the opened folders: offer to import its connections.
  runDeferredStartupTask('detectWorkspaceProfiles', async () => {
    const { startWorkspaceProfileDetection } = await import('./features/connections/workspaceProfileDetection');
    startWorkspaceProfileDetection(context, databaseTreeProvider, (message) => outputChannel.appendLine(message));
  });

  // Register the chat webview shell SYNCHRONOUSLY so VS Code's
  // onView:postgresExplorer.chatView activation never races the deferred
  // activatePro task. The shell waits for pro activation, then delegates.
  // Free builds skip this (the view is not in the free manifest).
  if (isProBuild()) {
    context.subscriptions.push(
      vscode.window.registerWebviewViewProvider(
        'postgresExplorer.chatView',
        {
          async resolveWebviewView(webviewView, viewContext, token) {
            const { whenChatViewProvider } = await import('./services/chatViewRegistry');
            const provider = await whenChatViewProvider();
            if (!provider) {
              webviewView.webview.options = { enableScripts: false };
              webviewView.webview.html =
                '<html><body><p>NexQL Bot failed to load. Check the NexQL output channel for details.</p></body></html>';
              return;
            }
            await provider.resolveWebviewView(webviewView, viewContext, token);
          }
        },
        { webviewOptions: { retainContextWhenHidden: true } }
      )
    );
  }

  // The one NexQL MCP server provider, registered synchronously in free and
  // pro builds so VS Code never races the deferred activatePro. Pro supplies a
  // launch resolver through coreApi.mcp instead of registering its own.
  let markProSettled: () => void = () => undefined;
  const proSettled = isProBuild()
    ? new Promise<void>((resolve) => { markProSettled = resolve; })
    : undefined;
  const mcpRegistration = registerMcpServerProvider(context, { whenReady: proSettled });

  async function activateProWithCoreApi(): Promise<void> {
    const { activatePro } = await import('@nexql/pro');
    const { getChatViewProvider, setChatViewProvider, getAiService, setAiService } = await import('./services/chatViewRegistry');
    let _mcpServer: any;
    const coreApi = {
      apiVersion: '1.0.0',
      context,
      outputChannel,
      connectionManager: ConnectionManager.getInstance(),
      secretStorageService: SecretStorageService.getInstance(),
      licenseService: LicenseService.getInstance(),
      telemetryService: TelemetryService.getInstance(),
      messageHandlerRegistry: registry,
      notebookBuilder: NotebookBuilder,
      mcp: mcpRegistration,
      getChatViewProvider,
      setChatViewProvider,
      setMcpServer(server: any) { _mcpServer = server; },
      getMcpServer() { return _mcpServer; },
      setAiService,
      getAiService,
    };
    _coreApi = coreApi;
    await activatePro(coreApi as any, context);
  }

  runDeferredStartupTask('activatePro', async () => {
    try {
      await activateProWithCoreApi();
    } finally {
      markProSettled();
    }
  }, isProBuild());

  // A Pro command can be what activates NexQL, and VS Code runs it as soon as this function ends:
  // without waiting, its first use fails with "command not found". Not longer than a moment, so that
  // a slow Pro start never holds up the rest.
  if (proSettled) {
    await Promise.race([proSettled, new Promise((resolve) => setTimeout(resolve, 5000))]);
  }

  outputChannel.appendLine(`NexQL activation completed in ${Date.now() - activationStart}ms`);
}

export async function deactivate() {
  outputChannel?.appendLine('Deactivating NexQL extension - closing all connections');
  const telemetry = TelemetryService.getInstance();
  telemetry.trackExtensionDeactivate();

  try {
    // Close all database connections (pools and sessions)
    await ConnectionManager.getInstance().closeAll();
    outputChannel?.appendLine('All database connections closed successfully');
  } catch (err) {
    outputChannel?.appendLine(`Error closing connections during deactivation: ${err}`);
    console.error('Error during extension deactivation:', err);
  }

  // Flush after connection shutdown so close events are not dropped.
  await telemetry.flush();

  try {
    // OpencodeServeManager is a pro module; dispose via dynamic import if it was loaded
    const { activatePro: _ } = await import('@nexql/pro').catch(() => ({ activatePro: undefined }));
    // OpencodeServeManager cleanup happens within pro's own disposal subscriptions
  } catch {
    // ignore if pro module unavailable
  }

  outputChannel?.appendLine('NexQL extension deactivated');
}
