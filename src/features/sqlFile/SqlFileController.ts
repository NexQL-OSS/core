import * as path from 'path';
import * as vscode from 'vscode';
import { pickSavedConnectionAndDatabase } from '../../commands/connectionPicker';
import { setSqlFileLookup, type SqlFileConnection } from '../../lib/sqlFileRegistry';
import { SqlSafetyAnalyzer } from '../../services/sqlSafety';
import { ConnectionUtils } from '../../utils/connectionUtils';
import { SqlFileBindings, canConnectSqlFile } from './SqlFileBinding';
import { SqlFileSession } from './SqlFileSession';
import { SqlResultsView, type ResultsOwner } from './SqlResultsView';
import type { ResultTab } from './resultsModel';
import { findPsqlCommand, locateRun, runnableSql, type RunnableSql } from './sqlFileStatements';
import { workspaceDefaultConnection } from './workspaceDefault';

const LAST_RUN_KEY = 'nexql.sqlFiles.lastRun.v1';
const MAX_LAST_RUNS = 20;
const MAX_STORED_SQL = 20_000;

interface LastRun {
  sql: string;
  runAll: boolean;
}

interface OpenFile {
  uri: vscode.Uri;
  session: SqlFileSession;
  run?: RunnableSql;
}

const fileName = (uri: vscode.Uri): string => path.posix.basename(uri.path);

export function sqlFilesEnabled(): boolean {
  return vscode.workspace.getConfiguration('postgresExplorer.sqlFiles').get<boolean>('enabled', true);
}

/**
 * Runs `.sql` files. Does nothing in a file until the user connects it, and never changes the
 * language of a file or writes into it.
 */
export class SqlFileController implements vscode.Disposable {
  private static instance: SqlFileController | undefined;
  static get(): SqlFileController | undefined {
    return SqlFileController.instance;
  }

  readonly bindings: SqlFileBindings;
  private readonly open = new Map<string, OpenFile>();
  private readonly changed = new vscode.EventEmitter<void>();
  /** A binding, the running state or a transaction changed. */
  readonly onDidChange = this.changed.event;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly results: SqlResultsView,
  ) {
    SqlFileController.instance = this;
    this.bindings = new SqlFileBindings(context.workspaceState);
    setSqlFileLookup((uri) => (sqlFilesEnabled() ? this.bindings.get(uri) : undefined));

    this.disposables.push(
      this.bindings,
      this.bindings.onDidChange(() => this.refresh()),
      vscode.window.onDidChangeActiveTextEditor(() => this.refresh()),
      vscode.workspace.onDidOpenTextDocument(() => this.refresh()),
      vscode.workspace.onDidCloseTextDocument((d) => this.onClosed(d)),
      vscode.workspace.onDidRenameFiles((e) => this.onRenamed(e.files)),
      vscode.workspace.onDidDeleteFiles((e) => e.files.forEach((uri) => void this.bindings.deleteTree(uri))),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('postgresExplorer.sqlFiles') || e.affectsConfiguration('postgresExplorer.connections')) {
          this.refresh();
        }
      }),
    );
    this.offerLastRuns();
    this.refresh();
  }

  // --- context ----------------------------------------------------------------

  private refresh(): void {
    const editor = vscode.window.activeTextEditor;
    const bound = !!editor && sqlFilesEnabled() && this.bindings.get(editor.document.uri) !== undefined;
    const session = editor && this.open.get(editor.document.uri.toString())?.session;
    void vscode.commands.executeCommand('setContext', 'nexql.sqlFileBound', bound);
    void vscode.commands.executeCommand('setContext', 'nexql.sqlFileRunning', bound && session?.isRunning === true);
    void vscode.commands.executeCommand('setContext', 'nexql.sqlFileInTransaction', bound && session?.transaction !== undefined);
    this.changed.fire();
  }

  transactionOf(uri: vscode.Uri): 'T' | 'E' | undefined {
    return this.open.get(uri.toString())?.session.transaction;
  }

  /** The active editor, when it is a file that can be connected. */
  private activeEditor(): vscode.TextEditor | undefined {
    const editor = vscode.window.activeTextEditor;
    if (!sqlFilesEnabled()) {
      void vscode.window.showInformationMessage('Running .sql files is turned off (postgresExplorer.sqlFiles.enabled).');
      return undefined;
    }
    if (!editor || !canConnectSqlFile(editor.document)) {
      void vscode.window.showInformationMessage('Open a .sql file first.');
      return undefined;
    }
    return editor;
  }

  // --- connect ----------------------------------------------------------------

  async connect(): Promise<boolean> {
    const editor = this.activeEditor();
    if (!editor) {
      return false;
    }
    const { uri } = editor.document;
    const picked = await pickSavedConnectionAndDatabase(
      `Connect ${fileName(uri)}`,
      await workspaceDefaultConnection(this.context, uri),
    );
    if (!picked) {
      return false;
    }
    const next: SqlFileConnection = { connectionId: String(picked.connection.id), database: picked.databaseName };
    const current = this.bindings.get(uri);
    if (current && current.connectionId === next.connectionId && current.database === next.database) {
      return true;
    }
    if (!(await this.endSession(uri))) {
      return false;
    }
    await this.bindings.set(uri, next);
    this.showInResults(uri);
    await this.results.offer();
    return true;
  }

  async disconnect(): Promise<void> {
    const uri = vscode.window.activeTextEditor?.document.uri;
    if (!uri || !this.bindings.get(uri) || !(await this.endSession(uri))) {
      return;
    }
    await this.bindings.delete(uri);
    this.results.remove(uri);
  }

  /** Closes the session of a file. False when the user wants to keep its open transaction. */
  private async endSession(uri: vscode.Uri): Promise<boolean> {
    const key = uri.toString();
    const file = this.open.get(key);
    if (!file) {
      return true;
    }
    if (file.session.transaction && !(await this.settleTransaction(file, 'Cancel'))) {
      return false;
    }
    this.open.delete(key);
    await file.session.close();
    file.session.dispose();
    this.refresh();
    return true;
  }

  private async settleTransaction(file: OpenFile, keep: string): Promise<boolean> {
    const failed = file.session.transaction === 'E';
    const choice = await vscode.window.showWarningMessage(
      `${fileName(file.uri)} has ${failed ? 'a failed' : 'an open'} transaction on ${this.describe(file.uri).connection}.`,
      {
        modal: true,
        detail: failed ? 'It can only be rolled back.' : 'Changes that are not committed are lost when the session ends.',
      },
      ...(failed ? ['Roll Back'] : ['Commit', 'Roll Back']),
      ...(keep === 'Cancel' ? [] : [keep]),
    );
    if (choice !== 'Commit' && choice !== 'Roll Back') {
      return false;
    }
    try {
      await file.session.endTransaction(choice === 'Commit' ? 'COMMIT' : 'ROLLBACK');
      return true;
    } catch (err) {
      void vscode.window.showErrorMessage(`${choice} failed: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  // --- files come and go --------------------------------------------------------

  private onClosed(document: vscode.TextDocument): void {
    // The event also comes when only the language changes, and before the rename event.
    setTimeout(() => void this.afterClose(document.uri), 500);
  }

  private async afterClose(uri: vscode.Uri): Promise<void> {
    const key = uri.toString();
    if (vscode.workspace.textDocuments.some((d) => d.uri.toString() === key)) {
      return;
    }
    const file = this.open.get(key);
    if (file?.session.isRunning) {
      return; // It ends in `run`, which calls this again.
    }
    if (file?.session.transaction && !(await this.settleTransaction(file, 'Reopen File'))) {
      if (uri.scheme !== 'untitled') {
        await vscode.window.showTextDocument(uri, { preview: false });
        return;
      }
    }
    if (file && this.open.get(key) === file) {
      this.open.delete(key);
      await file.session.close();
      file.session.dispose();
    }
    if (uri.scheme === 'untitled') {
      await this.bindings.delete(uri);
      this.results.remove(uri);
    }
    this.refresh();
  }

  private async onRenamed(files: ReadonlyArray<{ oldUri: vscode.Uri; newUri: vscode.Uri }>): Promise<void> {
    for (const { oldUri, newUri } of files) {
      for (const { from, to } of await this.bindings.rename(oldUri, newUri)) {
        const file = this.open.get(from.toString());
        if (file) {
          this.open.delete(from.toString());
          file.uri = to;
          this.open.set(to.toString(), file);
        }
        this.results.rename(from, to, fileName(to));
        if (this.results.hasFile(to)) {
          this.showInResults(to);
        }
      }
    }
    this.refresh();
  }

  // --- run ----------------------------------------------------------------------

  private describe(uri: vscode.Uri): { name: string; connection: string; environment?: string; readOnly: boolean } {
    const bound = this.bindings.get(uri);
    const connection = bound && ConnectionUtils.findConnection(bound.connectionId);
    return {
      name: fileName(uri),
      connection: `${connection?.name || connection?.host || 'unknown connection'} / ${bound?.database ?? ''}`,
      environment: connection?.environment || undefined,
      readOnly: connection?.readOnlyMode === true,
    };
  }

  private showInResults(uri: vscode.Uri): void {
    const owner: ResultsOwner = {
      run: () => void this.withEditor(uri, (editor) => this.run(editor)),
      explain: () => void this.withEditor(uri, (editor) => this.explain(editor)),
      runAgain: () => void this.runAgain(uri),
      cancel: () => void this.cancel(uri),
      endTransaction: (command) => void this.endTransaction(uri, command),
      jump: (tab) => void this.jump(uri, tab),
      loadAll: (tab) => void this.loadAll(uri, tab),
      export: (tab, format) => void this.export(uri, tab, format),
    };
    this.results.setFile(uri, this.describe(uri), owner);
  }

  private async withEditor(uri: vscode.Uri, action: (editor: vscode.TextEditor) => Promise<void>): Promise<void> {
    const key = uri.toString();
    const visible = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === key);
    await action(visible ?? (await vscode.window.showTextDocument(uri, { preview: false })));
  }

  /** Runs the selection, or the statement at `offset` or at the cursor. */
  async run(editor?: vscode.TextEditor, offset?: number): Promise<void> {
    const target = editor ?? this.activeEditor();
    if (!target || !(await this.ensureConnected(target))) {
      return;
    }
    const { document, selection } = target;
    const found =
      offset === undefined
        ? runnableSql(document.getText(), document.offsetAt(selection.start), document.offsetAt(selection.end))
        : runnableSql(document.getText(), offset, offset);
    if (!found) {
      void vscode.window.showInformationMessage('There is no statement to run here.');
      return;
    }
    // A statement of a file with psql commands may depend on them (\connect, \set), so only text the
    // user selected on purpose runs from such a file.
    if (!this.refusePsql(document, offset === undefined && !selection.isEmpty ? found : undefined)) {
      await this.execute(document.uri, found, {});
    }
  }

  async runAll(): Promise<void> {
    const editor = this.activeEditor();
    if (!editor || !(await this.ensureConnected(editor)) || this.refusePsql(editor.document)) {
      return;
    }
    await this.execute(editor.document.uri, { text: editor.document.getText(), start: 0 }, { runAll: true });
  }

  /** The plan as text. `analyze` runs the statement, so it goes through the same checks as a run. */
  async explain(editor?: vscode.TextEditor, analyze = false): Promise<void> {
    const target = editor ?? this.activeEditor();
    if (!target || !(await this.ensureConnected(target))) {
      return;
    }
    const { document, selection } = target;
    const found = runnableSql(document.getText(), document.offsetAt(selection.start), document.offsetAt(selection.end));
    if (!found || this.refusePsql(document, selection.isEmpty ? undefined : found)) {
      return;
    }
    if (/^\s*EXPLAIN\b/i.test(found.text)) {
      await this.execute(document.uri, found, {});
      return;
    }
    const prefix = analyze ? 'EXPLAIN (ANALYZE, BUFFERS) ' : 'EXPLAIN ';
    await this.execute(document.uri, { text: prefix + found.text, start: found.start - prefix.length }, {});
  }

  private refusePsql(document: vscode.TextDocument, selected?: RunnableSql): boolean {
    const psql = findPsqlCommand(selected?.text ?? document.getText());
    if (!psql) {
      return false;
    }
    const line = document.positionAt((selected?.start ?? 0) + psql.offset).line + 1;
    void vscode.window.showWarningMessage(
      `psql commands are not supported: ${psql.command} in line ${line}. Select the SQL you want to run, or run the file with psql.`,
    );
    return true;
  }

  private async ensureConnected(editor: vscode.TextEditor): Promise<boolean> {
    const bound = this.bindings.get(editor.document.uri);
    if (bound && ConnectionUtils.findConnection(bound.connectionId)) {
      return true;
    }
    if (bound) {
      void vscode.window.showWarningMessage('The connection of this file was deleted. Choose another one.');
    }
    return this.connect();
  }

  private async execute(
    uri: vscode.Uri,
    run: RunnableSql,
    options: { runAll?: boolean; fullDataset?: boolean },
  ): Promise<void> {
    const target = this.bindings.get(uri);
    if (!target) {
      return;
    }
    let file = this.open.get(uri.toString());
    if (file?.session.isRunning) {
      void vscode.window.showInformationMessage(`A query is already running in ${fileName(uri)}.`);
      return;
    }
    if (!file) {
      file = { uri, session: new SqlFileSession(target) };
      this.open.set(uri.toString(), file);
      const opened = file;
      opened.session.onDidChange(() => this.onSessionChange(opened));
    }
    const current = file;
    current.run = run;
    this.showInResults(uri);
    this.results.startRun(uri);
    await this.results.reveal(uri);
    void this.rememberRun(uri, { sql: run.text, runAll: options.runAll === true });

    let outcome: Awaited<ReturnType<SqlFileSession['run']>> = 'failed';
    try {
      outcome = await current.session.run({
        sql: run.text,
        ...options,
        onOutput: (output) => this.results.addOutput(current.uri, output, true),
      });
    } catch (err) {
      void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
    }
    this.results.endRun(current.uri, outcome);
    await this.afterClose(current.uri);
  }

  private onSessionChange(file: OpenFile): void {
    this.results.update(file.uri, { transaction: file.session.transaction });
    if (file.session.takeLostTransaction()) {
      this.results.endRun(file.uri, 'lost');
      void vscode.window.showWarningMessage(
        `The connection of ${fileName(file.uri)} ended. Its open transaction was rolled back by the server.`,
      );
    }
    this.refresh();
  }

  async cancel(uri = vscode.window.activeTextEditor?.document.uri): Promise<void> {
    if (uri) {
      await this.open.get(uri.toString())?.session.cancel();
    }
  }

  async endTransaction(uri: vscode.Uri | undefined, command: 'COMMIT' | 'ROLLBACK'): Promise<void> {
    const target = uri ?? vscode.window.activeTextEditor?.document.uri;
    try {
      await (target && this.open.get(target.toString())?.session.endTransaction(command));
    } catch (err) {
      void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }

  async showResults(): Promise<void> {
    const uri = vscode.window.activeTextEditor?.document.uri;
    if (uri && this.bindings.get(uri)) {
      this.showInResults(uri);
      await this.results.reveal(uri);
    }
  }

  // --- from the results view ------------------------------------------------------

  private async jump(uri: vscode.Uri, tab: ResultTab): Promise<void> {
    const run = this.open.get(uri.toString())?.run;
    if (tab.kind !== 'error' || !run) {
      return;
    }
    await this.withEditor(uri, async ({ document, viewColumn }) => {
      // EXPLAIN adds a prefix that is not in the file.
      const prefix = /^(EXPLAIN (\([A-Z, ]+\) )?)?/.exec(run.text)![0].length;
      const inFile = document.getText().startsWith(run.text, run.start) ? run : { text: run.text.slice(prefix), start: run.start + prefix };
      const cut = run.text.length - inFile.text.length;
      const start = locateRun(document.getText(), inFile);
      if (start === undefined) {
        void vscode.window.showInformationMessage('The file changed since this run, so the place of the error is not known.');
        return;
      }
      const at = document.positionAt(start + Math.max(0, (tab.data.errorOffset ?? tab.data.statement?.start ?? 0) - cut));
      const editor = await vscode.window.showTextDocument(document, { viewColumn, preview: false });
      editor.selection = new vscode.Selection(at, at);
      editor.revealRange(new vscode.Range(at, at), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    });
  }

  private async loadAll(uri: vscode.Uri, tab: ResultTab): Promise<void> {
    const sql = tab.kind === 'result' ? tab.data.exportQuery : undefined;
    if (sql) {
      const text = (await vscode.workspace.openTextDocument(uri)).getText();
      await this.execute(uri, { text: sql, start: Math.max(0, text.indexOf(sql)) }, { fullDataset: true });
    }
  }

  private async export(uri: vscode.Uri, tab: ResultTab, format: string): Promise<void> {
    if (tab.kind !== 'result') {
      return;
    }
    const session = this.open.get(uri.toString())?.session;
    const { columns, rows, exportQuery } = tab.data;
    // Rows in hand are exported as shown. Only a cut-off result is read again.
    const readAgain = tab.truncated && !!session && !!exportQuery && SqlSafetyAnalyzer.getInstance().isReadOnlyQuery(exportQuery);
    try {
      const { ExportRequestHandler } = await import('../../services/handlers/CoreHandlers');
      await new ExportRequestHandler().handle(
        { columns, rows, format, query: readAgain ? exportQuery : undefined },
        readAgain ? { rerun: (query) => session!.query(query) } : {},
      );
    } catch (err) {
      void vscode.window.showErrorMessage(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // --- after a window reload --------------------------------------------------------

  private lastRuns(): Record<string, LastRun> {
    return this.context.workspaceState.get<Record<string, LastRun>>(LAST_RUN_KEY) ?? {};
  }

  /** Remembers the statement, never the rows. */
  private async rememberRun(uri: vscode.Uri, run: LastRun): Promise<void> {
    if (uri.scheme === 'untitled' || run.sql.length > MAX_STORED_SQL) {
      return;
    }
    const { [uri.toString()]: _old, ...others } = this.lastRuns();
    const kept = Object.entries(others).slice(-(MAX_LAST_RUNS - 1));
    await this.context.workspaceState.update(LAST_RUN_KEY, Object.fromEntries([...kept, [uri.toString(), run]]));
  }

  private offerLastRuns(): void {
    if (!sqlFilesEnabled()) {
      return;
    }
    const runs = this.lastRuns();
    const uris = Object.keys(runs)
      .map((key) => vscode.Uri.parse(key))
      .filter((uri) => this.bindings.get(uri) && vscode.workspace.textDocuments.some((d) => d.uri.toString() === uri.toString()));
    for (const uri of uris) {
      this.showInResults(uri);
      this.results.update(uri, { status: 'stale' });
    }
    if (this.bindings.uris().length) {
      void this.results.offer();
    }
  }

  private async runAgain(uri: vscode.Uri): Promise<void> {
    const last = this.lastRuns()[uri.toString()];
    if (last) {
      const text = (await vscode.workspace.openTextDocument(uri)).getText();
      await this.execute(uri, { text: last.sql, start: Math.max(0, text.indexOf(last.sql)) }, { runAll: last.runAll });
    }
  }

  dispose(): void {
    setSqlFileLookup(undefined);
    this.open.forEach((f) => f.session.dispose());
    this.disposables.forEach((d) => d.dispose());
    SqlFileController.instance = undefined;
  }
}
