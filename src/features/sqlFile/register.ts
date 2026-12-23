import * as vscode from 'vscode';
import { gateCompletionProvider, gateDocumentDropProvider } from '../../lib/nexqlSqlDocument';
import { isBoundSqlFile } from '../../lib/sqlFileRegistry';
import { DatabaseTreeDocumentDropProvider } from '../../providers/DatabaseTreeDocumentDropProvider';
import { DdlSafetyCodeActionProvider } from '../../providers/DdlSafetyProvider';
import { SqlCompletionProvider } from '../../providers/SqlCompletionProvider';
import { SqlSignatureHelpProvider } from '../../providers/SqlSignatureHelpProvider';
import { CompletionProvider } from '../../providers/kernel/CompletionProvider';
import { SqlFileCodeLensProvider } from './SqlFileCodeLens';
import { SqlFileController, sqlFilesEnabled } from './SqlFileController';
import { SqlResultsView } from './SqlResultsView';

/**
 * Matches one file. VS Code compares a pattern with the path as text before it reads it as a glob, and
 * its globs have no escape. The second pattern is for a window on another system than the extension,
 * where the separators differ; it can match a similar name, so providers check the binding as well.
 */
export function exactFileSelector(uri: vscode.Uri): vscode.DocumentFilter[] {
  return [
    { scheme: uri.scheme, pattern: uri.fsPath },
    { scheme: uri.scheme, pattern: uri.path.replace(/[[\]{}*,!]/g, '?') },
  ];
}

/**
 * Language features for connected files, registered per file. Registered for all `.sql` files, the
 * trigger characters alone would open the suggestions of other extensions in files NexQL has nothing
 * to do with.
 */
class FileLanguageFeatures implements vscode.Disposable {
  private readonly registered = new Map<string, vscode.Disposable>();

  constructor(private readonly controller: SqlFileController) {}

  sync(): void {
    const wanted = new Map(sqlFilesEnabled() ? this.controller.bindings.uris().map((u) => [u.toString(), u]) : []);
    for (const [key, disposable] of this.registered) {
      if (!wanted.has(key)) {
        disposable.dispose();
        this.registered.delete(key);
      }
    }
    // Only files that are open: a workspace can have many connected ones.
    const open = new Set(vscode.workspace.textDocuments.map((d) => d.uri.toString()));
    for (const [key, uri] of wanted) {
      if (!this.registered.has(key) && open.has(key)) {
        this.registered.set(key, this.register(uri));
      }
    }
  }

  private register(uri: vscode.Uri): vscode.Disposable {
    const filter = exactFileSelector(uri);
    const completions = vscode.workspace
      .getConfiguration('postgresExplorer.sqlFiles')
      .get<string>('completions', 'bound');
    const disposables: vscode.Disposable[] = [
      vscode.languages.registerCodeLensProvider(filter, new SqlFileCodeLensProvider()),
      vscode.languages.registerDocumentDropEditProvider(
        filter,
        gateDocumentDropProvider(new DatabaseTreeDocumentDropProvider(), isBoundSqlFile),
      ),
      vscode.languages.registerCodeActionsProvider(filter, new DdlSafetyCodeActionProvider(), {
        providedCodeActionKinds: DdlSafetyCodeActionProvider.providedCodeActionKinds,
      }),
    ];
    if (completions !== 'off') {
      let schema = SqlCompletionProvider.getInstance();
      if (!schema) {
        schema = new SqlCompletionProvider();
        SqlCompletionProvider.setInstance(schema);
      }
      const connection = this.controller.bindings.get(uri);
      if (connection) {
        void schema.warmCache(connection.connectionId, connection.database);
      }
      disposables.push(
        vscode.languages.registerCompletionItemProvider(filter, schema, '.', ' ', '"', '-'),
        vscode.languages.registerCompletionItemProvider(filter, gateCompletionProvider(new CompletionProvider(), isBoundSqlFile), '.', ' ', '"', '-'),
        vscode.languages.registerSignatureHelpProvider(filter, new SqlSignatureHelpProvider(), '(', ','),
      );
    }
    return vscode.Disposable.from(...disposables);
  }

  reset(): void {
    this.dispose();
    this.sync();
  }

  dispose(): void {
    this.registered.forEach((d) => d.dispose());
    this.registered.clear();
  }
}

export function registerSqlFiles(context: vscode.ExtensionContext): void {
  const controller = new SqlFileController(context, SqlResultsView.getInstance(context));
  const features = new FileLanguageFeatures(controller);
  features.sync();

  context.subscriptions.push(
    controller,
    features,
    controller.bindings.onDidChange(() => features.sync()),
    vscode.workspace.onDidOpenTextDocument(() => features.sync()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('postgresExplorer.sqlFiles')) {
        features.reset();
      }
    }),
    vscode.commands.registerCommand('postgres-explorer.sqlFile.connect', () => controller.connect()),
    vscode.commands.registerCommand('postgres-explorer.sqlFile.disconnect', () => controller.disconnect()),
    vscode.commands.registerCommand('postgres-explorer.sqlFile.run', () => controller.run()),
    vscode.commands.registerCommand('postgres-explorer.sqlFile.runAll', () => controller.runAll()),
    vscode.commands.registerCommand('postgres-explorer.sqlFile.cancel', () => controller.cancel()),
    vscode.commands.registerCommand('postgres-explorer.sqlFile.explain', () => controller.explain()),
    vscode.commands.registerCommand('postgres-explorer.sqlFile.explainAnalyze', () => controller.explain(undefined, true)),
    vscode.commands.registerCommand('postgres-explorer.sqlFile.commit', () => controller.endTransaction(undefined, 'COMMIT')),
    vscode.commands.registerCommand('postgres-explorer.sqlFile.rollback', () => controller.endTransaction(undefined, 'ROLLBACK')),
    vscode.commands.registerCommand('postgres-explorer.sqlFile.showResults', () => controller.showResults()),
    // Used by the "Run" above a statement; not in the command palette.
    vscode.commands.registerCommand('postgres-explorer.sqlFile.runStatement', async (uri?: vscode.Uri, offset?: number) => {
      if (uri && typeof offset === 'number') {
        await controller.run(await vscode.window.showTextDocument(uri), offset);
      }
    }),
  );
}
